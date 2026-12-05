// 把一段话送进某个 Codex 会话、让它接着干：子会话的汇报 / 会话间消息（会话协作）、CI 事件（拉取请求自动修复）共用。
//   · 这个会话正在跑：ifBusy 'steer' → turn/steer 插进当前这一轮（Codex 原生插话，模型在下一步就看得到）；
//     插不进（这一轮恰好在收尾）回 reason:'busy'，会话协作那边会把消息放回收件箱、过几秒再来；
//     ifBusy 'busy' → 不动，回 busy 让调用方以后再来（自动修复只在空闲时叫醒）；
//   · 没在跑：无头开一轮（runCodexChat 不带请求 / 响应），项目按 sidecar；模型 / 推理强度 / 服务档沿用这个会话上一轮
//     （还留着的那一轮缓冲里的 session 事件），拿不到就交给编排按号的默认夹紧。
// 只认这个身份自己的会话（sidecar 在他的 codexHist 里）。

import { findGenBySession, genEmit } from '@bridge/core/runtime/gen.mjs';
import { ownsThread } from '../ownership.mjs';
import * as codexHist from '../codex-history.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as pool from '../pool/index.mjs';
import { codexGenKey } from '../agents/codex/gen.mjs';

// 送进去的话不是用户本人打的：开头一句说清，界面上那条「用户消息」也看得懂；会话协作据此认出「转来的轮」
export const RELAY_NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';
const WAIT_START_MS = 5_000;

/** 这一轮是不是 bridge 转来的消息开的（子会话汇报、会话间消息、CI 事件），没有真人在场。 */
export const relayTurn = (gen) => String(gen?.userText || '').startsWith(RELAY_NOTE);

let runner = null;   // 测试替身：(o) => Promise
export function _setRunnerForTest(fn) { runner = fn; }

async function steer(ctx, live, sid, message) {
  const { server } = pool.serverForThread(ctx, { accountId: live.accountId || null });
  const turnId = server?.activeTurnId?.(sid) || live.turnId || null;
  if (!server || !turnId) return { ok: false, reason: 'busy' };
  try {
    await server.request('turn/steer', { threadId: sid, expectedTurnId: turnId, input: [{ type: 'text', text: message }] });
  } catch (e) {
    return { ok: false, reason: 'busy', detail: String(e?.message || e) };
  }
  try { genEmit(live, { type: 'relay', sessionId: sid, turnId, text: message }); } catch {}
  return { ok: true, how: 'inserted' };
}

export async function deliverToCodex(ctx, sessionId, text, { ifBusy = 'steer' } = {}) {
  const sid = String(sessionId || '').trim();
  if (!ctx || !sid) return { ok: false, reason: 'Codex 会话不可用' };
  if (!ownsThread(ctx, sid)) return { ok: false, gone: true, reason: '找不到这个 Codex 会话（可能已删除）' };
  const message = `${RELAY_NOTE}\n\n${String(text || '')}`;
  const genKey = codexGenKey(ctx.key);
  const live = findGenBySession(genKey, sid);
  if (live && !live.done) {
    if (ifBusy !== 'steer') return { ok: false, busy: true, reason: '那个会话正在跑' };
    return steer(ctx, live, sid, message);
  }
  const prev = (live?.events || []).find((e) => e && e.type === 'session') || {};
  const conv = codexHist.loadConversation(sid, ctx.codexHist);
  let project = conv?.projectId ? codexProjects.getProject(ctx.codexProjects, conv.projectId) : null;
  if (!project) return { ok: false, gone: true, reason: '这个 Codex 会话的项目不在了' };
  try { project = { ...project, path: codexProjects.authorizeProjectPath(ctx, project.path) }; }
  catch (e) { return { ok: false, reason: '项目路径不可用：' + (e?.message || e) }; }
  // 动态取：agents/codex.mjs → tools → 各组 → 这里，静态 import 会成环
  const run = runner || (await import('../agents/codex.mjs')).runCodexChat.bind(null, null, null);
  const job = Promise.resolve().then(() => run({
    message, sessionId: sid, codexProject: project, attachments: [], attachmentMeta: [], ctx,
    codexModel: prev.model || undefined, codexEffort: prev.effort || undefined, codexServiceTier: prev.serviceTier === undefined ? undefined : (prev.serviceTier || null),
    turnOrigin: { kind: 'session', detail: 'bridge 内部发起' },
  })).catch((err) => { console.error('[codex] 转来的消息开跑失败：', err?.message || err); });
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
  return { ok: false, reason: '没能开跑' };
}
