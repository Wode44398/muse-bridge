// 「看过」的记录（协作第 3 期 S6；总方案 4.9 已知缺口第一条）：人 × 会话看到了哪一轮。
//
// 「人」= 身份（ctx.key / ctx.dataDir：按账号落盘，同一个人的几台设备共用一份）；「哪一轮」按时刻记——
// 看过时刻 = 这个人最后看到的那一轮结局的时刻。在跑表的「最近结局」（presence.mjs collectRecent）里，
// 结局时刻 at ≤ 看过时刻的标 unread:false；之后又出了新结局（at 更大）就自然重新是未读。
//
// 文件：<ctx.dataDir>/collab-seen.json  { v: 1, seen: { '<agent>:<会话 id>': at } }
//   · 上界：最多 MAX_REFS 条（超了丢最老的）；7 天没更新的读入 / 写入时丢（最近结局只看 30 分钟内的通知，留 7 天足够）。
//   · 写盘合并：同一个 tick 加 400ms 去抖，一次写一个文件。内存里按文件缓存，热路径（每次汇总）只查一次 Map。
//
// 变化的推送不在这里：service.mjs 标完调 presence.markDirty，在跑表重推一次 collab.runs（unread 变了 → rev +1），各设备同步。

import path from 'node:path';
import { existsSync } from 'node:fs';
import { readJson, writeJson } from '../jsonfile.mjs';

export const SEEN_FILE = 'collab-seen.json';
export const REF_RE = /^[a-z][a-z0-9-]{1,15}:[A-Za-z0-9_-]{8,100}$/;
const MAX_REFS = 2000;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const MAX_BATCH = 100;
const FLUSH_MS = 400;

const stores = new Map();   // file → Map(ref → at)
const dirty = new Set();
let flushTimer = null;

const fileOf = (ctx) => (ctx && ctx.dataDir ? path.join(ctx.dataDir, SEEN_FILE) : '');

function prune(map, now = Date.now()) {
  for (const [ref, at] of map) if (now - at > KEEP_MS) map.delete(ref);
  // Map 按插入顺序：markSeen 每次删了再插，最老的在前
  while (map.size > MAX_REFS) map.delete(map.keys().next().value);
}

function storeOf(ctx) {
  const file = fileOf(ctx);
  if (!file) return null;
  let map = stores.get(file);
  if (map) return map;
  map = new Map();
  let raw = null;
  try { raw = readJson(file, null); } catch { raw = null; }
  const now = Date.now();
  const list = raw && raw.seen && typeof raw.seen === 'object' && !Array.isArray(raw.seen) ? Object.entries(raw.seen) : [];
  for (const [ref, v] of list.map(([r, a]) => [r, Number(a) || 0]).sort((a, b) => a[1] - b[1])) {
    if (REF_RE.test(ref) && v > 0 && v <= now + 60_000) map.set(ref, v);
  }
  prune(map, now);
  stores.set(file, map);
  return map;
}

function persistSoon(file) {
  dirty.add(file);
  if (flushTimer) return;
  flushTimer = setTimeout(flushSeenNow, FLUSH_MS);
  if (flushTimer.unref) flushTimer.unref();
}

/** 把待写的落盘（正常由去抖触发；测试 / 重启模拟时可直接调）。 */
export function flushSeenNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  const files = [...dirty];
  dirty.clear();
  for (const file of files) {
    const map = stores.get(file);
    if (!map) continue;
    if (!map.size && !existsSync(file)) continue;
    writeJson(file, { v: 1, seen: Object.fromEntries(map) });
  }
}

/** 这个人看到这个会话的哪一刻（没记过 0）。热路径：只查内存 Map（第一次碰这个身份时读一次盘）。 */
export function seenAt(ctx, ref) {
  try { const map = storeOf(ctx); return (map && map.get(ref)) || 0; } catch { return 0; }
}

/**
 * 记「看过了」。items = [{ ref, at? }]：at = 看到的那一轮结局的时刻（前端传最近结局里那条的 at），缺省 = 现在；
 * 比现在晚的按现在算；只往前走（比已记的早的不改）。返回 { changed, seen: { ref: 记下的时刻 } }。
 * 格式不对抛 { status: 400 }；没有数据目录抛 { status: 400 }。
 */
export function markSeen(ctx, items = []) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  const map = storeOf(ctx);
  if (!map) throw bad('这个身份没有数据目录，记不了「看过」');
  if (!Array.isArray(items) || !items.length) throw bad('要给 ref（形如 claude:<会话 id>）或 refs 数组');
  if (items.length > MAX_BATCH) throw bad(`一次最多 ${MAX_BATCH} 个`);
  const now = Date.now();
  const clean = items.map((it) => {
    const ref = String(it && it.ref || '');
    if (!REF_RE.test(ref)) throw bad(`ref 不对：「${ref.slice(0, 80)}」——形如 <agent>:<会话 id>，如 claude:<会话 id>`);
    const want = it.at === undefined || it.at === null ? now : Number(it.at);
    if (!Number.isFinite(want) || want <= 0) throw bad('at 要是毫秒时间戳');
    return { ref, at: Math.min(Math.floor(want), now) };
  });
  let changed = false;
  const out = {};
  for (const { ref, at } of clean) {
    const prev = map.get(ref) || 0;
    if (at > prev) { map.delete(ref); map.set(ref, at); changed = true; }
    out[ref] = Math.max(prev, at);
  }
  if (changed) { prune(map, now); persistSoon(fileOf(ctx)); }
  return { changed, seen: out };
}

/** 测试用：清内存（不删文件）。 */
export function _resetSeen() { stores.clear(); dirty.clear(); if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } }
/** 测试用：模拟重启——先落盘，再清内存。 */
export function _reloadSeen() { flushSeenNow(); stores.clear(); }
/** 测试用：上界。 */
export const _seenLimits = { MAX_REFS, KEEP_MS, MAX_BATCH };
