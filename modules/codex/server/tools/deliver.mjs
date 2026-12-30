// 把一段话送进某个 Codex 会话、让它接着干：子会话的汇报 / 会话间消息（会话协作）、CI 事件（拉取请求自动修复）共用。
//   · 这个会话正在跑：ifBusy 'steer' → turn/steer 插进当前这一轮（Codex 原生插话，模型在下一步就看得到）；
//     插不进（这一轮恰好在收尾）回 reason:'busy'，会话协作那边会把消息放回收件箱、过几秒再来；
//     ifBusy 'busy' → 不动，回 busy 让调用方以后再来（自动修复只在空闲时叫醒；会话协作的 ifBusy:'queue' 也落到这里）；
//   · 没在跑：无头开一轮（runCodexChat 不带请求 / 响应），项目按 sidecar；模型 / 推理强度 / 服务档按 sidecar 记的
//     （上一轮实际用的，或会话管理 configure_session 改过的；老 sidecar 没记就看还留着的那一轮缓冲里的 session 事件），
//     都拿不到就交给编排按号的默认夹紧。
// 会话协作内核送来的（opts.family 给了）：插话成功时把 opts.from 并进这一轮的 gen.familyTouched、opts.family.calls 并进
// gen.familyCalls（不碰 gen.family——用户自己发起的轮一旦有了它就会被判成「没人在场」）；无头开的那一轮 gen.family = opts.family。
// 不用 Codex 自己的排队（thread/queue）：那是 Codex 自己续跑、由 bridge 认领的轮，带不上 family。
// 只认这个身份自己的会话（sidecar 在他的 codexHist 里）。

import { findGenBySession, genEmit } from '@bridge/core/runtime/gen.mjs';
import { sourceOfEnvelope } from '@bridge/core/runtime/session-family/envelopes.mjs';
import { ownsThread } from '../ownership.mjs';
import * as codexHist from '../codex-history.mjs';
import { chatWorkspace, PROJECTLESS } from '../projectless.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { codexGenKey } from '../agents/codex/gen.mjs';

// 送进去的话不是用户本人打的：开头一句说清，界面上那条「用户消息」也看得懂；会话协作据此认出「转来的轮」。
// 原文定义在 relay-text.mjs（总线 codex.run 也要用，放这里会成环），这里接着导出给老调用点
import { RELAY_NOTE } from './relay-text.mjs';
export { RELAY_NOTE };
const WAIT_START_MS = 5_000;

/** 这一轮是不是 bridge 转来的消息开的（子会话汇报、会话间消息、CI 事件），没有真人在场。 */
export const relayTurn = (gen) => String(gen?.userText || '').startsWith(RELAY_NOTE);

let runner = null;   // 测试替身：(o) => Promise
export function _setRunnerForTest(fn) { runner = fn; }

/** 无头跑一轮（不带请求 / 响应）：runCodexChat(null, null, o)。测试可经 _setRunnerForTest 顶替。 */
export async function runHeadless(o) {
  // 动态取：agents/codex.mjs → tools → 各组 → 这里，静态 import 会成环
  const run = runner || (await import('../agents/codex.mjs')).runCodexChat.bind(null, null, null);
  return run(o);
}

// —— 来源标记（落地方案第 4 节）：从内核拼好的信封里读出「这条是谁发的」，随 relay 事件给前端 ——
// 内核的共用解析（runtime/session-family/envelopes.mjs sourceOfEnvelope，四家同一个形状：kind 只有 brief / message / report / receipt，
// 带 driver="user" 的另加 userTouched；空值一律 ''）。老名字留着。
export const sourceOf = sourceOfEnvelope;

// 插话成功后记到这一轮上（只在会话协作送来的时候）：谁插过话、带的调用号
function noteFamily(live, { from, family } = {}) {
  try {
    for (const f of (Array.isArray(from) ? from : [])) if (f) (live.familyTouched ||= new Set()).add(String(f));
    for (const c of (family && Array.isArray(family.calls) ? family.calls : [])) if (c) (live.familyCalls ||= new Set()).add(String(c));
  } catch {}
}

async function steer(ctx, live, sid, message, opts) {
  const { server } = pool.serverForThread(ctx, { accountId: live.accountId || null });
  // 停在提问上：眼下没有能插话的轮，等答完续上再送
  if (server?.holds?.has(sid)) return { ok: false, reason: 'busy' };
  const turnId = server?.activeTurnId?.(sid) || live.turnId || null;
  if (!server || !turnId) return { ok: false, reason: 'busy' };
  try {
    await server.request('turn/steer', { threadId: sid, expectedTurnId: turnId, input: [{ type: 'text', text: message }] });
  } catch (e) {
    return { ok: false, reason: 'busy', detail: String(e?.message || e) };
  }
  try { server.noteSteer?.(sid, ''); } catch {}
  if (opts?.family) noteFamily(live, opts);
  try { genEmit(live, { type: 'relay', sessionId: sid, turnId, text: message, ...(opts?.source ? { source: opts.source } : {}) }); } catch {}
  return { ok: true, how: 'inserted' };
}

/**
 * @param {object} opts { ifBusy: 'steer' | 'busy', family?, from?, source?, turnOrigin? }
 *   billed：调用方已经过了额度闸、记了一轮；family / from：会话协作内核送来时给（见文件头）；source：结构化来源（不给就从信封里读）；turnOrigin：无头开的那一轮记的发起端。
 */
export async function deliverToCodex(ctx, sessionId, text, { ifBusy = 'steer', family = null, from = null, source = undefined, turnOrigin = null, billed = false } = {}) {
  const sid = String(sessionId || '').trim();
  if (!ctx || !sid) return { ok: false, reason: 'Codex 会话不可用' };
  if (!ownsThread(ctx, sid)) return { ok: false, gone: true, reason: '找不到这个 Codex 会话（可能已删除）' };
  const message = `${RELAY_NOTE}\n\n${String(text || '')}`;
  const src = source === undefined ? sourceOf(text) : source;
  const genKey = codexGenKey(ctx.key);
  const live = findGenBySession(genKey, sid);
  if (live && !live.done) {
    if (ifBusy !== 'steer') return { ok: false, busy: true, reason: '那个会话正在跑' };
    return steer(ctx, live, sid, message, { family, from, source: src });
  }
  // 模型 / 档位 / 速度档：侧车记的优先（每轮收尾写上一轮实际用的，父会话 configure_session 改过的也记在那里，
  // 缓冲里的 session 事件是改之前的）；侧车还没记模型的老会话再看缓冲
  const meta = codexHist.readThreadMeta(sid, ctx.codexHist) || {};
  const prev = meta.model ? meta : (live?.events || []).find((e) => e && e.type === 'session') || {};
  const conv = codexHist.loadConversation(sid, ctx.codexHist);
  let project;
  try {
    project = conv?.projectId === PROJECTLESS ? chatWorkspace(ctx, conv)
      : conv?.projectId ? codexProjects.getProject(ctx.codexProjects, conv.projectId) : null;
  } catch (e) { return { ok: false, reason: e.message }; }
  if (!project) return { ok: false, gone: true, reason: '这个 Codex 会话的项目不在了' };
  try { project = { ...project, path: codexProjects.authorizeProjectPath(ctx, project.path) }; }
  catch (e) { return { ok: false, reason: '项目路径不可用：' + (e?.message || e) }; }
  let why = '';
  const job = Promise.resolve().then(() => runHeadless({
    message, sessionId: sid, codexProject: project, attachments: [], attachmentMeta: [], ctx, billed,
    codexModel: prev.model || undefined, codexEffort: prev.effort || undefined, codexServiceTier: prev.serviceTier === undefined ? undefined : (prev.serviceTier || null),
    turnOrigin: turnOrigin || { kind: 'session', detail: 'bridge 内部发起', ...(src ? { source: src } : {}) },
    ...(family && typeof family === 'object' ? { family } : {}),
  })).catch((err) => { why = String(err?.message || ''); console.error('[codex] 转来的消息开跑失败：', err?.message || err); });
  // runCodexChat 要先选号（异步）才登记这一轮：等它出现，等不到就当没开起来
  let settled = false;
  job.then(() => { settled = true; });
  const until = Date.now() + WAIT_START_MS;
  while (Date.now() < until) {
    const g = findGenBySession(genKey, sid);
    if (g && g !== live && (!g.done || settled)) return { ok: true, how: 'woke' };
    if (settled) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { ok: false, reason: why || '启动失败' };
}
