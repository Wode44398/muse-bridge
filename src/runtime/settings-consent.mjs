// 助手要关掉「敏感操作须本人批准」时，先由用户本人在发起的会话里点头。
// 这个开关管的就是「助手不能替用户点头」：让助手自己关得掉，开着也就等于没开。拦在路由这一层，专用操作与通用接口都管得住；
// 打开它、改别的设置、用户自己在设置页上改，都不经这里问。
import { assistantCaller, agentKeyLogin, USER_ONLY_CODE } from './user-only.mjs';
import { requestActor } from './identity.mjs';
import { claudeSetting, planClaudeSettings } from './claude-settings.mjs';
import { findGenBySession } from './gen.mjs';
import { confirmInSession } from './confirm-card.mjs';

const KEY = 'userOnlyCards';
const DECLINED = '用户没有同意关闭「敏感操作须本人批准」，设置未改动。不要重复请求，也不要用其他方式关闭。';
const NOT_HERE = '关闭「敏感操作须本人批准」须由用户本人同意，这里无法询问。请用户在 设置 › 协作 › 审批 中自行关闭。';
const KEY_LOGIN = '当前界面以 agent 密钥登录，按助手处理，不能关闭「敏感操作须本人批准」。请改用扫码或访问令牌登录后再操作。';

const asking = new Map();   // `${身份}|${会话}` → 正在等的那张卡：同一个会话接连请求只问一次
function askOnce(ctx, gen) {
  const k = `${ctx.key}|${gen.sessionId}`;
  let p = asking.get(k);
  if (!p) {
    p = confirmInSession(ctx, gen, {
      header: '设置确认',
      question: 'Claude 请求关闭「敏感操作须本人批准」，是否允许？',
      detail: '关闭后，助手可以代为批准插件标明须由本人批准的操作，以及删除会话、放宽权限。',
      userOnly: true,
    }).finally(() => asking.delete(k));
    asking.set(k, p);
  }
  return p;
}

/** 这次改动能不能写：null = 能写；否则 { code, error }，整批都不写。patch 不合法时抛错（同 setClaudeSettings），不为它打扰用户。 */
export async function settingsConsent(ctx, req, patch) {
  if (!assistantCaller(req)) return null;
  if (planClaudeSettings(ctx, patch).user[KEY] !== false || claudeSetting(ctx, KEY) === false) return null;
  if (agentKeyLogin(req)) return { code: USER_ONLY_CODE, error: KEY_LOGIN };
  // 问答卡只有 Claude 会话弹得出来；别家会话与外部程序没有地方问，由用户自己去设置里关
  const from = requestActor(req);
  const gen = from && from.agent === 'claude' ? findGenBySession(ctx.key, from.sid) : null;
  if (!gen || gen.done) return { code: USER_ONLY_CODE, error: NOT_HERE };
  return (await askOnce(ctx, gen)) ? null : { code: 'declined', error: DECLINED };
}
