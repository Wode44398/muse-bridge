// 「只能用户本人答」的卡（待答条目带 userOnly）：来答的请求是不是助手。
// 防的是助手经接口替用户点头：进程内请求（bridge 操作 chat.answer / api.call、会话工具的 answer），以及拿 agent 密钥登录的外部程序。
// 不是安全隔离：偷来的登录令牌、助手操作浏览器 / 手机 / 桌面去点、装在本进程里的插件代码，这里分不出来。
import { INTERNAL_IDENTITY } from './identity.mjs';
import { isAgentKey } from '../users.mjs';
import { claudeSetting } from './claude-settings.mjs';

/**
 * 设置「敏感操作须本人批准」（协作 › 审批，缺省开）。关着就不区分：建卡时不打 userOnly 标记，后面各处自然当普通卡。
 * 只在建卡时问，已经弹出来的卡不跟着变。读不出来按开着算。
 */
export function userOnlyOn(ctx) {
  try { return claudeSetting(ctx, 'userOnlyCards') !== false; } catch { return true; }
}

export const USER_ONLY_CODE = 'user_only';
// 给助手看的不提换登录方式：那等于告诉它怎么绕过去
export const USER_ONLY_REASON = '这张卡只能用户本人在界面上答，助手无法代答。请提醒用户打开该会话处理，不要用其他方式代答。';
// 会话停在这种卡上时，各处待答清单只说这一句：不给内容、选项与编号，不然等于请助手替用户点头；一字不提又会让它一直空等
export const USER_ONLY_WAITING = '有一张卡只能用户本人在界面上答，请提醒用户打开该会话处理。';
/** 待答清单要附的字段：哪几个会话停在只能用户本人答的卡上。没有就是空对象，返回形状不变。 */
export const userOnlyNote = (sids) => (sids.length ? { userOnlySessions: sids, note: USER_ONLY_WAITING } : {});
// 拿 agent 密钥登录的界面：坐在那边的可能就是用户本人，得说清为什么点不了
export const USER_ONLY_KEY_REASON = '这张卡只能用户本人在界面上答。当前界面以 agent 密钥登录，按助手处理；请改用扫码或访问令牌登录后再答。';

// 这次请求最后生效的凭据原文（auth.mjs effectiveToken）。由服务端入口接上：只有它知道主令牌与多用户开关，
// 在这里重读一遍请求头就会多出第二份次序。
let effectiveTokenOf = null;
export function setEffectiveToken(fn) { effectiveTokenOf = typeof fn === 'function' ? fn : null; }

/** 来的是助手（进程内请求，或生效的凭据是一把 agent 密钥）→ true。 */
export function assistantCaller(req) {
  if (!req) return false;
  // 先看这个：无鉴权的本机控制台里，进程内请求也算管理员，不先判就漏了
  if (req[INTERNAL_IDENTITY]) return true;
  return !!effectiveTokenOf && isAgentKey(effectiveTokenOf(req));
}

/** 助手里的这一种：不是进程内请求，是拿 agent 密钥登录着的界面或程序。 */
export const agentKeyLogin = (req) => !!req && !req[INTERNAL_IDENTITY] && assistantCaller(req);

export function refuseUserOnly(res, req) {
  res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, code: USER_ONLY_CODE, error: agentKeyLogin(req) ? USER_ONLY_KEY_REASON : USER_ONLY_REASON }));
}
