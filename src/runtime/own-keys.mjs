// 成员能不能用自己填的 API Key。Claude 的自定义服务、Media Studio、dimensio、模型中心存 Key、取 Key、列服务都先问这里，
// 和「登录自己的订阅账号」（member-accounts/，policy.member.ownAccounts）是两个互不相干的开关。
//
// 前三处加这个开关以前就一直能用，所以默认开着，也不要求成员沙箱（没有沙箱时，有命令行的成员本来就读得到服务器上的文件，
// 见方案的「老风险」）。模型中心是后加的，另要沙箱可用：ownHubGate。
// 只有本人用得了：管理员代他发的消息不行；他自己的定时任务、断网与重启后的自动续跑不算代发，照常。
//
// 现查，不记结论：服主一关，下一次取 Key 就取不出来，已经填的留在盘上、本人仍能删，重新打开就恢复。
// 要当场收手的（推新的模型清单、重起 dimensio）挂 onOwnKeysChange。
import { getUserById } from '../users.mjs';
import { boxState } from './member-box/state.mjs';
import { getPolicy, onPolicyChange } from './policy.mjs';
import { isLentKey, parseOwnerKey } from './principal.mjs';

export const OWN_KEYS_CLOSED = Object.freeze({
  disabled: '管理员已停用成员自己的 API Key',
  proxy: '自己的 API Key 仅限成员本人使用，管理员代为发送的消息不能使用',
  off: '需由管理员先启用成员沙箱',
  unsupported: '此服务器的系统不支持成员沙箱',
  failed: '成员沙箱当前不可用，请联系管理员',
});
const OPEN = Object.freeze({ ok: true, why: '' });

/** 这个 owner 键能不能用自己填的 Key → { ok, why }。管理员恒可以；服务账号是服主自己的程序，不归这个开关管。 */
export function ownKeysGate(owner) {
  const o = parseOwnerKey(owner);
  if (!o || o.kind === 'admin') return OPEN;
  if (o.kind !== 'user') return { ok: false, why: 'disabled' };
  if (isLentKey(owner)) return { ok: false, why: 'proxy' };
  return getPolicy().member.ownKeys || getUserById(o.id)?.service === true ? OPEN : { ok: false, why: 'disabled' };
}
export const ownKeysOpen = (owner) => ownKeysGate(owner).ok;
/** 成员自己的那份模型中心：上面的条件之外，还要成员沙箱可用。 */
export function ownHubGate(owner) {
  const g = ownKeysGate(owner);
  if (!g.ok || parseOwnerKey(owner)?.kind !== 'user') return g;
  const { state } = boxState();
  return state === 'ready' ? OPEN : { ok: false, why: state };
}

/** 给界面的样子：{ ok, why, text, boxed }。boxed = 成员之间在系统层面隔开了（界面据此写谁在技术上读得到服务器上的文件）。 */
export function ownKeysView(owner, gate = ownKeysGate) {
  const g = gate(owner);
  return { ...g, text: g.ok ? '' : OWN_KEYS_CLOSED[g.why] || OWN_KEYS_CLOSED.disabled, boxed: boxState().state === 'ready' };
}

/** 存、改、测试之前：没放行就抛 403（人话）。gate = 上面两个里的一个。 */
export function assertOwnKeys(owner, gate = ownKeysGate) {
  const g = gate(owner);
  if (!g.ok) throw Object.assign(new Error(OWN_KEYS_CLOSED[g.why] || OWN_KEYS_CLOSED.disabled), { status: 403, code: 'OWN_KEYS' });
}

/** 服主开关这一项时叫 fn(现在开没开)。返回撤销函数。 */
export const onOwnKeysChange = (fn) => onPolicyChange((now, was) => { if (now.member.ownKeys !== was.member.ownKeys) fn(now.member.ownKeys); });
