import { relayOfGen, relayDigest } from '../tools/relay-text.mjs';

/** 这一轮到此刻换过几次号（事件）。 */
export const switchesOf = (gen) => (gen.events || []).filter((e) => e.type === 'account-switch');

// 用最后一次整轮差异弥补代码模式下缺少的改文件事件。限制侧车体积，工具输出始终按需从原记录取。
// state.saved：前半段已经单独落过侧车（撞限额时还有排队消息，agents/codex.mjs），这里只记后半段的
export function turnRecord(gen, state, model) {
  const { saved } = state, whole = state.lastDiff || '', diff = saved && whole.startsWith(saved.diff) ? whole.slice(saved.diff.length) : whole;
  const head = saved ? null : relayOfGen(gen);
  const relayed = gen.events?.findLast(e => e.type === 'relay' && e.source?.kind === 'report');
  const report = relayed ? { text: relayDigest(relayed.text), during: true }
    : head?.source?.kind === 'report' ? { text: head.digest } : undefined;
  // 这一轮换过号：重开对话时还说得出换到了哪个号、因为什么（进沙箱的成员另带从谁的换到谁的）
  const switches = switchesOf(gen).slice(saved?.switches || 0)
    .map(({ to, reason, because, crossed, chose, back, own, label }) => (reason === 'member' ? { to, because, crossed, chose, back, own, label } : { to, reason }));
  return {
    at: Date.now(), turnId: gen.continues || gen.rootTurnId || gen.turnId || '', model: model || gen.collabModel || '', report, ...(switches.length ? { switches } : {}),
    ...(diff ? (diff.length <= 262144 ? { diff } : { incomplete: true }) : {}),
  };
}
