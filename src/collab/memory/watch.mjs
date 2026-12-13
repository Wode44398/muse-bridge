// 记忆目录的监听（协作第 5 期 M0，设计 4.6）：只告诉「哪篇变了」，不判是谁——归属在 journal.mjs。
//
//   watchDir(id, dir, onChange, onRaw?)   onChange(rel | null)：rel = 相对记忆目录的 posix 路径（只收 .md）；null = 说不清是哪篇（重扫一遍）
//                                         onRaw(rel | null)：同样的参数，但在去抖之前、收到原始事件的当场调（归属要记「变化那一刻谁在跑」）
//   unwatchDir(id) / watchedIds()
// fs.watch(recursive)（Windows、macOS 原生；Linux 要 Node ≥ 20，不支持时退到只看第一层）；persistent:false，不拖住进程退出。
// 出错 30 秒后重挂；同一篇 300ms 去抖；全进程最多 MAX_WATCHES 个，超了撤最久没动静的那个。
// Windows 的坑（12-06 实测，Node 22）：被监听的目录本身被删掉后，fs.watch 不报错，而是以「目录自己的绝对路径」
// （\\?\C:\…）当文件名无限连发 rename 事件，占满一个核，而且进程从此退不出去。所以收到绝对路径的文件名、
// 或者目录已经不在了，就当场关掉这个监听，30 秒后再看目录回来了没有（回来了就重挂并重扫一遍）。
import fs from 'node:fs';
import path from 'node:path';

export const MAX_WATCHES = 64;
let DEBOUNCE_MS = 300;
const RETRY_MS = 30_000;
const MAX_DEPTH = 3;

const watches = new Map();   // id → { dir, onChange, w, timers: Map(rel → t), last, retry }

/** 相对路径 → 要不要管：.md、不在点开头的段里、不在 node_modules 里、不超过三层。 */
export function relOk(rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.length > MAX_DEPTH) return false;
  if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return false;
  return /\.md$/i.test(parts[parts.length - 1]);
}
export const toRel = (rel) => String(rel || '').split(/[\\/]+/).filter(Boolean).join('/');

function fire(rec, rel) {
  rec.last = Date.now();
  if (rec.onRaw) { try { rec.onRaw(rel); } catch (e) { console.warn('[collab] 记忆监听回调出错：', e?.message || e); } }
  const k = rel || '\0';
  clearTimeout(rec.timers.get(k));
  const t = setTimeout(() => {
    rec.timers.delete(k);
    try { rec.onChange(rel); } catch (e) { console.warn('[collab] 记忆监听回调出错：', e?.message || e); }
  }, DEBOUNCE_MS);
  t.unref?.();
  rec.timers.set(k, t);
}

function open(id, rec) {
  const handler = (_ev, name) => {
    if (watches.get(id) !== rec) return;
    const s = name == null ? '' : String(name);
    // 目录还在不在：每个原始事件都 existsSync 太费，半秒最多核一次（绝对路径的文件名本身就说明目录没了，不用核）
    let gone = !!s && (s.startsWith('\\\\?\\') || path.isAbsolute(s));
    if (s && !gone) {
      const now = Date.now();
      if (now - (rec.existsAt || 0) > 500) { rec.existsAt = now; gone = !fs.existsSync(rec.dir); }
    }
    if (gone) {
      // 目录本身没了（见文件头）：关掉，免得空转；告诉上层重扫（会记成删除），稍后看它回来没有
      try { rec.w?.close(); } catch {}
      rec.w = null;
      fire(rec, null);
      scheduleRetry(id, rec);
      return;
    }
    if (!s) return fire(rec, null);
    const rel = toRel(s);
    if (relOk(rel)) fire(rec, rel);
  };
  let w = null;
  try { w = fs.watch(rec.dir, { recursive: true, persistent: false }, handler); }
  catch (e) {
    if (e?.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') {
      try { w = fs.watch(rec.dir, { persistent: false }, handler); } catch { w = null; }
    }
  }
  if (!w) { scheduleRetry(id, rec); return false; }
  w.on('error', () => { try { w.close(); } catch {} rec.w = null; scheduleRetry(id, rec); });
  rec.w = w;
  return true;
}

function scheduleRetry(id, rec) {
  if (rec.retry || watches.get(id) !== rec) return;
  rec.retry = setTimeout(() => {
    rec.retry = null;
    if (watches.get(id) !== rec) return;
    if (open(id, rec)) fire(rec, null);   // 断开期间可能漏了：重扫一遍
  }, RETRY_MS);
  rec.retry.unref?.();
}

/** 开始监听（同一个 id 已在监听同一目录就什么都不做）。目录不存在 → false。 */
export function watchDir(id, dir, onChange, onRaw = null) {
  const cur = watches.get(id);
  if (cur && cur.dir === dir) { cur.onChange = onChange; cur.onRaw = onRaw; return true; }
  if (cur) unwatchDir(id);
  try { if (!fs.statSync(dir).isDirectory()) return false; } catch { return false; }
  if (watches.size >= MAX_WATCHES) {
    let oldest = null;
    for (const [k, r] of watches) if (!oldest || r.last < oldest[1].last) oldest = [k, r];
    if (oldest) { console.warn(`[collab] 记忆目录监听超过 ${MAX_WATCHES} 个，撤掉最久没动静的 ${oldest[1].dir}`); unwatchDir(oldest[0]); }
  }
  const rec = { dir, onChange, onRaw, w: null, timers: new Map(), last: Date.now(), retry: null };
  watches.set(id, rec);
  return open(id, rec);
}

export function unwatchDir(id) {
  const rec = watches.get(id);
  if (!rec) return;
  watches.delete(id);
  try { rec.w?.close(); } catch {}
  clearTimeout(rec.retry);
  for (const t of rec.timers.values()) clearTimeout(t);
}

export const watchedIds = () => [...watches.keys()];
export const isWatching = (id) => watches.has(id);

export function _resetWatches() { for (const id of [...watches.keys()]) unwatchDir(id); }
export function _setWatchDebounce(ms) { DEBOUNCE_MS = Math.max(0, Number(ms) || 0); }
