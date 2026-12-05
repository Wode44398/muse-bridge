// 一轮的事件映射：协议客户端的回调 / 原始通知 → bridge SSE 事件（字段见方案第十五节，只加不改名）。

import path from 'node:path';

/** 原始通知里要单独转成 SSE 的那几种（其余由 turn.mjs 已映射成 text / reasoning / tool 等）。 */
export function notificationEvent(method, params, state) {
  switch (method) {
    case 'item/plan/delta':
      return { type: 'plan', itemId: params.itemId || '', delta: params.delta || '' };
    case 'turn/plan/updated':
      return { type: 'plan', explanation: params.explanation || '', plan: Array.isArray(params.plan) ? params.plan : [] };
    case 'turn/diff/updated': {
      const diff = String(params.diff || '');
      // 每次改文件都会推一份整轮的 diff，内容没变就不重发
      if (state.lastDiff === diff) return null;
      state.lastDiff = diff;
      return { type: 'diff', turnId: params.turnId || '', diff };
    }
    case 'item/commandExecution/outputDelta':
      return { type: 'command-output', itemId: params.itemId || '', delta: params.delta || '' };
    case 'thread/compacted':
      return { type: 'compacted', turnId: params.turnId || '' };
    case 'thread/settings/updated':
      return { type: 'settings', settings: params.threadSettings || null };
    case 'thread/goal/updated':
      return { type: 'goal', goal: params.goal || null };
    case 'thread/goal/cleared':
      return { type: 'goal', goal: null };
    case 'thread/queue/changed':
      return { type: 'queue' };
    case 'model/rerouted':
      return { type: 'model-rerouted', from: params.fromModel || '', to: params.toModel || '', reason: params.reason || null };
    case 'warning':
      return { type: 'warning', message: String(params.message || '') };
    case 'item/autoApprovalReview/started':
    case 'item/autoApprovalReview/completed':
      return { type: 'approval-review', phase: method.endsWith('started') ? 'started' : 'completed', review: params };
    default:
      return null;
  }
}

/**
 * runTurn 的回调集合。
 * @param {{ send:(ev:object)=>void, gen:any, cwd:string, artifacts:any, meta:object, onThread:(id:string)=>void }} o
 *   meta：session 事件里带的 model / effort / serviceTier / accountId
 */
export function streamCallbacks({ send, gen, cwd, artifacts, meta, onThread }) {
  const state = { acc: '', sessionSent: false, threadSeen: null, lastDiff: null };
  const callbacks = {
    onSession: (tid) => {
      state.sessionSent = true;
      state.threadSeen = tid;
      gen.sessionId = tid;
      try { onThread?.(tid); } catch {}
      send({ type: 'session', sessionId: tid, ...meta });
    },
    onTurnStarted: (turnId) => { gen.turnId = turnId; send({ type: 'turn', sessionId: gen.sessionId, turnId }); },
    onText: (d) => { state.acc += d; send({ type: 'text', text: d }); },
    onUsage: (contextUsage) => send({ type: 'context-usage', sessionId: gen.sessionId, contextUsage }),
    onCommentary: (d, m = {}) => send({ type: 'commentary', itemId: m.itemId || '', text: d }),
    onThinking: (d, m = {}) => send({ type: 'reasoning', itemId: m.itemId || '', summaryIndex: m.summaryIndex ?? 0, text: d }),
    onTool: (t) => {
      artifacts.noteTool(t);
      // Plan 模式的回答就是一份计划（plan item），正文为空：留着它当这一轮的结果
      if (t?.kind === 'todo' && typeof t.text === 'string' && t.text.trim()) state.planText = t.text;
      const publicTool = t?.kind === 'dynamic_tool' || t?.kind === 'bridge_tool' ? { ...t, contentItems: undefined } : t;
      send({ type: 'tool', tool: publicTool });
      // 改文件落盘 → fs 事件：打开中的文档预览实时跟盘（与 Claude 页同一事件形状）
      if (t?.kind === 'file_change' && t.status === 'completed') {
        for (const ch of (Array.isArray(t.changes) ? t.changes : [])) {
          const p = ch && ch.path ? String(ch.path) : '';
          if (p) send({ type: 'fs', path: path.isAbsolute(p) ? p : path.resolve(cwd, p) });
        }
      }
    },
    onNotification: (method, params) => {
      const ev = notificationEvent(method, params || {}, state);
      if (!ev) return;
      // Codex 的警告里常带服务器上号的 home 绝对路径：给成员看时换成占位
      if (ev.type === 'warning' && gen.home && gen.ctxKey !== 'admin') ev.message = ev.message.split(gen.home).join('<CODEX_HOME>');
      send(ev);
    },
  };
  return { callbacks, state };
}
