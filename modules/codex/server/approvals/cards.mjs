// 审批卡 / 提问卡的发卡与等待：照 Claude 页 makePermissionGate 的 hold / wait / release 口径，复用核心的通用件
//（waitForAnswer 的待答表、sessionQuestions 的待回答点、总线 question、POST /api/answer），但不绑 Claude SDK 的语义。
// 卡片怎么画、答案怎么翻成 Codex 的回复，在 events.mjs / replies.mjs。

import { randomBytes } from 'node:crypto';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { pendingQuestions, pendingFor, sessionQuestions, waitForAnswer } from '@bridge/core/runtime/questions.mjs';
import { noteCardNeed } from './need-meta.mjs';

// 无人值守的轮（定时任务、agent-api 代发）没人会来点卡：等这么久就拒掉并停下这一轮，免得挂着占住会话
export const UNATTENDED_WAIT_MS = 30 * 60_000;

/** 卡片键：同一条 Codex 服务端请求永远对应同一个 qid，收到 serverRequest/resolved 时据此找到卡。 */
export function qidOf(threadId, requestId) {
  return `codex:${threadId}:${requestId}`;
}

/** 不对应 Codex 服务端请求的卡（工具中枢自己问的）用随机尾巴。 */
export function localQid(threadId) {
  return `codex:${threadId}:local-${randomBytes(6).toString('hex')}`;
}

// 由 bridge 这一侧替用户了结卡片时塞给等待方的值。handleAnswer 只会造 {cancelled:true} 或 {answers…}，
// 带不出 by，所以前端没法冒充这两种结局。
const settledBy = (by) => ({ cancelled: true, by });

function settleIfSame(qid, entry, value) {
  if (entry && pendingQuestions.get(qid) === entry) entry.settle(value);
}

/** Codex 那头已了结这条请求（serverRequest/resolved）：把对应的卡收掉。 */
export function closeByCodex(threadId, requestId) {
  const qid = qidOf(threadId, requestId);
  settleIfSame(qid, pendingQuestions.get(qid), settledBy('codex'));
}

/** 这张卡不用再等了（这条线程上开了别的轮）：按「这一轮已收尾」收掉。 */
export function closeCard(qid) {
  settleIfSame(qid, pendingQuestions.get(qid), settledBy('closed'));
}

/**
 * 这一轮的无人值守判断：调用方给的优先（布尔或函数），否则看 gen 上有没有标。
 * @returns {() => boolean}
 */
export function unattendedOf(o) {
  if (typeof o?.unattended === 'function') return () => !!o.unattended();
  if (typeof o?.unattended === 'boolean') return () => o.unattended;
  return () => !!o?.getGen?.()?.unattended;
}

/**
 * 发一张卡并等人作答。
 * @param {object} ctx 身份（key 用于待回答点与作答鉴权）
 * @param {{ getGen:()=>any, send:(ev:object)=>void, signal?:AbortSignal, unattended?:boolean|(()=>boolean), interrupt?:()=>void }} o
 * @param {{ qid:string, sessionId:string|null, ev:object, kind:'permission'|'question', questions:Array<{header:string, question:string}> }} card
 * @returns {Promise<{ ans:any, why:''|'abort'|'timeout'|'codex'|'closed' }>}
 *   why 非空 = 没有真人作答（停止 / 超时 / Codex 已了结 / 这一轮已收尾），ans 此时为 null
 */
export async function presentCard(ctx, o, { qid, sessionId, ev, kind, questions, userOnly = false }) {
  // 已经停了的轮不再发卡（不然卡片闪一下又收掉，待回答点也跟着闪）
  if (o.signal?.aborted) return { ans: null, why: 'abort' };
  const key = ctx?.key || 'admin';
  const announce = () => { if (sessionId) busPublish(key, { type: 'question', sessionId, pending: pendingFor(sessionId, key), kind }); };
  try { o.send(ev); } catch {}
  // agent：核心据此给通知标上 Codex（不然横幅署名成 Claude、点开也去错页）
  if (sessionId) {
    // userOnly：只能用户本人答的卡（会话工具要的用户同意），agent 的 pending / answer 据此跳过
    const pending = { qid, kind, ownerKey: key, questions, ts: Date.now(), agent: 'codex', ...(userOnly ? { userOnly: true } : {}) };
    // 协作在跑表的 need.obj / need.tool（前端落地方案 S3）：挂在条目旁边的 WeakMap 上，不改条目（need-meta.mjs）
    noteCardNeed(pending, ev);
    sessionQuestions.set(sessionId, pending);
  }
  announce();

  const unattended = unattendedOf(o)();
  const waiting = waitForAnswer(qid, o.signal, unattended ? UNATTENDED_WAIT_MS : 0, key, { userOnly });
  // waitForAnswer 在 Promise 执行器里同步登记，这里拿到的就是这张卡自己的条目；进程重启后请求 id 会从 0 重数，
  // 只认这一份，免得旧轮收尾时把新轮同 qid 的卡也收掉
  const entry = pendingQuestions.get(qid);
  // 这一轮收尾时还挂着的卡（进程崩溃、别处打断而没走停止信号）：一并收掉，不然交互轮的卡没有超时，会一直挂着
  const settled = o.getGen?.()?.settled;
  if (settled && typeof settled.then === 'function') settled.then(() => settleIfSame(qid, entry, settledBy('closed')), () => {});

  let ans = null;
  let why = '';
  try {
    ans = await waiting;
  } catch (error) {
    why = error?.message === 'timeout' ? 'timeout' : 'abort';
  }
  if (ans && ans.cancelled && (ans.by === 'codex' || ans.by === 'closed')) { why = ans.by; ans = null; }
  if (sessionId) sessionQuestions.delete(sessionId, qid);
  announce();
  if (why === 'timeout') {
    // 超时 = 没人管的轮：拒掉之后停下，不然模型换个说法再要一次，又挂 30 分钟
    try { (o.interrupt || (() => o.getGen?.()?.abort?.abort()))(); } catch {}
  }
  return { ans, why };
}

/**
 * 审批卡的结论：once / always / rule / deny / cancelled（含没有真人作答的各种情况）。
 * 卡上没给的放宽档（always / rule）退成只允许这一次：用户的意思是「允许」，只是范围超出了这张卡能给的。
 * 不认识的取值按拒绝算：比按取消（Codex 会因此中断这一轮）更贴近用户点了个「不」。
 */
export function decisionOf({ ans, why }, { always = true, rule = false } = {}) {
  if (why || !ans || ans.cancelled) return 'cancelled';
  const d = String(ans.decision || '');
  if (d === 'once' || d === 'deny') return d;
  if (d === 'always') return always ? 'always' : 'once';
  if (d === 'rule') return rule ? 'rule' : 'once';
  return 'deny';
}
