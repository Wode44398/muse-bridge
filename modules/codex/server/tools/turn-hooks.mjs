// 一轮开跑 / 收尾时各组要做的事（会话协作：真人发话清零连续唤醒、收尾后补送攒着的汇报；拉取请求：清零自动修复计数、
// 从回复里认 <pr-created>；电脑：记下这个会话连哪台）。组在自己的文件里登记，agents/codex.mjs 经 tools/index.mjs 调。

const starts = new Set();
const ends = new Set();

/** fn(ctx, gen, { relay }) ：relay = 这一轮是 bridge 转来的消息开的。 */
export function onCodexTurnStart(fn) { starts.add(fn); return () => starts.delete(fn); }
/** fn(ctx, gen, { text, status }) */
export function onCodexTurnEnd(fn) { ends.add(fn); return () => ends.delete(fn); }

export function runTurnStart(ctx, gen, info) {
  for (const fn of starts) { try { fn(ctx, gen, info); } catch (e) { console.error('[codex] 轮开跑钩子出错：', e?.message || e); } }
}

export function runTurnEnd(ctx, gen, info) {
  for (const fn of ends) {
    try { Promise.resolve(fn(ctx, gen, info)).catch((e) => console.error('[codex] 轮收尾钩子出错：', e?.message || e)); }
    catch (e) { console.error('[codex] 轮收尾钩子出错：', e?.message || e); }
  }
}
