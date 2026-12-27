// 服主号池里的号借不借得给这个身份。成员只够得着服主共享出来的；其中用 ChatGPT 登录的另有一个总开关（policy.member.hostChatgpt）：
// OpenAI 不许把 ChatGPT 登录用于商业或托管服务，给不给成员用由服主自己定。API Key 的号与模型中心不归它管。
import { getPolicy } from '@bridge/core/runtime/policy.mjs';
import { getUserById } from '@bridge/core/users.mjs';
import { authIn, homeOf, loginKind } from './homes.mjs';

/** 这个号用的是不是 ChatGPT 登录。本机账号两种都可能：看它的登录文件，没有再看官方程序上次说的，都不知道就按是算。 */
export const isChatgpt = (a) => a?.kind === 'chatgpt' || (a?.kind === 'local' && (loginKind(authIn(homeOf(a))) || String(a.authMode || '').toLowerCase()) !== 'apikey');
/** 服主的 ChatGPT 订阅给不给他用。服务账号是服主自己的程序，不受这个开关管。 */
export const lendsChatgpt = (ctx) => ctx?.kind !== 'user' || getPolicy().member.hostChatgpt || getUserById(ctx.user)?.service === true;
/** 为什么够不着这个号：'' 够得着 | 'private' 没共享 | 'chatgpt' 共享了，但服主不向成员提供 ChatGPT 订阅。 */
export function lendBlock(ctx, a) {
  if (ctx?.kind === 'admin') return '';
  if (!a?.shared) return 'private';
  return isChatgpt(a) && !lendsChatgpt(ctx) ? 'chatgpt' : '';
}
