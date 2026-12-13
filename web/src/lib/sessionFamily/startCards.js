// 「Claude 发起新会话」那一段（SessionStartCards.svelte）怎么分：哪些行进派出卡、哪些留在提议卡、哪些是工具行、组头怎么说（纯函数，无 rune、无 i18n，node:test 直接测）。
//
// 一段连续的 start_session，每次调用一项 entry = { tool, p, link }：
//   p     卡片台账里对上的卡（sessionFamily.proposalForTool）或「直接开始」档自动开的别家会话（autoStartForTool），没有为 null
//   link  没卡时，按 toolUseId 对上的开出来的会话 { agent, child, title }（sessionFamily.spawnedForTool），没有为 null
// 分法（全 agent 协作第二批：按行拆成两张）——
//   派出卡  开成了的：卡片「已开始」，或没卡、但对得上一条带子会话的链接
//   提议卡  其余的卡（offer 待选、提议待开、进行中、结束），文字与结构由组件照旧画
//   工具行  没卡、也对不上链接的；带 proposal_id 的那次（offer 选了新会话后补说明）卡就在同一段里，不再重复成工具行
//   先后    工具行（前）→ 派出卡 → 提议卡 → 工具行（后）；卡组的位置 = 第一张卡或第一行派出
// offer 留在这里做 / 没作答 / 被停下 / 忽略了的，不画卡、退回工具行（官方 kept_here 不画卡）。

const ROW_ONLY = new Set(['kept_here', 'unanswered', 'superseded']);
/** 这张卡画不画成卡。 */
export const cardOf = (p) => !!p && !(p.kind === 'offer' && (ROW_ONLY.has(p.status) || p.status === 'dismissed'));

/** → { cards, outs, before, after, cardIds }：cards = 提议卡里的卡（不含已开始的），outs / before / after = entry 的数组。 */
export function splitStart(entries) {
  const list = entries || [];
  const cardIds = new Set(list.filter((e) => cardOf(e.p)).map((e) => e.p.id));
  const rowOnly = (e) => !cardOf(e.p) && !(e.tool && e.tool.input && e.tool.input.proposal_id && cardIds.has(e.tool.input.proposal_id));
  const isOut = (e) => (cardOf(e.p) && e.p.status === 'started') || (rowOnly(e) && !!(e.link && e.link.child));
  const isRow = (e) => rowOnly(e) && !isOut(e);
  const first = list.findIndex((e) => cardOf(e.p) || isOut(e));
  return {
    cards: list.filter((e) => cardOf(e.p) && e.p.status !== 'started').map((e) => e.p),
    outs: list.filter(isOut),
    before: list.filter((e, i) => isRow(e) && (first < 0 || i < first)),
    after: first < 0 ? [] : list.filter((e, i) => isRow(e) && i > first),
    cardIds,
  };
}

/**
 * 提议卡的组头说哪一种（组件按它挑原来那几句，项目对话里换成讨论串的说法）：
 *   'count'  两张及以上：「{n} 个建议任务」/「{n} 条讨论串」，n = 提议卡里的张数（已开始的不算）
 *   'ask'    只剩一张、是还在等用户选的 offer：「单独开一个会话来做？」/「开一条讨论串来做？」
 *   'one'    其余：「新会话」/「讨论串」
 */
export function headKind(cards) {
  const list = cards || [];
  if (list.length > 1) return 'count';
  const one = list.length === 1 ? list[0] : null;
  return one && one.kind === 'offer' && one.status === 'pending' ? 'ask' : 'one';
}

/**
 * 派出卡的行：[{ agent, sessionId, title, hint: { busy, pending } }]，照调用的先后（交给 relayCore.outItem）。
 *   titleOf(会话 id, 卡上 / 链接上的标题)：显示用的标题（侧栏里的名字优先）；busyOf(agent, id)、pendingOf(agent, id)：页面自己知道的状态
 * 卡上 kind 为 'peer' 的是别家会话（直接开始档自动开的），其余卡是 Claude 自己的子会话。
 */
export function outRowsOf(outs, { titleOf = (id, t) => t, busyOf = () => false, pendingOf = () => false } = {}) {
  return (outs || []).map((e) => {
    const agent = e.p ? (e.p.kind === 'peer' ? e.p.agent : 'claude') : (e.link.agent || 'claude');
    const id = String((e.p ? e.p.child : e.link.child) || '');
    const fallback = String((e.p ? e.p.title : e.link.title) || '');
    return { agent, sessionId: id, title: titleOf(id, fallback) || fallback, hint: { busy: !!busyOf(agent, id), pending: !!pendingOf(agent, id) } };
  });
}
