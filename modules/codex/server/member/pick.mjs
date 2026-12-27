// 进沙箱的成员这一轮用谁的 Codex 账号：自己的，还是服主共享的。选边的规矩和 Claude 是同一份（核心 member-accounts/side.mjs）；
// 这里只说 Codex 这家怎么算「用尽」、有哪几种账号、话怎么说。别的身份不归这里管（照 pool/router.mjs 选号）。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { grantOf, ownAccounts, ownGate, ownPrefs, setActiveOwn, usableOwn } from '@bridge/core/runtime/member-accounts.mjs';
import { chooseOwn, pickSide, wantSide, wayOut } from '@bridge/core/runtime/member-accounts/side.mjs';
import { ranByAdmin } from '@bridge/core/runtime/principal.mjs';
import { quotaBlock } from '@bridge/core/runtime/quota.mjs';
import { listAccounts } from '../pool/accounts.mjs';
import { lendBlock } from '../pool/lend.mjs';
import { cooling } from '../pool/limits.mjs';
import { pickAccount, reachable } from '../pool/router.mjs';
import { AGENT } from './seats.mjs';

/** 某一种账号此刻能不能用：'chatgpt' 官方登录、'apikey' 自己的 Key，各归一个放行开关。 */
export const kindGate = (ctx, kind) => ownGate(ctx, grantOf(AGENT, kind));
/** 他自己这一边开没开：名下有哪种就看哪种，一个都没有时哪种开着都算。都没开时先说绕不过去的那个原因（没有沙箱），再说开关。 */
export function codexGate(ctx) {
  const kinds = [...new Set(ownAccounts(ctx?.user, AGENT).map((a) => (a.kind === 'apikey' ? 'apikey' : 'chatgpt')))];
  const all = (kinds.length ? kinds : ['chatgpt', 'apikey']).map((k) => kindGate(ctx, k));
  return all.find((g) => g.ok) || all.find((g) => g.why !== 'disabled') || all[0];
}

const SAY = { quota: '额度已用尽', limit: '已达用量上限', none: '无可用账号', auth: '登录已失效', frozen: '均已冻结', primary_back: '首选账号已恢复' };
export const sayWhy = (why) => SAY[why] || SAY.limit;
const NO_OWN = { title: '自己的 Codex 账号均不可用', message: '在设置 › Codex › 账号中添加或解冻账号，或改用服务器账号。' };
const closed = (shared) => ({ title: '无法使用自己的 Codex 账号', message: shared ? '管理员已停用此项功能。可在设置 › Codex › 账号中改用服务器账号。' : '管理员已停用此项功能。' });
function noShared(ctx) {
  const lent = listAccounts().some((a) => !a.disabled && !a.pending && lendBlock(ctx, a) === 'chatgpt');
  return {
    title: lent ? '管理员未向成员提供服务器的 ChatGPT 订阅' : '服务器未提供 Codex 账号',
    message: ranByAdmin(ctx) ? '管理员可在设置 › Codex › 账号中共享账号，或在设置 › 服务器 › 成员 › 注册与默认额度中允许成员使用服务器的 ChatGPT 订阅。'
      : codexGate(ctx).ok ? '可在设置 › Codex › 账号中添加自己的账号。' : '请联系管理员。',
  };
}

const blockOf = (id) => { const c = cooling(id); return c && { type: c.reason === 'auth' ? 'auth' : 'limit', until: c.until }; };
/** 服主那边此刻为什么用不了：他的额度用完了（已经过了闸的这一轮不算），或共享的号都在冷却。 */
function sharedBlock(ctx, accountId, billed) {
  if (!billed && quotaBlock(ctx.user)) return { type: 'quota' };
  return accountId ? blockOf(accountId) : { type: 'limit' };
}

/**
 * 只看会选到哪个，不改当前号（真用上了再 settle）。billed = 这一轮已经过了服主给的额度闸、记过数：正好用完额度的那一轮也还是花服主的。
 * @returns null = 不归这里管；{ side: 'own' | 'shared', want, accountId, label, moved, reason, from }；{ side: 'none', want, title, message, go }
 *   want 照他的选择该用哪一边；moved 从哪一边换过来的；from 自己这边从哪个号换过来的（{ id, label }）；accountId 为空 = 共享的号此刻都用不了，照实报
 */
export function pickCodex(ctx, { model = null, billed = false } = {}) {
  const member = boxed(ctx);
  if (!member) return null;
  const gate = codexGate(ctx), prefs = ownPrefs(member, AGENT);
  const own = gate.ok ? chooseOwn(usableOwn(member, AGENT).filter((a) => kindGate(ctx, a.kind).ok), prefs, (a) => blockOf(a.id)) : null;
  const shared = reachable(ctx).length > 0, acct = shared ? pickAccount(ctx, { model }).accountId : null;
  const p = pickSide({ gate, prefs, own, shared, blocked: () => sharedBlock(ctx, acct, billed) }), want = wantSide({ gate, prefs, own, shared });
  if (p.side === 'none') return { side: 'none', want, go: wayOut({ gate, mine: ownAccounts(member, AGENT).length, shared }), ...(p.why === 'closed' ? closed(shared) : p.why === 'own' ? NO_OWN : noShared(ctx)) };
  const more = { member, want, moved: p.moved, reason: p.moved ? sayWhy(p.why) : '' };
  if (p.side === 'shared') return { side: 'shared', accountId: acct, label: listAccounts().find((a) => a.id === acct)?.label || '', from: null, ...more };
  const from = own.from && !own.block ? { id: own.from.id, label: own.from.label } : null;
  return { side: 'own', accountId: own.id, label: own.label, from, ...more, reason: more.reason || (from ? sayWhy(own.why) : '') };
}
/** 真用上了：自己这边换了号的，把当前号跟着换过去。 */
export function settlePick(p) { if (p?.side === 'own' && p.from) setActiveOwn(p.member, AGENT, p.accountId); }

/** 开跑前的额度闸只管花服主账号的轮。 */
export const paysSelf = (ctx, { model = null } = {}) => pickCodex(ctx, { model })?.side === 'own';
