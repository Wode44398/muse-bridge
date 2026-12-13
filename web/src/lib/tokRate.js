// 输出速度（tok/s）的显示口径。数由服务端 runtime/tok-rate.mjs 算好随事件下发：
//   · 主线程 m.rate = { tps, live, avg }：tps 是当前这条 API 消息的速度（流到一半是粗估，收尾改真值），
//     live = 此刻正在出字，avg = 本轮已结束消息的平均（不含首字前等待）；
//   · 子 agent task.rate / 工作流 agent 记录的 rate = { tps, avg, out, live }：读它们自己的转录算，
//     含首字前等待——同一个模型会比主线程低一点；
//   · 工作流 task.rate = { tps, avg, peak, out, step, series }：tps 是最近 12 秒所有 agent 合起来的吞吐，
//     avg 是全程均值，series 是逐桶吞吐（曲线用）。
// 开关在设置里（prefs.tokRate，这台设备），默认关。

/** tok/s 数字 → 显示文本：<10 留一位小数（本机小模型 6.4），<1000 取整，再往上写成 1.4k。 */
export function fmtTps(v) {
  const n = Number(v);
  if (!(n > 0)) return '';
  if (n < 9.95) return n.toFixed(1);
  if (n < 999.5) return String(Math.round(n));
  if (n < 9950) return (n / 1000).toFixed(1) + 'k';
  return Math.round(n / 1000) + 'k';
}

/** 一个 agent 显示哪个数：均值优先——逐条消息的速度含首字前等待，短消息偏低、跳得厉害。 */
export function agentTps(r) {
  if (!r || typeof r !== 'object') return 0;
  return Number(r.avg) > 0 ? Number(r.avg) : Number(r.tps) > 0 ? Number(r.tps) : 0;
}

/** 工作流聚合显示哪个数：在跑看最近的吞吐，跑完看全程均值。 */
export function flowTps(r, running) {
  if (!r || typeof r !== 'object') return 0;
  const v = running ? Number(r.tps) : Number(r.avg);
  return v > 0 ? v : 0;
}

/** 曲线点：series 后面接上现值（在跑时），不够两个点就不画。 */
export function sparkValues(r, running) {
  const s = r && Array.isArray(r.series) ? r.series.filter((v) => Number.isFinite(v)) : [];
  const v = running && r && Number(r.tps) >= 0 ? [...s, Number(r.tps) || 0] : s;
  return v.length >= 3 ? v : [];
}
