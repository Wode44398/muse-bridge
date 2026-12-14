// 向用户确认：高危动作的硬确认闸、按应用授权。先走那台手机的外壳卡片，外壳没开 / 通道异常再在聊天里问。

import { randomBytes } from 'node:crypto';
import { requestPhoneControl } from '../../runtime/phone-control.mjs';
import { genEmit } from '../../runtime/gen.mjs';
import { waitForAnswer, sessionQuestions } from '../../runtime/questions.mjs';

export const YES = '允许';
export const NO = '拒绝';
const AGENT_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', connector: '连接器' };
export const agentName = (agent) => AGENT_NAME[agent] || 'Agent';

export const isLeaseBusy = (e) => /正被另一个会话/.test(String(e?.message));

// 工具层硬确认闸：先走那台手机外壳的确认卡；外壳没开 / 通道异常 → 站内 AskUserQuestion（等用户在任一端作答）。
export async function confirmDanger({ genKey, deviceId, resolveGen, owner, ownerLabel, agent, refs }, header, question, detail) {
  if (deviceId) {
    try {
      const args = { title: header, question, detail, yes: YES, no: NO, ...(Array.isArray(refs) && refs.length ? { refs } : {}) };
      const r = await requestPhoneControl({ genKey, deviceId, op: 'confirm', args, timeoutMs: 150_000, owner, ownerLabel, agent });
      if (r && typeof r.confirmed === 'boolean') return r.confirmed;
    } catch (e) {
      // 这台正被别的会话操控：别回退站内确认（用户点了确认也发不出去），直接把占用原因交回模型。
      if (isLeaseBusy(e)) throw e;
      /* 其余回退站内确认 */
    }
  }
  const gen = resolveGen();
  if (!gen || gen.done) throw new Error('当前没有活跃的对话流，无法弹出确认——请在对话里发起该操作。');
  const qid = 'pcq-' + randomBytes(6).toString('hex');
  const questions = [{
    question, header, multiSelect: false,
    options: [
      { label: YES, description: detail || '执行这个动作' },
      { label: NO, description: '不执行' },
    ],
  }];
  genEmit(gen, { type: 'question', qid, questions });
  if (gen.sessionId) sessionQuestions.set(gen.sessionId, { qid, kind: 'question', ownerKey: genKey, questions, ts: Date.now() });
  try {
    const ans = await waitForAnswer(qid, gen.abort && gen.abort.signal, 300_000, genKey);
    if (ans && ans.cancelled) return false;
    const sel = ans && Array.isArray(ans.answers) && ans.answers[0] && Array.isArray(ans.answers[0].selected) ? ans.answers[0].selected : [];
    return sel.includes(YES);
  } catch {
    return false;
  } finally {
    if (gen.sessionId) sessionQuestions.delete(gen.sessionId, qid);   // 只删自己这条：同一会话可能还挂着审批卡
    try { gen.events = gen.events.filter((e) => !(e && e.type === 'question' && e.qid === qid)); } catch {}
  }
}

// —— 按应用授权 ——
// 手机开着「按应用授权」、前台 app 没放行时，动作以 APP_AUTH:{"pkg","label","sensitive"} 报错。
/** 认出 APP_AUTH 错误并取出 app 信息；不是就返回 null。 */
export function parseAppAuth(e) {
  const m = String(e?.message ?? e ?? '').match(/^APP_AUTH:\s*([\s\S]*)$/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    if (!j || typeof j !== 'object' || !j.pkg) return null;
    return { pkg: String(j.pkg), label: String(j.label || j.pkg), sensitive: !!j.sensitive };
  } catch { return null; }
}
const APP_AUTH_MS = 150_000;
/**
 * 问用户能不能操作这个 app：先发 authorize_app 给手机外壳（用户选「本会话 / 始终 / 拒绝」，手机自己记下放行）；
 * 外壳没开、通道出错（手机回错误）→ 在聊天里问。返回 true = 允许。
 * @param {object} o genKey / deviceId / owner / ownerLabel / agent / askUser(header, question, detail) → Promise<bool>
 */
export async function authorizeApp({ genKey, deviceId, owner, ownerLabel, agent, askUser }, app) {
  try {
    const r = await requestPhoneControl({ genKey, deviceId, op: 'authorize_app', args: { pkg: app.pkg, label: app.label }, timeoutMs: APP_AUTH_MS, owner, ownerLabel, agent });
    if (r && typeof r.allow === 'string') return r.allow === 'session' || r.allow === 'always';
    if (r && r.timedOut) return false;
  } catch (e) {
    if (isLeaseBusy(e)) throw e;
    /* 外壳没开等：改在聊天里问 */
  }
  return !!(await askUser('按应用授权', '允许操作〈' + app.label + '〉？',
    agentName(agent) + ' 请求操作 ' + app.label + '（' + app.pkg + '）' + (app.sensitive ? '，这是敏感应用' : '') + '，是否允许？'));
}
