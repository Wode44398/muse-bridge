// Codex 页的三档权限（审批策略 + 沙箱）。前端选择器那份在 web/src/lib/codex/store/catalog.svelte.js PERMS，两边一致。
// 会话管理的 permission_mode 用同一套 id（ask / auto / full），存在侧车的 relayPermission 里，只管 bridge 发起的轮。

export const PERMS = Object.freeze({
  ask: Object.freeze({ approvalPolicy: 'untrusted', sandbox: 'read-only' }),
  auto: Object.freeze({ approvalPolicy: 'on-request', sandbox: 'workspace-write' }),
  full: Object.freeze({ approvalPolicy: 'never', sandbox: 'danger-full-access' }),
});
export const PERM_ORDER = Object.freeze(['ask', 'auto', 'full']);
const BY_APPROVAL = { untrusted: 'ask', 'on-request': 'auto', never: 'full' };

/** 审批策略 + 沙箱 → 档；组合对不上三档的按审批策略归档，都没有 null。 */
export function permOf({ approvalPolicy, sandbox } = {}) {
  if (!approvalPolicy && !sandbox) return null;
  return PERM_ORDER.find((k) => PERMS[k].approvalPolicy === approvalPolicy && PERMS[k].sandbox === sandbox) || BY_APPROVAL[approvalPolicy] || null;
}
