// 成员自己的账号（只在成员沙箱可用时开放）：凭据库、账号台账、选用谁的、登录流程、用量来源台账。
// 方案见 bridge build 工作区 design/成员自带账号方案-2026-12-23.md；实现在 member-accounts/，这里只导出。
import './member-accounts/engine.mjs';
export { pickClaude, pickStatus, usesPool, claudeLimitHit, claudeRefused, claudeQuotaBlock, claudeAvailableAt, sideDown, memberLimitsView, sharedClaude, sideReason } from './member-accounts/claude.mjs';
export { ownGate } from './member-accounts/gate.mjs';
export { lastSource, noteSource, sourceReader, dropSources } from './member-accounts/sources.mjs';
export { takeLent } from './member-accounts/meter.mjs';
export { holdAdmitted } from './member-accounts/lease.mjs';
export * from './member-accounts/registry.mjs';
import { claudeAccounts } from './member-accounts/claude-view.mjs';
import { pickClaude } from './member-accounts/claude.mjs';
import { ownGate } from './member-accounts/gate.mjs';
import { releaseOwnProcesses } from './member-accounts/lifecycle.mjs';

/**
 * 各家怎么看、怎么加、怎么登录（设置页的接口用）。Claude 在核心里，扩展里的几家自己来登记（Codex）。
 *   grants       归哪几个放行开关管：开关一动就叫在线的成员重读
 *   open(ctx)    他此刻能不能加自己的账号；gate(ctx, 做什么, 请求体) 不止一个开关时，由它判断这一步放不放行
 *   using(ctx)   下一条消息花的是不是他自己的账号
 *   view / add / replace / activated / remove / login   见 claude-view.mjs；released(ctx) 凭据没了之后放掉还拿着它的进程
 */
const adapters = new Map();
export const registerOwnAdapter = (agent, adapter) => { adapters.set(agent, adapter); };
export const ownAdapter = (agent) => adapters.get(agent) || null;
export const ownAdapters = () => [...adapters];
registerOwnAdapter('claude', {
  ...claudeAccounts, grants: ['ownAccounts', 'ownKeys', 'hostSubscription'], open: (ctx) => ownGate(ctx).ok,
  using: (ctx) => pickClaude(ctx, { peek: true })?.side === 'own', released: releaseOwnProcesses,
});
