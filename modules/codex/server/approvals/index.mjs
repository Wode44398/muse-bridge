// Codex 的审批与提问（方案第五节）：编排入口。
//   resolvePolicy：这一轮的审批策略与沙箱（按身份默认，请求可在允许的档内覆盖）。
//   approvalHandler：Codex 的服务端请求（命令 / 改文件 / 权限 / 提问 / MCP 审批与表单）→ bridge 审批卡与提问卡。
//   askTool：工具中枢的工具要不要放行。
//   homeFeatures / homeFeatureLines：号池写进每个 home 的 [features] 开关。
// 发卡与等待在 cards.mjs，卡片内容在 events.mjs，回复映射在 replies.mjs，成员的路径围栏在 fence.mjs。

import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { approvalBridge, askToolCard } from './bridge.mjs';

export { homeFeatures, homeFeatureLines } from './features.mjs';

export const APPROVAL_POLICIES = Object.freeze(['never', 'on-request', 'untrusted']);
export const SANDBOXES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access']);

// 身份 → 默认档与允许的档。管理员默认 = 改造前的行为（不审批、不进沙箱）；其余身份只能在工作区里写、要审批。
// 进沙箱的成员三档都能选：命令出不了他自己的沙箱，「完全访问」也只是他自己那一块。
export function policyDefaults(ctx) {
  if (ctx?.kind === 'admin') {
    return { approvalPolicy: 'never', sandbox: 'danger-full-access', approvals: APPROVAL_POLICIES, sandboxes: SANDBOXES };
  }
  const own = { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
  return boxed(ctx) ? { ...own, approvals: APPROVAL_POLICIES, sandboxes: SANDBOXES } : { ...own, approvals: ['on-request', 'untrusted'], sandboxes: ['read-only', 'workspace-write'] };
}

/** @returns {{ approvalPolicy:string, sandbox:string }} */
export function resolvePolicy(ctx, { approval, sandbox } = {}) {
  const d = policyDefaults(ctx);
  return {
    approvalPolicy: d.approvals.includes(approval) ? approval : d.approvalPolicy,
    sandbox: d.sandboxes.includes(sandbox) ? sandbox : d.sandbox,
  };
}

/**
 * 工具中枢的工具要不要放行（中枢的工具不经 Codex 审批，由 bridge 自己问）。会话策略是 never 的直接放行。
 * @param {object} ctx 身份
 * @param {{ getGen:()=>any, send:(ev:object)=>void, signal:AbortSignal }} o
 * @param {{ namespace:string, tool:string, args:object, title?:string, detail?:string }} req
 * @returns {Promise<'once'|'always'|'deny'|'cancelled'>}
 */
export async function askTool(ctx, o, req) {
  const gen = o?.getGen?.();
  // strict（协作空间的「先问我」）：策略 never 也弹卡
  if (gen?.approvalPolicy === 'never' && req?.strict !== true) return 'once';
  return askToolCard(ctx, o, req);
}

/**
 * 挂在这一轮线程上的服务端请求处理器。返回的函数另带 onNotification(method, params)：这一轮的原始通知要转给它
 * （改文件审批的 diff、serverRequest/resolved 收卡都靠它）。这一轮收尾（gen.settled）时还挂着的卡一并收掉。
 * @param {object} ctx 身份
 * @param {{ getGen:()=>any, send:(ev:object)=>void, signal:AbortSignal, unattended?:boolean|(()=>boolean) }} o
 *   unattended：没有真人在等（定时任务 / agent-api）；不给就看 gen.unattended。为真时卡片 30 分钟没人答就拒掉并停下这一轮
 */
export function approvalHandler(ctx, o) {
  return approvalBridge(ctx, o);
}
