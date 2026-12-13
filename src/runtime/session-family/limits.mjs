// 会话协作内核·上限与层数（从 runtime/session-family.mjs 拆出，纯搬动）：
// 协作空间里按空间配的上限（limitsFor / maxStreakFor）、派生层数（depthOf）、开子会话前的上限检查（spawnLimit）。
import { collabPolicy, caps, globalCaps } from '../../collab/spaces.mjs';
import { crossAgent } from './envelopes.mjs';
import { isProjectSession, projectSettings, dailyThreadsLeft, isPaused, PROJECT_MAX_THREADS } from '../project-mode.mjs';
import { K, load, childLaunching } from './state.mjs';
import { childrenOf, inSpace, anySpace, dirOf, cwdOf } from './links.mjs';
import { stateOf } from './status.mjs';
import { liveFamilyTurns } from './wake.mjs';
import { projectMaxStreak } from './group-hooks.mjs';

// —— 上限（12-05）：协作空间里按空间配的（collabPolicy，按发起方的工作目录定）——
// 不在协作空间：maxLive / maxChildren / maxStreak 按账号的全局上限（12-13，内置默认全部不限），maxDepth 为 null（不加层数这道）。
// 返回的是拿来比较的数：不限 = Infinity（存法里的 0 已经换掉）。
// cwd 不给就按这个会话的工作目录（dirOf：内存 → 项目路径 / 驱动 → 调用台账）。
export function limitsFor(ctx, sid, agent = 'claude', cwd) {
  let base;
  try { const g = globalCaps(ctx); base = { maxLive: g.maxLive, maxChildren: g.maxChildren, maxStreak: g.maxStreak, maxDepth: null }; }
  catch { base = { maxLive: Infinity, maxChildren: Infinity, maxStreak: Infinity, maxDepth: null }; }
  try {
    if (!anySpace(ctx)) return base;
    const dir = cwd !== undefined ? cwd : dirOf(ctx, agent, sid);
    if (!dir) return base;
    const pol = collabPolicy(ctx, dir, agent || 'claude');
    if (!pol || !pol.on) return base;
    return caps(pol.limits);
  } catch { return base; }
}
export function maxStreakFor(ctx, sid, agent = 'claude') {
  if (isProjectSession(ctx, sid)) return projectMaxStreak(ctx, sid, agent);   // 第 4 期：空间明配了更小的就取小
  return limitsFor(ctx, sid, agent).maxStreak;
}
// 这个会话在父子树里的层数（顶层 = 1）。层数协议（整分支审查 G-修）：沿父链往上，遇到记着 depth 的链接（对方报来的层数比这边算的大时记的），
// 候选 = 记的值 + 走过的步数；结果取原算法（链长）与所有候选里最大的。
export function depthOf(ctx, sid) {
  const links = load(ctx).links;
  let cur = sid, n = 1, best = 0;
  const seen = new Set([cur]);
  while (links[cur] && n < 64) {
    if (Number.isInteger(links[cur].depth)) best = Math.max(best, links[cur].depth + (n - 1));
    const p = links[cur].parent;
    if (!p || seen.has(p)) break;
    seen.add(p); cur = p; n++;
  }
  return Math.max(n, best);
}
// 收到的层数（对方给的）：1–64 的整数，其余当没给
export const depthIn = (v) => (Number.isInteger(v) && v >= 1 && v <= 64 ? v : 0);

// —— 三个动作（MCP 工具调）——

/** 现在还能不能给这个会话开子会话（start_session 先问一声，开不了就不必落卡 / 占名额）。返回 null 或 { code, reason }。 */
// 12-05：opts = { agent: 要开的那一家, parentAgent: 发起方那一家, cwd: 发起方的工作目录 }（都可省：Claude 开 Claude、cwd = ctx.cwd）。
// 往来跨了 agent 或发起方在协作空间里：子会话数、同时在跑按空间配的（空间外仍是默认值），并加层数这道（maxDepth，空间外默认 3）；
// 不在协作空间的 Claude ⇄ Claude 与原来一字不差（原常量、没有层数）。
export function spawnLimit(ctx, parentSid, { agent = 'claude', parentAgent = 'claude', cwd, parentDepth = 0 } = {}) {
  const dir = cwd !== undefined ? cwd : (parentAgent === 'claude' ? ctx.cwd || '' : cwdOf(ctx, parentAgent, parentSid));
  const cross = crossAgent(parentAgent, agent);
  let L = null;
  if (cross || inSpace(ctx, parentAgent, dir)) {
    L = limitsFor(ctx, parentSid, parentAgent, dir);
    if (L.maxDepth == null) L.maxDepth = globalCaps(ctx).maxDepth;
  }
  if (!L) return spawnLimitPlain(ctx, parentSid);
  const kids = childrenOf(ctx, parentSid);
  const launchingKids = childLaunching.get(K(ctx.key, parentSid)) || 0;
  if (isProjectSession(ctx, parentSid)) {
    const r = spawnLimitPlain(ctx, parentSid, L.maxLive);
    if (r) return r;
  } else {
    if (kids.length + launchingKids >= L.maxChildren) return { code: 'children', reason: `这个会话已经派生了 ${L.maxChildren} 个子会话，到上限了` };
    if (liveFamilyTurns(ctx.key, ctx) >= L.maxLive) return { code: 'live', reason: `同时在跑的会话间任务已到上限（${L.maxLive} 个），等其中一个停下再试` };
  }
  const depth = Math.max(depthOf(ctx, parentSid), depthIn(parentDepth));   // parentDepth = 对方（harness）报来的发起会话层数
  if (L.maxDepth && depth + 1 > L.maxDepth) return { code: 'depth', reason: `派活最多 ${L.maxDepth} 层，你已经在第 ${depth} 层了，不能再往下派：这件事自己做，或者在汇报里写清楚、交回上一层去安排` };
  return null;
}
// 原来的 spawnLimit（12-13 起子会话数与同时在跑按全局上限算；maxLive 只给项目会话那一支在协作空间里换上限用）
function spawnLimitPlain(ctx, parentSid, maxLiveAll = globalCaps(ctx).maxLive) {
  const kids = childrenOf(ctx, parentSid);
  const launchingKids = childLaunching.get(K(ctx.key, parentSid)) || 0;
  // 项目对话：累计讨论串、同时在跑的讨论串、每天新开三道上限（runtime/project-mode.mjs，后两项在设置里）
  if (isProjectSession(ctx, parentSid)) {
    if (isPaused(ctx, parentSid)) return { code: 'children', reason: '这个项目已暂停，用户恢复之前不开新讨论串' };
    if (kids.length + launchingKids >= PROJECT_MAX_THREADS) return { code: 'children', reason: `这个项目已经开了 ${PROJECT_MAX_THREADS} 条讨论串，到上限了；开一个新的项目对话接着做` };
    if (dailyThreadsLeft(ctx) <= 0) return { code: 'children', reason: `今天新开的讨论串已到上限（${projectSettings(ctx).daily} 条，设置 › Claude › 项目对话里可以调）` };
    const { maxLive } = projectSettings(ctx);
    if (kids.filter((c) => stateOf(ctx, c.id) === 'working').length + launchingKids >= maxLive) return { code: 'live', reason: `这个项目同时在跑的讨论串已到上限（${maxLive} 条），等其中一条停下再开` };
  } else {
    const maxChildren = globalCaps(ctx).maxChildren;
    if (kids.length + launchingKids >= maxChildren) return { code: 'children', reason: `这个会话已经派生了 ${maxChildren} 个子会话，到上限了` };
  }
  if (liveFamilyTurns(ctx.key, ctx) >= maxLiveAll) return { code: 'live', reason: `同时在跑的会话间任务已到上限（${maxLiveAll} 个），等其中一个停下再试` };
  return null;
}
