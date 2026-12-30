// 会话协作内核·工作组钩子（协作第 4 期 G2，见 design/全agent协作-第4期落地方案.md 第 9 节）。
// 内核不 import 组模块（组模块要读 familySnapshot，反过来会成环）：组模块（src/collab/groups.mjs）导入时调 setGroupHooks 登记，
// 内核在几处现成的地方经这里的小函数调它。没登记、钩子返回空、钩子抛错，一律按「没有钩子」处理——现有行为逐字不变。
// 钩子都是同步的，这里不 await；调用前后不多读盘（没登记时连 agentOf / childrenOf 都不算）。
//   gone(ctx, sid, agent, children)      会话被删、改写链接之前（forgetSession 开头）；children = childrenOf 的结果（钩子里可以先改挂）
//   leaving(ctx, agent, sid) → fn | null  用户把会话移出会话树、摘链接之前；是组员就回一个函数，链接摘掉之后调（记历史、放行暂停时扣着的消息）
//   addenda(ctx, agent, sid, { reporting }) → string   这个会话被唤醒 / 在跑插入时，接在整包末尾的看板摘要块；ownInbox 那家放进 note 的 board；
//                                        reporting = 这一包里正在汇报的会话（reportingOf），摘要里把它们写成已回报
//   target(ctx, grpId) → '<agent>:<sid>' | { ref } | { vacant: true } | { reason } | 空
//                                        grp_xxxxxxxx 寻址（只在发起方在协作空间里时问）：给 ref 就换成它照 <agent>:<id> 走；
//                                        vacant = 规划者空缺；reason = 钩子自己给的说法；空 = 原样（和没登记一样，解析不到）
//   brief(ctx, { agent, sid, cwd? }, background) → string   开会话时给背景加组头（发起方那一家、父会话）；返回空 / 非字符串 = 原样
//   attached(ctx, agent, sid, ok)        addenda 取的那一块真的送出去了（ok）/ 没送出去：组模块据此确认或作废「附过了」
//   settled(ctx, sid)                    一次唤醒判定收场而没有开出一轮（扣着 / 安静 / 没开起来 / 改成稍后再判）：组模块重算一次组表
//                                        （它按 wake.mjs wakeDue 给规划者标的「回报已到、马上处理」这时要摘掉）
import { collabPolicy, globalLimits, UNLIMITED } from '../../collab/spaces.mjs';
import { PROJECT_MAX_STREAK } from '../project-mode.mjs';
import { enabled } from './state.mjs';
import { childrenOf, agentOf, inSpace, anySpace, dirOf } from './links.mjs';

const NONE = Object.freeze({});
let groupHooks = NONE;

/** 登记工作组钩子 { gone, addenda, target, brief }（缺的就是空操作）；null = 撤掉。返回撤销函数。 */
export function setGroupHooks(h) {
  const next = h && typeof h === 'object' ? h : NONE;
  groupHooks = next;
  return () => { if (groupHooks === next) groupHooks = NONE; };
}

/** 这个会话所在的工作组暂停着吗：'member' = 什么都先扣着；'planner' = 只扣组员交来的汇报；'' = 照常。 */
export function groupPaused(ctx, agent, sid) {
  if (typeof groupHooks.paused !== 'function') return '';
  try { return groupHooks.paused(ctx, agent || 'claude', sid) || ''; } catch (e) { hookFailed('paused', e); return ''; }
}

/** 工作组暂停着，这一轮又不是用户本人发起的：不许开（agents/claude 占位前问；唤醒、自动继续都可能在暂停落下之前就上了路）。 */
export function pausedTurn(ctx, sid, { family, auto }) {
  const kind = family?.origin?.kind;
  return !!sid && (auto || (kind && kind !== 'idle-compact')) && groupPaused(ctx, 'claude', sid) === 'member';
}

export function memberGroup(ctx, agent, sid) {
  return groupHooks.memberGroup?.(ctx, agent, sid) || null;
}

function hookFailed(name, e) {
  console.log(`[family] 工作组钩子 ${name} 出错（按没有钩子处理）：`, (e && e.message) || e);
}

/** forgetSession 开头：会话被删、改写链接之前告诉组模块（它可以先把子会话改挂走）。 */
export function groupGone(ctx, sid) {
  const h = groupHooks.gone;
  if (typeof h !== 'function' || !enabled(ctx) || !sid) return;
  try { h(ctx, sid, agentOf(ctx, sid), childrenOf(ctx, sid)); } catch (e) { hookFailed('gone', e); }
}

/** 把会话移出会话树、摘链接之前问：返回摘掉之后要做的收尾（不在组里 = 空操作）。 */
export function groupLeaving(ctx, agent, sid) {
  let done = null;
  try { done = groupHooks.leaving?.(ctx, agent, sid); } catch (e) { hookFailed('leaving', e); }
  return () => { try { done?.(); } catch (e) { hookFailed('leaving', e); } };
}

function addendaOf(ctx, agent, sid, opts) {
  const h = groupHooks.addenda;
  if (typeof h !== 'function') return '';
  try {
    const v = h(ctx, agent || 'claude', sid, opts && typeof opts === 'object' ? opts : {});
    return typeof v === 'string' ? v : '';
  } catch (e) { hookFailed('addenda', e); return ''; }
}
/**
 * 一包收件箱条目里在「汇报」的会话：[{ agent, sid, status }]。只认汇报（note），不认消息、回执；
 * 安静的（quiet：被停下的那一轮、用户自己在子会话里聊的通报）不算，续跑接上来的再次汇报（followUp）算。
 * 看板摘要据此把这些组员写成已回报——汇报是在成员那一轮收尾的钩子里送出的，那一刻调用还没结案、驱动的在跑表也常常还没摘掉它。
 */
export function reportingOf(items) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.kind !== 'note' || it.quiet || it.notice || it.waitId || !it.from) continue;
    out.push({ agent: it.fromAgent || 'claude', sid: String(it.from), status: it.status || 'done' });
  }
  return out;
}
/** 整包（composeInbox 的结果）末尾接上看板摘要块（隔一个空行）；钩子给空就原样返回。opts.reporting = reportingOf(这一包的条目)。 */
export function withAddenda(ctx, agent, sid, message, opts) {
  const add = addendaOf(ctx, agent, sid, opts);
  return add ? message + '\n\n' + add : message;
}
/** addenda 取的那一块送没送出去（唤醒开轮 / 驱动收下 / 插进在跑的那一轮 / note 收下 = true；没成 = false）。 */
export function groupAttached(ctx, agent, sid, ok) {
  const h = groupHooks.attached;
  if (typeof h !== 'function' || !sid) return;
  try { h(ctx, agent || 'claude', sid, ok === true); } catch (e) { hookFailed('attached', e); }
}
/** 一次唤醒判定收场而没有开出一轮：告诉组模块重算（见文件头 settled）。没登记 = 空操作。 */
export function groupWakeSettled(ctx, sid) {
  const h = groupHooks.settled;
  if (typeof h !== 'function' || !ctx || !sid) return;
  try { h(ctx, sid); } catch (e) { hookFailed('settled', e); }
}
/** 交给收件箱在自己那边那家的 note：多带 board（钩子给空就原样返回同一个对象，不带这个键）。 */
export function withBoard(ctx, agent, sid, item) {
  const board = addendaOf(ctx, agent, sid, { reporting: reportingOf([item]) });   // 这条汇报本身的发送方算已回报（同 withAddenda）
  return board ? { ...item, board } : item;
}

const GRP_RE = /^grp_[0-9a-f]{8}$/;
const VACANT_REASON = '这个组的规划者被删了、还没人接任';
/**
 * resolveTargetEx 开头：to 是 grp_xxxxxxxx、发起方在协作空间里时问钩子。
 * 回 null = 不换（和原来一样）；{ to: '<agent>:<sid>' } = 换成它；{ reason } = 解析不了，带上能说清原因的话。
 */
export function groupTarget(ctx, me, to, meAgent, cwd) {
  const h = groupHooks.target;
  if (typeof h !== 'function') return null;
  const v = String(to || '').trim();
  if (!GRP_RE.test(v) || !me) return null;
  try {
    const myAgent = meAgent || agentOf(ctx, me);
    if (!inSpace(ctx, myAgent, cwd !== undefined ? cwd : (ctx.cwd || ''))) return null;
    const r = h(ctx, v);
    const ref = typeof r === 'string' ? r : r && typeof r === 'object' && typeof r.ref === 'string' ? r.ref : '';
    if (ref) return { to: ref };
    if (r && typeof r === 'object' && r.vacant === true) return { reason: `「${v}」${VACANT_REASON}` };
    if (r && typeof r === 'object' && typeof r.reason === 'string' && r.reason) return { reason: r.reason.slice(0, 300) };
    return null;
  } catch (e) { hookFailed('target', e); return null; }
}

// 组播（12-09 协作反馈第 9 条）：to 写 grp_xxxxxxxx:members 或 members（= 自己规划的组）= 发给这个组的全部直属组员
export const MULTICAST_RE = /^(?:(grp_[0-9a-f]{8}):)?members$/;
/**
 * 组播的收件人：caller = { agent, sid }，grp = 组 id（'' = 调用方自己所在的组）。
 * → { id, refs: ['<agent>:<sid>', …] }（只有那个组此刻的规划者能发；组员不含已经不在了的）| { reason }。没登记钩子 → { reason }。
 */
export function groupMembers(ctx, caller, grp = '') {
  const h = groupHooks.members;
  if (typeof h !== 'function') return { reason: '这里没有工作组，发不了组播' };
  try {
    const r = h(ctx, { agent: (caller && caller.agent) || 'claude', sid: caller && caller.sid }, String(grp || ''));
    if (r && typeof r === 'object' && Array.isArray(r.refs)) return { id: String(r.id || grp), refs: r.refs.filter((x) => typeof x === 'string' && x) };
    return { reason: (r && typeof r.reason === 'string' && r.reason) || '找不到这个工作组' };
  } catch (e) { hookFailed('members', e); return { reason: '查工作组的组员出错了' }; }
}

/** 开会话时给背景加组头（三条开会话的路各调一次）；skip = 不带背景的（context:'fork'）照旧不带。 */
export function groupBrief(ctx, caller, background, skip = false) {
  const h = groupHooks.brief;
  if (skip || typeof h !== 'function') return background;
  try {
    // cwd（有就带）= 父会话这一轮的工作目录：钩子据此判它在不在协作空间，不用再去查（只有确实是父会话目录的那两条路传它）
    const v = h(ctx, { agent: (caller && caller.agent) || 'claude', sid: caller && caller.sid, ...(caller && caller.cwd ? { cwd: String(caller.cwd) } : {}) }, background);
    return typeof v === 'string' && v ? v : background;
  } catch (e) { hookFailed('brief', e); return background; }
}

// —— 给组模块用的小口 ——
/** 会话的工作目录（判它在哪个协作空间；同内核自己用的 dirOf：内存 → 项目路径 / 驱动 → 调用台账）。 */
export function sessionDirOf(ctx, agent, sid) {
  if (!ctx || !sid) return '';
  try { return dirOf(ctx, agent || 'claude', sid) || ''; } catch { return ''; }
}

/**
 * 项目对话的连续自动续上限（第 7.3 节）：在协作空间里、且空间条目明确配了 limits.maxStreak → min(PROJECT_MAX_STREAK, 它)；
 * 否则（空间外、没明配）仍是 PROJECT_MAX_STREAK。12-13：生效的值（空间 ← 全局 ← 内置默认）是「不限」就不限。
 */
export function projectMaxStreak(ctx, sid, agent = 'claude') {
  try {
    let pol = null;
    const dir = anySpace(ctx) ? dirOf(ctx, agent, sid) : '';
    if (dir) pol = collabPolicy(ctx, dir, agent || 'claude');
    const eff = pol && pol.on ? pol.limits.maxStreak : globalLimits(ctx).maxStreak;
    if (eff === UNLIMITED) return Infinity;
    const v = pol && pol.on && pol.space && pol.space.limits ? pol.space.limits.maxStreak : undefined;
    return Number.isInteger(v) && v > 0 ? Math.min(PROJECT_MAX_STREAK, v) : PROJECT_MAX_STREAK;
  } catch { return PROJECT_MAX_STREAK; }
}
