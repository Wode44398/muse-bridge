// 公开模型目录的拉取与缓存（2026-12-02）：型号表里没有的新模型，按 OpenRouter + models.dev 的公开数据补能力（聚合规则见
// src/model-knowledge/public.mjs）。不定时拉：只在碰到「型号表和缓存里都没有」的对话模型时拉一次两份目录。
//   - 缓存落 <数据根>/model-knowledge/public-catalog.json：{ v, at, index, missed }，重启后接着用；
//   - 刚拉过（FRESH 内）就当快照是新的：缓存里还是没有 = 公开目录也没收录，记进 missed，RECHECK 之后再碰到才重拉；
//   - 拉失败后 RETRY 内不再试；只拉成一份时新旧合并（不丢另一份带来的条目）；
//   - 拉到新东西后通知订阅方（模型中心据此重发型号规格）。
// 知识层的 guessModel 是同步的：第一次碰到时先用老办法猜、后台去拉，拉回来后订阅方重算；要「第一次就准」的异步入口
//（识别服务、手动添加模型、拉 Claude 外接的模型列表）先 await ensurePublicKnown(ids)。
// BRIDGE_PUBLIC_CATALOG=0 关掉联网（只用已有缓存）。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from './paths.mjs';
import { buildPublicIndex, publicKey, setPublicSource } from '../model-knowledge/public.mjs';
import { tableEntry, guessKind } from '../model-knowledge/knowledge.mjs';

const URLS = Object.freeze({
  openrouter: 'https://openrouter.ai/api/v1/models',
  modelsDev: 'https://models.dev/api.json',
});
const FRESH = 30 * 60_000;          // 这么久内拉过 = 快照够新，不为新型号再拉
const RECHECK = 12 * 3600_000;      // 公开目录没收录的型号，过这么久再碰到才重拉
const RETRY = 5 * 60_000;           // 拉失败后的冷却
const FETCH_TIMEOUT = 30_000;
const MISSED_MAX = 2000;

let file = () => path.join(DATA_ROOT, 'model-knowledge', 'public-catalog.json');
let fetcher = (url, signal) => fetch(url, { signal, headers: { accept: 'application/json' } });
let index = {};
let fetchedAt = 0;                   // 上次拉成功（至少一份）的时间
let failedAt = 0;
const missed = new Map();            // key → 确认公开目录没收录的时间
const pending = new Set();           // 等着下一次拉取的 key
let inflight = null;
let timer = null;
let online = process.env.BRIDGE_PUBLIC_CATALOG !== '0';
const listeners = new Set();

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (j && j.v === 1 && j.index && typeof j.index === 'object') {
      index = j.index;
      fetchedAt = Number(j.at) || 0;
      for (const [k, t] of Object.entries(j.missed || {})) if (Number(t) > Date.now() - RECHECK) missed.set(k, Number(t));
    }
  } catch (e) { if (e?.code !== 'ENOENT') console.error('[public-catalog] 缓存读不出，当作没有：', e?.message || e); }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, at: fetchedAt, index, missed: Object.fromEntries(missed) }));
    fs.renameSync(tmp, file());
  } catch (e) { console.error('[public-catalog] 缓存没写成：', e?.message || e); }
}

// 这个 key 还用不用去拉：缓存里有、快照够新、或者最近确认过没收录 → 不用
function needsFetch(k, now = Date.now()) {
  if (!k || index[k]) return false;
  if (fetchedAt > now - FRESH) { markMissed(k, now); return false; }
  const m = missed.get(k);
  return !(m && m > now - RECHECK);
}
function markMissed(k, now) {
  if (missed.has(k)) return;
  missed.set(k, now);
  if (missed.size > MISSED_MAX) missed.delete(missed.keys().next().value);
}

async function getJson(url) {
  const r = await fetcher(url, AbortSignal.timeout(FETCH_TIMEOUT));
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r.json();
}

/** 拉一次两份目录、重建索引。并发调用共用同一次。 */
export function refreshPublicCatalog() {
  if (inflight) return inflight;
  inflight = (async () => {
    const wanted = [...pending];
    pending.clear();
    const [or, md] = await Promise.allSettled([getJson(URLS.openrouter), getJson(URLS.modelsDev)]);
    const ok = or.status === 'fulfilled' || md.status === 'fulfilled';
    if (!ok) {
      failedAt = Date.now();
      console.error('[public-catalog] 公开目录拉取失败：', or.reason?.message || or.reason, '/', md.reason?.message || md.reason);
      return false;
    }
    const built = buildPublicIndex(or.status === 'fulfilled' ? or.value : null, md.status === 'fulfilled' ? md.value : null);
    const before = index;
    index = or.status === 'fulfilled' && md.status === 'fulfilled' ? built : { ...index, ...built };
    fetchedAt = Date.now();
    const now = fetchedAt;
    for (const k of missed.keys()) if (index[k]) missed.delete(k);
    for (const k of wanted) if (!index[k]) markMissed(k, now);
    save();
    const found = wanted.filter((k) => index[k]);
    console.log(`[public-catalog] 已更新：${Object.keys(index).length} 个型号` + (found.length ? `；新认出 ${found.join('、')}` : '')
      + (or.status === 'rejected' ? '（OpenRouter 没拉成）' : '') + (md.status === 'rejected' ? '（models.dev 没拉成）' : ''));
    return { found, changed: found.length > 0 || Object.keys(before).length !== Object.keys(index).length };
  })().then((res) => {
    inflight = null;
    const ok = !!res;
    // 拉取途中又冒出来的型号：拉成了就按新快照判一遍（没收录的记进 missed）；没拉成就丢掉，下次再碰到时（冷却后）重来
    const left = [...pending];
    pending.clear();
    if (ok) for (const k of left) miss(k);
    // 通知放在收尾之后：订阅方重算时再碰到的新型号能正常排下一次
    if (res && res.changed) for (const fn of listeners) { try { fn(res.found); } catch {} }
    return ok;
  }, (e) => { inflight = null; pending.clear(); throw e; });
  return inflight;
}

function schedule() {
  if (!online || timer || inflight || !pending.size) return;
  const wait = Math.max(0, failedAt + RETRY - Date.now());
  timer = setTimeout(() => { timer = null; refreshPublicCatalog().catch(() => {}); }, wait || 200);
  timer.unref?.();
}

function miss(k) {
  if (!needsFetch(k)) return;
  pending.add(k);
  schedule();
}

/**
 * 这些型号里有型号表和缓存都没有的对话模型就拉一次（最多等 timeoutMs，超时不报错、后台接着拉完）。
 * 回 true = 拉过且成功。
 */
export async function ensurePublicKnown(ids, { timeoutMs = 10_000 } = {}) {
  if (!online || !Array.isArray(ids)) return false;
  const now = Date.now();
  let want = false;
  for (const id of ids) {
    const e = tableEntry(id);
    if (guessKind(id) !== 'chat' || (e && e.ctx !== undefined)) continue;   // 型号表写了窗口的不用查
    const k = publicKey(id);
    if (needsFetch(k, now)) { pending.add(k); want = true; }
  }
  if (!want) return false;
  if (failedAt > now - RETRY && !inflight) return false;
  if (timer) { clearTimeout(timer); timer = null; }
  const job = refreshPublicCatalog().catch(() => false);
  let t;
  const r = await Promise.race([job, new Promise((res) => { t = setTimeout(() => res(false), timeoutMs); })]);
  clearTimeout(t);
  return r;
}

/** 拉到新东西后回调（参数：这次新认出的 key 列表）。回退订函数。 */
export function onPublicCatalogUpdate(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function publicCatalogStatus() {
  return { online, fetchedAt, models: Object.keys(index).length, missed: missed.size, pending: pending.size, inflight: !!inflight };
}

/** 启动时调一次：读缓存、把查询挂进知识层。 */
export function initPublicCatalog() {
  load();
  setPublicSource({ lookup: (k) => index[k] || null, miss });
}

/** 只给单测：换缓存位置、拉取函数，清空状态。 */
export function _resetPublicCatalogForTest({ dir, fetch: f, enabled = true } = {}) {
  if (dir) file = () => path.join(dir, 'public-catalog.json');
  if (f) fetcher = f;
  index = {}; fetchedAt = 0; failedAt = 0; missed.clear(); pending.clear(); inflight = null;
  if (timer) { clearTimeout(timer); timer = null; }
  online = enabled;
}
