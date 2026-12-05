// 会话跨号迁移：复制 rollout + 单写者（方案 4.6，第 0 期 probe-D 实测）。
// 约束：① 文件名必须是规范的 rollout-<ts>-<uuid>.jsonl（放在 sessions/YYYY/MM/DD 下），否则 resume 找不到；
// ② 所有 home 的 provider 名一致（基线配置都是 openai）；③ 同一线程不能同时被两个进程加载，
// thread/unsubscribe 之后约 60 秒才真卸载；④ 跨号默认整行删掉 response_item 里的 reasoning（只删字段会发出带 id 无内容的
// reasoning，可能被拒）。同一 id 的 .jsonl 与 .jsonl.zst 不能并存。目录联接共享会写乱，不用。

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import path from 'node:path';
import { LOCAL_ID, getAccount } from './accounts.mjs';
import { homeOf, orphansRoot } from './homes.mjs';
import { isPathInside } from '@bridge/core/runtime/http-file.mjs';
import { hostOf, busy } from './hosts.mjs';

const locks = new Set();
const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const ROLLOUT_RE = /^rollout-(\d{4})-(\d{2})-(\d{2})T[\d-]+-([0-9a-f-]{36})\.jsonl(\.zst)?$/i;

/** 在一棵 sessions 目录下找这个线程的 rollout（含 .zst）。 */
export function findRollouts(root, threadId) {
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && e.name.includes(threadId) && ROLLOUT_RE.test(e.name)) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}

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

// 源号 home 里的记录挪进 orphans/<号>/sessions/<原日期目录>/（找源时也看那里）；已经在 orphans 里的不动
function stashSource(fromId, file, m) {
  try {
    const home = homeOf(getAccount(fromId));
    if (!home || !isPathInside(file, home)) return;
    const dir = path.join(orphansRoot(), fromId, 'sessions', m[1], m[2], m[3]);
    mkdirSync(dir, { recursive: true });
    renameSync(file, path.join(dir, path.basename(file)));
  } catch {}
}

function readRollout(file) {
  const buf = readFileSync(file);
  return file.endsWith('.zst') ? zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8');
}

async function sourceFile({ threadId, fromId }) {
  const from = getAccount(fromId);
  const server = from ? hostOf(fromId) : null;
  if (server?.ready) {
    try {
      const r = await server.request('thread/read', { threadId, includeTurns: false }, 15_000);
      const p = r?.thread?.path;
      if (p && existsSync(p)) return p;
    } catch {}
  }
  const roots = [];
  if (from) { roots.push(path.join(homeOf(from), 'sessions'), path.join(homeOf(from), 'archived_sessions')); }
  roots.push(path.join(orphansRoot(), fromId, 'sessions'));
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
 * @returns {Promise<{ ok:true, from:string, to:string, path:string, strippedReasoning:boolean }>}
 */
export async function migrateThread({ threadId, fromId, toId, stripReasoning = true, onCopied = null }) {
  if (!threadId) throw err(400, '缺少会话 id');
  if (!toId || fromId === toId) throw err(400, '目标账号和当前账号相同');
  const to = getAccount(toId);
  if (!to) throw err(404, '目标账号不存在');
  if (locks.has(threadId)) throw err(409, '这个会话正在迁移');
  locks.add(threadId);
  try {
    const src = getAccount(fromId) ? hostOf(fromId) : null;
    if (src?.turns.has(threadId)) throw err(409, '这个会话还在跑，先停下再换号');
    const file = await sourceFile({ threadId, fromId });
    if (!file) throw err(404, '找不到这个会话的记录（原账号的 home 与 orphans 里都没有）');
    const m = ROLLOUT_RE.exec(path.basename(file));
    if (!m) throw err(500, '会话记录的文件名不规范：' + path.basename(file));
    await settled(file);
    let text = readRollout(file);
    const strip = stripReasoning && fromId !== toId;
    if (strip) text = stripReasoningLines(text);

    // 目标进程此刻若加载着同一线程（刚从那边迁走、60 秒内还没卸载）：空闲就重启它，否则放弃
    const dst = hostOf(toId);
    if (dst?.ready) {
      let loaded = [];
      try { loaded = (await dst.request('thread/loaded/list', {}, 10_000))?.data || []; } catch {}
      if (loaded.includes(threadId)) {
        if (busy(dst)) throw err(409, '目标账号的进程正在忙，稍后再换号');
        await dst.stop({ graceful: true });
      }
    }

    const toHome = homeOf(to);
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
    if (src) {
      if (src.ready) { try { await src.request('thread/unsubscribe', { threadId }, 10_000); } catch {} }
      src.loadedThreads?.delete(threadId);
      src._runThreadCleanups?.(threadId);
    }
    if (fromId !== LOCAL_ID && getAccount(fromId)) stashSource(fromId, file, m);
    return { ok: true, from: fromId, to: toId, path: dest, strippedReasoning: strip };
  } finally {
    locks.delete(threadId);
  }
}
