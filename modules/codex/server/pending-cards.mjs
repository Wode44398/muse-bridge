// 在等人回答的卡：bridge 的 agent 操作（agent-ops.mjs 的 chat.pending / chat.answer / overview）与协作驱动的
// pending / answer（collab/manage.mjs）共用。只 import 核心的 gen / questions，不碰 collab.mjs（避免成环）。
//
// 只能用户本人答的卡（userOnly）：会话工具要用户同意的调用（删除会话、动权限类设置，SESSIONS_GROUP.mustAsk 回 'consent'）
// 由工具中枢弹的那张卡。它就是「用户同意」本身，agent 替它点了等于自己批准自己——不列出来、也不许答。

import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';

const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const keyOf = (ctx) => codexGenKey(ctx?.key || 'admin');
export const USER_ONLY_REASON = '这张卡只能用户本人在界面上答';

/** 这一轮里 agent 能看、能答的卡：从事件缓冲里取卡面（选项、预览），待回答表里有的才算；userOnly 的不算。 */
export function pendingOfGen(ctx, gen) {
  if (!gen || gen.done || !gen.sessionId) return [];
  const open = new Set(sessionQuestions.list(gen.sessionId)
    .filter((e) => (!e.ownerKey || e.ownerKey === ctx.key) && !e.userOnly).map((e) => String(e.qid)));
  if (!open.size) return [];
  const out = [];
  for (const ev of gen.events) {
    if (!open.has(String(ev.qid || '')) || ev.userOnly) continue;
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

/** 这一轮是不是停在只能用户本人答的卡上（pendingOfGen 不列它们，各处据此提醒去找用户）。 */
export function userOnlyWaiting(ctx, gen) {
  if (!gen || gen.done || !gen.sessionId) return false;
  return sessionQuestions.list(gen.sessionId).some((e) => (!e.ownerKey || e.ownerKey === ctx.key)
    && (e.userOnly || gen.events.some((ev) => ev.userOnly && String(ev.qid || '') === String(e.qid))));
}

// 这张卡是不是只能用户本人答（卡面或待回答表任一处标了就算）
function userOnlyCard(ctx, qid) {
  for (const g of getLiveGens(keyOf(ctx))) {
    if (!g.sessionId) continue;
    if (sessionQuestions.list(g.sessionId).some((e) => String(e.qid) === qid && e.userOnly)) return true;
    if ((g.events || []).some((e) => e && String(e.qid || '') === qid && e.userOnly)) return true;
  }
  return false;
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

/**
 * 替一张在等的卡拼好答复：{ gen, ev, body } / { code, message }。body 是 /api/answer 收的形状。
 * 审批 decision：once（allow / accept 同义）/ always / deny（reject 同义）；提问给 answers；cancel 撤卡。
 * 只在这一轮还开着、卡还在待回答表里时认（pendingOfGen）；只能用户本人答的卡回 forbidden。
 */
export function answerPlan(ctx, args = {}, { sessionId = null } = {}) {
  const qid = String(args.id || '');
  if (qid && userOnlyCard(ctx, qid)) return { code: 'forbidden', message: USER_ONLY_REASON };
  let gen = null, ev = null;
  for (const g of getLiveGens(keyOf(ctx))) {
    if (sessionId && g.sessionId !== sessionId) continue;
    const hit = pendingOfGen(ctx, g).find((p) => p.id === qid);
    if (hit) { gen = g; ev = g.events.find((e) => e.qid === qid && (e.type === 'perm_request' || e.type === 'question')); break; }
  }
  if (!gen || !ev) return { code: 'not_found', message: '这个提问已经答过、超时或不存在' };
  if (args.cancel) return { gen, ev, body: { qid, cancelled: true } };
  if (ev.type === 'perm_request') {
    const v = String(args.decision || '');
    const d = ['once', 'allow', 'accept'].includes(v) ? 'once' : v === 'always' ? 'always' : ['deny', 'reject'].includes(v) ? 'deny' : '';
    if (!d) return { code: 'bad_args', message: '审批要给 decision：once / always / deny（或 cancel=true）' };
    return { gen, ev, body: { qid, decision: d } };
  }
  if (!Array.isArray(args.answers)) return { code: 'bad_args', message: '提问要给 answers（每个问题一项），或 cancel=true' };
  return { gen, ev, body: { qid, answers: (ev.questions || []).map((q, i) => answerItem(q, args.answers[i])) } };
}
