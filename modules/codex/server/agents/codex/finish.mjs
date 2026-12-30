// 一轮的收尾：结果落 sidecar（会话列表与 owns() 的凭据）+ 发终态 SSE 事件。
// 首轮没正文也要落一条：sidecar 缺了，下一条消息会悄悄另开新线程。

import * as codexHist from '../../codex-history.mjs';

// 哪个号因为什么没跑成：接着跑时要说得出原因，重开对话时提醒里还给得出「切换账号继续」
const stuckOf = (limit) => (limit?.accountId ? { accountId: limit.accountId, why: limit.kind || 'limit', ...(limit.until ? { until: limit.until } : {}) } : null);
const failedText = (text, why) => [String(text || '').trim() ? text : '', `*（任务失败：${why}）*`].filter(Boolean).join('\n\n');

/** 没跑成的一轮落侧车（不发事件）。 */
export function recordFailed({ histDir, convId, message, result: r, meta }) {
  const why = r.errorMsg || 'Codex 未生成最终答复', stuck = stuckOf(r.limit);
  if (meta?.record) Object.assign(meta.record, { status: 'error' }, stuck ? { stuck } : {});
  if (convId) { try { codexHist.appendTurn(convId, message, failedText(r.text, why), histDir, meta); } catch {} }
  return why;
}

/** 跟着一起没跑成的排队消息（adopt.mjs 交接来的）落侧车，一条一轮，和 Codex 历史里的先后、条数一致：回退按条数截。 */
export function recordQueued(list, { threadId, histDir, result: r }) {
  for (const m of list) recordFailed({ histDir, convId: threadId, message: m.text, result: { ...r, text: '' }, meta: { record: { at: Date.now(), turnId: m.turnId }, userAttachments: m.attachments } });
}

/**
 * @param {{ send:Function, histDir:string|undefined, convId:string|null, message:string, result:any,
 *           attachments:object[], meta:object }} o  meta：appendTurn 的 meta（项目、标题、附件、上下文用量）
 */
export function finishTurn({ send, histDir, convId, message, result: r, attachments, meta }) {
  if (meta?.record) meta.record.status = r.status === 'interrupted' ? 'stopped' : r.status === 'completed' && !r.isError && String(r.text || '').trim() ? 'done' : 'error';
  const usage = r.usage || undefined;
  if (r.status === 'completed' && !r.isError && String(r.text || '').trim()) {
    if (convId) { try { codexHist.appendTurn(convId, message, r.text || '', histDir, meta); } catch {} }
    send({ type: 'done', result: r.text || '', status: 'completed', isError: false, cost: 0, sessionId: convId, usage, attachments });
    return;
  }
  if (r.status === 'interrupted') {
    const stored = String(r.text || '').trim() ? `${r.text}\n\n*（任务已停止）*` : '*（任务已停止，尚未生成最终答复）*';
    if (convId) { try { codexHist.appendTurn(convId, message, stored, histDir, meta); } catch {} }
    send({ type: 'interrupted', result: r.text || '', status: 'interrupted', sessionId: convId, usage, attachments });
    return;
  }
  const why = recordFailed({ histDir, convId, message, result: r, meta });
  // limit：撞线且没自动换号（{ accountId, until, reason }），前端据此给「切换账号继续」（/api/codex/thread/migrate 后带 codexContinue 接着跑）
  // said：原因是 bridge 自己说的整句话，不再套一层
  send({ type: 'error', status: r.status || 'failed', message: (r.said ? '' : 'Codex 调用失败：') + why, result: r.text || '', sessionId: convId, attachments, ...(r.limit ? { limit: r.limit } : {}) });
}

/** 中途断开 / 崩溃：已流出的部分落进历史；连线程 id 都没有就无处可落（那时界面上也什么都没显示）。 */
export function finishCrashed({ send, histDir, convId, message, partial, meta, error }) {
  if (meta?.record) meta.record.status = 'error';
  if (convId) {
    const stored = String(partial || '').trim() ? partial + '\n\n*（连接中断，回答到此截断）*' : '*（连接中断，尚未生成答复）*';
    try { codexHist.appendTurn(convId, message, stored, histDir, meta); } catch {}
  }
  send({ type: 'error', message: 'Codex 调用失败：' + String(error?.message ?? error) });
}
