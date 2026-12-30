// 一轮的事件映射：协议客户端的回调 / 原始通知 → bridge SSE 事件（字段见方案第十五节，只加不改名）。

import path from 'node:path';
import { recordStep } from '@bridge/core/collab/step.mjs';   // 协作在跑表的「最近一步」（O(1)，推送由协作内核限频）
import { runFileChange } from '../../tools/turn-hooks.mjs';
import { turnUsageMeter } from '../../codex-usage.mjs';
import { codexStepMeta } from './step-act.mjs';   // 最近一步的结构化活动 { act, obj }（前端落地方案 S2）

// 一个工具条目 → 在跑表里的一句话（只取看得懂的那一点，不带输出）
export function codexStepText(t) {
  if (!t || typeof t !== 'object') return '';
  switch (t.kind) {
    case 'command': return `运行：${String(t.command || '').replace(/\s+/g, ' ')}`;
    case 'file_change': { const p = Array.isArray(t.changes) && t.changes[0] ? String(t.changes[0].path || '') : ''; return p ? `改文件：${path.basename(p)}${t.changes.length > 1 ? ` 等 ${t.changes.length} 个` : ''}` : '改文件'; }
    case 'mcp': return `${t.server || 'mcp'}.${t.tool || ''}`;
    case 'dynamic_tool': case 'bridge_tool': if (t.namespace === 'bridge_agents') return '子 agent'; return String(t.tool || t.name || '工具');
    case 'web_search': return `搜索：${t.query || ''}`;
    case 'todo': return '更新计划';
    case 'collab_agent': case 'subagent': return '子 agent';
    case 'image_generation': return '生成图片';
    case 'image_view': return '看图';
    case 'review': return '代码审查';
    case 'compaction': return '压缩上下文';
    default: return String(t.kind || '工具');
  }
}

/** 原始通知里要单独转成 SSE 的那几种（其余由 turn.mjs 已映射成 text / reasoning / tool 等）。 */
export function notificationEvent(method, params, state) {
  switch (method) {
    case 'item/plan/delta':
      return { type: 'plan', itemId: params.itemId || '', delta: params.delta || '' };
    case 'turn/plan/updated':
      return { type: 'plan', explanation: params.explanation || '', plan: Array.isArray(params.plan) ? params.plan : [] };
    case 'turn/diff/updated': {
      // 答完提问、换号后续上的是 Codex 的新一轮，它的 diff 从头算起：接在之前那几段后面
      const diff = (state.diffBase || '') + String(params.diff || '');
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

// 派外部子智能体的调用：开跑时 ext-agents/run.mjs 自己发了子智能体那一行，这里不再画成工具；没派成的照工具失败画
const agentCall = (t, events) => t?.kind === 'bridge_tool' && t.namespace === 'bridge_agents'
  && (t.success !== false || events.some((e) => e.type === 'tool' && e.tool.kind === 'subagent' && e.tool.id === t.id));

/**
 * runTurn 的回调集合。
 * @param {{ send:(ev:object)=>void, gen:any, cwd:string, artifacts:any, meta:object, onThread:(id:string)=>void, ctx?:object }} o
 *   meta：session 事件里带的 model / effort / serviceTier / accountId；
 *   quiet(itemId)：这条中途消息已经画成提问卡了，正文不再发；
 *   ctx：这一轮的身份——改文件条目完成时交给 onCodexFileChange 的钩子（共用记忆的即时回执）；不给就不调
 */
export function streamCallbacks({ send, gen, cwd, artifacts, meta, onThread, ctx = null, quiet = null }) {
  const state = { acc: '', sessionSent: false, threadSeen: null, lastDiff: null };
  const measure = turnUsageMeter(gen.startedAt);
  let turnUsage;
  // 协作在跑表：这一轮所用型号（认领 Codex 自己续跑的轮时 meta 不带型号，就不记）
  try { if (meta && meta.model) gen.collabModel = String(meta.model); } catch {}
  const callbacks = {
    onSession: (tid) => {
      state.sessionSent = true;
      state.threadSeen = tid;
      gen.sessionId = tid;
      try { onThread?.(tid); } catch {}
      send({ type: 'session', sessionId: tid, ...meta });
    },
    onTurnStarted: (turnId) => {
      gen.turnId = turnId;
      if (!state.resumed) gen.rootTurnId = '';
      send({ type: 'turn', sessionId: gen.sessionId, turnId, ...(state.resumed ? { resumed: true } : {}), ...(gen.continues ? { root: gen.continues } : {}) });
      state.resumed = false;
    },
    onText: (d, m = {}) => { state.acc += d; send({ type: 'text', ...(m.itemId ? { itemId: m.itemId } : {}), text: d }); recordStep(gen, 'write', null, gen.ctxKey); },
    onUsage: (contextUsage) => send({ type: 'context-usage', sessionId: gen.sessionId, contextUsage, turnUsage }),
    onCommentary: (d, m = {}) => send({ type: 'commentary', itemId: m.itemId || '', text: d }),
    onMidMessage: (d, m = {}) => {
      if (quiet?.(m.itemId)) return;
      send({
        type: 'mid-message', itemId: m.itemId || '', text: d,
        ...(m.phase ? { phase: m.phase } : {}),
        ...(m.delivery ? { delivery: m.delivery } : {}),
        ...(Array.isArray(m.questions) && m.questions.length ? { questions: m.questions } : {}),
        ...(m.replace ? { replace: true } : {}),
      });
      recordStep(gen, 'write', null, gen.ctxKey);
    },
    onSteer: (s) => { if (s?.text || s?.attachments?.length) send({ type: 'steer', id: s.id || '', text: s.text, attachments: s.attachments }); },
    onThinking: (d, m = {}) => { send({ type: 'reasoning', itemId: m.itemId || '', summaryIndex: m.summaryIndex ?? 0, text: d }); recordStep(gen, 'think', null, gen.ctxKey); },
    onTool: (t) => {
      artifacts.noteTool(t);
      // Plan 模式的回答就是一份计划（plan item），正文为空：留着它当这一轮的结果
      if (t?.kind === 'todo' && typeof t.text === 'string' && t.text.trim()) state.planText = t.text;
      const own = agentCall(t, gen.events || []);
      const publicTool = t?.kind === 'dynamic_tool' || t?.kind === 'bridge_tool' ? { ...t, contentItems: undefined } : t;
      if (!own) send({ type: 'tool', tool: publicTool });
      if (t && t.status !== 'completed') recordStep(gen, 'tool', codexStepText(t), gen.ctxKey, codexStepMeta(t));
      // 改文件落盘 → fs 事件：打开中的文档预览实时跟盘（与 Claude 页同一事件形状）
      if (t?.kind === 'file_change' && t.status === 'completed') {
        for (const ch of (Array.isArray(t.changes) ? t.changes : [])) {
          const p = ch && ch.path ? String(ch.path) : '';
          if (p) send({ type: 'fs', path: path.isAbsolute(p) ? p : path.resolve(cwd, p) });
        }
        // 补丁已经落盘的这一刻（活的轮才经过这里：通知只派给在跑的轮，恢复线程时不重放历史）：交给轮边界钩子，共用记忆据此即时报回执
        if (ctx) { try { runFileChange(ctx, gen, t); } catch {} }
      }
    },
    onNotification: (method, params) => {
      // 原始通知先于 onUsage，保留整轮快照仅供直播，避免把它混进持久化的上下文窗口数据。
      if (method === 'thread/tokenUsage/updated') state.turnUsage = turnUsage = measure(params.tokenUsage);
      const ev = notificationEvent(method, params || {}, state);
      if (!ev) return;
      // Codex 的警告里常带服务器上号的 home 绝对路径：给成员看时换成占位
      if (ev.type === 'warning' && gen.home && gen.ctxKey !== 'admin') ev.message = ev.message.split(gen.home).join('<CODEX_HOME>');
      send(ev);
    },
  };
  // 提问有了答复、换号接着跑，要续 Codex 的下一轮：对外还是同一轮，编号认第一段的（回退、侧车都按它）
  const resume = () => {
    gen.rootTurnId ||= gen.turnId;
    state.resumed = true;
    const diff = state.lastDiff || '';
    state.diffBase = diff && !diff.endsWith('\n') ? diff + '\n' : diff;
  };
  return { callbacks, state, resume };
}
