// 这个身份此刻能不能用自己的账号。各家共用；grant = 归哪个放行开关管（registry.mjs grantOf）。
// 自己的 API Key 也走这里：Codex 的 Key 要落成文件交给他沙箱里的官方程序，没有沙箱不行，比 own-keys.mjs 那边多一条。
import { boxState } from '../member-box.mjs';
import { getPolicy } from '../policy.mjs';
import { ranByAdmin } from '../principal.mjs';

/**
 * why：'' 能用 | 'proxy' 别人代他发起的（管理员代聊、插件代跑：只能花服主的，不能拿成员自己的账号来用）
 *      | 'disabled' 服主没开放 | 'off' 没开沙箱 | 'unsupported' 平台做不到 | 'failed' 沙箱用不了 | 'none' 不是成员。
 */
export function ownGate(ctx, grant = 'ownAccounts') {
  if (!ctx || ctx.kind !== 'user' || !ctx.user) return { ok: false, why: 'none' };
  if (ranByAdmin(ctx) || ctx.proxied) return { ok: false, why: 'proxy' };
  if (!getPolicy().member[grant]) return { ok: false, why: 'disabled' };
  const { state } = boxState();
  return state === 'ready' ? { ok: true, why: '' } : { ok: false, why: state };
}
