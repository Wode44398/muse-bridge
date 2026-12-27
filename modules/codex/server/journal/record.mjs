import { relayOfGen, relayDigest } from '../tools/relay-text.mjs';

// 用最后一次整轮差异弥补代码模式下缺少的改文件事件。限制侧车体积，工具输出始终按需从原记录取。
export function turnRecord(gen, state, model) {
  const diff = state.lastDiff;
  const head = relayOfGen(gen);
  const relayed = gen.events?.findLast(e => e.type === 'relay' && e.source?.kind === 'report');
  const report = relayed ? { text: relayDigest(relayed.text), during: true }
    : head?.source?.kind === 'report' ? { text: head.digest } : undefined;
  // 进沙箱的成员这一轮换过号：重开对话时还说得出从谁的换到了谁的
  const switches = (gen.events || []).filter((e) => e.type === 'account-switch' && e.reason === 'member').map(({ to, because, crossed, chose, back, own, label }) => ({ to, because, crossed, chose, back, own, label }));
  return {
    at: Date.now(), turnId: gen.rootTurnId || gen.turnId || '', model: model || gen.collabModel || '', report, ...(switches.length ? { switches } : {}),
    ...(diff ? (diff.length <= 262144 ? { diff } : { incomplete: true }) : {}),
  };
}
