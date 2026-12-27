// 成员看得到的 Codex 账号：设置页那份（自己的账号，核心 routes/own-accounts.mjs 的 view），和对话页那份（号池快照）。凭据一个字都不出去。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { ownAccount, ownAccounts, ownPrefs } from '@bridge/core/runtime/member-accounts.mjs';
import { freezeView } from '@bridge/core/runtime/pool-freeze.mjs';
import { cachedLimits, cooling, headroom, readLimits } from '../pool/limits.mjs';
import { reachable } from '../pool/router.mjs';
import { codexGate, kindGate, pickCodex } from './pick.mjs';
import { AGENT } from './seats.mjs';

const planOf = (a) => headroom(a.id).plan || a.meta?.plan || null;

/** 设置页。accounts 的 limits 与服主号池里的同一个样子（codex-usage.mjs normalizeRateLimits）。 */
export async function codexView(ctx, login) {
  const member = ctx.user, p = pickCodex(ctx);
  const mine = ownAccounts(member, AGENT);
  const read = await Promise.all(mine.map((a) => readLimits(a.id).catch(() => null)));
  return {
    gate: codexGate(ctx), ways: { login: kindGate(ctx, 'chatgpt'), key: kindGate(ctx, 'apikey') },
    shared: { available: !!boxed(ctx) && reachable(ctx).length > 0 }, prefs: ownPrefs(member, AGENT),
    using: !p ? { side: 'shared' } : p.side === 'none' ? { side: 'none' } : { side: p.side, account: p.side === 'own' ? p.accountId : '', label: p.side === 'own' ? p.label : '', moved: !!p.moved, reason: p.reason },
    accounts: mine.map((a, i) => {
      const c = cooling(a.id), limits = cachedLimits(a.id);
      return { ...a, meta: undefined, email: a.meta.email || '', plan: planOf(a), limits: limits && { ...limits, stale: !!read[i]?.stale }, closed: !kindGate(ctx, a.kind).ok, block: c ? { type: c.reason === 'auth' ? 'auth' : 'limit', until: c.until } : null };
    }),
    login,
  };
}

/** 对话页：共享的号后面接上他自己的，另说清下一条消息用的是哪个；一个能用的都没有时带 blocked，输入栏上方据此引导他。 */
export function ownPool(ctx, shared) {
  const p = pickCodex(ctx);
  const own = ownAccounts(ctx.user, AGENT).filter((a) => !a.broken && kindGate(ctx, a.kind).ok)
    .map((a) => ({ id: a.id, label: a.label, kind: a.kind === 'apikey' ? 'apikey' : 'chatgpt', plan: planOf(a), own: true, ...freezeView(a), cooling: cooling(a.id), limits: cachedLimits(a.id) || undefined }));
  return { accounts: [...shared, ...own], activeId: p.accountId || '', side: p.side, ...(p.side === 'none' ? { blocked: { title: p.title, message: p.message, go: p.go } } : {}) };
}
/** 他够得着、开着的全部号（按名字列、按它换号）：[{ id, label, own }]。 */
export const seatChoices = (ctx) => [
  ...reachable(ctx).map((a) => ({ id: a.id, label: a.label || a.id, plan: a.plan || '', own: false })),
  ...ownAccounts(ctx.user, AGENT).filter((a) => !a.broken && !a.frozen && kindGate(ctx, a.kind).ok).map((a) => ({ id: a.id, label: a.label, plan: planOf(a) || '', own: true })),
];

/** 设置页那几个改动放不放行：加哪一种、动哪一个，就看它归的那个开关。 */
export function codexStep(ctx, step, body) {
  if (step === 'add') return kindGate(ctx, 'apikey').ok;
  if (step.startsWith('login/')) return kindGate(ctx, 'chatgpt').ok;
  const a = ownAccount(ctx.user, AGENT, String(body.id || ''));
  return !a || kindGate(ctx, a.kind).ok;   // 没有这个账号的，由后面照「未找到」回
}
