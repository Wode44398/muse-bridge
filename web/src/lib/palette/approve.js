// 命令面板里原地批准一张审批卡（纯函数，node:test 直接测）。
// 行上写着哪张卡，批的就得是哪张：总览给了卡号就只认那一张，对不上时由调用方打开会话，不拿别的卡顶替。

const KIND = { permission: 'approve', question: 'question' };

/** 协作总览那一行的 need → 面板的口径。id / userOnly 有才带。 */
export function needOf(need) {
  return {
    kind: KIND[need?.kind] || 'other', what: need?.text || '', mono: !!need?.mono,
    ...(need?.id ? { id: need.id } : {}), ...(need?.userOnly ? { userOnly: true } : {}),
  };
}

/** 能不能在面板里直接给「批准 / 拒绝」。只能用户本人答的卡经操作接口答不了，只给「打开」。 */
export const canApprove = (s) => s?.st === 'need' && s.need?.kind === 'approve' && !s.need.userOnly;

/** chat.pending 的清单里，行上那张审批卡是哪一项；没有回 null。没有卡号（旧服务端）时取第一张。 */
export function pickApproval(pending, need) {
  if (need?.userOnly) return null;
  const id = need?.id || '';
  return (pending || []).find((p) => p && (p.kind === 'approval' || p.type === 'approval') && (!id || p.id === id)) || null;
}

/** chat.answer 用的 id。Antigravity 的编号是每个进程各数各的，不带会话会答到别的会话那张同号卡上。 */
export const answerId = (s, card) => (s.agent === 'agy' ? `${s.id}:${card.id}` : card.id);
