// 账号停用、删除、移除，以及服主收回这项功能时，成员自己的账号怎么收。
import { accountEvents } from '../account-lifecycle.mjs';
import { lendsSubscription } from '../claude-account.mjs';
import { forgetAccounts } from '../status.mjs';
import { dropMemberProviders } from '../claude-providers.mjs';
import { getLiveGens } from '../gen.mjs';
import { onPolicyChange } from '../policy.mjs';
import { ownerKey } from '../principal.mjs';
import { listUsers } from '../../users.mjs';
import { cancelAllClaudeLogins, cancelClaudeLogin } from './claude-login.mjs';
import { dropMember, membersHolding } from './registry.mjs';
import { killOwnProcesses } from './running.mjs';
import { dropSources } from './sources.mjs';

/** 停放着的 Claude 进程手里还拿着那份令牌：账号移除后一并放掉（正在跑的那一轮跑完为止）。 */
export async function releaseOwnProcesses(ctx) {
  try { const m = await import('../../agents/claude.mjs'); await Promise.race([m.releaseWarmOf(ctx.key), new Promise((r) => setTimeout(r, 5000).unref?.())]); } catch {}
}

/**
 * 服主收回「登录自己的账号」：没走完的登录作废，正用着自己账号的轮停下并说明原因，手里拿着自己令牌的进程一个不留
 * （定时任务、插件跑的、停放着的都算）。存着的凭据不动，本人可以移除；重新打开就恢复。
 */
export function stopOwnAccounts() {
  cancelAllClaudeLogins();
  let turns = 0;
  for (const m of membersHolding()) for (const g of getLiveGens(ownerKey('user', m))) if (g.closeOwn) { try { g.closeOwn(); turns++; } catch {} }
  const left = killOwnProcesses();
  if (turns || left) console.log(`[member-accounts] 已停用成员自带账号：停下 ${turns} 轮、${left} 个进程`);
}
/** 服主不再向成员提供服务器的 Claude 订阅：正用着它的轮停下，停放着的进程放掉（后台任务做完，它自己会再开口）。 */
export function stopLending() {
  let turns = 0;
  for (const { id } of listUsers()) {
    if (lendsSubscription({ kind: 'user', user: id })) continue;
    const key = ownerKey('user', id);
    for (const g of getLiveGens(key)) if (g.closeLent) { try { g.closeLent(); turns++; } catch {} }
    releaseOwnProcesses({ key });
  }
  if (turns) console.log(`[member-accounts] 已停止向成员提供服务器的 Claude 订阅：停下 ${turns} 轮`);
}
onPolicyChange((now, was) => {
  if (was.member.ownAccounts && !now.member.ownAccounts) stopOwnAccounts();
  if (was.member.hostSubscription && !now.member.hostSubscription) stopLending();
});

accountEvents.on('ended', ({ id, key, reason } = {}) => {
  if (!id) return;
  try { cancelClaudeLogin(id); } catch {}
  // 停用：进程由 server.mjs 停掉，账号留着，恢复后照旧。删除（数据归档也一样）：凭据、盐、台账全部删掉
  if (reason !== 'deleted') return;
  try { forgetAccounts(dropMember(id)); } catch (e) { console.error('[member-accounts] 删除成员的账号凭据失败：', e?.code || e?.name || 'Error'); }
  try { dropMemberProviders(key); } catch (e) { console.error('[member-accounts] 删除成员的模型服务失败：', e?.code || e?.name || 'Error'); }
  dropSources(key);
});
