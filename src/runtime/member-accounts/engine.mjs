// 进沙箱的成员的 Claude 环境怎么拼。两种来源两种拼法：
//   · 自己的：他自己的令牌直接给他沙箱里的官方程序，直连 Anthropic。他的子 agent 要派第三方模型时才经门走一下
//     （认出第三方型号转走，其余原样转发，不换凭据）；
//   · 服主提供的：只给占位令牌，请求经门由上游代理代签。占着进程期间才代签（lease），进程没了门就不认。
import { setMemberEngine } from '../claude-account.mjs';
import { doorUrl, setClaudeSpawnHook } from '../member-box.mjs';
import { setSharedAuth } from '../claude-upstream.mjs';
import { holdShared } from './lease.mjs';
import { noteLent } from './meter.mjs';
import { isPlaceholder, placeholderEnv } from './placeholder.mjs';
import { ownSecret } from './registry.mjs';
import { trackOwnProcess } from './running.mjs';
import { pickClaude, sharedClaude, sharedWorked } from './claude.mjs';

function viaDoor(env, member, side, route, official = true) {
  env.ANTHROPIC_BASE_URL = doorUrl(member, 'claude', `/${side}${route ? '/r/' + route : ''}`);
  // CLI 自带的开关：把这个地址当官方接口，细粒度工具流式、工具搜索这些按「是不是官方地址」判断的功能照常。服主接的是自己的网关就不开，
  // 和他自己用时一样
  if (official) env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL = '1';
  env.NO_PROXY = env.no_proxy = '127.0.0.1,localhost';
  return env;
}

export function memberClaudeEnv(ctx, { route, pick, base }) {
  const p = pick || pickClaude(ctx);
  const env = { ...base };
  if (!p || p.side === 'none') return env;   // 没有可用的账号：官方程序自己会说没登录，开对话的入口在这之前就拦下了
  if (p.side === 'own') {
    const s = ownSecret(p.member, 'claude', p.acct);
    if (s?.token) env.CLAUDE_CODE_OAUTH_TOKEN = s.token;
    return route ? viaDoor(env, p.member, 'own', route) : env;
  }
  Object.assign(env, placeholderEnv(p.kind));
  // 官方程序启动时还会带着凭据直连 api.anthropic.com 问遥测、组织设置、云端功能这些（不走 BASE_URL）。它手上只有占位的，
  // 问了也是一串 401，还是从服务器的地址发出去的。只留必要流量：真正的请求都经门，一条不少
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return viaDoor(env, p.member, 'shared', route, p.official);
}

setMemberEngine(memberClaudeEnv);
setClaudeSpawnHook((member, { env, kill }) => {
  const free = holdShared(member), forget = env.CLAUDE_CODE_OAUTH_TOKEN && !isPlaceholder(env.CLAUDE_CODE_OAUTH_TOKEN) ? trackOwnProcess(kill) : null;
  return () => { free(); forget?.(); };
});
setSharedAuth(sharedClaude, (x) => { noteLent(x); sharedWorked(x); });
