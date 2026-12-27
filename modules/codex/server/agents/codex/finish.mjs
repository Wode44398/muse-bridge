// 一轮的收尾：结果落 sidecar（会话列表与 owns() 的凭据）+ 发终态 SSE 事件。
// 首轮没正文也要落一条：sidecar 缺了，下一条消息会悄悄另开新线程。

import * as codexHist from '../../codex-history.mjs';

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
  const why = r.errorMsg || 'Codex 未生成最终答复';
  if (convId) {
    const stored = String(r.text || '').trim() ? `${r.text}\n\n*（任务失败：${why}）*` : `*（任务失败：${why}）*`;
    try { codexHist.appendTurn(convId, message, stored, histDir, meta); } catch {}
  }
  // limit：撞线且没自动换号（{ accountId, until, reason }），前端据此给「换号继续」（/api/codex/thread/migrate 后重发）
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
