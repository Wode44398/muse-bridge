// 服主号池里的 Antigravity 账号借不借得给这个身份。Google 的条款不许把个人额度分给多个用户：给不给成员用由服主自己定
//（policy.member.hostAgy，新装默认关，已有成员的部署照旧开）。只对没进沙箱的成员起作用：进了沙箱的只能用自己的账号（member/pick.mjs）。
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { getPolicy } from '@bridge/core/runtime/policy.mjs';
import { getUserById } from '@bridge/core/users.mjs';

/** 给不给他用。服务账号是服主自己的程序，不受这个开关管。 */
export const lendsAgy = (ctx) => ctx?.kind !== 'user' || (!boxed(ctx) && (getPolicy().member.hostAgy || getUserById(ctx.user)?.service === true));
export const NOT_LENT = { title: '管理员未向成员提供服务器的 Antigravity 账号', message: '请联系管理员。' };
