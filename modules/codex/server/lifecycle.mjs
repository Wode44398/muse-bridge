// 账号停用 / 删除 / 降成普通档：这个人不能再用 Codex 了。
// 核心的账号生命周期只收 Claude 那一侧的轮（键 u:<id>），Codex 的轮记在 codex:u:<id> 下、线程在号的进程里，得自己接：
// 在跑的轮当场停；他线程里排着的消息与目标清掉（不清的话这一轮结束后 Codex 会在共享号上接着替他跑）；不再替他认领续跑的轮。
// 进沙箱的成员的进程是他自己的，整个停掉（member/accounts.mjs endMember）。

import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { accountEvents } from '@bridge/core/runtime/account-lifecycle.mjs';
import { contextFor, userIdentity } from '@bridge/core/runtime/identity.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { onPolicyChange } from '@bridge/core/runtime/policy.mjs';
import { ownerKey, parseOwnerKey } from '@bridge/core/runtime/principal.mjs';
import { listUsers } from '@bridge/core/users.mjs';
import { codexGenKey, stopGen } from './agents/codex/gen.mjs';
import { forgetOwnersOf } from './agents/codex/adopt.mjs';
import { LOST, endMember } from './member/accounts.mjs';
import { keepOf } from './member/launch.mjs';
import { threadsOwnedBy, forgetThread } from './ownership.mjs';
import { hostOf } from './pool/hosts.mjs';
import { LOCAL_ID, getAccount } from './pool/accounts.mjs';
import { isChatgpt } from './pool/lend.mjs';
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
  const member = parseOwnerKey(key)?.id || '';
  if (!boxed(member)) for (const t of threadsOwnedBy(key)) {
    const server = t.accountId === HUB_ID ? hubServer() : hostOf(t.accountId || LOCAL_ID);
    await clearThread(server, t.id);
    cleared++;
  }
  let aborted = 0;
  for (const g of getLiveGens(codexGenKey(key))) { try { g.abort.abort(); aborted++; } catch {} }
  await endMember(member);
  // 账号删了：他的归属记录也清掉（会话文件随他的工作空间去留，由账号删除那边管）
  if (reason === 'deleted') for (const t of threadsOwnedBy(key)) forgetThread(t.id);
  return { aborted, cleared };
}

// 服主不再向成员提供 ChatGPT 订阅：没进沙箱的成员和主机共用进程，正跑着的那一轮停下、排着的清掉（进沙箱的见 member/accounts.mjs）
export async function stopLendingChatgpt() {
  for (const { id, service } of listUsers()) {
    if (service || boxed(id)) continue;
    const key = ownerKey('user', id), lent = (accountId) => isChatgpt(getAccount(accountId || LOCAL_ID));
    const mine = threadsOwnedBy(key).filter((t) => lent(t.accountId));
    if (!mine.length) continue;
    for (const t of mine) await clearThread(hostOf(t.accountId || LOCAL_ID), t.id);
    for (const g of getLiveGens(codexGenKey(key))) if (lent(g.accountId)) stopGen(g, LOST.hostChatgpt);
  }
}

let wired = false;
export function wireAccountLifecycle() {
  if (wired) return;
  wired = true;
  const run = (e) => endCodexForAccount(e).catch((err) => console.error('[codex] 收尾账号失败：', err?.message || err));
  // 赶在核心收掉他的内存盘目录之前：官方程序刚续过期的登录只在那里
  accountEvents.prependListener('ended', (e) => keepOf(parseOwnerKey(e?.key)?.id));
  accountEvents.on('ended', run);
  // 降成普通档：开着沙箱的服务器上普通档也可以有 Codex，还给他用的就不收
  for (const ev of ['downgraded', 'narrowed']) accountEvents.on(ev, (e) => { const who = userIdentity(parseOwnerKey(e?.key)?.id); if (!who || !contextFor(who).allowCodex) run(e); });
  onPolicyChange((now, was) => { if (was.member.hostChatgpt && !now.member.hostChatgpt) stopLendingChatgpt().catch((err) => console.error('[codex] 停止向成员提供 ChatGPT 订阅时出错：', err?.message || err)); });
}
