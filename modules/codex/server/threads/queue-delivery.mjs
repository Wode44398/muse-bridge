// 同一条队列消息只能被撤回、编辑或转成插话中的一方取走。原生队列还可能自动出队，
// 因此依然必须检查 queue/delete 的 deleted，不能把 RPC 成功当成删除成功。
const changes = new WeakMap();
export async function withQueueItem(t, id, action) {
  let busy = changes.get(t.server);
  if (!busy) changes.set(t.server, busy = new Set());
  const key = t.sessionId + ':' + id;
  if (busy.has(key)) throw Object.assign(new Error('此消息正在处理'), { status: 409 });
  busy.add(key);
  try { return await action(); } finally { busy.delete(key); }
}

// 挂在本轮上，断开网页也照常执行。若本轮没有下一个步骤，原生队列自动接续。
export function waitForStep(turn, id, promote) {
  if (!turn || turn.done || !id) return;
  turn.stepMessages ??= new Map();
  turn.stepMessages.set(id, promote);
}

export function onStep(turn, method, item) {
  if (!turn.stepMessages?.size || !item?.type || item.type === 'userMessage') return;
  if (method !== 'item/started' && !(method === 'item/completed' && item.type !== 'agentMessage')) return;
  if (turn.promoting) return;
  turn.promoting = true;
  const batch = [...turn.stepMessages];
  (async () => {
    try {
      for (const [id, promote] of batch) {
        if (turn.done || turn.aborted) break;
        if (!turn.stepMessages.has(id)) continue;
        try { await promote(); }
        catch (e) { if (e?.status !== 409) console.warn('[codex] 插话转入队列失败', e.message); }
      }
    } finally { turn.promoting = false; }
  })();
}

// 消息先入队再中断，避免停止后请求失败丢失草稿。仅中断点击时的那一轮。
// 有的版本会自动接续，有的版本中断后暂停队列，后者需显式指定要启动的条目。
export async function interruptFor(t, id, turnId) {
  const { server, sessionId: threadId } = t;
  const active = () => server.activeTurnId(threadId);
  const { data = [] } = await server.request('thread/queue/list', { threadId, limit: 50 }, 10_000);
  const ids = data.map(q => q.id);
  if (!ids.includes(id)) return;
  if (ids[0] !== id) {
    await server.request('thread/queue/reorder', { threadId, queuedSubmissionIds: [id, ...ids.filter(x => x !== id)] }, 10_000);
  }
  if (turnId && active() === turnId) {
    await server.request('turn/interrupt', { threadId, turnId }, 10_000);
    for (let i = 0; i < 200 && active() === turnId; i++) await new Promise(resolve => setTimeout(resolve, 50));
    if (active() === turnId) throw new Error('中断超时，消息已保留在队列中');
  }
  if (!active()) {
    try { await server.request('thread/queue/start', { threadId, queuedSubmissionId: id }, 30_000); }
    catch (e) {
      const r = await server.request('thread/queue/list', { threadId, limit: 50 }, 10_000);
      if (r.data?.some(q => q.id === id)) throw e;
    }
  }
}
