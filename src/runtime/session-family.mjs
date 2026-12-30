// 会话派生与会话间消息（2026-10-20，对齐官方 Claude Desktop 2.42304 的 start_session / side-sessions）。
//
// 官方做法（app.asar 的 mcp__ccd_session__start_session + 「Starting other sessions」提示词）：
//   · Claude 在一个会话里给某件事另开一个真会话（用户能打开、接着聊、停下），侧栏缩进挂在父会话下；
//   · 子会话一轮结束、父会话空闲、且没有别的子会话还在干活时，父会话被自动「续」一轮，收到一条
//     <side-sessions-event>，里面引用每个子会话最新汇报的前 400 字；
//   · 会话之间用 SendMessage 互发消息；连续很多轮全是自动续、没有用户发话，就不再自动续，攒着等下一轮。
//
// bridge 版：
//   · 父子关系落在身份数据目录的 claude-session-family.json（{ links: { 子 id: { parent, title, name, kind, at } } }）；
//   · 启动子会话 / 投递消息 / 唤醒会话，全部是在服务端内部把一条 /api/chat 请求重放一次（与排队消息、
//     限额自动继续同一个重放口，见 claude-queue.mjs）——项目、并发、选择器记忆、停放的 CLI 复用都走现成路由；
//     重放请求上挂 FAMILY_REQ（对象属性，客户端 JSON 伪造不了）告诉 chat 路由「这一轮是会话间发起的」；
//   · 投递：对方这一轮正在跑 → 插话推进去（同 Claude 工作中按回车）；没在跑 → 收件箱 + 唤醒它开一轮；
//     对方在收尾/挂起等后台任务 → 留在收件箱，它这一轮一收尾就送；
//   · 防止两个会话无限互相唤醒：连续 MAX_STREAK 轮都是自动续（中间没有用户发话）就不再唤醒，
//     消息攒在收件箱，用户下一次在那个会话发话时一起附上。
//   · 10-20 补齐（对齐 Desktop 3.1623）：子会话可以开自己的 git worktree（use_worktree，见 spawnChild）；
//     「Claude 发起新会话」的 offer / 提议卡台账在 session-proposals.mjs。
//   · 11-03 跨 agent（dimensio ⇄ Claude）：父子表里的一方可以是 dimensio 会话（链接上标 agent / parentAgent:'dimensio'）。
//     往 dimensio 那边开会话、发消息、报状态经 dimensio 扩展导出的 familyCall（带令牌直连那个身份的 harness 实例）；
//     dimensio 那边发过来的经扩展的 /agent/family/* 路由进下面的 spawnFromForeign / deliverFromForeign / foreignState / foreignInfo。
//   · 父会话也可以是同机别的 agent（Antigravity）的会话：链接上标 parentAgent:'<agent>'，那个 agent 经协作驱动（原 registerFamilyAgent，12-05 已删）提供
//     状态 / 标题 / 最新回复 / 投递四个口——它的会话不在 Claude 的 gen 表里，也没有 transcript，汇报与消息照常进收件箱，
//     唤醒时交给它自己开一轮（或排进它的队），连续自动续的上限、等子会话都停下这些规矩与 Claude 父会话共用。
//   · 12-05 协作第 3 期 S4（内核泛化，四家对称）：「这个会话是哪家的」统一成 agentOf；别家的会话一律经协作驱动（collab/drivers.mjs）
//     问状态 / 标题 / 汇报、开会话（openForeign → driver.spawn）、送消息（driver.deliver）。驱动的 caps.ownInbox 为真（dimensio）
//     = 它的收件箱在它自己那边：汇报经 driver.note、子会话开工收工经 driver.childState 交过去，bridge 不替它攒。
//     每一次跨会话往来记一条调用（collab/calls.mjs）。新行为（回执、用户插手通报、在跑插入、层数上限）只在 collabExtra 为真时生效：
//     往来跨了 agent（一端不是 Claude），或发起方的工作目录在协作空间里。不在协作空间的 Claude ⇄ Claude 走向、信封、返回形状不变。
//     通用口：openSessionFor / sendFor / infoFor；外部 agent 的轮边界：familyAgentTurnStart / familyAgentTurnEnded。
//
// 结构（12-06 拆分，纯搬动、行为不变）：本文件只做导出，实现都在同名目录 runtime/session-family/ 下——
//   state.mjs   共享状态与落盘：常量、跨模块共用的表、收件箱 / 连续计数落盘与重启读回、父子表读写、重放身份、测试钩子
//   links.mjs   父子链接与寻址：链接、名字、关系、agentOf、驱动、协作空间与工作目录、resolveTarget*
//   gone.mjs    会话没了的收尾与移出会话树：inFamily / sessionGone / removeFromTree
//   status.mjs  状态、标题与汇报：stateOf / titleOf / lastReport / reportOf / linkedSessions
//   turn.mjs    轮边界：familyTurnStart / familyTurnEnded / familyAgentTurn* / turnEndedCore / closeCalls / familyAgentSettled
//   wake.mjs    收件箱与唤醒：push / insertRunning / scheduleWake / wake / 在跑计数
//   needs.mjs   子会话停在待批准 / 提问卡上时告诉派它的会话：watchTurn / reminderLive
//   launch.mjs  在服务端开一轮：bodyFor / startTurn / launchTurn
//   limits.mjs  上限与层数：limitsFor / depthOf / spawnLimit
//   spawn.mjs   开会话：spawnChild* / spawnAway / openSessionFor / spawnFromAgent / claudeForForeign / openForeign
//   send.mjs    发消息：sendToSession / sendFor / deliverLocal / claudeStartFor / claudeDeliverText
//   foreign.mjs 外部入口：registerFamilyAgent / familyForeignUserTurn / spawnFromForeign / deliverFromForeign / foreignState / foreignInfo / infoFor
//   envelopes.mjs / projects.mjs / worktree.mjs  信封、项目、子会话 worktree（之前已拆出）
// 模块之间互相引用只发生在函数体里（顶层不即时取别的模块的名字），所以环不会碰到暂时性死区。
// 拆分前这个文件按下面的顺序引了这些模块：原样过一遍，只为钉住它们第一次被加载的先后（同 agents/claude/load-order.mjs），
// 之后各模块各自 import 自己要的。
import '../jsonfile.mjs';
import './gen.mjs';
import './claude-queue.mjs';
import './bus.mjs';
import './chat-prefs.mjs';
import './session-library.mjs';
import './paths.mjs';
import './claude-settings.mjs';
import './session-proposals.mjs';
import '../claude-projects.mjs';
import '../claude-worktrees.mjs';
import './session-titles.mjs';
import './desktop-lineage.mjs';
import '../collab/drivers.mjs';
import '../collab/calls.mjs';
import '../collab/spaces.mjs';
import '../collab/paths.mjs';
import './identity.mjs';
import './session-family/envelopes.mjs';
import './session-family/worktree.mjs';
import './session-family/projects.mjs';
import './project-mode.mjs';
export {
  FAMILY_REQ, FAMILY_MAX_MSG, _setReplayWakeDelay, ensureFamilyLoaded, _resetFamily, _reloadFamily, _inbox, _limits,
} from './session-family/state.mjs';
export { inFamily, sessionGone, removeFromTree } from './session-family/gone.mjs';
export {
  familyLink, childrenOf, rootOfFamily, familySnapshot, familyMaps, addLink, removeLink, forgetSession, agentOf, _claudeOwnCached,
  isClaudeSession, _setDriverForTest, resolveTarget, reportModeOf, REPORT_PARAM_DESC,
} from './session-family/links.mjs';
export {
  lastReport, reportOf, linkedSessions, sessionFileOf, lastActiveOf, sessionTitleOf,
} from './session-family/status.mjs';
export {
  familyTurnStart, rememberReplay, familyPeerTurn, familyTurnEnded, familySegmentEnded, takeUnanswered, followFamily, familyAgentTurnEnded, familyAgentTurnStart, familyAgentSettled, turnFamilyOf,
} from './session-family/turn.mjs';
export {
  wakeSoon, clearStreak, wakeDue, _setWakeTiming, _wakeTimerOf,
} from './session-family/wake.mjs';
export {
  watchTurn, _setNeedTiming,
} from './session-family/needs.mjs';
export {
  _bodyFor,
} from './session-family/launch.mjs';
export {
  limitsFor, spawnLimit,
} from './session-family/limits.mjs';
export {
  spawnChild, openSessionFor, spawnFromAgent, _setOpenForeignTimes,
} from './session-family/spawn.mjs';
export {
  sendToSession, sendFor, claudeStartFor, claudeDeliverText,
} from './session-family/send.mjs';
export {
  registerFamilyAgent, familyForeignUserTurn, isDimensio, dimensioAvailable, spawnFromForeign, deliverFromForeign,
  foreignState, infoFor, foreignInfo,
} from './session-family/foreign.mjs';
export {
  setGroupHooks, sessionDirOf, MULTICAST_RE,
} from './session-family/group-hooks.mjs';
export {
  reparentChildren,
} from './session-family/reparent.mjs';
export {
  ACTIONS, driverOf, targetOf, actionsOf, describeSession, configureSession, stopSession, manageSession,
  describeFor, configureFor, stopFor, stopExtras, manageFor, describeText, configureText, manageText,
} from './session-family/manage.mjs';
export { defuseEnvelopes, envelopeNonce } from './session-family/envelopes.mjs';
export { resolveProject, projectChoices, parentCtxFor } from './session-family/projects.mjs';
