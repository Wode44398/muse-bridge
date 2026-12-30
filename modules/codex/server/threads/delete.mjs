// 删除一个 Codex 会话：侧栏的 POST /api/codex/session/delete 与协作驱动的 delete 操作共用这一份。

import { settleUsage } from '@bridge/core/runtime/usage-stats.mjs';
import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { sessionGone } from '@bridge/core/runtime/session-family.mjs';
import * as codexHist from '../codex-history.mjs';
import * as pool from '../pool/index.mjs';
import { ownsThread, threadAccount, forgetThread } from '../ownership.mjs';
import { forgetOwner } from '../agents/codex/adopt.mjs';
import { codexGenKey } from '../agents/codex/gen.mjs';
import { hubThreadRoute } from '../hub/provider.mjs';
import { forgetAgentsOf } from '../ext-agents/ledger.mjs';
import { eraseRecords } from '../member/records.mjs';

// 主对话一结束，它派出去的就收到停止，停稳要一会儿；还在跑的删不掉，等一等
async function eraseAgents(server, ids) {
  for (const id of server ? ids : []) {
    for (let i = 0; i < 60 && server.turns.has(id); i++) await new Promise((r) => setTimeout(r, 500));
    await server.deleteThread(id).catch((e) => console.warn('[codex] 子智能体的记录没删掉：', e?.message || e));
  }
}

/**
 * 删掉侧车、归属台账、认领登记，再让所属号的进程删线程记录（删不掉也算删了：侧车与台账已经没了，没人再打得开它）。
 * @returns {Promise<{ ok:true, codexDeleted:boolean } | { ok:false, status:number, code:string, error:string }>}
 */
export async function deleteCodexThread(ctx, sessionId) {
  const id = String(sessionId || '');
  // 先核归属：只删 sidecar 再按本机账号删线程的话，成员按 id 就能删掉别人（含桌面版）的线程
  if (!ownsThread(ctx, id)) return { ok: false, status: 404, code: 'not_found', error: '会话不存在' };
  // 在跑的会话先停再删：不然台账先清了、那一轮跑完又把 sidecar 写回来，留下一个删不掉也读不了的条目
  const running = findGenBySession(codexGenKey(ctx.key), id);
  if (running && !running.done) return { ok: false, status: 409, code: 'busy', error: '这个会话还在跑，先停下再删' };
  await settleUsage(ctx, 'codex', id);
  const linked = codexHist.readThreadMeta(id, ctx.codexHist)?.desktop;
  const route = linked ? null : pool.serverForThread(ctx, { accountId: threadAccount(id) });
  if (!codexHist.removeConversation(id, ctx.codexHist)) return { ok: false, status: 400, code: 'failed', error: '无法删除该会话的记录' };
  forgetThread(id);
  forgetOwner(id);
  let codexDeleted = false;
  try { if (route?.server) codexDeleted = !!(await route.server.deleteThread(id)); } catch {}
  const agents = forgetAgentsOf(ctx, id);
  if (agents.length) eraseAgents(hubThreadRoute(ctx)?.server, agents);
  // 进沙箱的成员：换过号的会在几处留底，一并删掉
  if (eraseRecords(ctx, id)) codexDeleted = true;
  try { sessionGone(ctx, id, { agent: 'codex' }); } catch {}   // 会话树跟着清，侧栏不再留着打不开的一行
  return { ok: true, codexDeleted };
}
