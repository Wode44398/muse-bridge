// 成员看得到的 Antigravity 账号：设置页那份（核心 routes/own-accounts.mjs 的 view）和对话页的额度。凭据一个字都不出去。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { ownerKey } from '@bridge/core/runtime/principal.mjs';
import { ownAccount, ownAccounts, ownPrefs } from '@bridge/core/runtime/member-accounts.mjs';
import { bucketsView } from '../pool/quota.mjs';
import { lendsAgy } from '../pool/lend.mjs';
import { liveSeat, withSeat } from '../tenants.mjs';
import { catalogOf, cooling, quotaOf } from './limits.mjs';
import { agyGate, kindGate, pickAgy } from './pick.mjs';
import { AGENT, seatOf } from './seats.mjs';
import { readQuota } from './usage.mjs';

const WAIT_MS = 25_000;   // 一次只起一个临时进程，账号多时等不齐就先回手上有的
const TROUBLE = { auth: '登录已失效', failed: '用量读取失败', unreadable: '用量读取失败' };
/** 这个账号的额度，和服主号池里的同一个样子；还没读到过回 null。 */
function usageOf(a) {
  const q = quotaOf(a.id);
  return q && { ...bucketsView(q.buckets), plan: a.plan, email: a.meta?.email || '', at: q.at, error: TROUBLE[q.error] || null, stale: !!q.error && q.buckets.length > 0 };
}
/** 旧了就在后台重读，读完在线的页面会收到一声。用不了的账号不去试。 */
function refresh(ctx, a, force = false) {
  const seat = !a.frozen && !a.broken && kindGate(ctx, a.kind).ok && !cooling(a.id) ? seatOf(ctx, a.id) : null, was = quotaOf(a.id)?.at || 0;
  if (!seat) return Promise.resolve(null);
  return readQuota(seat, { live: liveSeat(seat.member, seat.accountId), open: withSeat, force }).then((q) => {
    if (q && q.at !== was) busPublish(ownerKey('user', seat.member), { type: 'own.accounts', agent: AGENT });
    return q;
  });
}

/** 用不了的原因：整个账号的（group 空着），或只是一组模型的额度用尽 */
function blockOf(id) {
  const all = cooling(id), group = all ? '' : ['gemini', '3p'].find((g) => cooling(id, g)), c = all || (group && cooling(id, group));
  return c ? { type: c.reason, until: c.until, group } : null;
}

/** force：现在就去读（点了「刷新用量」），各账号都读完再回；开着页面平时只在后台补读旧了的。 */
export async function agyView(ctx, login, { force = false } = {}) {
  const member = ctx.user, mine = ownAccounts(member, AGENT), reads = boxed(ctx) ? mine.map((a) => refresh(ctx, a, force).catch(() => {})) : [];
  if (force) await Promise.race([Promise.all(reads), new Promise((r) => { setTimeout(r, WAIT_MS).unref?.(); })]);
  const p = pickAgy(ctx);
  return {
    gate: agyGate(ctx), ways: { login: kindGate(ctx, 'google'), key: kindGate(ctx, 'apikey') },
    // 沙箱里没有「服务器账号」这一边；没开沙箱的照旧，用不用得了看服主给不给
    shared: { available: !p && lendsAgy(ctx) }, prefs: ownPrefs(member, AGENT),
    using: !p ? { side: lendsAgy(ctx) ? 'shared' : 'none' } : p.side === 'none' ? { side: 'none' } : { side: 'own', account: p.accountId, label: p.label, moved: false, reason: p.reason },
    accounts: ownAccounts(member, AGENT).map((a) => ({ ...a, meta: undefined, email: a.meta.email || '', usage: usageOf(a), closed: !kindGate(ctx, a.kind).ok, block: blockOf(a.id) })),
    login,
  };
}

// 下一条消息会用的那个账号；没有能用的回 null
const current = (ctx, model = '') => { const p = pickAgy(ctx, { model }); return p?.side === 'own' ? ownAccount(ctx.user, AGENT, p.accountId) : null; };
const tagOf = (a) => ({ id: a.id, label: a.label, email: a.meta?.email || '', plan: a.plan || '', source: 'own', kind: a.kind });
/** 对话页的额度（GET /api/agy/quota），和服主那边同一个样子。 */
export async function chatQuota(ctx, { model = '', force = false } = {}) {
  const a = current(ctx, model);
  if (!a) return { buckets: [], at: 0, error: null };
  const q = await refresh(ctx, a, force) || quotaOf(a.id);
  return { buckets: q?.buckets || [], at: q?.at || 0, error: TROUBLE[q?.error] || null, account: tagOf(a) };
}
/** 分页状态里账号那一节（GET /api/agy/status）。 */
export function chatAccount(ctx, client) {
  const a = current(ctx);
  return { account: a ? { authed: true, email: a.meta?.email || null, authMethod: null, tier: null, own: tagOf(a) } : { authed: false, email: null, authMethod: null, tier: null }, catalog: client.lastCatalog || (a && catalogOf(a.id)) || null };
}

/** 设置页那几个改动放不放行：加哪一种、动哪一个，就看它归的那个开关。 */
export function agyStep(ctx, step, body) {
  if (step === 'add') return kindGate(ctx, 'apikey').ok;
  if (step.startsWith('login/')) return kindGate(ctx, 'google').ok;
  const a = ownAccount(ctx.user, AGENT, String(body.id || ''));
  return !a || kindGate(ctx, a.kind).ok;   // 没有这个账号的，由后面照「未找到」回
}
