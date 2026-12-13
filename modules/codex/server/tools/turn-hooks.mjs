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

// 认领的轮（Codex 自己续跑）开工时按「不是真人发话」处理；之后认出它其实是用户在 Codex 里排队的那条（D9）时补一次：
// fn(ctx, gen)。只给会话协作、拉取请求这类「真人发话就清零计数」的用；开工回调本身不重跑。
const userTurns = new Set();
export function onCodexUserTurn(fn) { userTurns.add(fn); return () => userTurns.delete(fn); }
export function runUserTurn(ctx, gen) {
  for (const fn of userTurns) { try { fn(ctx, gen); } catch (e) { console.error('[codex] 真人发话钩子出错：', e?.message || e); } }
}

// 活的轮里一个改文件条目完成（补丁已经落盘）的那一刻：fn(ctx, gen, tool)，tool = { kind:'file_change', id, status:'completed', changes }。
// 由 agents/codex/stream.mjs 在映射到这个条目时同步调（bridge 开的轮与认领的续跑轮共用；历史条目不经过那里）。共用记忆的即时回执用
const fileChanges = new Set();
export function onCodexFileChange(fn) { fileChanges.add(fn); return () => fileChanges.delete(fn); }
export function runFileChange(ctx, gen, tool) {
  for (const fn of fileChanges) { try { fn(ctx, gen, tool); } catch (e) { console.error('[codex] 改文件钩子出错：', e?.message || e); } }
}

export function runTurnEnd(ctx, gen, info) {
  for (const fn of ends) {
    try { Promise.resolve(fn(ctx, gen, info)).catch((e) => console.error('[codex] 轮收尾钩子出错：', e?.message || e)); }
    catch (e) { console.error('[codex] 轮收尾钩子出错：', e?.message || e); }
  }
}
