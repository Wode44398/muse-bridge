// 页内共用组件的数据来源：数据层（lib/collab/）里它们用到的那几样收成一个对象，各组件的 source 入参默认取它。
// 单拎出来（同 ../wiring.js 给主页通览的做法）：预览页（web/scripts/collab-pages-preview）与渲染测试只换其中几样——
// 「打开会话」换成记账、调用台账换成夹具——别的照用真的；组件本身不直接引数据层、转场与导航，核心包之外的环境也好挂。
//
// dimensio 那一页拿到的是同一份：它和主前端是同一个文档、同一个运行时，宿主（components/HarnessPage.svelte）把共用组件交进去时
// 不用另给 source。
import { pagesOn, pageView, pageNow, usePages, groupOf, sharedWith, statsOf, chipOf, toggleGroup, onPageFx, awayRow, homeOfGroup, awayMember } from '../../../lib/collab/pages.svelte.js';
import { groupCtl } from '../../../lib/collab/groupActs.svelte.js';
import { useCalls, callsOf } from '../../../lib/collab/calls.svelte.js';
import { openAgentSession, opening } from '../../../lib/collab/open.js';
import { pushBackLayer } from '../../../lib/nav.js';

/**
 *   on                  协作功能对当前身份开着（数据层的 pagesOn()）。块、文件夹标识、芯片与它的卡先看它；往来卡不看（只认信封）
 *   now                 算时长用的表（毫秒时间戳，有页面在用时每 20 秒一格）
 *   view()              页内视图（形状见 lib/collab/viewCore.js 与 pagesCore.js 文件头；不可变快照）
 *   use() → off         声明「有组件在用页内视图」（数据层的 usePages()）：挂载时调、卸载时调返回的函数
 *   groupOf(agent, sessionId)      这条会话所在的工作组（视图里的组对象），不在任何成块的组里回 null
 *   sharedWith(space, agent)       「和谁共用」：这个协作空间里参与的 agent 去掉本页这一家
 *   statsOf(space)                 这个协作空间此刻的计数 { run, need }（套着的协作空间不重复数）
 *   chipOf(agent, sessionId)        当前会话的工作组进度，未入组时为 null
 *   toggleGroup(组 id, 眼下展开着没有)   展开 / 收起一个组（记进本机，之后以用户的为准）
 *   awayRow(agent, sessionId)     侧栏普通行要不要带「属于别处的工作组」的标记：{ G, home, segs, done, total } | null（AwayTag 用）
 *   homeOfGroup(G)                工作组所在的协作空间 { key, path, name } | null
 *   awayMember(G, 行的键)          组里这一行住在组的协作空间外面时它住的工作空间 { key, path, name }，否则 null（GroupBlock 用）
 *   ctlOf(G)                      这个组此刻该出哪个整组操作：{ act: 'pause' | 'resume', busy, run } | null（头行的「继续」、芯片的卡用）
 *   onFx(fn) → off      页内的动效事件，fn({ type: 'report', from, to })
 *   useCalls(agent, sessionId) → off / callsOf(agent, sessionId)   一条会话的调用台账（派出卡画已经不在跑的那几行）
 *   open({ agent, sessionId })     进那一家的分页、落在那条会话上（lib/collab/open.js：已经在那一页不转场，在别的分页是纵深淡换）
 *   opening             正在打开的那一条 { agent, sessionId } | null（点了别家的行、那一家的数据层分块还在取的那一小段；响应式）
 *   backLayer(fn) → off 把「关掉这一层」登记给系统返回（芯片的卡开着时，手机上按返回先关它）
 */
export const pageSource = {
  get on() { return pagesOn(); },
  get now() { return pageNow(); },
  view: pageView,
  use: usePages,
  groupOf,
  sharedWith,
  statsOf,
  chipOf,
  toggleGroup,
  awayRow,
  homeOfGroup,
  awayMember,
  ctlOf: (G) => groupCtl(pageView(), G),
  onFx: onPageFx,
  useCalls,
  callsOf,
  open: openAgentSession,
  get opening() { return opening(); },
  backLayer: pushBackLayer,
};
