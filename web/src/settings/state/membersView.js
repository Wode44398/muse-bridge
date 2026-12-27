// 成员几页的换算：名单里的一条 → 画面上的字与数。不取数、不带状态，单测在 membersView.test.js。
import { isEn, t, tr } from '../../lib/i18n.js';
import { whenText } from './serverView.js';

/** 个人额度的六格，默认额度也是这六格 */
export const LIMITS = ['dayTurns', 'weekTurns', 'dayCostUsd', 'weekCostUsd', 'dayMedia', 'dayVideo'];
/** 用到几成算快满：和规格 3.5 的最深两成同一个数 */
const HOT = .9;

/** 接口里的名字参数一律交账号 id：登录名能改，名单没刷新时同一个名字可能已经是别人 */
export const listed = (list) => list.join(isEn() ? ', ' : '、');
export const uid = (u) => u?.id || u?.name || '';
export const money = (n) => '$' + (Number(n) || 0).toFixed(2);
export const count = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+$)/g, ',');

export const tierName = (u) => (u?.tier === 'user' ? t('普通') : t('完全信任'));
/** 登得上吗。没开多用户时只有服务账号能登录 @param {any} u @param {boolean} multiUser @returns {'' | 'off' | 'shut'} */
export const shutBy = (u, multiUser) => (u?.disabled ? 'off' : !multiUser && !u?.service ? 'shut' : '');
export const shutName = (why) => (why === 'off' ? t('已停用') : why === 'shut' ? t('无法登录') : '');

/** 这个分页能不能给他：支持多用户，标了「只给完全信任」的要他是这一档；开着成员沙箱的服务器上，还没接进去的谁都给不了 */
export const grantable = (a, u) => !!a && !!a.multiUser && !a.boxClosed && (!a.fullTrust || u?.tier !== 'user');
/** 新建成员默认就有的分页，由服务器说（老服务器不说，就是人人都有的那两家）。没改过名单就别发，发了等于把没勾的都记成关掉 */
export const givenPages = (agents, service) => (agents.some((a) => a.given !== undefined) ? agents.filter((a) => a.given === 'all' || a.given === (service ? 'service' : 'box')).map((a) => a.id) : ['claude', 'studio']);
/** 对他实际生效的分页。状态表还没到时照名单写；到了以后，表里没有的（已下线的）不算 */
export const effective = (u, agents) => (u?.agents || []).filter((id) => { const a = agents.find((x) => x.id === id); return a ? a.enabled && grantable(a, u) : !agents.length; });
/** 给不了、或者给了也用不上的原因：没装扩展的写服务器给的原话，不说成关闭 */
export const pageWhy = (a, u) => (!a?.multiUser ? t('尚不支持多用户') : a.boxClosed ? t('尚未在成员沙箱中开放') : !grantable(a, u) ? t('仅限完全信任') : a.enabled ? '' : a.runnable === false && a.note ? tr(a.note) : t('已全局关闭'));
/** 整份名单换掉一项：接口收的是整份 */
export const withPage = (list, id, on) => (on ? [...(list || []).filter((x) => x !== id), id] : (list || []).filter((x) => x !== id));

/** 今日、近 7 日各用了几轮，上限多少（没有上限是 0） */
export function turns(u) {
  const n = u?.quotaNow, l = n?.limits || {};
  return n ? { day: n.today?.turns || 0, dayMax: l.dayTurns || 0, week: n.week?.turns || 0, weekMax: l.weekTurns || 0 } : null;
}
export const hot = (used, max) => !!max && used / max >= HOT;
/** 有一样到顶了：他此刻开不了新的一轮 */
export function spent(u) {
  const n = u?.quotaNow, l = n?.limits || {}, over = (v, max) => !!max && v >= max;
  return !!n && (over(n.today?.turns, l.dayTurns) || over(n.week?.turns, l.weekTurns) || over(n.today?.costUsd, l.dayCostUsd) || over(n.week?.costUsd, l.weekCostUsd));
}
/** 「8 轮 · $0.42 / $20.00」：轮次的上限画在尺寸线上，这里只带费用的 @param {'today' | 'week'} span */
export function usedText(u, span) {
  const n = u?.quotaNow?.[span], max = u?.quotaNow?.limits?.[span === 'today' ? 'dayCostUsd' : 'weekCostUsd'];
  return n ? [t('{n} 轮', { n: n.turns || 0 }), money(n.costUsd) + (max ? ` / ${money(max)}` : '')].join(' · ') : '';
}
/** 个人额度那一行写什么 */
export const quotaText = (u) => (u?.quota ? t('已自定义') : u?.service ? t('不限') : t('沿用默认'));

/** 名单里名字后面的一句：身份、要处理的。tone 有值时上色 */
export function tagOf(u) {
  if (u.trustPending) return { text: t('待确认'), tone: 'warn' };
  if (spent(u) && !u.disabled) return { text: t('额度已用尽'), tone: 'warn' };
  return { text: u.service ? t('服务账号') : '', tone: '' };
}
/** 成员允许了管理员什么。只读：开关在他自己的设置里 */
export function consentText(u) {
  const a = u?.adminAccess || {}, on = [[a.view, t('查看对话内容')], [a.assist, t('代发消息与回答')], [a.device, t('查看其电脑')]].filter(([v]) => v).map(([, s]) => s);
  return on.length ? listed(on) : t('仅标题、时间与用量');
}

/* —— 邀请码 —— */

/** 还差几个日历日：今天 23 点到期的写「今天到期」，明天凌晨的写「1 天后」 */
const daysTo = (ms, now) => { const d = (x) => { const v = new Date(x); return Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()); }; return Math.round((d(ms) - d(now)) / 86400_000); };
/**
 * 还能用的才能复制，没用过的都能作废。
 * setupFor 有值的不是邀请码：迁来的账号没有密码，这张码只能给那一个人设密码，关着注册也能用。写明给谁，免得当邀请码发给别人
 * @param {any} i @param {{ closed?: boolean, now?: number, who?: string }} [o] who：setupFor 那个账号现在的用户名
 */
export function inviteView(i, { closed = false, now = Date.now(), who = '' } = {}) {
  const left = i.expiresAt ? daysTo(i.expiresAt, now) : null, dead = !!(i.used || i.expired);
  const state = i.used ? { text: i.usedBy ? t('{name} 已使用', { name: i.usedBy }) : t('已使用'), tone: 'off' }
    : i.expired ? { text: t('已过期'), tone: 'off' }
    : closed && !i.setupFor ? { text: t('注册已关闭'), tone: 'off' }
    : left === null ? { text: t('永不过期'), tone: i.legacyFull ? 'warn' : '' }
    : left <= 0 ? { text: t('今天到期'), tone: 'warn' } : { text: t('{n} 天后到期', { n: left }), tone: '' };
  return { ...state, copy: !dead, drop: !i.used, sub: [i.setupFor ? t('仅供 {name} 设置密码', { name: who || i.setupFor }) : tierName(i), i.legacyFull ? t('旧版') : '', t('{time} 创建', { time: whenText(i.created, { day: true, now }) })].filter(Boolean).join(' · ') };
}

/* —— 额度的合并 —— */

/**
 * 个人额度：接口收的是整份，没改的几格也要带上，不然会被清掉。null 是跟默认走，0 是对他不限。全空回 null（全跟默认）
 * @param {Record<string, number> | null} own 服务器上此刻的 @param {Record<string, unknown>} patch 只有改过的几格
 */
export function mergeOwn(own, patch) {
  const out = { ...(own || {}) };
  for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined || v === '') delete out[k]; else out[k] = Number(v); }
  return Object.keys(out).length ? out : null;
}
/** 默认额度那一页改过的几格 → 请求体。quota 在服务器上是整份替换，要以此刻的为底；其余逐项收，没改的不带 @param {any} now 服务器上此刻的策略 @param {Record<string, unknown>} patch */
export function policyPatch(now, patch) {
  const out = {}, q = { ...(now?.quota || {}) };
  let touched = false;
  for (const [k, v] of Object.entries(patch)) {
    if (LIMITS.includes(k)) { touched = true; if (Number(v) > 0) q[k] = Number(v); else delete q[k]; }
    else out[k] = k === 'timezone' ? v : Number(v) || 0;
  }
  return touched ? { quota: q, ...out } : out;
}
