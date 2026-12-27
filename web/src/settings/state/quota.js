// @ts-check
// 一家的号池此刻还有多少，两个数：
//   long   长期：长周期额度（一般是每周）还剩几成
//   short  短期：接下来 5 小时里能用的，占 5 小时满额的几成
// 不照抄上游的「5 小时」「每周」两个窗口：有的 Ultra 没有 5 小时限额，有的账号周额度比 5 小时更早刷新，只看其中一个都会说错。
// 所以只问「这段时间里真能用多少」，手上有哪几个窗口就用哪几个，谁最紧听谁的。纯函数，单测在 quota.test.js。
import { accountKey } from '../../lib/accountDisplay.js';

const HOUR = 3600e3, SHORT = 5 * HOUR, DAY = 24 * HOUR, WEEK = 7 * DAY;
// Pro 一周的额度约等于几个 5 小时满额（和 src/runtime/account-router/meter.mjs 的先验一致）。别的套餐按两种倍数折：
// Claude Ultra 的 5 小时是 Pro 的 20 倍、一周只有 10 倍，所以它一周只等于 3.5 个 5 小时满额，周额度比看上去更早卡住
const PER_WEEK = 7;
const clamp = (/** @type {number} */ v) => Math.min(1, Math.max(0, v));

/**
 * 一个额度窗口。used 用了几成，0 到 1；resetAt 什么时候刷新（毫秒），不知道给 null；dur 周期多长（毫秒）
 * @typedef {{ used: number, resetAt: number | null, dur: number }} Win
 * 一个账号。times 套餐倍数 [长期, 短期]；pots 各自独立的几份额度，每份一组窗口（Antigravity 的 Gemini 与 Claude / GPT 是两份，别家一份）；
 * key 同一个账号登记了两遍时认得出来；out 用不了的，不算进去
 * @typedef {{ times: number[], pots: Win[][], key?: string, out?: boolean }} Account
 */
/** 刷新时刻过了、还没重新读到的，按已经刷新算 @param {Win} w @param {number} now @returns {Win} */
const live = (w, now) => (w.resetAt !== null && w.resetAt <= now ? { ...w, used: 0, resetAt: null } : w);
const isLong = (/** @type {Win} */ w) => w.dur > DAY;

/**
 * 接下来 5 小时能用几成。每个窗口各算各的，取最紧的：手上还剩的（折成几个 5 小时满额），加上 5 小时之内会刷新的话，刷新之后那段时间按正常速度能用的。
 * 例：5 小时额度用光、4 小时后刷新，刷新后还有 1 小时，两成
 * @param {Win[]} wins @param {number} now @param {number} [per] 一周等于几个 5 小时满额
 */
export function soon(wins, now, per = PER_WEEK) {
  let s = 1;
  for (const w0 of wins) {
    const w = live(w0, now), full = isLong(w) ? (per * w.dur) / WEEK : w.dur / SHORT, wait = w.resetAt === null ? Infinity : w.resetAt - now;
    s = Math.min(s, (1 - w.used) * full + Math.max(0, 1 - wait / SHORT));
  }
  return clamp(s);
}
/**
 * 长期还剩几成。只看长周期的窗口，一个都没有回 null：多半是只读到了一半，不能当成不受限。快刷新的按「未来一天里平均还剩几成」：离刷新一天以上就是此刻的剩余；进到一天以内，
 * 用掉的那部分按还要等多久打折，到刷新那一刻正好回满，不会突然一跳
 * @param {Win[]} wins @param {number} now
 */
export function ahead(wins, now) {
  if (!wins.some(isLong)) return null;
  let s = 1;
  for (const w0 of wins) if (isLong(w0)) { const w = live(w0, now); s = Math.min(s, 1 - w.used * clamp((w.resetAt === null ? DAY : w.resetAt - now) / DAY)); }
  return clamp(s);
}
/**
 * 整个号池：各账号能用的加起来，除以满额加起来，长期、短期各按各的倍数加权。没读到用量的不参与；一个都没读到，两样都回 null
 * @param {Account[]} list @param {number} now @returns {{ long: number | null, short: number | null }}
 */
export function pooled(list, now) {
  const seen = new Set(); let L = 0, S = 0, WL = 0, WS = 0;
  for (const a of list) {
    const pots = a.pots.filter((p) => p.length); if (a.out || !pots.length || (a.key && seen.has(a.key))) continue;
    if (a.key) seen.add(a.key);
    const l = a.times[0] / pots.length, s = a.times[1] / pots.length, per = (PER_WEEK * l) / s;
    for (const p of pots) { const far = ahead(p, now); if (far !== null) { WL += l; L += l * far; } WS += s; S += s * soon(p, now, per); }
  }
  return { long: WL ? L / WL : null, short: WS ? S / WS : null };
}

/* —— 三家接口的数 → 上面的样子 —— */

// 套餐倍数，[长期, 短期]。Codex：Pro 有 Plus 的 5 倍与 20 倍两档。Antigravity 的免费号、Codex 的免费号与 Go 没有公布，是估的
const both = (/** @type {number} */ n) => [n, n];
/** @type {Record<'claude' | 'codex' | 'agy', Record<string, number[]>>} */
const TIMES = {
  claude: { pro: both(1), max: both(5), max5x: both(5), ultra: [10, 20] },
  codex: { free: both(.2), go: both(.5), plus: both(1), prolite: both(5), pro: both(20) },
  agy: { free: both(.2), pro: both(1), ultra: both(20) },
};
const times = (/** @type {'claude' | 'codex' | 'agy'} */ who, /** @type {any} */ plan) => TIMES[who][String(plan || '').toLowerCase()] || both(1);
/** 一个窗口按几倍算：账号页把几个账号的用量合起来时也用它，和扇子说的是同一个数 @param {'claude' | 'codex' | 'agy'} who @param {any} plan @param {boolean} long */
export const timesOf = (who, plan, long) => times(who, plan)[long ? 0 : 1];
/** @param {unknown} pct @param {unknown} resetAt @param {number} dur @returns {Win[]} */
const win = (pct, resetAt, dur) => (typeof pct === 'number' && Number.isFinite(pct) ? [{ used: clamp(pct / 100), resetAt: typeof resetAt === 'number' && resetAt > 0 ? resetAt : null, dur }] : []);

/** /api/admin/claude-accounts/usage 的一项 @param {any} u @returns {Account} */
export const claudeAccount = (u) => ({ times: times('claude', u?.plan), pots: [[...win(u?.five_hour?.pct, u?.five_hour?.resetsAt, SHORT), ...win(u?.seven_day?.pct, u?.seven_day?.resetsAt, WEEK)]] });

// 本机登录的和号池里的可能是同一个账号，用量只算一次。两条都留着、给同一个 key，由 pooled 取读得到的那条。
// 服务端核对过账号的以它为准；邮箱相同不够，同一个邮箱可以在不同的工作区里
const same = (/** @type {any} */ a, /** @type {any} */ b) => !!accountKey(a) && accountKey(a) === accountKey(b);
/** /api/codex/pool/usage 的 accounts。刷新时刻是秒 @param {any[]} list @returns {Account[]} */
export function codexAccounts(list) {
  const local = list.find((a) => a.kind === 'local'), twin = (/** @type {any} */ a) => a === local || (local && (typeof a.sameAsLocal === 'boolean' ? a.sameAsLocal : same(a.email, local.email) && same(a.workspaceName, local.workspaceName)));
  return list.map((a) => {
    /** @type {any[]} */ const all = a.limits?.buckets || [], b = all.find((x) => x.id === 'codex') || (all.length === 1 ? all[0] : null);
    return { key: twin(a) ? 'local' : a.id, times: times('codex', a.plan), out: !!a.pending || a.loggedIn === false || !!a.disabled || a.host?.state === 'error' || a.host?.state === 'backoff', pots: [(b?.windows || []).flatMap((/** @type {any} */ w) => win(w.usedPercent, w.resetsAt * 1000, (w.durationMins || WEEK / 60e3) * 60e3))] };
  });
}
/** Antigravity 的账号与 /api/agy/pool/usage。用不了的（没有权限、登录失效、要验证）带着以前读到的额度，不能算进去 @param {any[]} list @param {Record<string, any>} usage @param {Record<string, any>} [blocks] @returns {Account[]} */
export function agyAccounts(list, usage, blocks = {}) {
  const mail = (/** @type {any} */ a) => a.email || usage?.[a.id]?.email, local = list.find((a) => a.source === 'local');
  return list.map((a) => {
    const u = usage?.[a.id], shut = Object.values(blocks[a.id] || {}).some((b) => b?.type === 'auth' || b?.type === 'validation');
    return { key: a === local || (local && same(mail(a), mail(local))) ? 'local' : a.id, times: times('agy', u?.plan), out: !!u?.denied || shut, pots: ['gemini', 'tp'].map((g) => [...win(u?.[g + '_5h']?.usedPct, u?.[g + '_5h']?.resetAt, SHORT), ...win(u?.[g + '_weekly']?.usedPct, u?.[g + '_weekly']?.resetAt, WEEK)]) };
  });
}
