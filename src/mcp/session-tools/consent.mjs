// 管会话里要用户点头的调用：工具中枢在审批层先弹卡的那几家用（Codex 的 SESSIONS_GROUP.mustAsk、Antigravity 的 mcp/approval.mjs）。
// 内核（runtime/session-family/manage.mjs）在「放宽权限类设置」「撤不回的操作」「替它把审批答成以后都允许 / 切到自动模式」时要确认；
// 审批层在调用之前看不出是放宽还是收紧、哪一家的回退撤不回，所以凡是动到权限类设置都问，删除、回退、那两种答法一律问。
// 这张卡就是用户的同意：工具里的 confirm 认「这次调用问过」。
// 不 import 任何模块：Antigravity 的 ACP 客户端单测也会加载它。

/** 权限类设置的键（四家共用的中性名）。 */
export const CONSENT_SETTINGS = Object.freeze(['permission_mode', 'access', 'away']);

/** 原工具名 + 它自己的参数：这次调用要不要先问用户。 */
export function consentNeeded(tool, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === 'manage_session') {
    const act = String(a.action ?? '').trim().toLowerCase();
    if (act === 'delete' || act === 'rewind') return true;
    return act === 'answer' && /^(always|auto)$/i.test(String(a.decision ?? '').trim());
  }
  if (tool === 'configure_session') {
    if (CONSENT_SETTINGS.some((k) => a[k] !== undefined)) return true;
    const st = a.settings && typeof a.settings === 'object' && !Array.isArray(a.settings) ? a.settings : null;
    return !!st && Object.keys(st).some((k) => CONSENT_SETTINGS.includes(k) && st[k] !== undefined);
  }
  return false;
}
