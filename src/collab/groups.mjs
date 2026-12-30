// 工作组（协作第 4 期）：按目标分组——一个目标 + 一个规划者 + 它派出去的会话；看板；规划者的职责；接任；严格模式；项目模式并入。
// 设计：《全agent协作-第4期落地方案.md》（第 14 节为准）。本文件只做导出与登记内核钩子，实现在 groups/ 下：
//   store.mjs      组记录 collab-groups.json（只存推不出来的）
//   derive.mjs     从父子链接 + 调用台账 + 组记录现推组与组员；按账号的索引；GroupView
//   board.mjs      看板读写、规划者的看板摘要块、组员的组头
//   lifecycle.mjs  建组、改组、接任、删会话
//   strict.mjs     严格模式的判定（本期只有 Claude）
//   project.mjs    Claude 项目对话的适配
//   pending.mjs    「＋新目标」还没拿到规划者会话 id 的占位（只在内存，可被晚到的会话认领）
//   push.mjs       总线 collab.groups
// 「谁擅长什么」不在这里：collab/strengths.mjs。
//
// 内核钩子（session-family 的 setGroupHooks，G2 加；还没有这个导出时登记是空操作，可经 registerGroupHooks 再登一次）：
//   gone(ctx, sid, agent, children)     forgetSession 改写链接之前调；不在组里不写盘
//   leaving(ctx, agent, sid) → fn | null 用户把组员移出会话树：摘链接之前调，返回摘掉之后的收尾（记历史、放行暂停时扣着的消息）
//   addenda(ctx, agent, sid, { reporting }?) → string   唤醒整包末尾的看板摘要块；不是协作空间里的规划者 → ''；
//                                       reporting = 这一包里正在汇报的组员，摘要里按已回报写
//   target(ctx, v) → '<agent>:<sid>' | { vacant: true } | null   'grp_xxxxxxxx' → 那个组此刻的规划者；规划者空缺 → { vacant: true }；没有这个组 / 不是 grp_ 写法 → null
//   brief(ctx, { agent, sid, cwd? }, background) → string   组员的组头 + 原背景；父会话不在协作空间里的组里 → 原样返回 background
//   attached(ctx, agent, sid, ok)       内核把 addenda 取的那一块真的送出去了（ok）/ 没送出去（!ok）：确认或作废那次取的看板摘要
// 钩子都只查索引、不抛（出错按「不在组里」处理并打一行日志）。

import { pausedRole, leavingMember } from './groups/control.mjs';
import './claude-driver.mjs';
import { kernelOf, plannerRefOf, groupRaw, groupById, groupOfSession } from './groups/derive.mjs';
import { boardBlock, memberHeader, confirmBoard, discardBoard } from './groups/board.mjs';
import { sessionGone } from './groups/lifecycle.mjs';
import { GROUP_RE } from './groups/store.mjs';
import { markGroupsDirty as markDirty } from './groups/push.mjs';

export {
  GROUPS_FILE, GROUP_RE, LIMITS as GROUP_LIMITS, refOf, groupIdFor, records as groupRecords, recordsRaw as groupRecordsRaw, recordById as groupRecordById,
  flushGroupsNow, onGroupsChange, rebaseRecordSpaces, _resetGroups, _reloadGroups,
} from './groups/store.mjs';
export {
  listGroups, groupById, groupOfSession, groupRaw, plannerRefOf, topLevelSpace, idForPlanner, markActive, overviewGroups,
  invalidateGroups, rememberGroupsCtx, displayGoal, clipTitle, TITLE_GOAL_MAX, groupForParent, groupsIndexError, rebaseGroupDirs, _drainDirs, _setKernelForTest, _resetDerive,
} from './groups/derive.mjs';
export { boardOf, setBoard, boardBlock, memberHeader, confirmBoard, discardBoard, groupForSession, verifySessionCaller, CALL_TOOL, BLOCK_MAX, HEADER_MAX, _resetBoardMemo } from './groups/board.mjs';
export { createGroup, updateGroup, handover, sessionGone } from './groups/lifecycle.mjs';
export { strictFor, strictVerdict, strictDenyText, STRICT_ALLOW } from './groups/strict.mjs';
export { projectInfo, isProjectPlanner } from './groups/project.mjs';
export { claimable as pendingClaimable, _setPendingTimes, _resetPending } from './groups/pending.mjs';
export { groupsPayload, markGroupsDirty, noteGroupsChanged, GROUPS_WATCHED, _resetGroupsPush, _flushGroups } from './groups/push.mjs';

export { pauseGroup, resumeGroup, joinGroup, leaveGroup } from './groups/control.mjs';

export const groupHooks = Object.freeze({
  paused: pausedRole,
  leaving: leavingMember,
  memberGroup(ctx, agent, sid) {
    const me = groupOfSession(ctx, agent, sid, { sync: true });
    if (me?.role !== 'member') return null;
    const g = groupRaw(ctx, me.id);
    return g?.planner && !g.rec?.archived ? me.id : null;
  },
  gone(ctx, sid, agent, children) {
    try { sessionGone(ctx, sid, agent, children); } catch (e) { console.warn('[collab] 工作组 gone 钩子出错：', e?.message || e); }
  },
  addenda(ctx, agent, sid, opts) {
    try { return boardBlock(ctx, agent || 'claude', sid, { reporting: opts && Array.isArray(opts.reporting) ? opts.reporting : null }) || ''; } catch (e) { console.warn('[collab] 工作组 addenda 钩子出错：', e?.message || e); return ''; }
  },
  // 内核（session-family/group-hooks.mjs groupTarget）认的返回：'<agent>:<sid>' = 换成它；{ vacant: true } = 规划者空缺；空 = 解析不到。
  // 千万别把 grp_ 原样还回去：内核会把它当 ref 往下走，最后报成普通的「找不到会话」
  target(ctx, v) {
    try {
      const s = String(v ?? '').trim();
      if (!GROUP_RE.test(s)) return null;
      const G = groupRaw(ctx, s, { sync: true });   // 用户 / 会话主动发的寻址：同步推，第一次也解析得到（复核 A7）
      if (!G) return null;
      return G.planner ? plannerRefOf(ctx, s) : { vacant: true };
    } catch (e) { console.warn('[collab] 工作组 target 钩子出错：', e?.message || e); return null; }
  },
  // 组播（12-09）：caller 必须是这个组此刻的规划者；收件人 = 它的直属组员（不含已经不在了的）。grp 空 = caller 自己所在的组
  members(ctx, caller, grp) {
    try {
      const me = caller && caller.sid ? groupOfSession(ctx, caller.agent || 'claude', caller.sid, { sync: true }) : null;
      const id = String(grp || '') || (me ? me.id : '');
      if (!id) return { reason: '你不在任何工作组里：组播只能发给自己规划的组（to 写 grp_xxxxxxxx:members 或 members）' };
      if (!GROUP_RE.test(id)) return { reason: `组号不对：${id}` };
      const v = groupById(ctx, id, { sync: true });
      if (!v) return { reason: `没有工作组 ${id}` };
      if (!me || me.id !== id || me.role !== 'planner') return { reason: `只有工作组 ${id} 的规划者能发组播；要找它的规划者就发给 ${id}` };
      const refs = v.members.filter((m) => m.parent === v.planner.ref && m.live !== 'gone').map((m) => m.ref);
      if (!refs.length) return { reason: `工作组 ${id} 还没有直属组员（或都已经不在了）` };
      return { id, refs };
    } catch (e) { console.warn('[collab] 工作组 members 钩子出错：', e?.message || e); return { reason: '查工作组的组员出错了' }; }
  },
  brief(ctx, parent, background) {
    try { const r = memberHeader(ctx, parent, background); return r === (background == null ? '' : String(background)) ? background : r; } catch (e) { console.warn('[collab] 工作组 brief 钩子出错：', e?.message || e); return background; }
  },
  // 一次唤醒判定收场而没开出一轮：组表里给规划者标的「马上处理」（wake）要摘掉，重算一次（签名没变不会推）
  settled(ctx) {
    try { if (ctx && ctx.key) markDirty(ctx.key); } catch (e) { console.warn('[collab] 工作组 settled 钩子出错：', e?.message || e); }
  },
  // 取了的看板摘要真送到了才算「附过」：送到确认、没送到作废（作废后下一次照旧给整块）
  attached(ctx, agent, sid, ok) {
    try { if (ok) confirmBoard(ctx, agent || 'claude', sid); else discardBoard(ctx, agent || 'claude', sid); } catch (e) { console.warn('[collab] 工作组 attached 钩子出错：', e?.message || e); }
  },
});

/** 把钩子登进内核（setGroupHooks 存在才登；返回登上没有）。导入本文件时自动登一次。 */
export function registerGroupHooks() {
  try { return kernelOf().setGroupHooks(groupHooks) === true; } catch (e) { console.warn('[collab] 登记工作组钩子出错：', e?.message || e); return false; }
}
registerGroupHooks();
