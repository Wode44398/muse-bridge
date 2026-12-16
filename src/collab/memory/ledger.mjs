// 共用记忆的台账（协作第 5 期 M0，设计 4.4）：每个记忆目录（按账号）一份，不放进记忆目录本身。
//
// 文件：<ctx.dataDir>/collab-memory/<dirKey>.json
//   { v: 1, dir, seq, files: { [rel]: FileMeta }, log: [Entry] }      log 新的在后
//   FileMeta = { hash, size, mtime, by, at, session, sure, claimed }    清单：上次定下来的样子 + 最后一次归属（启动时对账用）
//   Entry    = { seq, at, file, op, from?, by, session?, sub?, via, sure, origin?, candidates?, contested?, claimed?,
//                stamped?, stampError?, hash, size }
// 上界：每个目录最多 MAX_LOG 条或 KEEP_MS（90 天），先到先删。写盘 1 秒去抖，tmp + rename（jsonfile.writeJson）。
// 内存里按文件缓存；同一个账号同一个目录只有一份。
import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { readJson, writeJson } from '../../jsonfile.mjs';
import { pathKey } from '../paths.mjs';

export const LEDGER_DIR = 'collab-memory';
const MAX_LOG = 2000;
const KEEP_MS = 90 * 24 * 60 * 60_000;
export const SEQ_JUMP = 1000;   // 重启后序号往前跳这么多（见 ledgerOf）
const FLUSH_MS = 5000;   // 去抖：活跃时最多 5 秒写一次整份；进程退出时另有一次同步落盘，不会丢

const stores = new Map();   // file → store
const dirty = new Set();
let flushTimer = null;

/** 记忆目录 → 台账文件名用的键（路径键的 sha1 前 16 位）。 */
export const dirKey = (dir) => createHash('sha1').update(pathKey(dir) || String(dir || '')).digest('hex').slice(0, 16);

export function ledgerFile(ctx, dir) {
  return ctx && ctx.dataDir && dir ? path.join(ctx.dataDir, LEDGER_DIR, dirKey(dir) + '.json') : '';
}

// fixes：这一条修正的是哪一条（迟到的回执补判）；mtime：文件自己的修改时刻（停机对账时 at 用发现的时刻）；note：没读 / 没盖章的说明
const ENTRY_KEYS = ['seq', 'at', 'file', 'op', 'from', 'by', 'session', 'sub', 'via', 'sure', 'origin', 'candidates', 'contested', 'claimed', 'stamped', 'stampError', 'hash', 'size', 'fixes', 'mtime', 'note'];
const OPS = new Set(['create', 'modify', 'delete', 'rename']);

function cleanEntry(e) {
  if (!e || typeof e !== 'object' || typeof e.file !== 'string' || !OPS.has(e.op) || !Number.isFinite(e.seq)) return null;
  const out = {};
  for (const k of ENTRY_KEYS) if (e[k] !== undefined) out[k] = e[k];
  return out;
}

function prune(st, now = Date.now()) {
  if (st.log.some((e) => now - (Number(e.at) || 0) > KEEP_MS)) {
    const keep = st.log.filter((e) => now - (Number(e.at) || 0) <= KEEP_MS);
    st.log.splice(0, st.log.length, ...keep);
  }
  if (st.log.length > MAX_LOG) st.log.splice(0, st.log.length - MAX_LOG);
}

/**
 * 这个账号这个目录的台账（第一次碰到时读盘）。没有数据目录 → null。
 * 返回的对象是缓存本身：{ file, dir, seq, files, log, persisted }（persisted = 盘上本来就有这份，启动对账据此判「停机期间的变化」）。
 */
export function ledgerOf(ctx, dir) {
  const file = ledgerFile(ctx, dir);
  if (!file) return null;
  let st = stores.get(file);
  if (st) return st;
  const raw = readJson(file, null);
  const persisted = !!raw && raw.v === 1;
  const files = {};
  if (persisted && raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    for (const [rel, m] of Object.entries(raw.files)) if (m && typeof m === 'object' && typeof m.hash === 'string') files[rel] = { ...m };
  }
  const log = persisted && Array.isArray(raw.log) ? raw.log.map(cleanEntry).filter(Boolean) : [];
  // 序号跳一段（SEQ_JUMP）：落盘是 5 秒去抖的，上个进程最后几秒记下、已经发出去（事件 rev、Codex 每轮那句的游标）却没来得及落盘的条目
  // 用过的序号，重启后不能再发给别的条目——否则拿着旧游标的读者会把新条目当成看过的。跳过的序号不对应任何条目。
  // 盘上本来没有这份（persisted 为假）就从 0 起；读的一侧另有兜底：游标比现在的序号还大，当作台账重来过（见 journal.changesAfter）。
  const seq = Math.max(Number(raw?.seq) || 0, log.length ? log[log.length - 1].seq : 0) + (persisted ? SEQ_JUMP : 0);
  // pending：带回执、还没定下的变化（journal 存进来，重启后还原；形状由 journal 定，这里原样存取）
  const pending = persisted && raw.pending && typeof raw.pending === 'object' && !Array.isArray(raw.pending) ? raw.pending : {};
  st = { file, dir: path.resolve(dir), seq, files, log, persisted, pending };
  prune(st);
  stores.set(file, st);
  return st;
}

function persistSoon(st) {
  dirty.add(st.file);
  if (flushTimer) return;
  flushTimer = setTimeout(flushLedgersNow, FLUSH_MS);
  flushTimer.unref?.();
}

/** 待写的落盘（正常由去抖触发；测试 / 退出前可直接调）。 */
export function flushLedgersNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  const files = [...dirty];
  dirty.clear();
  for (const file of files) {
    const st = stores.get(file);
    if (!st) continue;
    if (typeof st.pendingFn === 'function') { try { st.pending = st.pendingFn() || {}; } catch {} }
    if (!st.log.length && !Object.keys(st.files).length && !Object.keys(st.pending || {}).length && !existsSync(file)) continue;
    // 数据目录已经没了（测试拆了临时目录、账号删了）：不替它重建
    if (onExit && !existsSync(path.dirname(path.dirname(file)))) continue;
    writeJson(file, { v: 1, dir: st.dir, seq: st.seq, files: st.files, log: st.log, ...(st.pending && Object.keys(st.pending).length ? { pending: st.pending } : {}) });
    st.persisted = true;
  }
}

// 进程退出时同步落一次盘（去抖里还没写的别丢）。'exit' 里只能做同步的事：writeJson 本来就是同步的。
let onExit = false;
process.on('exit', () => { onExit = true; try { flushLedgersNow(); } catch {} });

/** 有别的东西变了（journal 改了 pending）：排一次落盘。 */
export function touchLedger(st) { if (st) persistSoon(st); }

/** 记一条变化：补 seq / at，返回记下的那条（同一个对象，之后可以 patchEntry）。 */
export function appendEntry(st, entry) {
  const e = cleanEntry({ ...entry, seq: st.seq + 1, at: Number(entry.at) || Date.now() });
  if (!e) return null;
  st.seq = e.seq;
  st.log.push(e);
  prune(st);
  persistSoon(st);
  return e;
}

/** 改一条已记下的（盖章结果回来时用）。 */
export function patchEntry(st, seq, patch) {
  const e = st.log.find((x) => x.seq === seq);
  if (!e) return null;
  Object.assign(e, patch);
  persistSoon(st);
  return e;
}

/** 清单：设 / 删一篇。meta = null 表示删掉。 */
export function setFileMeta(st, rel, meta) {
  if (meta) st.files[rel] = { ...meta };
  else delete st.files[rel];
  persistSoon(st);
}

/** 查日志：新的在前。file 给了只看这一篇；before = 只看 seq 小于它的。→ { entries, more } */
export function queryLog(st, { file = '', limit = 50, before = 0 } = {}) {
  const n = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
  const out = [];
  let more = false;
  for (let i = st.log.length - 1; i >= 0; i--) {
    const e = st.log[i];
    if (before && e.seq >= before) continue;
    if (file && e.file !== file && e.from !== file) continue;
    if (out.length >= n) { more = true; break; }
    out.push({ ...e });
  }
  return { entries: out, more };
}

/** seq 之后的条目（旧的在前）。 */
export function entriesAfter(st, seq = 0) {
  const out = [];
  for (let i = st.log.length - 1; i >= 0 && st.log[i].seq > seq; i--) out.unshift(st.log[i]);
  return out;
}

/**
 * 记忆目录整体挪了（collab/move.mjs）：台账跟过去——<dirKey(from)>.json 改成 <dirKey(to)>.json、里面的 dir 改成新目录，
 * 历史、清单、序号原样。新目录已经有台账（盘上或内存里）就不动它、旧的也留着。调用方先停掉旧目录的监听状态（journal.forgetDir），
 * 否则它手里的旧台账对象之后还会落回旧文件。返回挪了没有。
 */
export function moveLedger(ctx, fromDir, toDir) {
  const a = ledgerFile(ctx, fromDir), b = ledgerFile(ctx, toDir);
  if (!a || !b || a === b) return false;
  try {
    if (dirty.has(a)) flushLedgersNow();
    stores.delete(a);
    dirty.delete(a);
    if (stores.has(b) || existsSync(b) || !existsSync(a)) return false;
    const raw = readJson(a, null);
    if (!raw || raw.v !== 1) return false;
    writeJson(b, { ...raw, dir: path.resolve(toDir) });
    if (!existsSync(b)) return false;
    rmSync(a, { force: true });
    return true;
  } catch (e) {
    console.warn('[collab] 挪记忆台账出错：', e?.message || e);
    return false;
  }
}

export function _resetLedgers() { stores.clear(); dirty.clear(); if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } }
/** 测试用：模拟重启——先落盘再清内存。 */
export function _reloadLedgers() { flushLedgersNow(); stores.clear(); }
export const _ledgerLimits = { MAX_LOG, KEEP_MS, SEQ_JUMP };
