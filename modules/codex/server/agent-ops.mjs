// bridge 的 agent 操作管到 Codex：sessions.list / search / read 与 chat.send / wait / stop / pending / answer
// 带 agent:'codex' 时由核心（src/agent-api/ops/chat.mjs）转到这里，overview 也来问一句在跑什么。
// 返回的形状与 Claude / agy 那份一致（status: running|done|needs_input|error|stopped|queued|idle）。
// 写操作一律走现成路由（/api/chat、/api/codex/stop、/api/codex/thread/*、/api/answer），准入、额度、附件守卫都在路由里。

import { findGenBySession, getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import * as codexHist from './codex-history.mjs';
import * as codexProjects from './codex-projects.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { ownsThread } from './ownership.mjs';

const LABEL = 'Codex';
const TERMINAL = new Set(['done', 'error', 'interrupted']);
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), sleep(ms)]);
const keyOf = (ctx) => codexGenKey(ctx?.key || 'admin');

function needSid(ctx, kit, v) {
  const s = String(v || '').trim();
  if (!ID_RE.test(s)) throw new kit.OpError('bad_args', 'sessionId 格式不对', { hint: 'Codex 的会话 id 来自 sessions.list / chat.send（agent:"codex"）的返回' });
  if (!ownsThread(ctx, s)) throw new kit.OpError('not_found', '没有这个 Codex 会话');
  return s;
}

// ---- 在等人的卡：从这一轮的事件缓冲里取卡面（选项、预览），待回答表里有的才算 ----
export function pendingOfGen(ctx, gen) {
  if (!gen || gen.done || !gen.sessionId) return [];
  const open = new Set(sessionQuestions.list(gen.sessionId).filter((e) => !e.ownerKey || e.ownerKey === ctx.key).map((e) => String(e.qid)));
  if (!open.size) return [];
  const out = [];
  for (const ev of gen.events) {
    if (!open.has(String(ev.qid || ''))) continue;
    if (ev.type === 'perm_request') {
      out.push({
        id: ev.qid, sessionId: gen.sessionId, kind: 'approval', tool: ev.tool || ev.preview?.kind || '',
        title: clip(ev.title || ev.displayName || '', 300),
        ...(ev.preview?.command ? { command: clip(ev.preview.command, 1000) } : {}),
        answerWith: `decision: once（允许这一次）${ev.canAlways ? '| always（本会话都允许）' : ''}| deny（拒绝）；或 cancel=true`,
      });
    } else if (ev.type === 'question') {
      out.push({
        id: ev.qid, sessionId: gen.sessionId, kind: 'question', message: clip(ev.message || '', 2000),
        questions: (ev.questions || []).map((q) => ({ header: q.header || '', question: q.question || '', multiSelect: !!q.multiSelect, options: (q.options || []).map((o) => o.label).filter(Boolean) })),
        answerWith: 'answers: 每个问题一项——选项文字（字符串）或 {selected:[…], custom:"…"}；或 cancel=true',
      });
    }
    open.delete(String(ev.qid));
  }
  return out;
}

function partialText(events, max = 2000) {
  let s = '';
  for (const ev of events) {
    if (ev.type === 'text' && typeof ev.text === 'string') s += ev.text;
    else if (ev.type === 'tool') s += '\n';
  }
  s = s.trim();
  return s.length > max ? '…' + s.slice(-max) : s;
}

function turnResult(ctx, sid, g) {
  let done = null, err = null, interrupted = null;
  for (const ev of g.events) {
    if (ev.type === 'done') done = ev;
    else if (ev.type === 'error') err = ev;
    else if (ev.type === 'interrupted') interrupted = ev;
  }
  if (done) {
    const files = (Array.isArray(done.attachments) ? done.attachments : []).map((a) => a.path || a.name).filter(Boolean);
    return { sessionId: sid, status: 'done', reply: String(done.result || ''), ...(files.length ? { files } : {}) };
  }
  if (err) return { sessionId: sid, status: 'error', error: String(err.message || '这一轮出错了'), ...(err.limit ? { limit: err.limit } : {}) };
  if (interrupted || g.done) return { sessionId: sid, status: 'stopped', partial: interrupted?.result ? clip(interrupted.result, 2000) : partialText(g.events) };
  const pending = pendingOfGen(ctx, g);
  if (pending.length) return { sessionId: sid, status: 'needs_input', pending, partial: partialText(g.events), next: '用 chat.answer（agent:"codex"）回答，再 chat.wait 等结果' };
  return { sessionId: sid, status: 'running', startedAt: g.startedAt || 0, partial: partialText(g.events), next: '稍后 chat.wait（agent:"codex"）继续等' };
}

/** 等这个会话当前这一轮。没有这一轮的记录返回 null。 */
export async function waitCodexTurn(ctx, sid, seconds, signal) {
  const key = keyOf(ctx);
  const deadline = Date.now() + Math.max(0, seconds) * 1000;
  for (;;) {
    const g = findGenBySession(key, sid);
    if (!g) return null;
    const r = turnResult(ctx, sid, g);
    if (r.status !== 'running' || Date.now() >= deadline || signal?.aborted) return r;
    await sleep(Math.min(500, Math.max(50, deadline - Date.now())), signal);
  }
}

function liveMap(ctx) {
  const m = new Map();
  for (const g of getLiveGens(keyOf(ctx))) if (g.sessionId) m.set(g.sessionId, g);
  return m;
}

// ---- 操作 ----
async function list(ctx, args) {
  let rows = codexHist.listConversations(ctx.codexHist);
  rows = args.archived ? rows.filter((s) => s.archived) : rows.filter((s) => !s.archived);
  if (args.project) rows = rows.filter((s) => s.projectId === args.project);
  const live = liveMap(ctx);
  const offset = Math.max(0, Number.parseInt(args.cursor, 10) || 0);
  const limit = args.limit || 30;
  const page = rows.slice(offset, offset + limit).map((s) => {
    const g = live.get(s.id);
    return {
      id: s.id, title: s.title || '', updatedAt: s.mtime || 0, project: s.projectId || '',
      ...(s.projectName ? { projectName: s.projectName } : {}), ...(s.accountId ? { account: s.accountId } : {}),
      ...(g ? { running: true } : {}), ...(g && pendingOfGen(ctx, g).length ? { pending: true } : {}),
      ...(s.archived ? { archived: true } : {}),
    };
  });
  return { agent: 'codex', sessions: page, ...(rows.length > offset + limit ? { more: true, cursor: String(offset + limit) } : {}) };
}

// 全文搜索：按 sidecar 里的标题与对话正文找（Codex 的 rollout 不另建索引）
async function search(ctx, args) {
  const q = String(args.q || '').trim().toLowerCase();
  if (!q) return { agent: 'codex', results: [] };
  const archived = args.archived || 'include';
  const out = [];
  for (const s of codexHist.listConversations(ctx.codexHist)) {
    if (archived === 'exclude' && s.archived) continue;
    if (archived === 'only' && !s.archived) continue;
    const d = codexHist.loadConversation(s.id, ctx.codexHist);
    let match = '', snippet = '', role = '';
    if (String(s.title || '').toLowerCase().includes(q)) { match = 'title'; snippet = s.title; }
    else for (const m of d?.messages || []) {
      const t = String(m.text || '');
      const at = t.toLowerCase().indexOf(q);
      if (at >= 0) { match = 'content'; role = m.role; snippet = t.slice(Math.max(0, at - 60), at + 120); break; }
    }
    if (!match) continue;
    out.push({ id: s.id, title: s.title || '', updatedAt: s.mtime || 0, ...(s.projectName ? { projectName: s.projectName } : {}), snippet: clip(snippet, 200), matchedIn: match, ...(role ? { role } : {}), ...(s.archived ? { archived: true } : {}) });
    if (out.length >= (args.limit || 20)) break;
  }
  return { agent: 'codex', results: out };
}

async function read(ctx, args, env, kit) {
  const sid = needSid(ctx, kit, args.sessionId);
  const d = codexHist.loadConversation(sid, ctx.codexHist);
  if (!d) throw new kit.OpError('not_found', '没有这个 Codex 会话');
  const all = d.messages || [];
  const limit = args.limit || 20;
  const title = codexHist.listConversations(ctx.codexHist).find((s) => s.id === sid)?.title || '';
  const g = findGenBySession(keyOf(ctx), sid);
  return {
    agent: 'codex', sessionId: sid, title, project: d.projectId || '', ...(d.accountId ? { account: d.accountId } : {}),
    messages: all.slice(-limit).map((m) => ({
      role: m.role, text: String(m.text || '').trim(),
      ...((m.attachments || []).length ? { files: m.attachments.map((a) => a.name || a.path).filter(Boolean) } : {}),
    })),
    ...(all.length > limit ? { truncated: true } : {}),
    ...(g && !g.done ? { running: true } : {}),
  };
}

// project：Codex 项目 id，或一个文件夹绝对路径（没有就建一个项目）
function projectIdOf(ctx, kit, v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (!/[\\/]/.test(s)) return s;
  try { return codexProjects.createProject(ctx.codexProjects, ctx, { path: s }).id; }
  catch (e) { throw new kit.OpError(e?.status === 403 ? 'forbidden' : 'bad_args', e?.message || '项目路径不可用'); }
}

async function send(ctx, args, env, kit) {
  const sid = args.sessionId ? needSid(ctx, kit, args.sessionId) : undefined;
  const key = keyOf(ctx);
  const whenBusy = args.whenBusy || 'queue';
  let live = sid ? findGenBySession(key, sid) : null;
  if (live?.done) live = null;
  if (live && whenBusy === 'steer') {
    const r = await kit.internalRequest(env.identity, 'POST', '/api/codex/thread/steer', { session: sid, text: args.message });
    if (r.status !== 200) throw new kit.OpError(r.status === 409 ? 'conflict' : 'failed', kit.routeError(r));
    return (await waitCodexTurn(ctx, sid, args.wait || 0, env.signal)) || { sessionId: sid, status: 'running', note: '已插进正在跑的这一轮' };
  }
  if (live && whenBusy === 'queue') {
    const r = await kit.internalRequest(env.identity, 'POST', '/api/codex/thread/queue/add', { session: sid, text: args.message });
    if (r.status !== 200) throw new kit.OpError('failed', kit.routeError(r));
    return { sessionId: sid, status: 'queued', note: '这一轮结束后 Codex 自动接着跑这条', next: '之后 chat.wait（agent:"codex"）等结果' };
  }
  if (live && whenBusy === 'replace') {
    try { live.abort.abort(); } catch {}
    await within(live.settled, 15_000);
  }
  const body = { message: args.message, agent: 'codex' };
  if (sid) body.sessionId = sid;
  else {
    const pid = projectIdOf(ctx, kit, args.project);
    if (!pid) throw new kit.OpError('bad_args', '新开 Codex 会话要给 project（Codex 项目 id 或文件夹绝对路径）', { hint: 'projects.list 看已有项目' });
    body.codexProjectId = pid;
  }
  if (args.model) body.codexModel = args.model;
  if (args.effort) body.codexEffort = args.effort;
  if (args.account) body.codexAccount = args.account;
  if (Array.isArray(args.attachments) && args.attachments.length) body.attachments = args.attachments.map(String).slice(0, 20);
  const r = await kit.internalRequest(env.identity, 'POST', '/api/chat', body, {
    until: (ev) => ev.type === 'session' || TERMINAL.has(ev.type), timeoutMs: 90_000,
  });
  if (!r.sse) {
    const code = r.status === 401 ? 'unauthorized' : r.status === 403 ? 'forbidden' : r.status === 404 ? 'not_found' : r.status === 429 ? 'quota' : r.status === 409 ? 'conflict' : r.status === 400 ? 'bad_args' : 'failed';
    throw new kit.OpError(code, kit.routeError(r));
  }
  const sessEv = r.events.find((ev) => ev.type === 'session');
  const errEv = r.events.find((ev) => ev.type === 'error');
  r.res.detach();
  const got = (sessEv && sessEv.sessionId) || sid;
  if (!got) {
    if (errEv) throw new kit.OpError('failed', String(errEv.message || '没能开始'));
    throw new kit.OpError('failed', r.timedOut ? '等了 90 秒还没开始，稍后用 overview 看看' : '没能开始这一轮');
  }
  return (await waitCodexTurn(ctx, got, args.wait || 0, env.signal)) || { sessionId: got, status: 'running', next: 'chat.wait（agent:"codex"）等结果' };
}

async function wait(ctx, args, env, kit) {
  const sid = needSid(ctx, kit, args.sessionId);
  const r = await waitCodexTurn(ctx, sid, args.timeout ?? 60, env.signal);
  if (r) return r;
  const d = codexHist.loadConversation(sid, ctx.codexHist);
  const last = [...(d?.messages || [])].reverse().find((m) => m.role === 'assistant');
  return { sessionId: sid, status: 'idle', reply: last ? String(last.text || '').trim() : '', note: '这个会话现在没有在跑的轮；reply 是最后一条回答' };
}

async function stop(ctx, args, env, kit) {
  const sid = needSid(ctx, kit, args.sessionId);
  const r = await kit.internalRequest(env.identity, 'POST', '/api/codex/stop', { sessionId: sid });
  if (r.status !== 200) throw new kit.OpError(r.status === 403 ? 'forbidden' : 'failed', kit.routeError(r));
  return { sessionId: sid, stopped: true };
}

async function pending(ctx, args, env, kit) {
  const live = liveMap(ctx);
  if (args.sessionId) return { pending: pendingOfGen(ctx, live.get(needSid(ctx, kit, args.sessionId))) };
  return { pending: [...live.values()].flatMap((g) => pendingOfGen(ctx, g)) };
}

// 字符串答案：是选项文字就当选中，否则当自定义回答（卡片作答格式同 Claude 的 AskUserQuestion）
function answerItem(q, a) {
  if (a && typeof a === 'object' && !Array.isArray(a)) return { selected: (a.selected || []).map(String), ...(a.custom ? { custom: String(a.custom) } : {}) };
  const opts = (q?.options || []).map((o) => o.label);
  const list = Array.isArray(a) ? a.map(String) : [String(a ?? '')];
  const selected = list.filter((s) => opts.includes(s));
  const custom = list.filter((s) => !opts.includes(s) && s).join('\n');
  return { selected, ...(custom ? { custom } : {}) };
}

async function answer(ctx, args, env, kit) {
  const qid = String(args.id || '');
  let gen = null, ev = null;
  for (const g of getLiveGens(keyOf(ctx))) {
    const hit = pendingOfGen(ctx, g).find((p) => p.id === qid);
    if (hit) { gen = g; ev = g.events.find((e) => e.qid === qid && (e.type === 'perm_request' || e.type === 'question')); break; }
  }
  if (!gen || !ev) throw new kit.OpError('not_found', '这个提问已经答过、超时或不存在', { hint: '用 chat.pending（agent:"codex"）看现在还在等的' });
  let body;
  if (args.cancel) body = { qid, cancelled: true };
  else if (ev.type === 'perm_request') {
    const d = ['once', 'accept'].includes(args.decision) ? 'once' : args.decision === 'always' ? 'always' : ['deny', 'reject'].includes(args.decision) ? 'deny' : '';
    if (!d) throw new kit.OpError('bad_args', '审批要给 decision：once / always / deny（或 cancel=true）');
    body = { qid, decision: d };
  } else {
    if (!Array.isArray(args.answers)) throw new kit.OpError('bad_args', '提问要给 answers（每个问题一项），或 cancel=true');
    body = { qid, answers: (ev.questions || []).map((q, i) => answerItem(q, args.answers[i])) };
  }
  const r = await kit.internalRequest(env.identity, 'POST', '/api/answer', body);
  if (r.status === 404) throw new kit.OpError('not_found', '这个提问已经答过、超时或不存在');
  if (r.status !== 200) throw new kit.OpError(r.status === 403 ? 'forbidden' : 'failed', kit.routeError(r));
  return { answered: true, id: qid, sessionId: gen.sessionId, next: '用 chat.wait（agent:"codex"）等这一轮接着跑完' };
}

function overview(ctx) {
  const running = [];
  const waiting = [];
  for (const g of getLiveGens(keyOf(ctx))) {
    if (!g.sessionId) continue;
    running.push({ sessionId: g.sessionId, startedAt: g.startedAt || 0, prompt: String(g.userText || '').slice(0, 200) });
    for (const p of pendingOfGen(ctx, g)) waiting.push({ id: p.id, sessionId: p.sessionId, kind: p.kind, summary: p.title || p.message || p.questions?.[0]?.question || '' });
  }
  return { agent: 'codex', label: LABEL, running, pending: waiting };
}

export const codexAgentOps = { list, search, read, send, wait, stop, pending, answer, overview };
