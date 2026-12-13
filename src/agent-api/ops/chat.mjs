// 对话与会话：项目、会话列表/搜索/读取，给 Claude 发消息、等结果、停止、回答提问与审批。
// 全部经进程内请求走现成路由（/api/chat、/api/session…），这里只做参数翻译与结果整理。
// sessions.* / chat.* 带 agent 参数时（如 'agy'）交给那一家协作驱动的 ops（扩展导出的 collab.<id>.ops；src/modules/registry.mjs 的
// moduleAgentOps）；不带或 'claude' 走本文件的实现，行为与没有这个参数时一样。
// chat.send 从某个会话里调（env.sessionId）、目标是别的会话时改走会话协作内核：记成一次调用、带来源信封、对方收尾时回执（见 chat-collab.mjs）。

import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { internalRequest, routeError } from '../internal.mjs';
import { findGenBySession, getLiveGens } from '../../runtime/gen.mjs';
import { sessionQuestions } from '../../runtime/questions.mjs';
import { listQueue } from '../../runtime/claude-queue.mjs';
import { interruptedRun, INTERRUPT_NOTE } from '../../runtime/inflight.mjs';
import { PERMISSION_MODES } from '../../config/claude-settings.mjs';
import { moduleAgentOps } from '../../modules/registry.mjs';
import { sessionCaller, isSelf, sendFromSession, beginOpen, attachOpen, finishOpen, failOpen } from './chat-collab.mjs';
import { calledFromSession, unboundSendMode } from '../caller-origin.mjs';
import { neutralizeExternal } from '../../runtime/session-family/envelopes.mjs';
import { configureSession } from '../../runtime/session-family/control.mjs';
import { getDriver } from '../../collab/drivers.mjs';

defineGroup('projects', '项目', 'Claude 的项目（每个项目一个工作目录）。');
defineGroup('sessions', '会话', 'Claude 会话的列表、搜索与读取。');
defineGroup('chat', '对话', '给 Claude 发消息、等结果、停止、回答它的提问与工具审批。');

const SID_RE = /^[0-9a-fA-F-]{8,}$/;
const TERMINAL = new Set(['done', 'error', 'interrupted']);
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
const needSid = (v) => { if (!SID_RE.test(String(v || ''))) throw new OpError('bad_args', 'sessionId 格式不对', { hint: '会话 id 来自 sessions.list / chat.send 的返回' }); return String(v); };
// 会话从哪儿开起来的：bridge（手机 / 网页 / 桌面客户端 / 本接口）、定时任务、电脑上的 Claude Desktop / 命令行
const ORIGIN = { phone: 'bridge', routine: 'routine', desktop: 'desktop' };
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

// ---- 按 agent 分发 ----
// 没有缺省值：不传就是 Claude，validateArgs 的结果与加这个参数之前一致
const AGENT_PARAM = { type: 'string', max: 32, desc: '哪个 agent 的会话：不填 = Claude；"agy" = Antigravity、"codex" = Codex、"dimensio" = dimensio（要那个 agent 对你开着；dimensio 只能从 bridge 里的会话用 chat.send 给它已有的会话发消息，别的操作不支持）' };
const needAgent = (args) => ['agent:' + (args.agent || 'claude')];
const otherAgent = (args) => !!args.agent && args.agent !== 'claude';
const KIT = { OpError, internalRequest, routeError };
async function viaAgent(ctx, args, env, verb) {
  const ops = moduleAgentOps(args.agent);
  if (!ops || typeof ops[verb] !== 'function') {
    throw new OpError('bad_args', `agent「${args.agent}」不支持这个操作`, { hint: '现在能用的：claude（缺省）、agy（Antigravity）、codex（Codex）' });
  }
  const { agent, ...rest } = args;
  return ops[verb](ctx, rest, env, KIT);
}

// ---- 一轮的状态：从 gen 缓冲里读 ----
function partialText(events, max = 2000) {
  let s = '';
  for (const ev of events) {
    if (ev.type === 'text' && typeof ev.text === 'string') s += ev.text;
    else if (ev.type === 'tool' || ev.type === 'tool_use') s += '\n';
  }
  s = s.trim();
  return s.length > max ? '…' + s.slice(-max) : s;
}

// 这个会话里在等人回答的提问 / 审批（只看调用者自己的）。详情从那一轮的帧里补（选项、要批的工具与入参预览）。
export function pendingOf(ctx, sid) {
  const entries = sessionQuestions.list(sid).filter((e) => (e.ownerKey ? e.ownerKey === ctx.key : ctx.key === 'admin'));
  if (!entries.length) return [];
  const g = findGenBySession(ctx.key, sid);
  const frames = new Map();
  for (const ev of g ? g.events : []) if (ev.qid && (ev.type === 'question' || ev.type === 'perm_request' || ev.type === 'plan_request' || ev.type === 'refusal_prompt')) frames.set(ev.qid, ev);
  return entries.map((e) => {
    const f = frames.get(e.qid) || {};
    const base = { id: e.qid, sessionId: sid, since: e.ts || 0 };
    if (f.type === 'perm_request' || e.kind === 'permission') {
      return { ...base, kind: 'approval', tool: f.tool || '', title: f.title || (e.questions?.[0]?.question || ''), description: f.description || '', preview: f.preview ?? null, reason: f.reason || '', canAlways: !!f.canAlways, canAuto: !!f.canAuto, answerWith: 'decision: once | always | auto | deny（deny 可带 feedback）' };
    }
    if (f.type === 'plan_request' || e.kind === 'plan') {
      return { ...base, kind: 'plan', plan: clip(f.plan || '', 20000), answerWith: 'decision: accept（可带 mode）| reject | revise（带 feedback）' };
    }
    if (f.type === 'refusal_prompt' || e.kind === 'refusal') {
      return { ...base, kind: 'paused', question: e.questions?.[0]?.question || '', answerWith: 'choice: retry_fallback | edit_prompt' };
    }
    const qs = Array.isArray(f.questions) ? f.questions : (e.questions || []);
    return {
      ...base, kind: 'question',
      questions: qs.map((q) => ({ header: q.header || '', question: q.question || '', multiSelect: !!q.multiSelect, options: (q.options || []).map((o) => (typeof o === 'string' ? o : o.label)).filter(Boolean) })),
      answerWith: 'answers: 每个问题一项——选项文字（字符串）或 {selected:[…], custom:"…"}',
    };
  });
}

// 一轮的结果。g = gen；没有 gen（太久以前跑的、服务重启过）返回 null。
export function turnResult(ctx, sid, g) {
  const evs = g.events;
  let done = null, err = null, interrupted = false, bgHold = false;
  for (const ev of evs) {
    if (ev.type === 'done') done = ev;
    else if (ev.type === 'error') err = ev;
    else if (ev.type === 'interrupted') interrupted = true;
    else if (ev.type === 'bg_hold') bgHold = true;
    else if (ev.type === 'bg_release') bgHold = false;
  }
  if (done) {
    return {
      sessionId: sid, status: done.isError ? 'error' : 'done',
      reply: String(done.result || ''),
      ...(done.isError ? { error: String(done.result || '这一轮出错了') } : {}),
      ...(Array.isArray(done.attachments) && done.attachments.length ? { files: done.attachments.map((a) => a.path || a.file || a.name).filter(Boolean) } : {}),
      ...(typeof done.cost === 'number' ? { costUsd: done.cost } : {}),
      ...(bgHold && !g.done ? { background: true, note: '回答已出，但还有后台任务在跑；之后可能再出一轮' } : {}),
    };
  }
  if (err) return { sessionId: sid, status: 'error', error: [err.title, err.message].filter(Boolean).join('：') || '出错了', ...(err.kind ? { errorKind: err.kind } : {}) };
  if (interrupted || g.done) return { sessionId: sid, status: 'stopped', partial: partialText(evs) };
  const pending = pendingOf(ctx, sid);
  if (pending.length) return { sessionId: sid, status: 'needs_input', pending, partial: partialText(evs), next: '用 chat.answer 回答，再 chat.wait 等结果' };
  return { sessionId: sid, status: 'running', startedAt: g.startedAt || 0, partial: partialText(evs), next: '稍后 chat.wait 继续等' };
}

// 等这个会话当前这一轮：完成 / 出错 / 停了 / 要人回答 / 到点，先到先回。
export async function waitTurn(ctx, sid, seconds, signal) {
  const deadline = Date.now() + Math.max(0, seconds) * 1000;
  for (;;) {
    const g = findGenBySession(ctx.key, sid);
    if (!g) return null;
    const r = turnResult(ctx, sid, g);
    if (r.status !== 'running' || Date.now() >= deadline || signal?.aborted) {
      // 这一轮收尾了但还有排队消息：会自动接着发，提醒调用方再等下一轮
      const q = r.status === 'running' ? 0 : listQueue(ctx.key, sid).length;
      return q ? { ...r, queued: q, next: `还有 ${q} 条排队消息会接着发出，再 chat.wait 拿它们的回答` } : r;
    }
    await sleep(Math.min(500, Math.max(50, deadline - Date.now())), signal);
  }
}

// 会话最后一条回答（那一轮已不在内存里时用：读 transcript）。
async function lastReply(ctx, env, sid) {
  const r = await internalRequest(env.identity, 'GET', '/api/session?id=' + encodeURIComponent(sid));
  if (r.status === 404) throw new OpError('not_found', '没有这个会话', { hint: '会话 id 来自 sessions.list' });
  if (r.status !== 200 || !r.json) throw new OpError('failed', routeError(r));
  const msgs = Array.isArray(r.json.messages) ? r.json.messages : [];
  const last = [...msgs].reverse().find((m) => m.role === 'assistant');
  const reply = last ? messageText(last) : '';
  // 上一轮被服务进程中途退出掐断（inflight.mjs 在 transcript 末尾留了「这一轮没跑完」）：别当成正常结束
  const it = interruptedRun(ctx.key, sid);
  if (it || reply.startsWith(INTERRUPT_PREFIX)) {
    const resuming = !!(it && it.resuming);
    return {
      sessionId: sid, status: 'interrupted', reply, ...(resuming ? { autoResume: true } : {}),
      note: resuming ? 'bridge 服务刚才意外重启打断了这一轮；服务端马上会自动让 Claude 从中断处接着做' : 'bridge 服务中途退出打断了这一轮，没有排上自动继续',
      next: resuming ? '过十几秒再 chat.wait' : '要接着做就 chat.send 在这个会话里发一句「继续」',
    };
  }
  return { sessionId: sid, status: 'idle', reply, note: '这个会话现在没有在跑的轮；reply 是最后一条回答' };
}
// transcript 里「被中断」那条合成消息的开头（两种说法共用这一截）
const INTERRUPT_PREFIX = INTERRUPT_NOTE.slice(0, 9);

function messageText(m) {
  if (m.role === 'user') return String(m.text || '');
  if (Array.isArray(m.segments)) {
    const t = m.segments.filter((s) => s.kind === 'text' && s.md).map((s) => s.md).join('\n').trim();
    if (t) return t;
  }
  return String(m.text || '').trim();
}
function compactMessage(m, { tools = true } = {}) {
  const out = { role: m.role, text: messageText(m) };
  if (m.ts) out.at = m.ts;
  if (m.role === 'assistant' && Array.isArray(m.segments)) {
    const names = [];
    const asks = [];
    for (const s of m.segments) {
      if (s.kind === 'tools' && Array.isArray(s.tools)) for (const t of s.tools) names.push(t.name || t.tool || '?');
      if (s.kind === 'ask') asks.push({ answered: !!s.answered, items: (s.items || []).map((i) => i.question || i.header || '') });
    }
    if (tools && names.length) out.tools = names;
    if (asks.length) out.asked = asks;
  }
  if (Array.isArray(m.attachments) && m.attachments.length) out.files = m.attachments.map((a) => a.name || a.path || a.file).filter(Boolean);
  return out;
}

// ---- 项目 ----
defineOp({
  name: 'projects.list', title: '列出 Claude 项目',
  desc: '每个项目对应一个工作目录，新会话开在哪个项目里就在哪个目录干活。chat.send 的 project 参数填这里的 id。',
  need: ['agent:claude'],
  handler: async (ctx, args, env) => {
    const r = await internalRequest(env.identity, 'GET', '/api/claude/projects');
    if (r.status !== 200 || !r.json) throw new OpError('failed', routeError(r));
    const projects = (r.json.projects || []).map((p) => ({
      id: p.id, name: p.label || p.name || '', ...(p.default ? { default: true } : {}),
      ...(ctx.kind === 'admin' && p.path ? { path: p.path } : {}),
      ...(p.quick ? { temporary: true } : {}),
    }));
    return { projects };
  },
});

// ---- 会话 ----
defineOp({
  name: 'sessions.list', title: '列出 Claude 会话',
  desc: '按最近活动倒序。可按项目筛、看已归档的。返回里 running=正在跑、pending=在等人回答。要翻下一页把上次返回的 cursor 传回来。'
    + 'agent:"agy" 列 Antigravity 的对话：project 填 Antigravity 的项目 id 或文件夹绝对路径，archived=true 看已隐藏的，返回多带 cwd、favorite。',
  need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    project: { type: 'string', desc: '只看这个项目（projects.list 的 id；临时对话用 @quick）' },
    archived: { type: 'boolean', default: false, desc: 'true = 只看已归档的' },
    limit: { type: 'integer', min: 1, max: 200, default: 30, desc: '每页条数' },
    cursor: { type: 'string', desc: '上一页返回的 cursor' },
  },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'list');
    const q = new URLSearchParams({ limit: String(args.limit) });
    if (args.project) q.set('project', args.project);
    if (args.archived) q.set('view', 'archived');
    if (args.cursor) q.set('before', args.cursor);
    const r = await internalRequest(env.identity, 'GET', '/api/sessions?' + q);
    if (r.status !== 200 || !r.json) throw new OpError('failed', routeError(r));
    const j = r.json;
    const running = new Set([...(j.actives || []), ...(j.active ? [j.active] : [])].map((x) => (typeof x === 'string' ? x : x && x.sessionId)).filter(Boolean));
    const pending = new Set((j.pending || []).map(String));
    const sessions = (j.sessions || []).map((s) => ({
      id: s.id, title: s.title || '', updatedAt: Math.round(s.mtime || 0), project: s.projectId || '',
      ...(running.has(s.id) ? { running: true } : {}), ...(pending.has(s.id) || s.pending ? { pending: true } : {}),
      ...(s.archived ? { archived: true } : {}), ...(ORIGIN[s.origin] ? { startedFrom: ORIGIN[s.origin] } : {}),
      ...(s.parentId ? { parent: s.parentId } : {}),
    }));
    return { sessions, ...(j.more ? { more: true, cursor: String(j.cursor ?? (sessions.length ? sessions[sessions.length - 1].updatedAt : '')) } : {}) };
  },
});

defineOp({
  name: 'sessions.search', title: '全文搜索会话',
  desc: '在 Claude 会话的标题与正文里搜关键词（不分大小写）。'
    + 'agent:"agy" 搜 Antigravity 的对话（archived 管已隐藏的）；matchedIn=title / text，正文命中带 role（user / assistant）；partial=true 表示索引还没建完，过几秒再搜一次更全。',
  need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    q: { type: 'string', required: true, max: 200, desc: '关键词' },
    limit: { type: 'integer', min: 1, max: 100, default: 20 },
    archived: { type: 'string', enum: ['include', 'exclude', 'only'], default: 'include', desc: '要不要包括已归档的' },
  },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'search');
    const q = new URLSearchParams({ q: args.q, limit: String(args.limit), archived: args.archived });
    const r = await internalRequest(env.identity, 'GET', '/api/claude/search?' + q);
    if (r.status !== 200 || !r.json) throw new OpError('failed', routeError(r));
    const list = r.json.hits || [];
    return {
      results: list.map((s) => ({
        id: s.sessionId, title: s.title || '', updatedAt: Math.round(s.mtime || 0), project: s.projectId || '', ...(s.project ? { projectName: s.project } : {}),
        ...(s.snippet ? { snippet: s.snippet } : {}), ...(s.match ? { matchedIn: s.match } : {}), ...(s.archived ? { archived: true } : {}),
      })),
      ...(r.json.partial || r.json.truncated ? { partial: true } : {}),
    };
  },
});

defineOp({
  name: 'sessions.read', title: '读一个会话的消息',
  desc: '返回最近的若干条消息（用户与 Claude 交替）。Claude 的消息里 text 是正文，tools 是这条里调过的工具名。正在跑的轮还没写进记录时，用 chat.wait 看实时进度。'
    + 'agent:"agy" 读 Antigravity 的对话（正在跑的那一轮不在里面，用 chat.wait 看）。',
  need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    sessionId: { type: 'string', required: true },
    limit: { type: 'integer', min: 1, max: 80, default: 20, desc: '最近多少条' },
    tools: { type: 'boolean', default: true, desc: '要不要列出每条用过的工具名' },
  },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'read');
    const sid = needSid(args.sessionId);
    const r = await internalRequest(env.identity, 'GET', '/api/session?id=' + encodeURIComponent(sid));
    if (r.status === 404) throw new OpError('not_found', '没有这个会话');
    if (r.status !== 200 || !r.json) throw new OpError('failed', routeError(r));
    const all = Array.isArray(r.json.messages) ? r.json.messages : [];
    const msgs = all.slice(-args.limit).map((m) => compactMessage(m, { tools: args.tools }));
    const g = findGenBySession(ctx.key, sid);
    return {
      sessionId: sid, project: r.json.projectId || '', messages: msgs,
      ...(all.length > args.limit || r.json.truncated ? { truncated: true } : {}),
      ...(g && !g.done ? { running: true } : {}),
      ...(r.json.archived ? { archived: true } : {}),
    };
  },
});

// ---- 对话 ----
defineOp({
  name: 'chat.send', title: '给 Claude 发一条消息',
  desc: [
    '不带 sessionId = 开新会话（可用 project 选项目）；带 sessionId = 在那个会话里接着说。',
    '默认发出去就返回（status=running），拿返回的 sessionId 调 chat.wait 等结果；也可以用 wait 直接等最多若干秒。',
    '会话正在跑时，whenBusy 决定怎么办：queue（默认，排队，这一轮结束后自动发）、steer（插进正在跑的这一轮）、replace（停掉这一轮，改发这条）。',
    'Claude 在 bridge 里有完整工具（读写文件、命令行按身份、浏览器、媒体生成……）；它要你回答问题或批准工具时 status=needs_input，用 chat.answer 回。',
    '这一轮会出现在用户的界面上（会话列表、直播），和用户自己发的一样。',
    'agent:"agy" 发给 Antigravity：project 填 Antigravity 的项目 id 或文件夹绝对路径（只对新对话），model / effort 用 Antigravity 的模型名与思考档位；',
    '会话正在跑时 whenBusy 三种都支持：steer 插进这一轮（它做完手头这一步就读到；这一轮还没到能收消息的那一步时改成排队，返回 status=queued）；ultracode / permissionMode / worktree 不适用。',
    '从 bridge 里的某个会话调（mcp__bridge__call、别家 agent 的工具中枢）、发给的不是自己时：这次往来记成一次会话间的调用（返回多一个 callId，collab.calls 能查），',
    '对方收到的消息带来源信封（看得出是哪个会话发的），对方这一轮收尾时你会收到回执，不用轮询；wait 时限内拿到了最终结果的不再回执。',
    '这时带 sessionId 的发消息不收 model / effort / ultracode / permissionMode / worktree（对方用它自己的设置；要改对方的模型 / 推理强度用 chat.configure），附件以路径附在消息末尾。会话之间优先用会话工具（mcp__sessions__*）。',
    '注意这和用户自己发的不一样：对方收到的是带来源的转来消息、不算用户本人说的，那一轮计入对方「无人发话时连续自动续」的上限（到了上限消息先扣着），发起方会收到回执。',
    '从会话里调时 message（连附件那几行）最多 20000 字，超了直接报错、不截断（长内容先写进文件，消息里给路径）；外部调用仍是 100000。',
  ].join(''),
  access: 'write', slow: true, need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    message: { type: 'string', required: true, max: 100_000, desc: '要发的内容（外部调用最多 100000 字；从 bridge 里的会话调、发给别的会话时最多 20000 字，连附件那几行算）' },
    sessionId: { type: 'string', desc: '接着哪个会话说；不填开新会话' },
    project: { type: 'string', desc: '新会话开在哪个项目（projects.list 的 id）；不填用默认项目' },
    model: { type: 'string', desc: '模型 id（见 manual 的模型表）；不填用会话/服务器默认' },
    effort: { type: 'string', desc: '思考强度：low / medium / high / xhigh / max（以模型支持为准）' },
    ultracode: { type: 'boolean', desc: '开 Ultracode（动态工作流编排，与思考强度独立，最耗额度）' },
    permissionMode: { type: 'string', enum: [...PERMISSION_MODES], desc: '只对新会话生效。成员只能用 default / acceptEdits / plan' },
    attachments: { type: 'array', desc: '附件：服务器上的绝对路径（先用 files.write 写进工作空间，或用工作空间里已有的文件）' },
    worktree: { type: 'boolean', desc: '新会话先切一个 git worktree 再干活（项目得是 git 仓库）' },
    whenBusy: { type: 'string', enum: ['queue', 'steer', 'replace'], default: 'queue', desc: '会话正在跑时的处理' },
    wait: { type: 'integer', min: 0, max: 600, default: 0, desc: '最多等几秒拿结果；0 = 发出就返回' },
  },
  returns: '{ sessionId, status: running|done|needs_input|error|queued|steered, reply?, pending?, partial?, next?, callId?（从会话里调时）}',
  example: { message: '把工作空间里的 README.md 总结成三句话', wait: 120 },
  handler: async (ctx, args, env) => {
    // 从某个会话里调、发给别的会话：走会话协作内核（chat-collab.mjs）。外部调用（没有会话）照旧
    const caller = sessionCaller(ctx, env);
    const toAgent = args.agent || 'claude';
    // Antigravity 单次工具调用最多 180 秒：从它的会话里调时 wait 按 170 秒封顶（没等到的照样有回执）
    if (caller && caller.agent === 'agy' && args.wait > 170) args = { ...args, wait: 170 };
    if (caller && args.sessionId && !isSelf(caller, toAgent, String(args.sessionId))) {
      return sendFromSession(ctx, args, env, caller, {
        turnResult, pendingOf,
        stopFallback: (agent, sessionId) => (agent === 'claude'
          ? internalRequest(env.identity, 'POST', '/api/stop', { sessionId })
          : viaAgent(ctx, { agent, sessionId }, env, 'stop')),
      });
    }
    // 认不出是哪个会话（12-06 审查第 7 条，见 caller-origin.mjs unboundSendMode）：Claude 会话里调却拿不到会话 id → 拒；
    // 外部 HTTP / 插件 → 照发，但剥掉转发前缀、改写内核专用标签（不含这些的消息逐字不变）；其余照原样
    if (!caller) {
      const mode = unboundSendMode(env);
      if (mode === 'reject') throw new OpError('conflict', '这次调用对不上所在的会话（这一刻还拿不到会话 id），没有发出', { hint: '稍后再调一次' });
      if (mode === 'external' && typeof args.message === 'string') {
        const m = neutralizeExternal(args.message);
        if (m !== args.message) args = { ...args, message: m };
      }
    }
    // 从会话里新开会话：记一条 kind:'open' 的调用、消息套信封（不挂父子关系），回执照发
    const open = caller && !args.sessionId ? await beginOpen(ctx, caller, toAgent, args) : null;
    try {
      if (otherAgent(args)) return await finishOpen(ctx, open, toAgent, await viaAgent(ctx, open ? { ...args, message: open.message } : args, env, 'send'));
      return await finishOpen(ctx, open, 'claude', await sendClaude(ctx, args, env, open));
    } catch (e) { failOpen(ctx, open, e); throw e; }
  },
});

// 原来的 chat.send（Claude）：open = 从会话里新开时 beginOpen 给的（消息换成套了信封的那份，拿到会话 id 就挂调用号）
async function sendClaude(ctx, args, env, open = null) {
    const sid = args.sessionId ? needSid(args.sessionId) : undefined;
    const body = { message: open ? open.message : args.message, agent: 'claude' };
    if (sid) body.sessionId = sid;
    if (args.project && !sid) body.claudeProjectId = args.project;
    if (args.model) body.model = args.model;
    if (args.effort) body.effort = args.effort;
    if (args.ultracode === true) body.ultracode = true;
    if (args.permissionMode && !sid) body.permissionMode = args.permissionMode;
    if (Array.isArray(args.attachments) && args.attachments.length) body.attachments = args.attachments.map(String).slice(0, 20);
    if (args.worktree && !sid) body.worktree = true;
    // 别的 agent（agy / dimensio / codex）经 bridge 操作发来的：标上来源（routes/chat.mjs 的 viaAgentFor 只认进程内请求）
    if (env.instance && ['agy', 'dimensio', 'codex'].includes(env.instance)) body.viaAgent = env.instance;
    // bridge 里的会话经 mcp__bridge__call 发来的（包括给自己插话）：不是真人，chat 路由据此不记「用户插手」（routes/chat.mjs viaSessionFor）
    else if (calledFromSession(env)) body.viaSession = true;
    const busy = sid ? getLiveGens(ctx.key).some((g) => g.sessionId === sid) : false;
    if (busy && args.whenBusy === 'queue') body.priority = 'later';
    if (busy && args.whenBusy === 'steer') body.priority = 'next';

    const r = await internalRequest(env.identity, 'POST', '/api/chat', body, {
      until: (ev) => ev.type === 'session' || TERMINAL.has(ev.type), timeoutMs: 90_000,
    });
    if (!r.sse) {
      // 排队 / 插话成功是 200 JSON；其余是错误
      const j = r.json || {};
      if (r.status === 200 && body.priority) {
        return body.priority === 'later'
          ? { sessionId: sid, status: 'queued', note: '这一轮结束后自动发出（多条排队会合并成一条）', next: '之后 chat.wait 等结果' }
          : { sessionId: sid, status: 'steered', note: '已插进正在跑的这一轮', next: 'chat.wait 等这一轮结束' };
      }
      if (r.status === 409 && j.code === 'not_running' && body.priority) {
        // 刚好收尾了：去掉 priority 重发一次
        delete body.priority;
        return await sendFresh(ctx, env, body, args);
      }
      const code = r.status === 401 ? 'unauthorized' : r.status === 403 ? 'forbidden' : r.status === 429 ? 'quota' : r.status === 409 ? 'conflict' : r.status === 400 ? 'bad_args' : 'failed';
      throw new OpError(code, routeError(r), j.code === 'held_elsewhere' ? { hint: '这个会话正被电脑上的 Claude Desktop / 命令行占着，等那边结束或换个会话' } : {});
    }
    return await afterStart(ctx, env, r, args, open ? (s) => attachOpen(ctx, open, 'claude', s) : null);
}

async function sendFresh(ctx, env, body, args) {
  const r = await internalRequest(env.identity, 'POST', '/api/chat', body, { until: (ev) => ev.type === 'session' || TERMINAL.has(ev.type), timeoutMs: 90_000 });
  if (!r.sse) throw new OpError(r.status === 429 ? 'quota' : 'failed', routeError(r));
  return afterStart(ctx, env, r, args);
}

// onSid：拿到会话 id、开始等之前调（从会话里新开时挂调用号用）
async function afterStart(ctx, env, r, args, onSid = null) {
  const sessEv = r.events.find((ev) => ev.type === 'session');
  const errEv = r.events.find((ev) => ev.type === 'error');
  r.res.detach();   // 不再挂在这一轮上：之后的进度从 gen 缓冲里读（关掉订阅不会停掉这一轮）
  const sid = (sessEv && sessEv.sessionId) || args.sessionId;
  if (!sid) {
    if (errEv) throw new OpError(errEv.kind === 'quota' ? 'quota' : 'failed', [errEv.title, errEv.message].filter(Boolean).join('：') || '没能开始');
    throw new OpError('failed', r.timedOut ? '等了 90 秒还没开始（服务端可能很忙），稍后用 overview 看看' : '没能开始这一轮');
  }
  if (onSid) { try { onSid(sid); } catch {} }
  const res = await waitTurn(ctx, sid, args.wait, env.signal);
  return res || { sessionId: sid, status: 'running', next: 'chat.wait 等结果' };
}

defineOp({
  name: 'chat.wait', title: '等一个会话的结果',
  desc: '等这个会话当前这一轮：完成（done，带 reply）、出错（error）、被停（stopped）、要人回答（needs_input，带 pending）或到点（running，带目前的 partial），先到先回。'
    + '会话没在跑时返回最后一条回答（status=idle）；上一轮被 bridge 服务中途退出（崩溃、重启）打断时 status=interrupted——'
    + '排上了「自动继续被中断的对话」（autoResume=true）就在 timeout 内等它自动开跑再接着等，没排上的要接着做就 chat.send 发一句「继续」。'
    + 'agent:"agy" 等 Antigravity 的对话（语义相同，没有 interrupted）。',
  slow: true, need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    sessionId: { type: 'string', required: true },
    timeout: { type: 'integer', min: 0, max: 600, default: 60, desc: '最多等几秒' },
  },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'wait');
    const sid = needSid(args.sessionId);
    const deadline = Date.now() + args.timeout * 1000;
    let r = await waitTurn(ctx, sid, args.timeout, env.signal);
    // 服务重启后排着自动继续（restart-resume.mjs，起来约 15 秒后发）：到点前等它开跑，开跑了就接着等这一轮
    while (!r && interruptedRun(ctx.key, sid)?.resuming && Date.now() < deadline && !env.signal?.aborted) {
      await sleep(500, env.signal);
    }
    if (!r && findGenBySession(ctx.key, sid)) r = await waitTurn(ctx, sid, Math.max(0, (deadline - Date.now()) / 1000), env.signal);
    return r || await lastReply(ctx, env, sid);
  },
});

defineOp({
  name: 'chat.stop', title: '停止一个会话正在跑的轮',
  desc: '默认只打断当前作答（还有后台任务时它们继续跑）；all=true 连后台任务一起停。agent:"agy" 停 Antigravity 的对话（排着的消息退回，不再接着发）。',
  access: 'write', need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    sessionId: { type: 'string', required: true },
    all: { type: 'boolean', default: false, desc: '连后台任务一起停' },
  },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'stop');
    const sid = needSid(args.sessionId);
    const r = await internalRequest(env.identity, 'POST', '/api/stop', { sessionId: sid, ...(args.all ? { release: true } : {}) });
    if (r.status !== 200) throw new OpError('failed', routeError(r));
    const j = r.json || {};
    return { sessionId: sid, stopped: true, ...(j.held ? { backgroundStillRunning: true } : {}) };
  },
});

// 12-13：不发消息、不重开改一个会话的模型 / 推理强度（以前只有「下一条消息带上」，从会话里给别的会话发消息时还不收这两项）
defineOp({
  name: 'chat.configure', title: '改一个会话的模型 / 推理强度',
  desc: [
    '不发消息、不重开，改一个会话之后用的模型与推理强度（Claude 会话还能开关 Ultracode、改速度档）：它正在跑就在这一轮里当场换（status=live），',
    '否则它下一轮开跑时生效（status=next）；界面上那个会话的模型选择器跟着变。只给要改的项，model / effort 写 "default" = 回到默认。',
    'Claude：model 填 chat.models 里的 id（或 custom:<服务>:<型号>），effort = low / medium / high / xhigh / max（自定义模型用它自己的档位）；',
    'model 也可以写 auto:top / auto:hard / auto:normal / auto:light，按调用策略落到具体模型与档位。',
    'agent 填别家（codex / agy / dimensio）时 model / effort 用那一家自己的写法（collab.agents 列出），那一家还不支持时报 unavailable。',
    '能改你账号下任何一个会话，包括调用方自己这个会话；在 bridge 的会话里改自己开的子会话，用会话工具 configure_session 更顺手（按 name 找、结果说清什么时候生效）。',
  ].join(''),
  access: 'write', need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    sessionId: { type: 'string', required: true, max: 100 },
    model: { type: 'string', max: 200, desc: '新模型；"default" = 回到默认；不填 = 不改' },
    effort: { type: 'string', max: 40, desc: '新推理强度；"default" = 模型默认档；不填 = 不改（只换模型时，新模型不认的旧档位自动回默认）' },
    ultracode: { type: 'boolean', desc: '只对 Claude：开 / 关 Ultracode（最耗额度）' },
    speed: { type: 'string', enum: ['standard', 'fast', 'ultrafast'], desc: '只对 Claude：速度档（型号支持才生效，额外用量；下一轮生效）' },
  },
  returns: '{ sessionId, agent, status: live|next, model, effort, ultracode?, speed?, note? }',
  example: { sessionId: '0f3c…', model: 'claude-fable-5-2', effort: 'xhigh' },
  handler: async (ctx, args, env) => {
    const agent = args.agent || 'claude';
    const sid = String(args.sessionId || '').trim();
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(sid)) throw new OpError('bad_args', 'sessionId 格式不对', { hint: '会话 id 来自 sessions.list / chat.send 的返回' });
    const def = (v) => (typeof v === 'string' && /^\s*default\s*$/i.test(v) ? null : v);
    const req = { model: def(args.model), effort: def(args.effort), ultracode: args.ultracode, speed: args.speed };
    if (agent === 'claude') {
      // 走现成路由（身份、会话归属、快照拦截都在那边）；auto:<档> 先在内核里落成具体的
      if (typeof req.model === 'string' && /^auto:/i.test(req.model.trim())) {
        const r = await configureSession(ctx, 'claude', needSid(sid), req);
        if (!r.ok) throw new OpError(r.code === 'unsupported' ? 'unavailable' : r.code || 'failed', r.reason);
        return { sessionId: sid, agent, status: r.applied, model: r.model ?? null, effort: r.effort ?? null, ...(r.ultracode !== undefined ? { ultracode: r.ultracode } : {}), ...(r.speed ? { speed: r.speed } : {}), ...(r.note ? { note: r.note } : {}) };
      }
      const body = { session: needSid(sid) };
      for (const k of ['model', 'effort', 'ultracode', 'speed']) if (req[k] !== undefined) body[k] = req[k];
      const r = await internalRequest(env.identity, 'POST', '/api/claude/session-config', body);
      if (r.status !== 200) throw new OpError(r.status === 404 ? 'not_found' : r.status === 400 ? 'bad_args' : r.status === 403 ? 'forbidden' : 'failed', routeError(r));
      const j = r.json || {};
      const p = j.prefs || {};
      return { sessionId: sid, agent, status: j.applied, model: p.model || null, effort: p.effort || null, ultracode: !!p.ultracode, speed: p.speed || (p.fast ? 'fast' : 'standard'), ...(Array.isArray(j.notes) && j.notes.length ? { note: j.notes.join('') } : {}) };
    }
    // 别家：先问那一家有没有这个会话（同 chat.send 的约定 ①：明确回 false 才拦，答不上来照常往下走，5 秒为限）
    const d = getDriver(agent);
    if (d && typeof d.exists === 'function') {
      let had;
      try { had = await Promise.race([Promise.resolve(d.exists(ctx, sid)), sleep(5000).then(() => undefined)]); } catch { had = undefined; }
      if (had === false) throw new OpError('not_found', `${agent} 那边没有这个会话`, { hint: '会话 id 来自 sessions.list / chat.send 的返回；agent 填对那一家' });
    }
    const r = await configureSession(ctx, agent, sid, req);
    if (!r.ok) throw new OpError(r.code === 'unsupported' ? 'unavailable' : r.code || 'failed', r.reason);
    return { sessionId: sid, agent, status: r.applied, model: r.model ?? null, effort: r.effort ?? null, ...(r.note ? { note: r.note } : {}) };
  },
});

defineOp({
  name: 'chat.pending', title: '列出在等人回答的提问与审批',
  desc: '不带 sessionId = 你所有会话里在等的；带 = 只看那个会话。每项给出 id、种类（question 提问 / approval 工具审批 / plan 计划审批 / paused 安全暂停）、内容和回答方式。'
    + 'agent:"agy" 看 Antigravity 的（只有 approval 与 question 两种）。',
  need: ['agent:claude'], needFor: needAgent,
  params: { agent: AGENT_PARAM, sessionId: { type: 'string', desc: '只看这个会话' } },
  handler: async (ctx, args, env) => {
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'pending');
    const sids = args.sessionId ? [needSid(args.sessionId)] : [...sessionQuestions.keysFor(ctx.key)];
    return { pending: sids.flatMap((sid) => pendingOf(ctx, sid)) };
  },
});

defineOp({
  name: 'chat.answer', title: '回答 Claude 的提问或审批',
  desc: [
    'id 来自 chat.pending / chat.wait 的 pending。',
    '提问（question）：answers 每个问题一项，可以是选项文字，或 {selected:[选项…], custom:"自定义回答"}。',
    '工具审批（approval）：decision = once（这次允许）/ always（以后同类都允许）/ auto（允许并切自动模式）/ deny（拒绝，可带 feedback 说明原因）。',
    '计划审批（plan）：decision = accept（可带 mode 指定之后的权限模式）/ reject / revise（带 feedback）。',
    '安全暂停（paused）：choice = retry_fallback / edit_prompt。cancel=true 表示不作答。',
    '用户的界面上同一张卡会同步消失。工具审批放行的是真操作，替用户批之前想清楚。',
    'agent:"agy" 回答 Antigravity 的：审批 decision = once / always（都是只允许这一次）/ deny；提问用 answers 或 cancel。',
  ].join(''),
  access: 'write', need: ['agent:claude'], needFor: needAgent,
  params: {
    agent: AGENT_PARAM,
    id: { type: 'string', required: true, desc: '提问 / 审批的 id' },
    answers: { type: 'array', desc: '提问的答案' },
    decision: { type: 'string', enum: ['once', 'always', 'auto', 'deny', 'accept', 'reject', 'revise', 'clear'] },
    mode: { type: 'string', enum: [...PERMISSION_MODES], desc: '计划通过后切到的权限模式' },
    feedback: { type: 'string', max: 8000 },
    choice: { type: 'string', enum: ['retry_fallback', 'edit_prompt'] },
    cancel: { type: 'boolean', default: false },
  },
  handler: async (ctx, args, env) => {
    // 12-13：会话里调和用户本人一样能答（含开着「先问我」的协作空间里的卡；那个开关会话里也能改）
    if (otherAgent(args)) return viaAgent(ctx, args, env, 'answer');
    const body = { qid: args.id };
    if (args.cancel) body.cancelled = true;
    else {
      if (args.answers) {
        // 字符串答案：是某个选项就当选中，否则当自定义回答
        const p = pendingFromAnyGen(ctx, args.id);
        const qs = p && p.kind === 'question' ? p.questions : [];
        body.answers = args.answers.map((a, i) => {
          if (a && typeof a === 'object') return { selected: Array.isArray(a.selected) ? a.selected.map(String) : [], ...(a.custom ? { custom: String(a.custom) } : {}) };
          const s = String(a ?? '');
          return (qs[i]?.options || []).includes(s) ? { selected: [s] } : { selected: [], custom: s };
        });
      }
      if (args.decision) body.decision = args.decision === 'revise' ? 'revise' : args.decision;
      if (args.mode) body.mode = args.mode;
      if (args.feedback) body.feedback = args.feedback;
      if (args.choice) body.choice = args.choice;
      if (!body.answers && !body.decision && !body.choice) throw new OpError('bad_args', '要给 answers、decision 或 choice 之一（或 cancel=true）');
    }
    const r = await internalRequest(env.identity, 'POST', '/api/answer', body);
    if (r.status === 404) throw new OpError('not_found', '这个提问已经答过、超时或不存在', { hint: '用 chat.pending 看现在还在等的' });
    if (r.status === 403) throw new OpError('forbidden', '这不是你的会话里的提问');
    if (r.status !== 200) throw new OpError('failed', routeError(r));
    return { answered: true, id: args.id, next: '用 chat.wait 等这一轮接着跑完' };
  },
});

function pendingFromAnyGen(ctx, qid) {
  for (const sid of sessionQuestions.keysFor(ctx.key)) {
    const hit = pendingOf(ctx, sid).find((p) => p.id === qid);
    if (hit) return hit;
  }
  return null;
}
