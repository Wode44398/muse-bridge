// CLI 进程自带的那份登录：走号池代理（无缝换号 / 智能分派）时，推理请求的 token 由代理逐请求换，CLI 自己的凭据只用在
// 它直连官方的旁路请求上——启动时拉这个号的下发数据（bootstrap：提示词增减、各种开关、灰度分组），每隔一阵读一次用量。
// 号池里的令牌（claude setup-token）只有 user:inference，这两样都会被拒；CLI 随后退回 ~/.claude.json 里别的进程缓存的那一份，
// 官方按账号开的灰度在 bridge 的会话里于是要么不生效，要么张冠李戴。会话所在的号做过「完整登录」（重置卡用的那套，
// claude-account.mjs 的 login 字段）时，改带那份登录。
//
// 边界：
//   · 只给管理员自己的会话。完整登录的权限比推理令牌大，同一台机器上的进程又读得到 CLI 的环境：成员会话与聊天快照不给；
//   · 只声明 user:inference 与 user:profile。CLI 按声明的权限决定开哪些功能，不声明 user:mcp_servers，
//     这个号在 claude.ai 上接的连接器就不会跟进 bridge 的会话；
//   · 一个会话起第一个 CLI 时定下带哪份凭据，之后沿用：凭据在停放 CLI 的复用签名里，中途换一次 = 下一条消息冷起一次；
//   · CLI 的缓存是同一个配置目录下所有进程共用的，槽位不分账号。没做完整登录的号仍会捡到别的号最近拉回来的那份，
//     要各用各的就给它也登录一次。

import { accountFrozen, accountLogin, activeAccountId, loginTokenInfo, noteLoginToken } from './claude-account.mjs';
import { dispatchPreviewAccount } from './account-router.mjs';
import { isUpstreamEnv, sessionCliToken } from './claude-upstream.mjs';
import { freshAccountLogin } from './limit-resets.mjs';

const SCOPES = 'user:inference user:profile';
const MIN_LEFT = 10 * 60_000;      // 停放的 CLI 带着的那份还剩这么久就接着用
const FRESH_LEFT = 60 * 60_000;    // 新起的 CLI 尽量拿到还有这么久的令牌：它可能停放很久
const REFRESH_WAIT = 4_000;        // 刷新最多等这么久，等不到这一轮先用手头的（刷新照跑，下一轮用得上）
const RETRY_AFTER = 5 * 60_000;    // 刷新没成，隔这么久再试：别让每条消息都陪着等

const left = (l) => ((l && Number(l.expiresAt)) || 0) - Date.now();
const usable = (l) => !!(l && l.accessToken && Array.isArray(l.scopes) && l.scopes.includes('user:profile') && left(l) > MIN_LEFT);

const refreshing = new Map();   // 号 -> Promise（并发的几轮等同一次刷新）
const retryAt = new Map();      // 号 -> 最早什么时候再试刷新

function refresh(acct) {
  let p = refreshing.get(acct);
  if (!p) {
    p = freshAccountLogin(acct, { minLeftMs: FRESH_LEFT }).catch(() => null).then((l) => {
      if (left(l) > FRESH_LEFT) retryAt.delete(acct); else retryAt.set(acct, Date.now() + RETRY_AFTER);
      return l;
    }).finally(() => refreshing.delete(acct));
    refreshing.set(acct, p);
  }
  return p;
}

async function loginOf(acct) {
  const cur = accountLogin(acct);
  if (!cur || left(cur) > FRESH_LEFT || Date.now() < (retryAt.get(acct) || 0)) return usable(cur) ? cur : null;
  let timer;
  const next = await Promise.race([refresh(acct), new Promise((r) => { timer = setTimeout(r, REFRESH_WAIT, null); })]);
  clearTimeout(timer);
  return usable(next) ? next : usable(cur) ? cur : null;
}

const carry = (env, token) => ({ ...env, CLAUDE_CODE_OAUTH_TOKEN: token, CLAUDE_CODE_OAUTH_SCOPES: SCOPES });

/**
 * 给 claudeEngineEnv 造好的 env 换上这个会话该带的登录；不该换就原样返回。
 * sid：续聊的会话 id（新会话为空）；model：这一轮的模型，按它估新会话会落在哪个号上。
 */
export async function withSessionLogin(env, { ctx, sid = '', model = '' } = {}) {
  if (!ctx || ctx.kind !== 'admin' || ctx.sandbox || !env || !env.CLAUDE_CODE_OAUTH_TOKEN || !isUpstreamEnv(env)) return env;
  const carried = sid ? sessionCliToken(sid) : '';
  const held = loginTokenInfo(carried);
  if (carried && !held) return env;   // 起第一个 CLI 时定的是推理令牌，沿用
  if (held && left(held) > MIN_LEFT && !accountFrozen(held.acct)) return carry(env, carried);
  const placed = dispatchPreviewAccount(sid, model);
  const acct = (placed && placed.acct) || activeAccountId();
  const login = acct && !accountFrozen(acct) ? await loginOf(acct) : null;
  if (!login) return env;
  noteLoginToken(login.accessToken, acct, login.expiresAt);
  return carry(env, login.accessToken);
}
