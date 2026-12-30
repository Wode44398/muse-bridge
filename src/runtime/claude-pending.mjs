// Claude 会话里在等人回答的卡（提问 / 工具审批 / 计划审批 / 安全暂停）与替用户答卡：
// bridge 操作 chat.pending / chat.answer、总览 overview、会话管理（manage_session action:"answer"）共用这一份。
import { findGenBySession } from './gen.mjs';
import { sessionQuestions } from './questions.mjs';
import { internalRequest } from '../agent-api/internal.mjs';
import { identityOfCtx } from './identity.mjs';
import { USER_ONLY_CODE, USER_ONLY_REASON } from './user-only.mjs';

const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

/**
 * 这个会话里在等人回答的卡（只看调用者自己的）。详情从那一轮的帧里补（选项、要批的工具与入参预览）。
 * 只能用户本人答的同意卡（userOnly）不列：列出来就是请 agent 替用户点头。
 */
export function pendingOf(ctx, sid) {
  const entries = sessionQuestions.list(sid).filter((e) => !e.userOnly && (e.ownerKey ? e.ownerKey === ctx.key : ctx.key === 'admin'));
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

/** 在这个身份的全部会话里找一张卡（chat.answer 没给会话时用）。 */
export function pendingById(ctx, qid) {
  for (const sid of sessionQuestions.keysFor(ctx.key)) {
    const hit = pendingOf(ctx, sid).find((p) => p.id === qid);
    if (hit) return hit;
  }
  return null;
}

/**
 * 答卡的请求体（POST /api/answer）。args = { id, answers?, decision?, mode?, feedback?, choice?, cancel? }；decision 的 allow = once。
 * 字符串答案：是某个选项就当选中，否则当自定义回答。返回 { body } 或 { error }。
 */
export function answerBody(ctx, args = {}, card = null) {
  const body = { qid: String(args.id || '') };
  if (!body.qid) return { error: '要给 id：在等的那张卡的 id' };
  if (args.cancel) return { body: { ...body, cancelled: true } };
  if (Array.isArray(args.answers)) {
    const p = card || pendingById(ctx, body.qid);
    const qs = p && p.kind === 'question' ? p.questions : [];
    body.answers = args.answers.map((a, i) => {
      if (a && typeof a === 'object') return { selected: Array.isArray(a.selected) ? a.selected.map(String) : [], ...(a.custom ? { custom: String(a.custom) } : {}) };
      const s = String(a ?? '');
      return (qs[i]?.options || []).includes(s) ? { selected: [s] } : { selected: [], custom: s };
    });
  }
  if (args.decision) body.decision = args.decision === 'allow' ? 'once' : String(args.decision);
  if (args.mode) body.mode = String(args.mode);
  if (args.feedback) body.feedback = String(args.feedback).slice(0, 8000);
  if (args.choice) body.choice = String(args.choice);
  if (!body.answers && !body.decision && !body.choice) return { error: '要给 answers、decision 或 choice 之一（或 cancel）' };
  return { body };
}

const ownUserOnly = (ctx, sid) => sessionQuestions.list(sid)
  .filter((e) => e.userOnly && (e.ownerKey ? e.ownerKey === ctx.key : ctx.key === 'admin'));

/** 这个会话有没有只能用户本人答的卡在等（待答清单据此说一句，不带卡的内容）。 */
export const userOnlyPending = (ctx, sid) => ownUserOnly(ctx, sid).length > 0;

/** 这个 id 是不是这个会话里一张只能用户本人答的卡（pendingOf 不列它，答的时候要说清为什么答不了）。 */
export const userOnlyWaiting = (ctx, sid, id) => ownUserOnly(ctx, sid).some((e) => String(e.qid) === String(id || ''));

/** 替用户答一张卡（与用户本人在界面上答一样，界面上同一张卡同步消失）。返回 { ok } / { ok:false, code, reason }。 */
export async function answerCard(ctx, args = {}, { identity, card } = {}) {
  const b = answerBody(ctx, args, card);
  if (b.error) return { ok: false, code: 'bad_args', reason: b.error };
  const r = await internalRequest(identity || identityOfCtx(ctx), 'POST', '/api/answer', b.body);
  if (r.status === 404) return { ok: false, code: 'not_found', reason: '这张卡已经答过、超时或不存在' };
  if (r.status === 403 && r.json?.code === USER_ONLY_CODE) return { ok: false, code: USER_ONLY_CODE, reason: USER_ONLY_REASON };
  if (r.status === 403) return { ok: false, code: 'forbidden', reason: '这不是你的会话里的卡' };
  if (r.status !== 200) return { ok: false, code: 'failed', reason: (r.json && r.json.error) || `状态 ${r.status}` };
  return { ok: true };
}
