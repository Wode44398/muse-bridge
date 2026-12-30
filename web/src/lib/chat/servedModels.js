// 收轮对账时补上子 agent 实际答话的型号。它只写在子 agent 自己的转录里，而转录比收尾帧晚落盘约 100 毫秒：
// 最后一刻才答完的那几个，直播时读不到，之后也没有别的帧来补；消息指纹又不看这一项，整条不会换成记录里的那份。
// 只补空的，别的字段一概不动。

const taskTools = (m) => ((m && m.segments) || []).flatMap((s) => (s && s.kind === 'tools' ? s.tools || [] : [])).filter((t) => t && t.id && t.task);

// have = 屏上的消息（就地补）；next = 服务端记录；前 n 条已逐条对上。返回有没有补到东西。
export function fillServedModels(have, next, n) {
  let changed = false;
  for (let k = 0; k < n; k++) {
    const known = new Map(taskTools(next[k]).map((t) => [t.id, t.task]));
    if (!known.size) continue;
    for (const { id, task } of taskTools(have[k])) {
      const from = known.get(id);
      if (!from) continue;
      if (from.servedModel && !task.servedModel) { task.servedModel = from.servedModel; changed = true; }
      const served = new Map((from.progress || []).filter((e) => e && e.agentId && e.servedModel).map((e) => [e.agentId, e.servedModel]));
      const missing = (e) => !!e && !e.servedModel && served.has(e.agentId);
      if (!(task.progress || []).some(missing)) continue;
      task.progress = task.progress.map((e) => (missing(e) ? { ...e, servedModel: served.get(e.agentId) } : e));
      changed = true;
    }
  }
  return changed;
}
