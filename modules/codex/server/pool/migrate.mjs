// 会话跨号迁移：复制 rollout + 单写者（方案 4.6，probe-D 实测）。
// 约束：① 文件名必须是规范的 rollout-<ts>-<uuid>.jsonl（放在 sessions/YYYY/MM/DD 下），否则 resume 找不到；
// ② 线程记着的提供方要和目标 home 的当前提供方一致（号池各 home 都是 openai，模型中心是 bridge_hub）：
// 号池 ⇄ 模型中心互迁时改写记录里的提供方、清掉目标库里的旧行（rollout-rewrite.mjs）；③ 同一线程不能同时被两个进程加载，
// thread/unsubscribe 之后约 60 秒才真卸载；④ 跨号默认整行删掉 response_item 里的 reasoning（只删字段会发出带 id 无内容的
// reasoning，可能被拒）。同一 id 的 .jsonl 与 .jsonl.zst 不能并存。目录联接共享会写乱，不用。
// 模型中心不在号池注册表里：它的 home 与进程由 hub/provider.mjs 管，这里按 HUB_ID 认（endpoint）。
// 进沙箱的成员（ctx 给了）：两端都是他自己的座位（member/seats.mjs），目录在他名下、他写得到——沙箱里的程序说的路径不认，
// 自己去找；记录有大小上限；库里的旧行放进他的沙箱去删（护栏管不到直接开库的那条路）。

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import path from 'node:path';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { LOCAL_ID, getAccount } from './accounts.mjs';
import { ROLLOUT_RE, findRollouts, homeOf, movedHome, orphansRoot } from './homes.mjs';
import { seatHome, seatOf, seatOrphans, seatServer } from '../member/seats.mjs';
import { purgeInBox } from '../member/purge.mjs';
import { isPathInside } from '@bridge/core/runtime/http-file.mjs';
import { hostOf, busy } from './hosts.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { HUB_ID, HUB_PROVIDER, hubHome, hubSeat } from '../hub/provider.mjs';
import { rewriteProvider, providerOfHome, purgeThreadRows } from './rollout-rewrite.mjs';

const locks = new Map();   // threadId -> 迁完（不管成没成）才落定的 Promise
export const migrating = (threadId) => locks.has(threadId);
/** 这个会话正在迁移就等它迁完；没在迁立即返回。开跑、再迁之前都要等：迁到一半的会话，记录在两头各有一份。 */
export async function migrationSettled(threadId) { while (locks.has(threadId)) await locks.get(threadId); }
const err = (status, message, code) => Object.assign(new Error(message), { status, code });
export { findRollouts };

/** 整行删掉推理项（加密推理按账号签发，换号后带过去可能被拒）。 */
export function stripReasoningLines(text) {
  return String(text).split('\n').filter((line) => {
    if (!line.includes('"reasoning"')) return true;
    try {
      const o = JSON.parse(line);
      return !(o?.type === 'response_item' && o?.payload?.type === 'reasoning');
    } catch { return true; }
  }).join('\n');
}

// rollout 落盘比 turn/completed 晚一点：刚跑完就迁会漏掉最后几行。等文件大小连续两次不变（最多 3 秒）
async function settled(file, { stepMs = 150, maxMs = 3000 } = {}) {
  let last = -1, same = 0;
  for (let waited = 0; waited < maxMs; waited += stepMs) {
    let size = -1;
    try { size = statSync(file).size; } catch { return; }
    same = size === last ? same + 1 : 0;
    if (same >= 2) return;
    last = size;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

function looksResumable(file, threadId) {
  try {
    const first = readFileSync(file, 'utf8').split('\n', 1)[0];
    const o = JSON.parse(first);
    return o?.type === 'session_meta' && (o.payload?.id === threadId || o.payload?.session_id === threadId);
  } catch { return false; }
}

/**
 * 迁移的一端：号池里的号或模型中心。{ id, hub, home, server, provider } / null（号不存在）。
 * server 只取已有的进程对象、不新建：模型中心的进程由 hubServer() 按当前配置起，下一轮发消息时自然起来。
 * 进沙箱的成员另带 member：他的座位，或者号已经没了、只剩记录可搬的那一头（server 为 null）。
 */
export function endpoint(id, ctx = null) {
  const member = ctx ? boxed(ctx) : '';
  if (member && id === HUB_ID) {
    const seat = hubSeat(ctx);
    return { id, hub: true, member, seat, home: seat.home, server: listAppServers().find((s) => s.id === seat.key) || null, provider: HUB_PROVIDER };
  }
  if (member) {
    const seat = seatOf(ctx, id);
    return { id, hub: false, member, seat, home: seatHome(member, id), server: seat && seatServer(seat), provider: 'openai' };
  }
  if (id === HUB_ID) {
    return { id, hub: true, home: hubHome(), server: listAppServers().find((s) => s.id === HUB_ID) || null, provider: HUB_PROVIDER };
  }
  const a = getAccount(id);
  if (!a) return null;
  const home = homeOf(a);
  return { id, hub: false, home, server: hostOf(id), provider: providerOfHome(home) };
}

// 源 home 里的记录挪进 orphans/<号>/sessions/<原日期目录>/（找源时也看那里）；已经在 orphans 里的不动
function stashSource(from, file, m) {
  try {
    const home = from?.home;
    if (!home || !isPathInside(file, home)) return;
    const dir = path.join(from.member ? seatOrphans(from.member, from.id) : path.join(orphansRoot(), from.id), 'sessions', m[1], m[2], m[3]);
    mkdirSync(dir, { recursive: true });
    renameSync(file, path.join(dir, path.basename(file)));
  } catch {}
}

const MEMBER_MAX = 256 << 20;
function readRollout(file, max = 0) {
  if (max && statSync(file).size > max) throw err(413, '会话记录过大，无法切换账号');
  const buf = readFileSync(file);
  return file.endsWith('.zst') ? zstdDecompressSync(buf, max ? { maxOutputLength: max } : {}).toString('utf8') : buf.toString('utf8');
}

// 进沙箱的成员的记录可能在哪：他在这个号上的目录、迁走时留的底、从别的服务器迁来时放的地方，
// 以及没进沙箱那会儿留在服主那边这个号的目录里（线程是不是他的，调用方已按台账核过）
function memberRoots(member, id) {
  const homes = [seatHome(member, id), seatOrphans(member, id)];
  if (id === 'moved-' + member) homes.push(movedHome(member));
  const a = getAccount(id);
  if (a) homes.push(homeOf(a), path.join(orphansRoot(), id));
  if (id === HUB_ID) homes.push(hubHome());
  return homes.filter(Boolean).flatMap((h) => [path.join(h, 'sessions'), path.join(h, 'archived_sessions')]);
}

async function sourceFile({ threadId, fromId, from }) {
  const server = from?.member ? null : from?.server || null;
  if (server?.ready) {
    try {
      const r = await server.request('thread/read', { threadId, includeTurns: false }, 15_000);
      const p = r?.thread?.path;
      if (p && existsSync(p)) return p;
    } catch {}
  }
  const roots = from?.member ? memberRoots(from.member, fromId) : [];
  if (!from?.member) {
    if (from?.home) { roots.push(path.join(from.home, 'sessions'), path.join(from.home, 'archived_sessions')); }
    roots.push(path.join(orphansRoot(), fromId, 'sessions'));
  }
  for (const root of roots) {
    const hits = findRollouts(root, threadId);
    // 同时有 .jsonl 和 .zst 时以未压缩的为准（.zst 是旧的压缩副本）
    const hit = hits.find((p) => p.endsWith('.jsonl')) || hits[0];
    if (hit) return hit;
  }
  return null;
}

/**
 * 把线程从 fromId 迁到 toId。调用前这个线程不能在跑（在跑的轮先 interrupt）。
 * 迁完目标进程的 loadedThreads 里没有它：下一轮 runTurn 会照常 thread/resume（带上工具与指令参数）。
 * onCopied({ to, path })：目标写好、核过之后、动源之前调（改所属号用）。
 * fromId / toId 可以是 HUB_ID（模型中心）：记录里的提供方改成目标那边的，去模型中心时去掉 creator_*。
 * ctx：进沙箱的成员必须给（按他的座位搬）。seed：号没变，只是他的目录里还没有这份记录（刚开沙箱时在服主那边），搬过来；哪都没有回 null。
 * @returns {Promise<{ ok:true, from:string, to:string, path:string, strippedReasoning:boolean, provider:string, purged:object }>}
 */
export async function migrateThread({ threadId, fromId, toId, stripReasoning = true, onCopied = null, ctx = null, seed = false }) {
  if (!threadId) throw err(400, '缺少会话 id');
  if (!toId || (fromId === toId && !seed)) throw err(400, '目标账号和当前账号相同');
  const to = endpoint(toId, ctx), max = to?.member ? MEMBER_MAX : 0;
  if (!to || (to.member && !to.seat)) throw err(404, '目标账号不存在');
  if (locks.has(threadId)) throw err(409, '这个会话正在迁移');
  let settle;
  locks.set(threadId, new Promise((resolve) => { settle = resolve; }));
  try {
    const from = endpoint(fromId, ctx);
    const src = from?.server || null;
    if (src?.turns.has(threadId) || src?.holds?.has(threadId)) throw err(409, '这个会话还在跑，先停下再换号');
    const file = await sourceFile({ threadId, fromId, from });
    if (!file && seed) return null;
    if (!file) throw err(404, '找不到这个会话的记录（原账号的 home 与 orphans 里都没有）');
    const m = ROLLOUT_RE.exec(path.basename(file));
    if (!m) throw err(500, '会话记录的文件名不规范：' + path.basename(file));
    await settled(file);
    let text = readRollout(file, max);
    const strip = stripReasoning && fromId !== toId;
    if (strip) text = stripReasoningLines(text);
    text = rewriteProvider(text, { provider: to.provider, dropCreator: to.hub }).text;

    // 目标进程此刻若加载着同一线程（刚从那边迁走、60 秒内还没卸载）：空闲就重启它，否则放弃
    const dst = to.server;
    if (dst?.ready) {
      let loaded = [];
      try { loaded = (await dst.request('thread/loaded/list', {}, 10_000))?.data || []; } catch {}
      if (loaded.includes(threadId)) {
        if (busy(dst)) throw err(409, '目标账号的进程正在忙，稍后再换号');
        await dst.stop({ graceful: true });
      }
    }

    const toHome = to.home;
    // 目标库里这个线程的旧行（以前在这边待过）指着旧文件、旧偏移：删掉。库被进程占着时进程空闲就停下再删一次，
    // 还删不掉就照迁（Codex 载线程时多半会按新记录对上，留一句日志）
    const purge = to.seat ? () => purgeInBox(to.seat, threadId) : async () => purgeThreadRows(toHome, threadId);
    let purged = await purge();
    if (purged.locked.length && dst?.ready && !busy(dst)) {
      await dst.stop({ graceful: true });
      const again = await purge();
      purged = { ...again, removed: purged.removed + again.removed };
    }
    if (purged.locked.length || purged.failed.length) console.warn(`[codex] 迁移 ${threadId}：目标库里的旧行没清掉（${[...purged.locked, ...purged.failed].join('、')}）`);
    for (const old of findRollouts(path.join(toHome, 'sessions'), threadId)) rmSync(old, { force: true });
    const destDir = path.join(toHome, 'sessions', m[1], m[2], m[3]);
    mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, path.basename(file).replace(/\.zst$/i, ''));
    const tmp = dest + '.tmp-' + process.pid;
    writeFileSync(tmp, text.endsWith('\n') ? text : text + '\n');
    renameSync(tmp, dest);
    // 目标认不认得出这个线程：resume 只看规范文件名与首行的 session_meta（id 对得上）。对不上就撤掉，源一点没动
    if (!looksResumable(dest, threadId)) {
      rmSync(dest, { force: true });
      throw err(500, '迁过去的会话记录读不出来（首行不是这个会话的 session_meta），没有换号');
    }
    dst?.loadedThreads?.delete(threadId);
    // 调用方先把所属号改过去（台账与 sidecar），再动源：这中间崩了，所属号也指着有记录的那一边
    if (typeof onCopied === 'function') { try { await onCopied({ to: toId, path: dest }); } catch {} }

    // 源进程卸下这个线程（单写者）。本机账号保留文件（桌面版还看得到）；号池里的号把记录挪进 orphans/<号>/ 留底，
    // 不直接删——目标万一续不上，还能从那里再迁一次。60 秒内回迁时源进程可能还载着旧内存：上面「目标已加载」那一步会重启它
    if (src && fromId !== toId) {
      if (src.ready) { try { await src.request('thread/unsubscribe', { threadId }, 10_000); } catch {} }
      src.loadedThreads?.delete(threadId);
      src._runThreadCleanups?.(threadId);
    }
    if (fromId !== toId && (fromId !== LOCAL_ID || from?.member) && from) stashSource(from, file, m);
    return { ok: true, from: fromId, to: toId, path: dest, strippedReasoning: strip, provider: to.provider, purged: { removed: purged.removed, locked: purged.locked, failed: purged.failed } };
  } finally {
    locks.delete(threadId);
    settle();
  }
}
