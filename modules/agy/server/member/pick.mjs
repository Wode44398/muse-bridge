// 进沙箱的成员这一轮用谁的 Antigravity 账号：只有自己的，没有「服务器的」这一边。
// 服主号池给别人用要靠 bridge 改签每个请求，Google 的条款不许（把个人额度分给多个用户、拿凭据到官方程序以外用），沙箱里不做这条路。
// 自己的里头用哪一个，规矩和别家是同一份（核心 member-accounts/side.mjs）；用尽后自动换下一个默认关（registry.mjs）。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { grantOf, ownAccounts, ownGate, ownPrefs, usableOwn } from '@bridge/core/runtime/member-accounts.mjs';
import { chooseOwn } from '@bridge/core/runtime/member-accounts/side.mjs';
import { groupOfModel } from '../pool/router.mjs';
import { cooling } from './limits.mjs';
import { AGENT } from './seats.mjs';

/** 某一种账号此刻能不能用：'google' 登录、'apikey' 自己的 Key，各归一个放行开关。 */
export const kindGate = (ctx, kind) => ownGate(ctx, grantOf(AGENT, kind));
/** 他这一家开没开：名下有哪种就看哪种，一个都没有时哪种开着都算。都没开时先说绕不过去的那个原因（没有沙箱），再说开关。 */
export function agyGate(ctx) {
  const kinds = [...new Set(ownAccounts(ctx?.user, AGENT).map((a) => a.kind))];
  const all = (kinds.length ? kinds : ['google', 'apikey']).map((k) => kindGate(ctx, k));
  return all.find((g) => g.ok) || all.find((g) => g.why !== 'disabled') || all[0];
}

/** 他的这个账号在这一组模型上此刻能不能用：没冻结、没停用、没用尽。 */
export const canUse = (ctx, id, model = '') => usableOwn(boxed(ctx), AGENT).some((a) => a.id === id && kindGate(ctx, a.kind).ok) && !cooling(id, groupOfModel(model));

const SAY = { limit: '原账号已达用量上限', auth: '原账号的登录已失效', verify: '原账号需要验证', gone: '原账号已被 Google 停用', primary_back: '首选账号已恢复' };
export const sayWhy = (why) => SAY[why] || SAY.limit;
const WHERE = '设置 › Antigravity › 账号';
const NONE = { title: '没有可用的 Antigravity 账号', message: `在${WHERE}中添加自己的账号。` };
const DOWN = { title: '自己的 Antigravity 账号均不可用', message: `在${WHERE}中添加或解冻账号。` };
const CLOSED = { title: '无法使用自己的 Antigravity 账号', message: '管理员已停用此项功能。' };
const ASK_ADMIN = { title: '没有可用的 Antigravity 账号', message: '请联系管理员。' };
const PROXY = { title: '无法使用成员的 Antigravity 账号', message: '成员自己的账号仅限本人使用。' };

/**
 * 只看会选到哪个，不改当前账号（真用上了再改）。model = 这一轮用的模型。
 * @returns null = 不归这里管；{ side: 'own', accountId, label, kind, from, reason, block } | { side: 'none', why, title, message }
 *   from 不是当前那个了（{ id, label }），reason 为什么；block 都用不了、照跑的那个为什么用不了
 */
export function pickAgy(ctx, { model = '' } = {}) {
  const member = boxed(ctx);
  if (!member) return null;
  const gate = agyGate(ctx), group = groupOfModel(model);
  if (!gate.ok) return { side: 'none', why: gate.why, ...(gate.why === 'proxy' ? PROXY : gate.why === 'disabled' ? CLOSED : ASK_ADMIN) };
  const own = chooseOwn(usableOwn(member, AGENT).filter((a) => kindGate(ctx, a.kind).ok), ownPrefs(member, AGENT), (a) => { const c = cooling(a.id, group); return c && { type: c.reason, until: c.until }; });
  if (!own) return { side: 'none', why: 'none', ...(ownAccounts(member, AGENT).length ? DOWN : NONE) };
  const from = own.from && !own.block ? { id: own.from.id, label: own.from.label } : null;
  return { side: 'own', member, accountId: own.id, label: own.label, kind: own.kind, from, reason: from ? sayWhy(own.why) : '', block: own.block || null };
}
