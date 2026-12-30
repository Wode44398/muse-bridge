// Codex 服务端请求 → bridge 审批卡 / 提问卡（方案第五节的映射表）。
//   approvalBridge：挂在这一轮线程上的处理器；不归它管的请求（item/tool/call 等）返回 undefined 交给下一级。
//     处理器另带 onNotification：这一轮的原始通知要先经过它——改文件审批的 diff 取自 item/started 的缓存，
//     serverRequest/resolved 据此收卡。
//   askToolCard：工具中枢的工具（不经 Codex 审批）由 bridge 自己问，「始终允许」按会话记住 namespace + tool。

import { closeByCodex, closeCard, decisionOf, localQid, presentCard, qidOf } from './cards.mjs';
import * as E from './events.mjs';
import * as R from './replies.mjs';
import { outsideRoots, permissionPaths } from './fence.mjs';
import { userOnlyOn } from '@bridge/core/runtime/user-only.mjs';

const MAX_CACHED_ITEMS = 200;

// 卡片结局里 by 的取值：没有真人作答时说明原因；用户点了取消记 user
function byOf(out, decision) {
  if (out.why) return { by: out.why };
  return decision === 'cancelled' ? { by: 'user' } : {};
}

// 超时（无人值守的轮）按拒绝回给 Codex——取消会让 Codex 自己中断这一轮，而中断已由发卡那边做了
const replyDecision = (out, decision) => (out.why === 'timeout' ? 'deny' : decision);

function threadOf(params, o) {
  return String(params?.threadId || o.getGen?.()?.sessionId || '');
}
function sessionOf(threadId, o) {
  return o.getGen?.()?.sessionId || threadId || null;
}

function warn(o, message) {
  try { o.send({ type: 'warning', message }); } catch {}
}

async function presentQuestion(ctx, o, ev) {
  const out = await presentCard(ctx, o, {
    qid: ev.qid, sessionId: ev.sessionId, ev, kind: 'question',
    questions: ev.questions.map((q) => ({ header: q.header, question: q.question })),
  });
  const answered = out.ans && !out.ans.cancelled ? out.ans : null;
  try { o.send(E.questionAnswer(ev.qid, answered && Array.isArray(answered.answers) ? answered.answers : (answered ? [] : null), byOf(out, answered ? 'answered' : 'cancelled'))); } catch {}
  return out;
}

/**
 * 异步提问的卡（agents/codex/ask-wait.mjs）。背后没有挂着的服务端请求，答复由调用方另送。
 * 没人作答到点了不停这一轮：提问本来就允许模型自己拿主意。
 * @param {{ threadId:string, turnId:string, itemId:string, questions:object[] }} q
 * @returns {{ questions:object[], done:Promise<{ ans:any, why:string }>, close:()=>void }}
 */
export function askQuestionCard(ctx, o, { threadId, turnId, itemId, questions }) {
  const qid = localQid(threadId);
  const ev = E.asyncInputEvent({ qid, sessionId: sessionOf(threadId, o), threadId, turnId, itemId, questions });
  const done = presentQuestion(ctx, { ...o, interrupt: () => {} }, ev);
  return { questions: ev.questions, done, close: () => closeCard(qid) };
}

/**
 * @param {object} ctx 身份
 * @param {{ getGen:()=>any, send:(ev:object)=>void, signal?:AbortSignal, unattended?:boolean|(()=>boolean), interrupt?:()=>void }} o
 */
export function approvalBridge(ctx, o) {
  const changesByItem = new Map(); // itemId -> changes：改文件审批本身不带改动内容

  const cachedChanges = (itemId) => {
    if (changesByItem.has(itemId)) return changesByItem.get(itemId);
    // 没接上通知时退回这一轮的事件缓冲：stream.mjs 把 item/started 映射成了 file_change 工具事件
    const events = o.getGen?.()?.events;
    if (Array.isArray(events)) {
      for (let i = events.length - 1; i >= 0; i--) {
        const t = events[i]?.type === 'tool' ? events[i].tool : null;
        if (t && t.kind === 'file_change' && t.id === itemId && Array.isArray(t.changes)) return t.changes;
      }
    }
    return null;
  };

  async function approvalCard(ev, rule = false) {
    const out = await presentCard(ctx, o, {
      qid: ev.qid, sessionId: ev.sessionId, ev, kind: 'permission',
      questions: [{ header: 'Codex', question: ev.title + (ev.preview?.command ? '：' + E.shownCommand(ev.preview.command).slice(0, 200) : '') }],
    });
    const decision = decisionOf(out, { always: ev.canAlways, rule });
    try { o.send(E.permAnswer(ev, out.why ? 'cancelled' : decision, byOf(out, decision))); } catch {}
    return replyDecision(out, decision);
  }

  // 越界的请求不弹卡：直接拒，并在这一轮里留一句原因（成员看得到为什么被拒）
  const refuse = (message, reply) => { warn(o, message); return reply; };

  async function onCommand(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    // 成员：命令的工作目录与附带的额外权限也不许越出工作空间（命令本身的路径解析不了，靠沙箱）
    if (ctx?.kind !== 'admin') {
      const extra = p.additionalPermissions ? permissionPaths(p.additionalPermissions) : { paths: [], unverifiable: false };
      const out = outsideRoots(ctx, [p.cwd, ...extra.paths].filter(Boolean), o.getGen?.()?.cwd);
      if (extra.unverifiable || out.length) return refuse('拒绝了一次命令：工作目录或申请的额外权限不在你的工作空间内。', R.commandReply('deny'));
    }
    const ev = E.commandEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p, canRule: ctx?.kind === 'admin' });
    const d = await approvalCard(ev, ev.codex.canRule);
    return R.commandReply(d, ev.codex.proposedRule);
  }

  async function onFileChange(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    const changes = cachedChanges(p.itemId);
    if (ctx?.kind !== 'admin') {
      if (!changes || !changes.length) return refuse('拒绝了一次改文件：看不到要改哪些文件，无法核对是否在你的工作空间内。', R.fileChangeReply('deny'));
      const out = outsideRoots(ctx, [...changes.map((c) => c?.path), ...changes.map((c) => c?.kind?.move_path), p.grantRoot].filter(Boolean), o.getGen?.()?.cwd);
      if (out.length) return refuse('拒绝了一次改文件：目标不在你的工作空间内（' + out.slice(0, 3).join('、') + '）。', R.fileChangeReply('deny'));
    }
    const ev = E.fileChangeEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p, changes: changes || [] });
    return R.fileChangeReply(await approvalCard(ev));
  }

  async function onPermissions(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    if (ctx?.kind !== 'admin') {
      const { paths, unverifiable } = permissionPaths(p.permissions);
      const out = outsideRoots(ctx, paths, p.cwd || o.getGen?.()?.cwd);
      if (unverifiable || out.length) return refuse('拒绝了一次权限申请：申请的目录不在你的工作空间内。', R.permissionsReply('deny'));
    }
    const ev = E.permissionsEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p });
    return R.permissionsReply(await approvalCard(ev), p.permissions);
  }

  async function onMcpTool(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    const ev = E.mcpToolEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p });
    return R.mcpToolReply(await approvalCard(ev));
  }

  const questionCard = (ev) => presentQuestion(ctx, o, ev);

  async function onUserInput(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    const ev = E.userInputEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p });
    const out = await questionCard(ev);
    return R.userInputReply(ev.questions, out.why ? null : out.ans);
  }

  async function onElicitation(req) {
    const p = req.params || {};
    const tid = threadOf(p, o);
    const { ev, fields } = E.elicitationEvent({ qid: qidOf(tid, req.id), sessionId: sessionOf(tid, o), requestId: req.id, params: p });
    const out = await questionCard(ev);
    if (out.why === 'timeout') return R.mcpToolReply('deny');
    const ans = out.why ? null : out.ans;
    return p.mode === 'url' ? R.urlReply(ans) : R.formReply(fields, ans);
  }

  const pick = (req) => {
    switch (req?.method) {
      case 'item/commandExecution/requestApproval': return onCommand;
      case 'item/fileChange/requestApproval': return onFileChange;
      case 'item/permissions/requestApproval': return onPermissions;
      case 'item/tool/requestUserInput': return onUserInput;
      case 'mcpServer/elicitation/request':
        return req.params?._meta?.codex_approval_kind === 'mcp_tool_call' ? onMcpTool : onElicitation;
      default: return null;
    }
  };

  // 被打断时 Codex 先推 turn/completed、再推 serverRequest/resolved：那时这一轮已经摘掉，onNotification 收不到。
  // 卡片挂着期间直接订这个线程的通知，resolved 晚到也收得了卡
  const watches = new Map(); // threadId -> { off, n }
  const watch = (client, threadId) => {
    if (!threadId || typeof client?.subscribeThread !== 'function') return () => {};
    let w = watches.get(threadId);
    if (!w) {
      const off = client.subscribeThread(threadId, (method, params) => {
        if (method === 'serverRequest/resolved' && params?.requestId != null) closeByCodex(threadId, params.requestId);
      });
      watches.set(threadId, (w = { off, n: 0 }));
    }
    w.n += 1;
    return () => {
      w.n -= 1;
      if (w.n <= 0 && watches.get(threadId) === w) { watches.delete(threadId); w.off(); }
    };
  };

  const handler = (req, client) => {
    const fn = pick(req);
    if (!fn) return undefined;
    const off = watch(client, threadOf(req.params, o));
    return fn(req).finally(off);
  };

  /** 这一轮的原始通知（agents/codex.mjs 转进来）。 */
  handler.onNotification = (method, params) => {
    if (method === 'item/started' || method === 'item/completed') {
      const item = params?.item;
      if (item?.type !== 'fileChange' || !item.id) return;
      if (method === 'item/completed') { changesByItem.delete(item.id); return; }
      changesByItem.set(item.id, Array.isArray(item.changes) ? item.changes : []);
      if (changesByItem.size > MAX_CACHED_ITEMS) changesByItem.delete(changesByItem.keys().next().value);
      return;
    }
    if (method === 'serverRequest/resolved' && params?.threadId && params.requestId != null) {
      closeByCodex(params.threadId, params.requestId);
    }
  };

  return handler;
}

// ---- 工具中枢的审批卡 ------------------------------------------------------------------------

// 「始终允许」记在这一会话上（身份 + 线程），只在本进程里：与 Codex 自己的 acceptForSession 同一口径，重启即失效
const MAX_GRANT_SESSIONS = 1000;
const grants = new Map(); // `${ctxKey}\n${threadId}` -> Set<`${namespace}\n${tool}`>
const grantKey = (ctx, threadId) => `${ctx?.key || 'admin'}\n${threadId}`;
const toolKey = (namespace, tool) => `${namespace}\n${tool}`;

function granted(ctx, threadId, namespace, tool) {
  return !!threadId && !!grants.get(grantKey(ctx, threadId))?.has(toolKey(namespace, tool));
}
function grant(ctx, threadId, namespace, tool) {
  if (!threadId) return;
  const k = grantKey(ctx, threadId);
  let set = grants.get(k);
  if (!set) {
    grants.set(k, (set = new Set()));
    if (grants.size > MAX_GRANT_SESSIONS) grants.delete(grants.keys().next().value);
  }
  set.add(toolKey(namespace, tool));
}

/**
 * @param {object} ctx 身份
 * @param {{ getGen:()=>any, send:(ev:object)=>void, signal?:AbortSignal, unattended?:boolean|(()=>boolean), interrupt?:()=>void }} o
 * @param {{ namespace:string, tool:string, args?:object, title?:string, detail?:string, requestId?:string|number, callId?:string }} req
 *   requestId：这次调用对应的 item/tool/call 请求 id。给了就用它做卡片键，Codex 了结那条请求（被打断）时卡片跟着收
 *   callId：item/tool/call 的 callId（= 工具行的 item id），卡片的 toolUseId 用它，前端据此把被拒的那行标出来
 * @returns {Promise<'once'|'always'|'deny'|'cancelled'>}
 */
// 「始终允许」记到多细：bridge.call 是一个入口挂着几百个操作（含删除、发消息），按操作名记，别批一次放行全部
function grantTool(namespace, tool, args) {
  if (namespace === 'bridge' && tool === 'call') {
    const op = typeof args?.op === 'string' ? args.op : (typeof args?.name === 'string' ? args.name : '');
    return op ? `call:${op.slice(0, 80)}` : 'call:?';
  }
  return tool;
}

// req.strict：协作空间的「先问我」——不认以前的「始终允许」、卡上不给「始终允许」（点了也只算这一次）
// req.userOnly：要用户本人同意的调用——卡与待回答条目都标上，agent 列不出也答不了（pending-cards.mjs）；设置里关着「敏感操作须本人批准」时不标；req.fields：卡面字段行（不给按 args 排）
export async function askToolCard(ctx, o, req) {
  const namespace = String(req?.namespace || '');
  const tool = String(req?.tool || '');
  const strict = req?.strict === true;
  const grantKey = grantTool(namespace, tool, req?.args);
  const threadId = String(o?.getGen?.()?.sessionId || '');
  if (!strict && granted(ctx, threadId, namespace, grantKey)) return 'always';
  const qid = threadId && req?.requestId != null ? qidOf(threadId, req.requestId) : localQid(threadId || 'new');
  const userOnly = req?.userOnly === true && userOnlyOn(ctx);
  const ev = E.hubToolEvent({ qid, sessionId: threadId || null, namespace, tool, args: req?.args, title: req?.title, detail: req?.detail, callId: req?.callId, canAlways: !strict && !userOnly, userOnly, fields: req?.fields });
  const out = await presentCard(ctx, o, {
    qid, sessionId: threadId || null, ev, kind: 'permission', userOnly,
    questions: [{ header: 'Codex', question: ev.title }],
  });
  const decision = decisionOf(out, { always: !strict });
  try { o.send(E.permAnswer(ev, out.why ? 'cancelled' : decision, byOf(out, decision))); } catch {}
  if (out.why === 'timeout') return 'deny';
  if (decision === 'always') grant(ctx, threadId, namespace, grantKey);
  return decision;
}

/** 测试用 */
export function _resetToolGrants() { grants.clear(); }
