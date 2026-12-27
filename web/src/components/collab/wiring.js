// 通览的数据来源：数据层（lib/collab/）里通览用到的那几样收成一个对象，CollabHome 的 source 入参默认取它。
// 单拎出来是为了预览页（web/scripts/collab-home-preview）能只把其中的 open 换成记账的替身，别的照用真的。
import { hub, collabView, collabOn, onCollabFx, toggleSpace, toggleGroup } from '../../lib/collab/hub.svelte.js';
import { groupCtl, canAct } from '../../lib/collab/groupActs.svelte.js';
import { openAgentSession, opening, openBusy } from '../../lib/collab/open.js';
import { getBoard } from '../../lib/collab/api.js';

/**
 *   on                协作功能连上了没有（数据层的 collabOn()）。冷启动靠首帧缓存先画出协作空间名字的那一小段是假：那时不出「＋」、不接卡头的菜单
 *   now               算时长用的表（毫秒时间戳；数据层在主页可见且有行时每 20 秒走一格）
 *   view()            视图 { spaces, groups, sess }（形状见 lib/collab/viewCore.js 文件头；不可变快照）
 *   onFx(fn) → off    动效事件，fn(fx) 一次一个：{ type: 'spawn', sid, from, delay } | { type: 'report', from, to } | { type: 'knock', sid }
 *   toggleSpace(key) / toggleGroup(id)
 *   opening          正在打开的那一行 { agent, sessionId, sid } | null（点了行、那一家的数据层分块还在取、转场还没起步的那一小段；响应式）
 *   openBusy()       同一段时间为真（非响应式）：这期间不接新的动作
 *   open({ agent, sessionId, from, radius })   进那一家的分页、落在那条会话上；from 是这一行的按钮（在 [data-sid] 里面，返回时收回到它）
 *   ctlOf(G)         这个组此刻该出哪个整组操作：{ act: 'pause' | 'resume', busy, run } | null
 *   canMove          服务端有没有入组 / 退组的接口
 *   board(组 id) → Promise<{ group, board: { plan, decisions, suggestions, rev } }>   看板全文（详情卡上的计划与最近决定）
 *   boardRev(组 id)   看板的版本（响应式：推送来的组里带着；变了详情卡再取一次）
 */
export const liveSource = {
  get on() { return collabOn(); },
  get now() { return hub.now; },
  view: collabView,
  onFx: onCollabFx,
  toggleSpace,
  toggleGroup,
  get opening() { return opening(); },
  openBusy,
  open: openAgentSession,
  ctlOf: (G) => groupCtl(collabView(), G),
  get canMove() { return canAct(); },
  board: getBoard,
  boardRev: (gid) => { const g = hub.groups.find((x) => x && x.id === gid); return Number(g && g.board && g.board.rev) || 0; },
};
