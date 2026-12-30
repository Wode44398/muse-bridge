// 后台会话：agent 或插件开的、不打扰用户的会话。标记记在各家自己的会话侧车里，这里只管几条共用的判断。
import { claudeSetting } from './claude-settings.mjs';
import { isBackgroundSession } from './gen.mjs';
import { INTERNAL_IDENTITY } from './identity.mjs';
import { assistantCaller } from './user-only.mjs';

/**
 * 设置「允许后台会话」（协作 › 会话，缺省开）。关着 = 没有这个功能：新开的不记标记，已有标记的按普通会话对待；
 * 标记留着不清，重新打开就恢复。所以列表、通知、推送都要在用到的那一刻问，不能记下来。读不出来按开着算。
 */
export function backgroundOn(ctx) {
  try { return claudeSetting(ctx, 'backgroundSessions') !== false; } catch { return true; }
}

/** 这条 Claude 会话此刻要不要当后台会话对待。只看标记本身（转为普通会话、换号跟标记）用 gen.mjs 的 isBackgroundSession。 */
export const inBackground = (ctx, id) => isBackgroundSession(id) && backgroundOn(ctx);

/** 这次开的新会话要不要记成后台：只认进程内请求。页面和外部程序自己写的不算，不然谁都能把会话藏起来。 */
export function backgroundFor(req, parsed, { sessionId, ctx } = {}) {
  return !!req?.[INTERNAL_IDENTITY] && !sessionId && parsed?.background === true && backgroundOn(ctx);
}

// autoRetry 不在里面：Claude 页每次发送都带它，意思是「撞额度墙换号后本端会自己重发」，不是这一条由谁发的
const AUTO_RESUME = ['limitResume', 'restartResume', 'netResume'];
/** 这一条是用户本人说的（后台会话据此转为普通会话）。页面替用户自动续跑的、助手发的、服务端自己发起的都不算。 */
export function userSpoke(req, parsed) {
  return !!req && !assistantCaller(req) && !AUTO_RESUME.some((k) => parsed?.[k]);
}

export const BACKGROUND_IGNORED = 'background 只在开新会话时生效，这次是续聊，没有改动';
export const BACKGROUND_OFF = '用户关闭了后台会话，已按普通会话开启';
/** 带了 background 却没起作用：照常执行，结果里说明原因。 */
export function backgroundIgnored(res, why = BACKGROUND_IGNORED) {
  return { ...res, background: false, note: [res?.note, why].filter(Boolean).join('；') };
}
/** chat.send 带了 background 时，结果里写这个会话是不是后台会话；allowed = 发送前问到的 backgroundOn。 */
export function backgroundResult(res, { sessionId, allowed }) {
  if (sessionId) return backgroundIgnored(res);
  return allowed ? { ...res, background: true } : backgroundIgnored(res, BACKGROUND_OFF);
}
