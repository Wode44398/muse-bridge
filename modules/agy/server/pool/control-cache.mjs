// agy 控制面应答的短时缓存（上游代理 upstream.mjs 用）。
//
// --process-per-session 下每开一个会话（新建、续聊挂载）就现起一个 worker，worker 一起来就串行问 Google
// loadCodeAssist → fetchAvailableModels，答完才去预热 MCP、建会话：实测这两问在会话开起来之前占 1.0–1.4 秒，
// 而几分钟之内同一个号问到的内容是一样的（项目、档位、模型目录）。这里把 200 的应答按「号 + 路径 + 请求体」
// 留几分钟，后起的 worker 直接拿。
//
// 只省请求、不加请求：过期了就照常转发给 Google、顺手更新；绝不在后台替 agy 去刷（那条路 bridge 不许另发请求）。
// 常驻的 worker 1 每 6 分钟自己问一次 loadCodeAssist，过期的那次会照常转发，缓存也就跟着它刷新。
// 号的身份用 Authorization 头的摘要：令牌一换（换号、重新登录、每小时续期）自然落到新键上，不会把别的号的应答给出去。

import { createHash } from 'node:crypto';

const TTL_MS = Object.freeze({
  loadCodeAssist: 10 * 60_000,
  // 模型目录里带各型号剩余额度，留短一点；agy 自己每个进程也只在启动时拉一次，常驻进程里的那份本来就更旧
  fetchAvailableModels: 3 * 60_000,
});
const MAX_ENTRIES = 32;
const MAX_BODY_BYTES = 2 << 20;

const entries = new Map();   // key → { at, status, headers: [[k, v]], text, kind }
const stats = { hits: 0, misses: 0, stores: 0 };

export function controlCacheKind(upstreamPath) {
  const m = /^\/v1internal:(loadCodeAssist|fetchAvailableModels)(?:\?|$)/i.exec(String(upstreamPath || ''));
  if (!m) return '';
  return m[1].toLowerCase() === 'loadcodeassist' ? 'loadCodeAssist' : 'fetchAvailableModels';
}

const digest = (x) => createHash('sha256').update(x).digest('hex').slice(0, 32);

export function controlCacheKey({ kind, path, authHeader, body }) {
  if (!kind || !authHeader) return '';
  return `${kind}|${digest(String(authHeader))}|${String(path || '')}|${digest(body?.length ? body : '')}`;
}

/** 命中且没过期 → { status, headers, text }；否则 null */
export function readControlCache(key, now = Date.now()) {
  if (!key) return null;
  const e = entries.get(key);
  if (!e) { stats.misses += 1; return null; }
  if (now - e.at > (TTL_MS[e.kind] || 0)) {
    entries.delete(key);
    stats.misses += 1;
    return null;
  }
  stats.hits += 1;
  return { status: e.status, headers: e.headers, text: e.text, ageMs: now - e.at };
}

/** 只收 200 且看得出是 JSON 的应答（报错、限流、半截正文都不留） */
export function storeControlCache(key, kind, { status, headers, text }, now = Date.now()) {
  if (!key || status !== 200 || typeof text !== 'string' || !text || text.length > MAX_BODY_BYTES) return false;
  const t = text.trimStart();
  if (!t.startsWith('{')) return false;
  try { JSON.parse(text); } catch { return false; }
  entries.delete(key);
  entries.set(key, { at: now, status, headers: Array.isArray(headers) ? headers : [], text, kind });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  stats.stores += 1;
  return true;
}

/** 换号、登出、号池改动之后想立刻作废时用（键里已带令牌摘要，平时不必调） */
export function clearControlCache() {
  entries.clear();
}

export function controlCacheStatus() {
  return { size: entries.size, ...stats };
}

export function _resetControlCacheForTest() {
  entries.clear();
  stats.hits = 0; stats.misses = 0; stats.stores = 0;
}
