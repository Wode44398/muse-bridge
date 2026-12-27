// @ts-check
// 账号池：一个账号在图上、表里各画成什么。纯函数，五家共用；数由各家的适配层取来。
// 读不到的一律给 null：「不知道」和「零」画得不一样，不能互相顶替。

/**
 * 一项用量。p：用了几成，null 是没有数；note：什么时候重置，没有数时写原因；hot：到九成；at 毫秒，重置的时刻，几个账号合起来时要比先后；
 * times：这一项的倍数和套餐倍数不一样时给（Claude Ultra 一周只有 Pro 的 10 倍）；free 这一项不设限，没有数但算满的；
 * span：长周期（long）还是短周期（short），头上的几根照它排先后、对上扇子的左右两片；按型号另算的（Fable）不写；
 * name、group：头上写的名字与组名，和表里不一样时给（表里「Gemini 本周」，头上组名写一次、下面写「本周」）；
 * on：只出现在哪几处（head 头上的几根、table 账号明细、detail 某个账号的头），不写就都出现
 * @typedef {{ id: string, label: string, p: number | null, note?: string, at?: number, hot?: boolean, times?: number, free?: boolean, span?: 'long' | 'short', name?: string, group?: string, on?: ('head' | 'table' | 'detail')[] }} Use
 */
/**
 * 一个账号：表里的一行，合进头上的几根。
 *   times 套餐倍数，几个账号合起来时按它加权；不知道给 0（按一倍）
 *   brief 列表里的状态，比 status 短；一样的不写
 *   st    running 使用中、asleep 备用、suspended 已冻结、error 用不了
 *   out   此刻不能用（冻结、用不了的不用写）；key 同一个账号登记了两遍时认得出来。这两样只管合计算不算它
 *   todo  要人处理的一件事：列在额度下面。act 是动作的字，不给就只写状态；去哪里由 go 说，一律是清单里的写法
 * @typedef {{ id: string, name: string, plan: string, times: number, st: 'running' | 'asleep' | 'suspended' | 'error', status: string, brief?: string, tone?: 'warn' | 'bad', tags?: string[], out?: boolean, key?: string,
 *   uses: Use[], todo?: { short: string, tone: 'warn' | 'err', act?: string, go?: import('../manifest/types').Go } | null }} PoolAccount
 */

export const HOT_AT = .9;
/** 百分数 → 几成；没有回 null @param {unknown} pct */
export const share = (pct) => (typeof pct === 'number' && Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : null);

/** 重置的时刻过了、还没重新读到的，按已经重置算，和首页的扇子（quota.js）同一个口径 @param {Use} u @param {number} now @returns {Use} */
const live = (u, now) => (u.p !== null && u.at && u.at <= now ? { ...u, p: 0, hot: false, note: '', at: 0 } : u);
/** 这一处要列的几项 @param {PoolAccount} a @param {'head' | 'table' | 'detail'} place @param {number} [now] */
export const usesAt = (a, place, now = Date.now()) => a.uses.filter((u) => !u.on || u.on.includes(place)).map((u) => live(u, now));
/** 画不画额度：至少一个账号有一项用量。一个数都没有时，画出来的只是几根空的 @param {PoolAccount[]} list */
export const drawable = (list) => list.some((a) => usesAt(a, 'head').some((u) => u.p !== null));

/**
 * 头上的几根：每项合起来还剩几成，按倍数加权。不能用的（冻结、登录失效）不算进去，和首页的扇子同一个口径；一个能用的都没有时照样列出来，不然整块是空的。
 * 有数的、不设限的才列。先后：同一组排在一起，组里先长期、再短期、再别的——扇子左片长期、右片短期，照这个次序立起来才不会互相穿过去。
 * at 最早什么时候重置；mixed：几个账号重置的时刻不一样
 * @typedef {{ id: string, label: string, group: string, role: '' | 'long' | 'short', left: number, low: boolean, free: boolean, note: string, at: number, mixed: boolean }} Gauge
 * @param {PoolAccount[]} list @param {number} [now] @returns {Gauge[]}
 */
export function gauges(list, now = Date.now()) {
  const can = list.filter((a) => !a.out && a.st !== 'suspended' && a.st !== 'error'), from = drawable(can) ? can : list;
  /** @type {Map<string, { u: Use, got: { a: PoolAccount, u: Use }[] }>} */
  const all = new Map();
  for (const a of from) for (const u of usesAt(a, 'head', now)) {
    if (!all.has(u.id)) all.set(u.id, { u, got: [] });
    const x = /** @type {{ u: Use, got: { a: PoolAccount, u: Use }[] }} */ (all.get(u.id));
    if ((u.p !== null || u.free) && !(a.key && x.got.some((y) => y.a.key === a.key))) x.got.push({ a, u });
  }
  /** @type {Gauge[]} */
  const cols = [];
  for (const { u, got } of all.values()) {
    if (!got.length) continue;
    let sum = 0, w = 0; for (const x of got) { const k = x.u.times || x.a.times || 1; sum += k * (1 - (x.u.p ?? 0)); w += k; }
    const left = sum / w, used = got.filter((x) => x.u.p && x.u.at).map((x) => /** @type {number} */ (x.u.at)), at = used.length ? Math.min(...used) : 0, one = got.length === 1 ? got[0].u : null;
    cols.push({ id: u.id, label: u.name || u.label, group: u.group || '', role: u.span || '', left, low: one ? !!one.hot : left <= 1 - HOT_AT + 1e-9, free: got.every((x) => x.u.free), note: one ? (one.free ? '' : one.note || '') : '', at, mixed: used.some((t) => t - at > 60_000) });
  }
  // 一组里长期、短期各认头一个；再有的（Codex 免费号的 30 天）排在后面。对上扇子两片的只有最前面那一对
  const groups = [...new Set(cols.map((c) => c.group))], first = (/** @type {Gauge} */ c) => !!c.role && cols.find((x) => x.group === c.group && x.role === c.role) === c;
  const rank = (/** @type {Gauge} */ c) => groups.indexOf(c.group) * 10 + (first(c) ? (c.role === 'long' ? 0 : 1) : 2);
  const sorted = [...cols].sort((x, y) => rank(x) - rank(y));
  return sorted.map((c) => ({ ...c, role: sorted.find((x) => x.role === c.role) === c ? c.role : '' }));
}
/** 清单列表里的一项 @param {PoolAccount} a @param {string} page 某个账号那一页 @returns {import('../manifest/types').Item} */
export const itemOf = (a, page) => ({
  id: a.id, title: a.name, sub: [a.plan, ...(a.tags || [])].join(' · '), value: a.brief || a.status, ...(a.tone ? { tone: a.tone } : {}), go: { page, arg: a.id },
  meters: usesAt(a, 'table').map((u) => ({ label: u.label, value: u.p === null ? 0 : 1 - u.p, text: u.note || '', ...(u.p === null ? { tone: /** @type {const} */ ('off') } : u.hot ? { tone: /** @type {const} */ ('warn') } : {}) })),
});
