// 在一个会话里弹一张「允许 / 不允许」问答卡并等用户答：会话工具的派发确认与管会话确认（mcp/session-tools.mjs）、
// bridge 操作从会话里调时的确认（agent-api/ops）共用。审批卡上已经批过这一次调用（tool-approvals.mjs）就不再问。
// 问句与选项说明只给用户看（卡片、在跑表的 need.text、通知横幅），措辞中性；选项名「允许」「不允许」是判定依据，别改。
import { randomBytes } from 'node:crypto';
import { genEmit } from './gen.mjs';
import { busPublish } from './bus.mjs';
import { sessionQuestions, waitForAnswer, pendingFor } from './questions.mjs';
import { takeToolApproval } from './tool-approvals.mjs';
import { userOnlyOn } from './user-only.mjs';

export const ALLOW = '允许';
export const SKIP = '跳过此步骤';
let WAIT_MS = 300_000;
/** 测试用：换掉等待时长（null = 复原 5 分钟）。 */
export function _setConfirmWait(ms) { WAIT_MS = ms == null ? 300_000 : ms; }

/**
 * 问用户要不要做这一步。gen = 这一轮（卡挂在它的会话上）；toolUseId + toolName = 审批卡批过就直接放行。
 * userOnly：只能用户本人在界面上答（agent 经内部请求来答被拒，也不进 agent 看到的「在等的卡」）——放宽权限、删除会话的同意卡用它。
 * 返回 true = 用户点了「允许」。没有会话、轮已经结束、超时、点「不允许」、出错都按 false。
 */
export async function confirmInSession(ctx, gen, { question, detail = '', header = '派发确认', toolUseId = '', toolName = '', userOnly: wanted = false } = {}) {
  try {
    const userOnly = wanted && userOnlyOn(ctx);
    // 审批卡上批过这一次就不再问；只能用户本人答的同意卡不认这一条（审批卡别的会话也答得了）
    if (!userOnly && toolUseId && toolName && takeToolApproval(toolUseId, toolName, ctx.key)) return true;
    if (!gen || gen.done || !gen.sessionId) return false;
    const qid = 'cfq-' + randomBytes(6).toString('hex');
    const questions = [{ header, question, multiSelect: false, options: [{ label: ALLOW, description: detail }, { label: '不允许', description: SKIP }] }];
    const sid = gen.sessionId;
    genEmit(gen, { type: 'question', qid, questions });
    sessionQuestions.set(sid, { qid, kind: 'question', ownerKey: ctx.key, questions, ts: Date.now(), ...(userOnly ? { userOnly: true } : {}) });
    busPublish(ctx.key, { type: 'question', sessionId: sid, pending: true });
    let ans = null;
    try { ans = await waitForAnswer(qid, gen.abort && gen.abort.signal, WAIT_MS, ctx.key, { userOnly }); } catch {}
    sessionQuestions.delete(sid, qid);
    busPublish(ctx.key, { type: 'question', sessionId: sid, pending: pendingFor(sid, ctx.key) });
    const answers = ans && !ans.cancelled && Array.isArray(ans.answers) ? ans.answers : null;
    genEmit(gen, { type: 'answer', qid, answers, cancelled: !answers });
    const sel = answers && answers[0] && Array.isArray(answers[0].selected) ? answers[0].selected : [];
    return sel.includes(ALLOW);
  } catch (e) {
    console.warn('[confirm] 问用户出错，按不做处理：', (e && e.message) || e);
    return false;
  }
}
