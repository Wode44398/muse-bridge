// 预建新会话：用户在新建页开始打字时，按他眼下选的目标（项目 / 文件夹 / 「新建对话」）先在后台 session/new 一个会话备着，
// 发出第一句时 createSession 按挂载指纹直接拿走（acp/client.mjs），省掉起 worker、问控制面、预热 MCP、建会话记录那几秒。
//
// 每个身份最多备一个。用不上的（换了目标、15 分钟没发、进程换过）收尸：关挂载、删 agy 那边的文件、立墓碑、删预先铸的对话目录。
// 备着的会话不进会话列表（spare-ids.mjs）；bridge 意外退出留下的记在 <agyDir>/agy-spares.json，下次列会话时认出来、清掉——
// 只清确实没用过的（侧车表里没有它、磁盘上也没有对话），绝不误删真会话。

import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { acpFor, agyDataDirsOf } from './acp/index.mjs';
import { mountSigOf } from './acp/client.mjs';
import { loadAgySettings } from './settings.mjs';
import { buildAgySessionTooling } from './mcp/config.mjs';
import { presetEligible, resolveAgyPrompt } from './prompt/turn.mjs';
import { getSessionMeta, markSessionDeleted } from './sessions.mjs';
import { purgeSessionFiles } from './purge-files.mjs';
import { mintStandaloneDir, isStandaloneCwd } from './standalone.mjs';
import { hasOversizedTranscript, readDiskSessionHistory } from './disk-history.mjs';
import { resolveNewTarget, collectExtraDirs, wantsStandalone, turnWorkDir } from './agents/agy/work-dir.mjs';
import {
  registerSpareId, unregisterSpareId, noteLeftoverSpare, setSpareSweeper,
} from './spare-ids.mjs';

const IDLE_TTL_MS = 15 * 60_000;
const PENDING_WAIT_MS = 8_000;

const spares = new Map();    // ctx.key → entry { key, ctx, client, sid, sig, standaloneDir, dirTaken, done, timer }
const pending = new Map();   // ctx.key → { sig, promise }
const latest = new Map();    // ctx.key → { want, promise }：最近一次预建，从取提示词起算，比 pending 早
const swept = new Set();     // 已收拾过上次遗留的 agyDir

// 请求体指向哪里（不展开成目录）：发第一句时只在指向同一处时才等正在预建的那个
const wantOf = (parsed = {}) => JSON.stringify([
  wantsStandalone(parsed), String(parsed.agyProjectId || ''), String(parsed.cwd || ''),
  Array.isArray(parsed.additionalDirectories) ? parsed.additionalDirectories.map(String) : [],
  String(parsed.promptPreset || ''),
]);

export function spareEnabled() {
  return process.env.AGY_SPARE_SESSION !== '0';
}

// ── 遗留台账：bridge 意外退出时还备着的会话，下次起来按它收尸 ─────────────────────
const ledgerFile = (ctx) => (ctx?.agyDir ? path.join(ctx.agyDir, 'agy-spares.json') : '');

function ledgerRead(ctx) {
  const f = ledgerFile(ctx);
  if (!f || !existsSync(f)) return [];
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'));
    return Array.isArray(j?.spares) ? j.spares.filter((x) => x && typeof x.sid === 'string') : [];
  } catch { return []; }
}

function ledgerWrite(ctx, list) {
  const f = ledgerFile(ctx);
  if (!f) return;
  try {
    if (!list.length) { rmSync(f, { force: true }); return; }
    writeFileSync(f, JSON.stringify({ spares: list }, null, 2));
  } catch {}
}

const ledgerAdd = (ctx, item) => ledgerWrite(ctx, [...ledgerRead(ctx).filter((x) => x.sid !== item.sid), item]);
const ledgerRemove = (ctx, sid) => {
  const list = ledgerRead(ctx);
  if (list.some((x) => x.sid === sid)) ledgerWrite(ctx, list.filter((x) => x.sid !== sid));
};

function purgeSpare(ctx, sid, dir) {
  try { markSessionDeleted(ctx.agyDir, sid); } catch {}
  try { purgeSessionFiles(sid, agyDataDirsOf(ctx)); } catch {}
  if (dir && isStandaloneCwd(ctx, dir)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// 没用过的才算遗留：第一轮一开跑就会往侧车表记模型配置，磁盘上也会有对话
function neverUsed(ctx, sid) {
  const meta = getSessionMeta(ctx.agyDir, sid);
  if (meta && !meta.deleted) return false;
  for (const dir of agyDataDirsOf(ctx)) {
    // 记录太大读不出来，恰好说明用过：当成空会话删掉就是删真对话
    if (hasOversizedTranscript(dir, sid)) return false;
    const disk = readDiskSessionHistory(dir, sid);
    if (disk.ok && disk.updates.length > 0) return false;
  }
  return true;
}

function sweepLeftovers(ctx) {
  const dir = ctx?.agyDir;
  if (!dir || swept.has(dir)) return;
  swept.add(dir);
  const live = new Set([...spares.values()].map((e) => e.sid));
  const stale = ledgerRead(ctx).filter((x) => !live.has(x.sid));
  if (!stale.length) return;
  for (const it of stale) noteLeftoverSpare(ctx, it.sid);
  // 真删放到后台：列会话这一下不等它
  setTimeout(() => {
    for (const it of stale) {
      if (neverUsed(ctx, it.sid)) purgeSpare(ctx, it.sid, it.dir || '');
      ledgerRemove(ctx, it.sid);
      noteLeftoverSpare(ctx, it.sid, false);
    }
  }, 0).unref?.();
}
setSpareSweeper(sweepLeftovers);

// ── 备用会话的生命周期 ────────────────────────────────────────────────────────
function touch(entry) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => { discardEntry(entry).catch(() => {}); }, IDLE_TTL_MS);
  entry.timer.unref?.();
}

function onClaimed(entry) {
  if (entry.done) return;
  entry.done = true;
  clearTimeout(entry.timer);
  if (spares.get(entry.key) === entry) spares.delete(entry.key);
  unregisterSpareId(entry.ctx, entry.sid);
  ledgerRemove(entry.ctx, entry.sid);
}

async function discardEntry(entry) {
  if (entry.done) return;
  entry.done = true;
  clearTimeout(entry.timer);
  if (spares.get(entry.key) === entry) spares.delete(entry.key);
  // discardSpare 回 false = 它已经被一轮拿去用了：那是真会话，不收尸
  const wasSpare = await entry.client.discardSpare(entry.sid).catch(() => false);
  unregisterSpareId(entry.ctx, entry.sid);
  if (wasSpare) purgeSpare(entry.ctx, entry.sid, entry.dirTaken ? '' : entry.standaloneDir);
  ledgerRemove(entry.ctx, entry.sid);
}

/**
 * 新建页打字时调（POST /api/agy/prewarm）。parsed 与发消息的请求体同口径：agyStandalone / agyProjectId / cwd / additionalDirectories。
 * → { ok, sessionId?, reused?, reason? }
 */
export async function prewarmAgyNewChat(ctx, parsed = {}) {
  if (!spareEnabled() || !ctx) return { ok: false, reason: 'off' };
  const key = ctx.key || 'admin';
  const run = { want: wantOf(parsed), promise: null };
  latest.set(key, run);
  run.promise = prepare(ctx, parsed, key, () => latest.get(key) === run)
    .finally(() => { if (latest.get(key) === run) latest.delete(key); });
  return run.promise;
}

async function prepare(ctx, parsed, key, isLatest) {
  sweepLeftovers(ctx);

  let client;
  try { client = acpFor(ctx); } catch (err) { return { ok: false, reason: err?.message || 'unavailable' }; }
  const settings = loadAgySettings(ctx.agyDir);
  let cur = spares.get(key);

  // 「新建对话」每条一只独立目录。现有的备用也是对话、目录还没交出去，就沿用它的目录——否则指纹永远对不上
  const standalone = wantsStandalone(parsed);
  let standaloneDir = '';
  let minted = false;
  if (standalone) {
    if (cur && !cur.done && cur.client === client && cur.standaloneDir && !cur.dirTaken) {
      standaloneDir = cur.standaloneDir;
    } else {
      try { standaloneDir = mintStandaloneDir(ctx); minted = true; }
      catch (err) { return { ok: false, reason: err?.message || 'mkdir' }; }
    }
  }
  const dropMinted = () => { if (minted) try { rmSync(standaloneDir, { recursive: true, force: true }); } catch {} };

  const target = resolveNewTarget(ctx, { parsed, settings, standaloneDir });
  if (target.error) { dropMinted(); return { ok: false, reason: target.error }; }
  const extra = collectExtraDirs(ctx, { parsed, settings, isNew: true });
  if (extra.error) { dropMinted(); return { ok: false, reason: extra.error }; }
  const workDir = turnWorkDir(ctx, { cwd: target.workDir, settings });
  const prompt = presetEligible(ctx)
    ? await resolveAgyPrompt(ctx, { isNew: true, requested: parsed.promptPreset, cwd: workDir, additionalDirectories: extra.dirs })
    : null;
  // 取提示词可能要等：这期间又换了目标、预设改了，或者第一句已经发出、把要沿用的目录领走了，都不再往下建。
  // 领走的目录归那条真对话，拿它建备用，收尸时会连对话里的文件一起删
  const kept = standaloneDir && !minted;
  if (!isLatest() || (kept && (spares.get(key) !== cur || cur.done || cur.dirTaken))) { dropMinted(); return { ok: false, reason: 'superseded' }; }
  cur = spares.get(key);
  const tooling = buildAgySessionTooling({ ctx, settings, cwd: workDir, additionalDirectories: extra.dirs, prompt });
  const mountOpts = {
    cwd: workDir,
    mcpServers: tooling.mcpServers,
    systemPromptAppend: tooling.systemPromptAppend,
    additionalDirectories: tooling.additionalDirectories || extra.dirs,
    promptBody: tooling.promptBody,
  };
  const sig = mountSigOf(mountOpts);

  if (cur && !cur.done && cur.client === client && cur.sig === sig && client.spareAlive(cur.sid)) {
    touch(cur);
    return { ok: true, sessionId: cur.sid, reused: true };
  }
  const inflight = pending.get(key);
  if (inflight && inflight.sig === sig) { dropMinted(); return inflight.promise; }
  if (cur) {
    // 目录被新的备用接着用，旧的收尸时别删它
    if (standaloneDir && cur.standaloneDir === standaloneDir) cur.dirTaken = true;
    discardEntry(cur).catch(() => {});
  }

  // 工具清单变了就趁现在换进程（不然备好的会话会被真发消息时那次换进程连带收掉）
  client.noteTooling(tooling.toolingSig);
  const promise = (async () => {
    const entry = { key, ctx, client, sid: '', sig, standaloneDir, dirTaken: false, done: false, timer: null };
    try {
      entry.sid = await client.prepareSpareSession({ ...mountOpts, onClaim: () => onClaimed(entry) });
    } catch (err) {
      dropMinted();
      return { ok: false, reason: err?.message || String(err) };
    }
    // 建好的那一刻就已经被拿走了（第一句恰好在这时发出）：那是真会话，不登记
    if (entry.done || !client.isSpareSession(entry.sid)) return { ok: true, sessionId: entry.sid, claimed: true };
    registerSpareId(ctx, entry.sid, () => !entry.done && client.isSpareSession(entry.sid));
    ledgerAdd(ctx, { sid: entry.sid, dir: standaloneDir || '' });
    // 建的途中目标又换了：这个不留
    if (pending.get(key)?.promise !== promise) {
      await discardEntry(entry);
      return { ok: false, reason: 'superseded' };
    }
    spares.set(key, entry);
    touch(entry);
    return { ok: true, sessionId: entry.sid };
  })().finally(() => {
    if (pending.get(key)?.promise === promise) pending.delete(key);
  });
  pending.set(key, { sig, promise });
  return promise;
}

/** 提示词预设改了：备着的、正在建的都是按旧内容建的，不要了（下一次打字或发消息按新的建） */
export function discardSpares(ctx) {
  const key = ctx?.key || 'admin';
  pending.delete(key);
  latest.delete(key);
  const cur = spares.get(key);
  if (cur) discardEntry(cur).catch(() => {});
}

/**
 * 发新会话的第一句之前调：正在预建的那个还没建好就等它（最多几秒）——它做的正是这一句要做的事，
 * 不等的话会另起一个会话、预建的那个白建。
 */
export async function awaitPendingSpare(ctx, parsed = {}, maxMs = PENDING_WAIT_MS) {
  const p = latest.get(ctx?.key || 'admin');
  if (!p || p.want !== wantOf(parsed)) return;
  let timer;
  await Promise.race([
    p.promise.catch(() => {}),
    new Promise((r) => { timer = setTimeout(r, maxMs); timer.unref?.(); }),
  ]);
  clearTimeout(timer);
}

/** 「新建对话」要发第一句：备着的也是对话就把它那只目录交出去（之后按指纹拿走备用会话），没有回 '' 现铸 */
export function takeSpareStandaloneDir(ctx) {
  const e = spares.get(ctx?.key || 'admin');
  if (!e || e.done || !e.standaloneDir || e.dirTaken || !e.client.spareAlive(e.sid)) return '';
  e.dirTaken = true;
  return e.standaloneDir;
}

export function spareStatus() {
  return [...spares.values()].map((e) => ({ key: e.key, sessionId: e.sid, standalone: !!e.standaloneDir }));
}

export async function _resetSpareForTest() {
  for (const e of [...spares.values()]) await discardEntry(e).catch(() => {});
  spares.clear();
  pending.clear();
  latest.clear();
  swept.clear();
}
