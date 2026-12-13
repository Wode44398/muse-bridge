// 演出模式下给每条 SSE 连接编号、给每个事件编序号（标准 SSE 的 `id:` 行，值为「连接 id:序号」）。
// 录制器出帧前要确认「这个视口已经把服务端发出的事件全收下并画完了」：服务端在 /api/stage/clock 的回执里报各连接的
// 最后序号，前端 window.__stage.applied 报自己已应用到哪；两边对上才出帧。
//
// 连接一建立就先发一行只有 id 的空事件（序号 0）：前端据此立刻知道有这条连接，否则连接建好、第一个事件还在路上时，
// 录制器会以为这个视口没有要等的连接。不认识 id 行的解析器会忽略它，没有数据的帧本来也不派发。

const conns = new Map();   // res -> { id, seq, closedAt }
const byId = new Map();    // id -> entry
let n = 0;

export function open(res) {
  const e = { id: 'c' + (++n), seq: 0, closedAt: 0 };
  conns.set(res, e);
  byId.set(e.id, e);
  res.on('close', () => { e.closedAt = Date.now(); conns.delete(res); });
  try { res.write(`id: ${e.id}:0\n\n`); } catch { /* 连接已断 */ }
}

/** 把一个事件对象编成一帧（带不带 id 行看这条连接是不是登记过）。 */
export function frame(res, obj) {
  const e = conns.get(res);
  const data = `data: ${JSON.stringify(obj)}\n\n`;
  if (!e) return data;
  e.seq++;
  return `id: ${e.id}:${e.seq}\n${data}`;
}

/** 各连接眼下的最后序号；刚关掉的（60 秒内）也报，录制器那边可能还没察觉它关了。 */
export function snapshot() {
  const out = {};
  const now = Date.now();
  for (const [id, e] of byId) {
    if (e.closedAt && now - e.closedAt > 60_000) { byId.delete(id); continue; }
    out[id] = e.seq;
  }
  return out;
}
