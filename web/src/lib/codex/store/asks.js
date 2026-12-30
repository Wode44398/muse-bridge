// 待你决定的审批与提问。并行的命令、派到模型中心的子智能体可能同时要批准，界面一次摆一张：先来的先摆，了结了露出下一张。
// th.asks 是全部，th.ask 永远是第一张。

export function pushAsk(th, ask) {
  const at = th.asks.findIndex((a) => a.qid === ask.qid);   // 重连会把同一张再发一次
  if (at >= 0) th.asks[at] = ask; else th.asks.push(ask);
  th.ask = th.asks[0];
}

export function dropAsk(th, qid) {
  th.asks = th.asks.filter((a) => a.qid !== qid);
  th.ask = th.asks[0] || null;
}

export function clearAsks(th) {
  th.asks = [];
  th.ask = null;
}
