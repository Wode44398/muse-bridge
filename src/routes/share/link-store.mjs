// /s/ 单文件直链的登记簿：token -> 记录，落盘在数据根 share-links.json。
//
// 记录：{ root, rel, name, owner, size, mime, sys, createdAt, expiresAt, hits,
//         maxDownloads?, downloads?, lastCountAt?, tails?, inline?, pwSalt?, pwHash?, unlock? }
//
// 取件次数（maxDownloads）在这里原子维护：Node 单线程，判定与加一在同一个同步段里做完，并当场落盘，
// 重启后计数不丢。视频平台、下载器会把一次拉取拆成多段 Range，所以续段（Range 不从 0 起）只在 TAIL_MS 内、
// 且只对「用掉那次计次的同一个取件方」（tails：来源 IP + UA 的摘要 → 计次时刻）不再计数；别的取件方发来的
// 续段照常算一次，次数用完就 410——否则拿到 URL 的任何人在窗口里用 Range: bytes=1- 就能无限取。
// 次数用完后只剩这些取件方的续传窗口，窗口一过记录即删。

import path from 'node:path';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { ROOT } from '../../config/index.mjs';

const STORE_FILE = path.join(ROOT, 'share-links.json');
export const TAIL_MS = 30 * 60_000;

// S7 原型链防护：token 是公网可控输入，普通对象直接下标会命中 constructor/__proto__ 等原型属性。
// 函数声明（非 const 箭头）——load() 在模块顶部 `let store = load()` 处就被调用，早于本行。
function bare(o) { return Object.assign(Object.create(null), o); }
function load() {
  try { return bare(JSON.parse(readFileSync(STORE_FILE, 'utf8')) || {}); } catch { return bare({}); }
}

let store = load();
let dirty = false;   // hits 这类轻量变更攒着定期落盘，不每次都写

export function save() {
  try { const t = STORE_FILE + '.tmp'; writeFileSync(t, JSON.stringify(store)); renameSync(t, STORE_FILE); dirty = false; }
  catch { /* 分享链接是可再生的软状态，落盘失败不致命 */ }
}

const exhausted = (rec) => !!rec.maxDownloads && (rec.downloads || 0) >= rec.maxDownloads;

// 记录的状态：live / expired / exhausted（次数用完、续传窗口也过了）/ closing（次数用完、还在续传窗口里）
function stateOf(rec, now) {
  if (rec.expiresAt && now > rec.expiresAt) return 'expired';
  if (exhausted(rec)) return liveTail(rec, now) ? 'closing' : 'exhausted';
  return 'live';
}
const liveTail = (rec, now, client) => {
  const t = rec.tails || {};
  if (client != null) return Object.hasOwn(t, client) && now - t[client] < TAIL_MS;
  return Object.values(t).some((at) => now - at < TAIL_MS);
};

export function prune(now = Date.now()) {
  let changed = false;
  for (const [tok, rec] of Object.entries(store)) {
    const s = stateOf(rec, now);
    if (s === 'expired' || s === 'exhausted') { delete store[tok]; changed = true; }
  }
  if (changed) save();
}
// 每小时扫一次过期 + 落盘攒下的 hits。unref 不挡进程退出。
setInterval(() => { prune(); if (dirty) save(); }, 60 * 60 * 1000).unref?.();

export function put(token, rec) { store[token] = rec; prune(); save(); return rec; }

// 取件前查：{ rec, state }，过期 / 用尽的当场删掉。state 为 missing / expired / exhausted 时 rec 为 null。
export function lookup(token, now = Date.now()) {
  const rec = store[token];
  if (!rec) return { rec: null, state: 'missing' };
  const s = stateOf(rec, now);
  if (s === 'expired' || s === 'exhausted') { delete store[token]; save(); return { rec: null, state: s }; }
  return { rec, state: s };
}

// 放行一次取件（GET）。rangeStart = 这次请求的起始字节（不带 Range 为 0）；client = 取件方摘要。
// 返回 false = 次数已用完。
export function admit(rec, rangeStart, client = '', now = Date.now()) {
  rec.hits = (rec.hits || 0) + 1; dirty = true;
  if (!rec.maxDownloads) return true;
  if (rangeStart > 0 && liveTail(rec, now, client)) return true;
  if (exhausted(rec)) return false;
  rec.downloads = (rec.downloads || 0) + 1;
  rec.lastCountAt = now;
  const tails = Object.create(null);
  for (const [k, at] of Object.entries(rec.tails || {})) if (now - at < TAIL_MS) tails[k] = at;
  tails[client] = now;
  rec.tails = tails;
  save();
  return true;
}

// 次数用完、只剩续传窗口时，HEAD 也按已失效回
export const isClosing = (rec, now = Date.now()) => stateOf(rec, now) === 'closing';

export function remove(token) {
  if (!store[token]) return false;
  delete store[token]; save();
  return true;
}

export const get = (token) => store[token] || null;

// 列出（过期、用尽的先清掉）：[[token, rec]]，filter(rec) 为真才要
export function entries(filter = () => true) {
  prune();
  return Object.entries(store).filter(([, rec]) => filter(rec));
}

// 删号时作废这个属主铸过的全部直链，返回作废了几个
export function removeOwner(ownerKey) {
  if (!ownerKey) return 0;
  const toks = Object.entries(store).filter(([, rec]) => rec && rec.owner === ownerKey).map(([tok]) => tok);
  for (const tok of toks) delete store[tok];
  if (toks.length) save();
  return toks.length;
}
