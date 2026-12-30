// 每个号的额度：读（account/rateLimits/read，60 秒软缓存）+ 推送（account/rateLimits/updated）合并 + 撞线判定与冷却。
// 不为读额度去拉起停着的进程：停着就回上次缓存并标 stale。

import { normalizeRateLimits } from '../codex-usage.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { onAccountEvent } from './hosts.mjs';

const TTL_MS = 60_000;
const GENERIC_COOLDOWN_MS = 15 * 60_000;
const cache = new Map();      // accountId -> { raw, view, at }
const pending = new Map();    // accountId -> Promise
const cooldown = new Map();   // accountId -> { until, reason }
const listeners = new Set();

export function onLimitsChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = (id) => { for (const fn of listeners) { try { fn(id); } catch {} } };

// 推送是稀疏的：账号元数据（spendControlReached、套餐、额度说明…）为 null 表示「这次没带」，不清掉之前见过的值。
// 撞线类型不在此列：推送里的 rateLimitReachedType 为 null 就是「没撞线」，必须盖掉旧值——否则撞线一次后窗口重置了
// 合并出来仍是已撞线，号被一轮轮重新冷却到下一个窗口。
const OVERRIDE_NULL = new Set(['rateLimitReachedType']);
function mergeRaw(prev, next) {
  if (!prev) return next;
  const out = { ...prev, ...next };
  const mergeLimit = (a, b) => {
    if (!a) return b;
    if (!b) return a;
    const m = { ...a };
    for (const [k, v] of Object.entries(b)) if (v != null || a[k] == null || OVERRIDE_NULL.has(k)) m[k] = v;
    return m;
  };
  if (next.rateLimits || prev.rateLimits) out.rateLimits = mergeLimit(prev.rateLimits, next.rateLimits);
  if (next.rateLimitsByLimitId || prev.rateLimitsByLimitId) {
    out.rateLimitsByLimitId = { ...(prev.rateLimitsByLimitId || {}) };
    for (const [k, v] of Object.entries(next.rateLimitsByLimitId || {})) out.rateLimitsByLimitId[k] = mergeLimit(prev.rateLimitsByLimitId?.[k], v);
  }
  return out;
}

// full：account/rateLimits/read 的完整快照，整份替换（撞线类型清空要能清掉）；推送才合并
function store(id, raw, { full = false } = {}) {
  const merged = full ? (raw || {}) : mergeRaw(cache.get(id)?.raw, raw || {});
  const view = normalizeRateLimits(merged);
  cache.set(id, { raw: merged, view, at: Date.now() });
  const hit = reachedFromRaw(merged);
  if (hit.reached) cooldown.set(id, { until: hit.until, reason: 'rate-limit' });
  else if (cooldown.get(id)?.reason === 'rate-limit') cooldown.delete(id);
  changed(id);
  return view;
}

// 推送是稀疏的单个快照 { rateLimits:{ limitId, … } }：按 limitId 并进 rateLimitsByLimitId（视图优先读那张表）
onAccountEvent((id, method, params) => {
  if (method !== 'account/rateLimits/updated' || !params?.rateLimits) return;
  const snap = params.rateLimits;
  const wasCooling = !!cooldown.get(id);
  store(id, { rateLimits: snap, rateLimitsByLimitId: { [snap.limitId || 'codex']: snap } });
  // 推送不带顶层的 ordinaryUsageAllowed：冷却中的号收到推送就补一次完整读取，让它有机会解开
  if (wasCooling) readLimits(id, { force: true }).catch(() => {});
});

// 上游用一组响应头报额度：默认那一份叫 x-codex-*，另有按型号单算的叫 x-<名字>-*。写成和推送一样的形状并进来
const num = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : null; };
/**
 * 门上替成员发出去的请求，上游回应里带的额度（member/door.mjs）。服主那边的进程这时未必在跑，靠它知道这个号还剩多少。
 * 成员沙箱里的程序自己推的读数不收：那边说什么都可以。
 * @param {Headers} headers
 */
export function noteHeaders(id, headers) {
  const limits = {};
  for (const name of headers.keys()) {
    const m = /^x-([a-z0-9-]+?)-primary-used-percent$/.exec(name);
    if (!m) continue;
    const win = (w) => { const used = num(headers.get(`x-${m[1]}-${w}-used-percent`)); return used == null ? null : { usedPercent: used, windowDurationMins: num(headers.get(`x-${m[1]}-${w}-window-minutes`)), resetsAt: num(headers.get(`x-${m[1]}-${w}-reset-at`)) }; };
    const limitId = m[1].replace(/-/g, '_');
    limits[limitId] = { limitId, limitName: headers.get(`x-${m[1]}-limit-name`) || null, primary: win('primary'), secondary: win('secondary'), rateLimitReachedType: null };
  }
  if (Object.keys(limits).length) store(id, { rateLimits: limits.codex || null, rateLimitsByLimitId: limits });
}

/** 一轮在这个号上正常跑完：解开冷却，并补一次完整读取（撞线时读到的 ordinaryUsageAllowed:false 不会被推送盖掉）。 */
export function noteHealthy(id) {
  if (!cooldown.get(id)) return;
  cooldown.delete(id);
  changed(id);
  readLimits(id, { force: true }).catch(() => {});
}

/** 原始额度里的撞线判定：撞线类型非空、普通用量不许用、任一窗口用满。until = 最近一个窗口的重置时间。 */
export function reachedFromRaw(raw) {
  if (!raw) return { reached: false, until: 0 };
  const limits = Object.values(raw.rateLimitsByLimitId || {});
  if (!limits.length && raw.rateLimits) limits.push(raw.rateLimits);
  let reached = raw.ordinaryUsageAllowed === false;
  let until = 0;
  for (const l of limits) {
    if (l?.rateLimitReachedType) reached = true;
    for (const w of [l?.primary, l?.secondary]) {
      if (!w) continue;
      const resetMs = Number(w.resetsAt) > 0 ? Number(w.resetsAt) * 1000 : 0;
      if (Number(w.usedPercent) >= 100) { reached = true; if (resetMs && (!until || resetMs < until)) until = resetMs; }
    }
  }
  if (reached && !until) {
    for (const l of limits) for (const w of [l?.primary, l?.secondary]) {
      const resetMs = Number(w?.resetsAt) > 0 ? Number(w.resetsAt) * 1000 : 0;
      if (resetMs && (!until || resetMs < until)) until = resetMs;
    }
  }
  return { reached, until: reached ? (until || Date.now() + GENERIC_COOLDOWN_MS) : 0 };
}

/** 一轮失败的错误是不是撞了额度（Codex 的 codexErrorInfo / 消息里的 usage limit、rate limit）。 */
// 只认 Codex 报额度的说法；不认裸「429」「quota」——进程崩溃时错误里带着 stderr 尾巴，里面什么数字都可能有，
// 误判会把号冷却 15 分钟、还会触发换号迁移
export function isLimitError(message, info = null) {
  if (info && /usage_?limit|rate_?limit/i.test(typeof info === 'string' ? info : JSON.stringify(info))) return true;
  const m = String(message || '').slice(0, 400);
  return /(?:you'?ve|you have) hit your usage limit|usage limit (?:reached|exceeded)|usage_limit_reached|rate limit (?:reached|exceeded)|too many requests/i.test(m);
}

/** 一轮失败的错误是不是账号的登录失效了。续令牌失败时 Codex 不一定带 codexErrorInfo，所以也认它的原话。 */
export function isAuthError(message, info = null) {
  if (info === 'unauthorized') return true;
  return /access token could not be refreshed|refresh token (?:was|has been) (?:revoked|already used|invalidated)|invalidated oauth token/i.test(String(message || '').slice(0, 400));
}

/** 这一轮撞线了：冷却到已知的最近重置时间（不知道就 15 分钟）。 */
export function markLimited(id, { until = 0, reason = 'turn-error' } = {}) {
  const known = cache.get(id)?.raw;
  const fromRaw = known ? reachedFromRaw(known).until : 0;
  cooldown.set(id, { until: until || fromRaw || Date.now() + GENERIC_COOLDOWN_MS, reason });
  changed(id);
}

export function cooling(id, now = Date.now()) {
  const c = cooldown.get(id);
  if (!c) return null;
  if (c.until <= now) { cooldown.delete(id); return null; }
  return { ...c };
}

export function clearCooldown(id) { if (cooldown.delete(id)) changed(id); }

/** 手上有什么就给什么，不去读：过了缓存时间的标 stale，没读过的写明进程没在跑。 */
export function heldLimits(id) {
  const hit = cache.get(id);
  if (!hit) return { available: false, buckets: [], updatedAt: null, reason: 'not-running', cooling: cooling(id) };
  return { ...hit.view, ...(Date.now() - hit.at < TTL_MS ? {} : { stale: true }), cooling: cooling(id) };
}

/** 额度视图（给界面）。force：忽略缓存；进程停着就不读，回缓存（stale）。 */
export async function readLimits(id, { force = false } = {}) {
  const hit = cache.get(id);
  if (hit && !force && Date.now() - hit.at < TTL_MS) return { ...hit.view, cooling: cooling(id) };
  const server = listAppServers().find((s) => s.id === id);
  if (!server || (!server.proc && !server.starting)) {
    return heldLimits(id);
  }
  if (!pending.has(id)) {
    pending.set(id, server.request('account/rateLimits/read', { excludeResetCreditDetails: true }, 15_000)
      .then((raw) => store(id, raw, { full: true }))
      .catch(() => ({ ...(hit?.view || { available: false, buckets: [], updatedAt: null }), stale: true }))
      .finally(() => pending.delete(id)));
  }
  const view = await pending.get(id);
  return { ...view, cooling: cooling(id) };
}

/** 连重置卡的明细一起读一次。平常的轮询不带明细（上游要为它另发一次请求）。读不到就抛，由调用方说明。 */
export async function readLimitsWithCredits(id, server) {
  const raw = await server.request('account/rateLimits/read', {}, 20_000);
  const view = store(id, raw, { full: true });
  return { limits: { ...view, cooling: cooling(id) }, credits: raw?.rateLimitResetCredits || null };
}

/** 没有读数，或读数里有窗口已经过了重置时间（那个百分比不再作数）。 */
export function limitsOutdated(id, now = Date.now()) {
  const view = cache.get(id)?.view;
  if (!view?.available) return true;
  return view.buckets.some((b) => b.windows.some((w) => w.resetsAt && w.resetsAt * 1000 <= now));
}

/** 选号打分用：这个号还剩多少（各窗口剩余百分比的最小值，未知 = null）与最近的重置时间。 */
export function headroom(id) {
  const raw = cache.get(id)?.raw;
  if (!raw) return { remaining: null, resetsAt: 0, plan: null };
  const view = normalizeRateLimits(raw);
  let remaining = null;
  let resetsAt = 0;
  for (const b of view.buckets) for (const w of b.windows) {
    if (w.remainingPercent != null) remaining = remaining == null ? w.remainingPercent : Math.min(remaining, w.remainingPercent);
    if (w.resetsAt && (!resetsAt || w.resetsAt * 1000 < resetsAt)) resetsAt = w.resetsAt * 1000;
  }
  const plan = raw.rateLimits?.planType || null;
  return { remaining, resetsAt, plan };
}

/** 重置卡还剩几张（缓存里有就给）。 */
export function resetCredits(id) {
  const n = cache.get(id)?.raw?.rateLimitResetCredits?.availableCount;
  return Number.isFinite(n) ? n : null;
}

/** 缓存里的额度视图（不读、不起进程）；没有返回 null。 */
export function cachedLimits(id) { const v = cache.get(id)?.view; return v ? { ...v, cooling: cooling(id) } : null; }

/** 号没了：读数与冷却一起忘掉。 */
export function forgetLimits(id) { cache.delete(id); pending.delete(id); cooldown.delete(id); }

export function _resetLimitsForTest() { cache.clear(); pending.clear(); cooldown.clear(); }
export function _storeForTest(id, raw, opts) { return store(id, raw, opts); }
