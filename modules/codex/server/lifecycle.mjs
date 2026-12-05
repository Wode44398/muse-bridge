// 账号停用 / 删除 / 降成普通档：这个人不能再用 Codex 了。
// 核心的账号生命周期只收 Claude 那一侧的轮（键 u:<id>），Codex 的轮记在 codex:u:<id> 下、线程在号的进程里，得自己接：
// 在跑的轮当场停；他线程里排着的消息与目标清掉（不清的话这一轮结束后 Codex 会在共享号上接着替他跑）；不再替他认领续跑的轮。

import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { accountEvents } from '@bridge/core/runtime/account-lifecycle.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { forgetOwnersOf } from './agents/codex/adopt.mjs';
import { threadsOwnedBy, forgetThread } from './ownership.mjs';
import { hostOf } from './pool/hosts.mjs';
import { LOCAL_ID } from './pool/accounts.mjs';
import { HUB_ID, hubServer } from './hub/provider.mjs';

async function clearThread(server, threadId) {
  if (!server?.ready || !server.loadedThreads.has(threadId)) return;
  try {
    const q = await server.request('thread/queue/list', { threadId, limit: 100 }, 10_000);
    for (const item of q?.data || []) {
      const id = item?.queuedSubmissionId || item?.id;
      if (id) { try { await server.request('thread/queue/delete', { threadId, queuedSubmissionId: id }, 10_000); } catch {} }
    }
  } catch {}
  try { await server.request('thread/goal/clear', { threadId }, 10_000); } catch {}
  const turnId = server.activeTurnId?.(threadId);
  if (turnId) { try { await server.request('turn/interrupt', { threadId, turnId }, 10_000); } catch {} }
}

// 先清排队与目标、再停在跑的轮：反过来的话，停下的那一刻 Codex 可能已经接着跑下一条排队消息了
export async function endCodexForAccount({ key = '', reason = '' } = {}) {
  if (!key || key === 'admin') return { aborted: 0, cleared: 0 };
  forgetOwnersOf(key);
  let cleared = 0;
  for (const t of threadsOwnedBy(key)) {
    const server = t.accountId === HUB_ID ? hubServer() : hostOf(t.accountId || LOCAL_ID);
    await clearThread(server, t.id);
    cleared++;
  }
  let aborted = 0;
  for (const g of getLiveGens(codexGenKey(key))) { try { g.abort.abort(); aborted++; } catch {} }
  // 账号删了：他的归属记录也清掉（会话文件随他的工作空间去留，由账号删除那边管）
  if (reason === 'deleted') for (const t of threadsOwnedBy(key)) forgetThread(t.id);
  return { aborted, cleared };
}

let wired = false;
export function wireAccountLifecycle() {
  if (wired) return;
  wired = true;
  const run = (e) => endCodexForAccount(e).catch((err) => console.error('[codex] 收尾账号失败：', err?.message || err));
  accountEvents.on('ended', run);
  accountEvents.on('downgraded', run);
}
