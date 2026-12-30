import { onStep } from '../threads/queue-delivery.mjs';
import { imageAttachments } from '../agents/codex/followup.mjs';
// 一轮对话：thread/start|resume -> turn/start -> item/* 通知映射成 bridge 回调 -> turn/completed。
// 进程与 JSON-RPC 在 client.mjs；线程参数（工具、指令、MCP）由调用方备好传进来，这里只管起线程、跑一轮和事件映射。

import { effortValue } from './efforts.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { normalizeContextUsage } from '../codex-usage.mjs';
import { AppServerClient, isMethodNotFound, messageOf } from './client.mjs';
import { bodyKey } from '../prompt/body-key.mjs';
import { AgentLive } from '../subagents/live.mjs';
import { isBridgeNamespace, bridgeToolEvent } from './bridge-tool-event.mjs';
import { RELAY_NOTE } from '../tools/relay-text.mjs';

function workDirOf(cwd) {
  const dir = cwd || os.homedir();
  return existsSync(dir) ? dir : os.homedir();
}

/**
 * 往 workspaceWrite 策略里并几个可写根（协作空间的共用记忆目录在工作目录外时，collab-memory.mjs 给）。
 * 依据 app-server v2 协议（codex-cli 0.173.0-alpha.4.1 generate-ts 核实）：SandboxPolicy 的 workspaceWrite 形如
 * { type:'workspaceWrite', writableRoots: AbsolutePathBuf[], networkAccess, excludeTmpdirEnvVar, excludeSlashTmp }。
 * 不是 workspaceWrite、或要并的都已经在里面 → null（不用带）。其余字段原样保留。
 */
export function withWritableRoots(policy, roots) {
  if (!policy || policy.type !== 'workspaceWrite' || !Array.isArray(roots) || !roots.length) return null;
  const fold = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  const cur = Array.isArray(policy.writableRoots) ? policy.writableRoots.slice() : [];
  const have = new Set(cur.map(fold));
  let added = false;
  for (const r of roots) {
    if (typeof r !== 'string' || !path.isAbsolute(r) || have.has(fold(r))) continue;
    have.add(fold(r));
    cur.push(path.resolve(r));
    added = true;
  }
  return added ? { ...policy, writableRoots: cur } : null;
}

// 合并后比原始多出来的那几个可写根 → 规整后的键（排序、Windows 下不分大小写）；没多出来 → ''
const MAX_ADDED_PER_THREAD = 20;
const MAX_ADDED_THREADS = 2000;
const foldRoot = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
function addedRootsKey(base, merged) {
  if (!merged) return '';
  const had = new Set((Array.isArray(base?.writableRoots) ? base.writableRoots : []).map(foldRoot));
  return merged.writableRoots.map(foldRoot).filter((r) => !had.has(r)).sort().join('|');
}

/**
 * 线程载入时 Codex 回包给的 workspaceWrite 策略 → { raw, present }：raw = 扣掉「我们并进去过的目录」（ours，规整后的路径集合）之后的原始策略；
 * present = 回包里还含着的我们的目录（规整后、排好序、用 | 连起来，同 addedRootsKey 的键）。回包里没有我们的目录时 raw 就是回包原样。
 * 只扣 ours 里记下的那几个；用户自己配进 writableRoots 的目录要是恰好和其中某个相同（极少见），也会被扣掉——
 * 协作空间开着时我们每轮会再并回去，空间关掉之后它才不再可写。
 */
export function stripOurRoots(actual, ours) {
  const roots = Array.isArray(actual?.writableRoots) ? actual.writableRoots : [];
  if (!ours || !ours.size || !roots.length) return { raw: actual, present: '' };
  const keep = [];
  const present = new Set();
  for (const r of roots) {
    let f = '';
    try { f = foldRoot(r); } catch { f = ''; }
    if (f && ours.has(f)) present.add(f); else keep.push(r);
  }
  if (!present.size) return { raw: actual, present: '' };
  return { raw: { ...actual, writableRoots: keep }, present: [...present].sort().join('|') };
}

/** 沙箱档（thread 参数的写法）→ turn/start 的 sandboxPolicy。 */
export function sandboxPolicyOf(mode) {
  if (mode === 'read-only') return { type: 'readOnly' };
  if (mode === 'workspace-write') return { type: 'workspaceWrite' };
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
  return null;
}

export { effortValue };

export function toolEvent(item) {
  if (!item || typeof item !== 'object') return null;
  switch (item.type) {
    case 'commandExecution':
      return {
        kind: 'command', id: item.id, status: item.status, command: item.command,
        output: item.aggregatedOutput, exitCode: item.exitCode,
        commandActions: Array.isArray(item.commandActions) ? item.commandActions : [],
        durationMs: item.durationMs ?? null, cwd: item.cwd ?? null,
      };
    case 'fileChange':
      return { kind: 'file_change', id: item.id, status: item.status, changes: item.changes };
    case 'dynamicToolCall':
      // 工具中枢（bridge / bridge_*）的调用单独成一种：前端按命名空间 + 工具画步骤，不暴露 contentItems
      if (isBridgeNamespace(item.namespace)) return bridgeToolEvent(item);
      return {
        kind: 'dynamic_tool', id: item.id, status: item.status,
        tool: item.tool, namespace: item.namespace, success: item.success,
        contentItems: Array.isArray(item.contentItems) ? item.contentItems : [],
      };
    case 'mcpToolCall':
      return {
        kind: 'mcp', id: item.id, status: item.status, server: item.server,
        tool: item.tool, arguments: item.arguments, result: item.result, error: item.error,
      };
    case 'webSearch':
      return { kind: 'web_search', id: item.id, query: item.query, action: item.action };
    case 'plan':
      return { kind: 'todo', id: item.id, text: item.text };
    case 'collabAgentToolCall':
      return {
        kind: 'collab_agent', id: item.id, status: item.status, tool: item.tool, prompt: item.prompt ?? null,
        receiverThreadIds: Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [],
      };
    case 'subAgentActivity':
      return { kind: 'subagent', id: item.id, agentThreadId: item.agentThreadId, agentPath: item.agentPath, activity: item.kind };
    case 'imageView':
      return { kind: 'image_view', id: item.id, path: item.path };
    case 'imageGeneration':
      // 只给落盘路径：result 可能是整张图的 base64，不往事件流里塞。开始时也会来一次（status in_progress、没路径），
      // 前端拿它摆「正在生成」的占位卡；failure 只在没生成出来时带（目前只有 usageLimitExceeded 一种）
      return { kind: 'image_generation', id: item.id, status: item.status, path: item.savedPath ?? null, ...(item.failure ? { failure: item.failure } : {}) };
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return { kind: 'review', id: item.id, phase: item.type === 'enteredReviewMode' ? 'enter' : 'exit', review: item.review };
    case 'contextCompaction':
      return { kind: 'compaction', id: item.id };
    default:
      return null;
  }
}

function formatAsyncQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) return '';
  return questions.map((q) => {
    const title = String(q?.title || '').trim();
    const opts = Array.isArray(q?.options) ? q.options.map((o) => String(o || '').trim()).filter(Boolean) : [];
    return [title, ...opts.map((o) => `- ${o}`)].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n\n');
}

function userMessageText(content) {
  return (Array.isArray(content) ? content : [])
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

function messageMetaOf(item) {
  const delivery = typeof item?.delivery === 'string' && item.delivery ? item.delivery : null;
  const questions = Array.isArray(item?.questions) && item.questions.length ? item.questions : null;
  return delivery || questions ? { delivery, questions } : null;
}

const isMidMessage = (phase, meta) => (
  phase === 'partial_answer'
  || meta?.delivery === 'async'
  || (Array.isArray(meta?.questions) && meta.questions.length > 0)
);

// 一轮的状态机：累积文本、按 item 去重补尾、终态只结算一次。
function createTurn(server, { threadId, signal, onText, onCommentary, onMidMessage, onThinking, onTool, onSteer, onUsage, onNotification }) {
  let resolveTurn;
  const result = new Promise((resolve) => { resolveTurn = resolve; });
  const turn = {
    threadId,
    turnId: null,
    finalText: '',
    fallbackText: '',
    finalItemId: null,
    hadActivitySinceFinal: false,
    sawFirstUser: false,
    firstUserItemId: null,
    emittedSteerIds: new Set(),
    pendingSteers: new Map(),   // clientId -> onLost：Codex 收下了、还没真正进这一轮的插话
    usage: null,
    errorMsg: '',
    done: false,
    aborted: false,
    messageByItem: new Map(),
    messagePhaseByItem: new Map(),
    messageMetaByItem: new Map(),
    emittedAsByItem: new Map(),
    reasoningByPart: new Map(),
    onText,
    onCommentary,
    onMidMessage,
    onThinking,
    onTool,
    onSteer,
    onUsage,
    onNotification,
    contextUsage: null,
    noteActivity: () => {
      if (turn.finalText) turn.hadActivitySinceFinal = true;
    },
    noteSteer: (id) => {
      if (id) turn.emittedSteerIds.add(String(id));
      turn.noteActivity();
    },
    registerMessage: (itemId, phase, meta = null) => {
      if (!itemId) return;
      if (phase === 'commentary' || phase === 'partial_answer' || phase === 'final_answer') {
        turn.messagePhaseByItem.set(itemId, phase);
      }
      if (meta && typeof meta === 'object') {
        const prev = turn.messageMetaByItem.get(itemId) || {};
        const next = {
          delivery: meta.delivery || prev.delivery || null,
          questions: Array.isArray(meta.questions) && meta.questions.length ? meta.questions : (prev.questions || null),
        };
        if (next.delivery || next.questions) turn.messageMetaByItem.set(itemId, next);
      }
    },
    emitMessage: (itemId, delta, phase, meta = null) => {
      if (!delta) return;
      turn.registerMessage(itemId, phase, meta);
      const previous = turn.messageByItem.get(itemId) || '';
      const fullNow = previous + delta;
      turn.messageByItem.set(itemId, fullNow);
      const messagePhase = turn.messagePhaseByItem.get(itemId) || 'final_answer';
      const resolvedMeta = turn.messageMetaByItem.get(itemId) || meta || null;
      if (messagePhase === 'commentary') {
        turn.emittedAsByItem.set(itemId, 'commentary');
        turn.noteActivity();
        if (turn.onCommentary) { try { turn.onCommentary(delta, { itemId, phase: messagePhase }); } catch {} }
      } else if (isMidMessage(messagePhase, resolvedMeta)) {
        turn.emittedAsByItem.set(itemId, 'mid');
        turn.fallbackText = fullNow;
        turn.noteActivity();
        const midCb = turn.onMidMessage || turn.onCommentary;
        if (midCb) {
          try {
            midCb(delta, {
              itemId, phase: messagePhase,
              delivery: resolvedMeta?.delivery || null,
              questions: resolvedMeta?.questions || null,
            });
          } catch {}
        }
      } else {
        if (turn.finalItemId && itemId && itemId !== turn.finalItemId && turn.hadActivitySinceFinal) {
          turn.finalText = '';
        }
        if (itemId) turn.finalItemId = itemId;
        turn.hadActivitySinceFinal = false;
        turn.emittedAsByItem.set(itemId, 'final');
        turn.finalText += delta;
        if (turn.onText) { try { turn.onText(delta, { itemId, phase: messagePhase }); } catch {} }
      }
    },
    emitCompletedMessage: (itemId, full, phase, meta = null) => {
      turn.registerMessage(itemId, phase, meta);
      const messagePhase = turn.messagePhaseByItem.get(itemId) || phase || 'final_answer';
      const resolvedMeta = turn.messageMetaByItem.get(itemId) || meta || null;
      const body = String(full || '') || (isMidMessage(messagePhase, resolvedMeta) ? formatAsyncQuestions(resolvedMeta?.questions) : '');
      const previous = turn.messageByItem.get(itemId) || '';
      const prevKind = turn.emittedAsByItem.get(itemId);
      // 极少数乱序：delta 先被当成最终回答发出，completed 才标出 delivery:'async' / questions / partial_answer——就地纠正为中途消息
      if (isMidMessage(messagePhase, resolvedMeta) && prevKind === 'final') {
        const text = body || previous;
        turn.messageByItem.set(itemId, text);
        turn.emittedAsByItem.set(itemId, 'mid');
        if (turn.finalItemId === itemId) { turn.finalText = ''; turn.finalItemId = null; }
        turn.fallbackText = text;
        turn.noteActivity();
        const midCb = turn.onMidMessage || turn.onCommentary;
        if (midCb && text) {
          try {
            midCb(text, {
              itemId, phase: messagePhase,
              delivery: resolvedMeta?.delivery || null,
              questions: resolvedMeta?.questions || null,
              replace: true,
            });
          } catch {}
        }
        return;
      }
      if (!body) return;
      if (!previous) turn.emitMessage(itemId, body, phase, resolvedMeta);
      else if (body.startsWith(previous) && body.length > previous.length) turn.emitMessage(itemId, body.slice(previous.length), phase, resolvedMeta);
      else if (isMidMessage(messagePhase, resolvedMeta) && resolvedMeta?.questions?.length && turn.onMidMessage) {
        // delta 期间还没带 questions，完成包补上了选项：补发一次元数据（不追加重复正文）
        try {
          turn.onMidMessage('', {
            itemId, phase: messagePhase,
            delivery: resolvedMeta.delivery || null,
            questions: resolvedMeta.questions,
          });
        } catch {}
      }
    },
    emitUserMessage: (item) => {
      if (!item || item.type !== 'userMessage') return;
      if (!turn.sawFirstUser) {
        turn.sawFirstUser = true;
        turn.firstUserItemId = item.id || null;
        return;
      }
      if (item.id && item.id === turn.firstUserItemId) return;
      const cid = item.clientId ? String(item.clientId) : '';
      const iid = item.id ? String(item.id) : '';
      if ((cid && turn.emittedSteerIds.has(cid)) || (iid && turn.emittedSteerIds.has(iid))) return;
      if (cid) turn.emittedSteerIds.add(cid);
      if (iid) turn.emittedSteerIds.add(iid);
      const text = userMessageText(item.content);
      const attachments = imageAttachments(item.content);
      if ((!text && !attachments.length) || text.startsWith(RELAY_NOTE)) return;
      turn.noteActivity();
      if (turn.onSteer) {
        try { turn.onSteer({ id: cid || iid || ('steer:' + Date.now()), itemId: iid, text, attachments }); } catch {}
      }
    },
    emitReasoning: (itemId, summaryIndex, delta) => {
      if (!delta) return;
      const index = Number.isInteger(summaryIndex) ? summaryIndex : 0;
      const key = `${itemId || 'reasoning'}:${index}`;
      const previous = turn.reasoningByPart.get(key) || '';
      turn.reasoningByPart.set(key, previous + delta);
      turn.noteActivity();
      if (turn.onThinking) { try { turn.onThinking(delta, { itemId, summaryIndex: index }); } catch {} }
    },
    emitCompletedReasoning: (itemId, summaryIndex, full) => {
      if (!full) return;
      const index = Number.isInteger(summaryIndex) ? summaryIndex : 0;
      const key = `${itemId || 'reasoning'}:${index}`;
      const previous = turn.reasoningByPart.get(key) || '';
      if (!previous) turn.emitReasoning(itemId, index, full);
      else if (full.startsWith(previous)) turn.emitReasoning(itemId, index, full.slice(previous.length));
    },
    finish: (status = 'completed', extraError = '') => {
      if (turn.done) return;
      turn.done = true;
      turn.over.abort();
      clearTimeout(turn.killTimer);
      clearTimeout(turn.interruptTimer);
      if (signal) signal.removeEventListener?.('abort', turn.abort);
      if (server.turns.get(threadId) === turn) server.turns.delete(threadId);
      const lost = [...turn.pendingSteers.values()];
      turn.pendingSteers.clear();
      for (const onLost of lost) { try { onLost(status); } catch {} }
      turn.releaseRequestHandler?.();
      const error = extraError || turn.errorMsg;
      const textOut = turn.finalText.trim() ? turn.finalText : (turn.fallbackText || '');
      resolveTurn({
        text: textOut,
        threadId,
        status,
        isError: status === 'failed' || status === 'timed_out',
        errorMsg: error || (status === 'completed' && !textOut.trim() ? 'Codex 无输出' : ''),
        usage: turn.usage,
        contextUsage: turn.contextUsage,
        // Codex 给的错误分类（usageLimitExceeded / rateLimitExceeded …）：判撞线认它，比认错误文本可靠
        errorInfo: turn.errorInfo || null,
      });
    },
    abort: () => {
      if (turn.done || turn.aborted) return;
      turn.aborted = true;
      if (turn.turnId) {
        server._requestRaw('turn/interrupt', { threadId, turnId: turn.turnId }, 10_000).catch(() => {});
      }
      // App Server owns the authoritative terminal status. Wait for its
      // turn/completed(interrupted) notification; only use this grace timer if
      // a broken transport never delivers that notification.
      turn.interruptTimer = setTimeout(() => { server.runningThreads.delete(threadId); turn.finish('interrupted', ''); }, 15_000);
      turn.interruptTimer.unref?.();
    },
    killTimer: null,
    interruptTimer: null,
    releaseRequestHandler: null,
    over: new AbortController(),   // 这一轮怎么结束的都算（做完、停止、进程没了）：只为它跑的活据此收工
  };
  return { turn, result };
}

// 成员沙箱里的进程：边界是外面那层沙箱，Codex 自己的命令沙箱在里面建不起来，一律按完全访问跑；「询问」「自动」靠审批策略落实
const modeIn = (server, sandbox) => (server.seat ? 'danger-full-access' : sandbox);

export class CodexAppServer extends AppServerClient {
  constructor(options) {
    super(options);
    // threadId -> Set<fn>：线程绑定的资源（能力令牌等），进程退出或线程删除时收掉
    this.threadCleanups = new Map();
    // 线程当前的沙箱档、workspace-write 实际被给成什么（换档用，见 noteThreadSandbox / _sandboxOverride）；随进程走
    this.threadSandbox = new Map();
    this.effectiveSandbox = new Map();
    // threadId -> 这个线程的原始 workspaceWrite 策略（Codex 载线程时回包给的，或换档时给的那份；不含我们并进去的可写根）：
    // 每轮并记忆目录都从它出发，联网等其余字段都取它的。线程每次载入（起 / 恢复 / 分叉）时刷新
    this.threadPolicies = new Map();
    // threadId -> 上一次实际发出去、Codex 收下了的「额外可写根」（规整后的键；没有这一项 = 没并过）。这一轮该并的和它不同时才带一次
    this.threadExtraRoots = new Map();
    // threadId -> Set(规整后的路径)：我们给这个线程并进去过的所有目录（不随载入清掉；有上界）。载入时从回包里扣掉它们再记成原始策略——
    // 同一个进程里线程被重新载入、Codex 又把我们每轮覆盖的 sandboxPolicy 算进了线程原来的策略时，原始策略里也不会混进我们加的目录
    this.threadAddedRoots = new Map();
    this.loadingThreads = new Map();
    // threadId -> 载入时带的正文指纹、自动压缩线（没带是 null），见 unloadIfStale；随进程走
    this.threadBody = new Map();
    this.threadCompact = new Map();
    // 子智能体这类没有 bridge 轮在接的线程此刻在做什么
    this.agentLive = new AgentLive();
  }

  addThreadCleanup(threadId, fn) {
    if (!threadId || typeof fn !== 'function') return;
    let set = this.threadCleanups.get(threadId);
    if (!set) this.threadCleanups.set(threadId, (set = new Set()));
    set.add(fn);
  }

  _runThreadCleanups(threadId) {
    const set = this.threadCleanups.get(threadId);
    if (!set) return;
    this.threadCleanups.delete(threadId);
    for (const fn of set) { try { fn(); } catch {} }
  }

  _handleExit(proc, reason) {
    if (this.proc !== proc) return;
    for (const id of [...this.threadCleanups.keys()]) this._runThreadCleanups(id);
    this.threadSandbox.clear();
    this.effectiveSandbox.clear();
    this.threadBody.clear();
    this.threadCompact.clear();
    this.agentLive.reset();
    super._handleExit(proc, reason);
  }

  _onThreadNotification(method, params) {
    // 不是 bridge 发起的轮（排队消息自动续跑、目标自己续跑）：交给认领者接成一轮，后面的通知照常映射
    if (method === 'turn/started' && params.threadId && !this.turns.has(params.threadId) && this.onUnsolicitedTurn) {
      try { this.onUnsolicitedTurn(params.threadId, params.turn || {}); } catch {}
    }
    const turn = params.threadId ? this.turns.get(params.threadId) : null;
    if (!turn) { this.agentLive?.note(method, params); return; }
    if (turn.turnId && params.turnId && turn.turnId !== params.turnId) return;
    if (turn.onNotification) { try { turn.onNotification(method, params); } catch {} }

    switch (method) {
      case 'turn/started':
        // 停得太早：打断赶在 Codex 真正开轮之前到，会被它空收。这时补一次
        if (turn.aborted) this._requestRaw('turn/interrupt', { threadId: params.threadId, turnId: params.turn?.id || turn.turnId }, 10_000).catch(() => {});
        break;
      case 'item/agentMessage/delta':
        turn.emitMessage(params.itemId, params.delta || '');
        break;
      case 'item/reasoning/summaryTextDelta':
        turn.emitReasoning(params.itemId, params.summaryIndex, params.delta || '');
        break;
      case 'item/started':
      case 'item/completed': {
        const item = params.item || {};
        onStep(turn, method, item);
        if (item.type === 'userMessage') {
          if (item.clientId) turn.pendingSteers.delete(String(item.clientId));
          turn.emitUserMessage?.(item);
        } else if (item.type === 'agentMessage') {
          const meta = messageMetaOf(item);
          if (meta) turn.registerMessage(item.id, item.phase, meta);
          else turn.registerMessage(item.id, item.phase);
          if (method === 'item/completed') {
            if (meta) turn.emitCompletedMessage(item.id, item.text || '', item.phase, meta);
            else turn.emitCompletedMessage(item.id, item.text || '', item.phase);
          }
        } else if (method === 'item/completed' && item.type === 'reasoning') {
          const parts = Array.isArray(item.summary) ? item.summary : [];
          parts.forEach((part, index) => turn.emitCompletedReasoning(item.id, index, part || ''));
        }
        const event = toolEvent(item);
        // 压缩条目自己不带状态，开始和完成长得一样：不标出来，刚开始压就会被当成压完了
        if (event?.kind === 'compaction') event.status = method === 'item/started' ? 'inProgress' : 'completed';
        if (event && turn.onTool) {
          turn.noteActivity?.();
          try { turn.onTool(event); } catch {}
        }
        break;
      }
      case 'thread/tokenUsage/updated': {
        turn.contextUsage = normalizeContextUsage(params.tokenUsage);
        if (turn.contextUsage) { try { turn.onUsage?.(turn.contextUsage); } catch {} }
        const usage = params.tokenUsage?.last;
        if (usage) {
          turn.usage = {
            input_tokens: usage.inputTokens,
            cached_input_tokens: usage.cachedInputTokens,
            output_tokens: usage.outputTokens,
            reasoning_output_tokens: usage.reasoningOutputTokens,
            total_tokens: usage.totalTokens,
          };
        }
        break;
      }
      case 'error':
        if (!params.willRetry) { turn.errorMsg = messageOf(params.error); turn.errorInfo = params.error?.codexErrorInfo || null; }
        break;
      case 'turn/completed': {
        const status = params.turn?.status;
        if (params.turn?.error?.codexErrorInfo) turn.errorInfo = params.turn.error.codexErrorInfo;
        const error = params.turn?.error?.message
          || (status === 'failed' ? 'Codex turn failed' : '')
          || (status === 'interrupted' && !turn.aborted ? 'Codex 已中断' : '');
        turn.finish(status === 'interrupted' ? 'interrupted' : (status === 'failed' ? 'failed' : 'completed'), error || turn.errorMsg);
        break;
      }
    }
  }

  /**
   * 跑一轮。线程不在本进程里时先 thread/start（没有 threadId）或 thread/resume。
   * thread：{ params, onBound(threadId, thread), onFailed() }，只在这次要起 / 恢复线程时用上：params 合进
   *   thread/start|resume（dynamicTools 只有 start 收，resume 时剔掉；developerInstructions、config 两边都收）；
   *   onBound 拿到线程 id 后调（登记令牌等）；没用上（线程已在本进程里）或起线程失败时调 onFailed，收掉为它备的资源。
   * turn：合进 turn/start 的额外参数（additionalContext、collaborationMode…）。
   * onServerRequest：函数或函数数组，挂在这个线程上；数组里后面的先问（见 client.setThreadRequestHandler）。
   * onNotification(method, params)：这一轮的原始通知，在映射之前先给调用方（新事件类型由调用方自己映射）。
   */
  async runTurn({
    message, threadId, model, effort, serviceTier = null, images, audios, cwd, sandbox: wantSandbox = 'workspace-write',
    approvalPolicy = 'never', ephemeral = false, thread = null, turn: turnExtra = null, writableRoots = null,
    onText, onCommentary, onMidMessage, onThinking, onTool, onSteer, onSession, onUsage, onTurnStarted, onNotification, onServerRequest,
    signal, timeoutMs = 0,
  } = {}) {
    if (signal?.aborted) {
      thread?.onFailed?.();
      return { text: '', threadId: threadId || null, status: 'interrupted', isError: false, errorMsg: '', usage: null };
    }

    await this.ensureStarted();
    const workDir = workDirOf(cwd), sandbox = modeIn(this, wantSandbox);

    let foundId = threadId || null;
    if (foundId) await this.unloadIfStale(foundId, thread);
    if (!foundId || !this.loadedThreads.has(foundId)) {
      foundId = await this.loadThread(foundId, { cwd: workDir, sandbox, approvalPolicy, model, thread, ephemeral });
    } else {
      thread?.onFailed?.();
    }
    if (thread?.beforeTurn) await thread.beforeTurn();
    if (this.turns.has(foundId)) throw new Error('该 Codex 会话已有任务正在执行');
    if (onSession) {
      try { onSession(foundId); } catch {}
    }
    if (signal?.aborted) {
      return { text: '', threadId: foundId, status: 'interrupted', isError: false, errorMsg: '', usage: null };
    }

    const input = [{ type: 'text', text: String(message ?? '') }];
    for (const image of (Array.isArray(images) ? images : [])) {
      if (typeof image === 'string' && existsSync(image)) input.push({ type: 'localImage', path: image });
    }
    // 语音消息：录音本身交给模型听（只有目录里标了 audio 的型号收；调用方先查过）
    for (const audio of (Array.isArray(audios) ? audios : [])) {
      if (typeof audio === 'string' && existsSync(audio)) input.push({ type: 'localAudio', path: audio });
    }

    const { turn, result } = createTurn(this, { threadId: foundId, signal, onText, onCommentary, onMidMessage, onThinking, onTool, onSteer, onUsage, onNotification });

    this.turns.set(foundId, turn);
    const handlers = (Array.isArray(onServerRequest) ? onServerRequest : [onServerRequest]).filter((fn) => typeof fn === 'function');
    const releases = handlers.map((fn) => this.setThreadRequestHandler(foundId, fn));
    turn.releaseRequestHandler = () => { for (const off of releases) off(); };
    if (signal) signal.addEventListener('abort', turn.abort, { once: true });
    if (signal?.aborted) {
      turn.abort();
      return result;
    }
    // Interactive Codex turns intentionally have no wall-clock deadline. A caller
    // may opt into a watchdog for tests/batch use, but the bridge UI leaves it at 0
    // so a healthy, eventful agent can work for as long as required.
    if (timeoutMs > 0) {
      turn.killTimer = setTimeout(() => {
        if (turn.turnId) {
          this._requestRaw('turn/interrupt', { threadId: foundId, turnId: turn.turnId }, 10_000).catch(() => {});
        }
        turn.finish('timed_out', 'Codex 超时（' + Math.round(timeoutMs / 1000) + ' 秒）');
      }, timeoutMs);
      turn.killTimer.unref?.();
    }

    const sandboxChange = this._sandboxOverride(foundId, sandbox, writableRoots);
    try {
      const response = await this.request('turn/start', {
        threadId: foundId,
        input,
        cwd: workDir,
        approvalPolicy,
        ...sandboxChange.params,
        ...(model ? { model } : {}),
        ...(effortValue(effort) ? { effort: effortValue(effort) } : {}),
        // Null inherits the thread/config tier; "default" explicitly turns Fast off.
        serviceTierForTurn: serviceTier === 'priority' ? 'priority' : 'default',
        ...(turnExtra || {}),
      });
      turn.turnId = response?.turn?.id || null;
      if (!turn.turnId) turn.finish('failed', 'Codex App Server 未返回 turn id');
      else {
        sandboxChange.commit();
        if (onTurnStarted) { try { onTurnStarted(turn.turnId); } catch {} }
        if (turn.aborted) this._requestRaw('turn/interrupt', { threadId: foundId, turnId: turn.turnId }, 10_000).catch(() => {});
      }
    } catch (error) {
      turn.finish('failed', messageOf(error));
    }

    return result;
  }

  /**
   * 接住一轮已经在跑、但不是经 runTurn 发起的轮（onUnsolicitedTurn 里同步调用，后面的通知才映射得上）。
   * 回调与 runTurn 相同；返回结果 Promise（同 runTurn）。这一轮已被接管则返回 null。
   */
  adoptTurn(threadId, turnId, {
    onText, onCommentary, onMidMessage, onThinking, onTool, onSteer, onUsage, onNotification, onServerRequest, signal,
  } = {}) {
    if (!threadId || this.turns.has(threadId)) return null;
    const { turn, result } = createTurn(this, { threadId, signal, onText, onCommentary, onMidMessage, onThinking, onTool, onSteer, onUsage, onNotification });
    turn.turnId = turnId || null;
    this.turns.set(threadId, turn);
    this.loadedThreads.add(threadId);
    const handlers = (Array.isArray(onServerRequest) ? onServerRequest : [onServerRequest]).filter((fn) => typeof fn === 'function');
    const releases = handlers.map((fn) => this.setThreadRequestHandler(threadId, fn));
    turn.releaseRequestHandler = () => { for (const off of releases) off(); };
    if (signal) signal.addEventListener('abort', turn.abort, { once: true });
    return result;
  }

  /**
   * 把线程载进本进程（没有 threadId = 新建）。thread 参数同 runTurn。线程已加载就什么都不做（再 resume 会被 Codex 当成
   * 重新加入、参数全丢），所以会话操作要载线程时也走这里、带同一份参数，别各自不带参数地 resume。
   * @returns {Promise<string>} 线程 id
   */
  async loadThread(threadId, opts = {}) {
    // 同一线程同时载两次（发消息与会话操作撞上）：第二次的回包是「重新加入」、带着第一次的参数，别各自记一遍
    if (threadId && this.loadingThreads.has(threadId)) {
      await this.loadingThreads.get(threadId).catch(() => {});
      if (this.loadedThreads.has(threadId)) { opts.thread?.onFailed?.(); return threadId; }
    }
    const job = this._loadThread(threadId, opts);
    if (threadId) this.loadingThreads.set(threadId, job);
    try { return await job; } finally { if (threadId && this.loadingThreads.get(threadId) === job) this.loadingThreads.delete(threadId); }
  }

  async _loadThread(threadId, { cwd, sandbox: wantSandbox = 'workspace-write', approvalPolicy = 'never', model = null, thread = null, ephemeral = false } = {}) {
    await this.ensureStarted();
    const sandbox = modeIn(this, wantSandbox);
    if (threadId && this.loadedThreads.has(threadId)) { thread?.onFailed?.(); return threadId; }
    const extra = { ...(thread?.params || {}) };
    if (threadId) delete extra.dynamicTools;
    const params = { cwd: workDirOf(cwd), sandbox, approvalPolicy, ...(model ? { model } : {}), ...extra };
    let response;
    try {
      response = threadId
        ? await this.request('thread/resume', { threadId, excludeTurns: true, ...params })
        : await this.request('thread/start', { ...params, ...(ephemeral ? { ephemeral: true } : {}) });
    } catch (err) {
      thread?.onFailed?.();
      throw err;
    }
    const id = response?.thread?.id || threadId;
    if (!id) { thread?.onFailed?.(); throw new Error('Codex App Server 未返回 thread id'); }
    // 成员沙箱里的进程：续的得是要的那一条，新建的得真是新的（member/seats.mjs brandNew）
    if (this.vouch && (threadId ? id !== threadId : !await this.vouch(id))) { thread?.onFailed?.(); throw new Error('Codex 返回的会话编号无效'); }
    try { thread?.onBound?.(id, response?.thread || null); } catch {}
    this.loadedThreads.add(id);
    this.threadBody.set(id, bodyKey(extra.baseInstructions));
    this.threadCompact.set(id, extra.config?.model_auto_compact_token_limit ?? null);
    this.noteThreadSandbox(id, sandbox, response?.sandbox);
    return id;
  }

  /**
   * 系统提示词的正文、自动压缩线只在载线程时收：这一轮要的和载着的不一样，就先卸下，接着照常带新的载回来（约几十毫秒）。
   * 卸下会连带停掉它开着的后台命令、和派出去的子智能体断开，有这些在跑就这一轮照旧，下一轮再换。
   */
  async unloadIfStale(threadId, thread) {
    if (!this.loadedThreads.has(threadId) || this.turns.has(threadId)) return;
    const body = thread?.params?.baseInstructions, limit = thread?.compactLimit;
    const same = (typeof body !== 'string' || this.threadBody.get(threadId) === bodyKey(body))
      && (limit === undefined || (this.threadCompact.get(threadId) ?? null) === limit);
    if (same) return;
    if (await this._threadBusy(threadId) || this.turns.has(threadId)) return;
    try { await this.request('thread/unsubscribe', { threadId }, 10_000); } catch { return; }
    this.loadedThreads.delete(threadId);
    this.threadBody.delete(threadId);
    this.threadCompact.delete(threadId);
    this._runThreadCleanups(threadId);
  }

  async _threadBusy(threadId) {
    try {
      const r = await this.request('thread/backgroundTerminals/list', { threadId }, 10_000);
      if (r?.data?.length) return true;
    } catch (e) { if (!isMethodNotFound(e)) return true; }   // 问不出来当有；旧版没有这个接口，当没有
    if (![...this.runningThreads].some((id) => id !== threadId && !this.turns.has(id))) return false;
    try {
      const r = await this.request('thread/list', { ancestorThreadId: threadId, limit: 100 }, 10_000);
      return (r?.data || []).some((t) => this.runningThreads.has(t?.id));
    } catch { return true; }
  }

  /**
   * 线程载入（起 / 恢复 / 分叉）后记下它实际的沙箱档。回包是 Codex 实际给的：按它记，不按要的记（重新加入时回包带的是
   * 线程原来的档）。只学一件事：要 workspace-write 却拿到只读 = 这台机器没配沙箱、Codex 会降级——之后换到 workspace-write 也照这样给。
   * 回包比要的宽（要只读拿到完全访问）不学，否则别的线程选只读会被给成完全访问。
   */
  noteThreadSandbox(threadId, requested, actual) {
    const type = actual && typeof actual === 'object' ? actual.type : null;
    let mode = requested;
    if (type === 'dangerFullAccess') mode = 'danger-full-access';
    else if (type === 'workspaceWrite') mode = 'workspace-write';
    else if (type === 'readOnly') mode = requested === 'workspace-write' ? 'workspace-write' : 'read-only';
    if (mode) this.threadSandbox.set(threadId, mode);
    if (requested === 'workspace-write' && type === 'readOnly') this.effectiveSandbox.set('workspace-write', actual);
    // 原始策略 = 回包扣掉我们并过的目录；回包里还含着的那几个算作「已经并着」（空间关掉时照样发一次收回，开着时不重复发）
    let present = '';
    if (type === 'workspaceWrite') {
      const s = stripOurRoots(actual, this.threadAddedRoots.get(threadId));
      this.threadPolicies.set(threadId, s.raw);
      present = s.present;
    } else this.threadPolicies.delete(threadId);
    if (present) this.threadExtraRoots.set(threadId, present); else this.threadExtraRoots.delete(threadId);
  }

  // 记下这次并进去的目录（want = addedRootsKey 的键），载入时据此扣掉。每个线程最多记 MAX_ADDED_PER_THREAD 个、最多记 MAX_ADDED_THREADS 个线程
  _rememberAdded(threadId, want) {
    if (!want) return;
    let set = this.threadAddedRoots.get(threadId);
    if (!set) set = new Set();
    this.threadAddedRoots.delete(threadId);
    for (const r of want.split('|')) if (r) { set.delete(r); set.add(r); }
    while (set.size > MAX_ADDED_PER_THREAD) set.delete(set.values().next().value);
    this.threadAddedRoots.set(threadId, set);
    while (this.threadAddedRoots.size > MAX_ADDED_THREADS) this.threadAddedRoots.delete(this.threadAddedRoots.keys().next().value);
  }

  // 线程已在进程里时 thread/resume 不会再发，换沙箱档只能在 turn/start 上覆盖。档没变就不带：显式给 workspaceWrite
  // 会让没配沙箱的 Windows 真去进沙箱、命令卡住，而线程创建时 Codex 是把它降成只读的——所以换档时照 Codex 当时实际给的那种给
  // 返回要合进 turn/start 的参数；commit() 在 turn/start 成功后调（被拒的话线程还是旧档，下一轮要再带）
  // roots：这一轮要并进 workspaceWrite 可写根的目录（协作记忆目录在工作目录外时，就那一个）。每轮都从原始策略（threadPolicies，
  // 不含我们并过的）出发只并这一轮的；和上一轮实际并过的（threadExtraRoots）一样就不带，不一样才带一次——包括「上一轮并过、
  // 这一轮不该并了」（记忆目录改了地方、协作空间关了）：发一次原始策略把它收回。联网等其余字段一律取原始策略的，不凭空造；
  // 拿不到原始策略（Codex 没回）就不带（退到审批卡）。只在 workspaceWrite 时并，别的策略类型不动；不改记住的档位。
  // roots 为空、又没并过时与原来逐字相同。
  _sandboxOverride(threadId, mode, roots = null) {
    const none = { params: {}, commit: () => {} };
    const extra = Array.isArray(roots) ? roots : [];
    const cur = this.threadSandbox.get(threadId);
    if (!mode || !cur || cur === mode) {
      const sent = this.threadExtraRoots.get(threadId) || '';
      if ((!extra.length && !sent) || mode !== 'workspace-write') return none;
      const base = this.threadPolicies.get(threadId);
      if (!base || base.type !== 'workspaceWrite') return none;
      const merged = withWritableRoots(base, extra);
      const want = addedRootsKey(base, merged);
      if (want === sent) return none;
      const policy = merged || base;
      return {
        params: { sandboxPolicy: policy },
        commit: () => { if (want) { this.threadExtraRoots.set(threadId, want); this._rememberAdded(threadId, want); } else this.threadExtraRoots.delete(threadId); },
      };
    }
    const learned = mode === 'workspace-write' ? this.effectiveSandbox.get(mode) : null;
    const raw = learned
      || (mode === 'workspace-write' && process.platform === 'win32' ? { type: 'readOnly', networkAccess: false } : sandboxPolicyOf(mode));
    if (!raw) return none;
    const merged = extra.length ? withWritableRoots(raw, extra) : null;
    const want = addedRootsKey(raw, merged);
    return {
      params: { sandboxPolicy: merged || raw },
      commit: () => {
        this.threadSandbox.set(threadId, mode);
        if (raw.type === 'workspaceWrite') this.threadPolicies.set(threadId, raw); else this.threadPolicies.delete(threadId);
        if (want) { this.threadExtraRoots.set(threadId, want); this._rememberAdded(threadId, want); } else this.threadExtraRoots.delete(threadId);
      },
    };
  }

  /** 分叉也要按这个进程实际用的档给（threads/ops.mjs）。 */
  sandboxFor(mode) { return modeIn(this, mode); }

  /** 在跑的那一轮的 id（steer / interrupt 用）；没有在跑返回 null。 */
  activeTurnId(threadId) {
    const turn = this.turns.get(threadId);
    return turn && !turn.done ? turn.turnId : null;
  }

  /**
   * 停下在跑的那一轮，但不算用户叫停（等用户答提问用）。收尾以 Codex 的 turn/completed 为准，
   * 打断已收下、终态却一直不来时才由定时器兜底。
   */
  pauseTurn(threadId) {
    const turn = this.turns.get(threadId);
    if (!turn || turn.done || turn.aborted || !turn.turnId) return;
    this._requestRaw('turn/interrupt', { threadId, turnId: turn.turnId }, 10_000).then(() => {
      if (turn.done || turn.interruptTimer) return;
      turn.interruptTimer = setTimeout(() => { this.runningThreads.delete(threadId); turn.finish('interrupted', ''); }, 15_000);
      turn.interruptTimer.unref?.();
    }, () => {});   // 打断没成（那一轮恰好自己收了）：等它的终态就行
  }

  /** 记下已经经由 bridge steer 广播过的插话 id，避免随后 App Server 推 userMessage 通知时重复发一遍。 */
  noteSteer(threadId, clientId) {
    const turn = this.turns.get(threadId);
    if (turn && !turn.done) turn.noteSteer?.(clientId);
  }

  /**
   * 盯住一条已经交给 turn/steer 的插话。Codex 收下只是放进这一轮的待办，等模型下一次采样才真正写进对话；
   * 在那之前这一轮被打断，它就被悄悄丢掉，历史里也没有。发请求之前调；这一轮收尾时还没见到它就调 onLost(status)。
   * @returns {() => void} 请求被拒时撤掉
   */
  trackSteer(threadId, clientId, onLost) {
    const turn = this.turns.get(threadId);
    if (!turn || turn.done) return () => {};
    turn.pendingSteers.set(clientId, onLost);
    return () => turn.pendingSteers.delete(clientId);
  }

  async deleteThread(threadId) {
    const id = String(threadId || '');
    if (!id) return false;
    if (this.turns.has(id)) throw new Error('该 Codex 会话仍在执行');
    await this.request('thread/delete', { threadId: id });
    this.loadedThreads.delete(id);
    this.threadBody.delete(id);
    this.threadCompact.delete(id);
    this._runThreadCleanups(id);
    return true;
  }
}

