// 认出「这条用户消息其实是请 Codex 接着跑没跑成的那一轮」（服务端 modules/codex/server/agents/codex/continue-text.mjs 写的）。纯函数。

const SHAPE = /^（(?:前面的|上一条)消息(因为额度用尽|因为账号登录失效)?没有完成(，已换到另一个账号)?。请(?:从中断的地方接着完成|接着完成上面那条消息)。）$/; // i18n-ignore：协议里的原文，不是给人看的界面字

/** 是就回 { why:'limit'|'auth'|'', moved:boolean }；不是回 null。 */
export function continueOf(text) {
  const m = SHAPE.exec(String(text || '').trim());
  if (!m) return null;
  return { why: !m[1] ? '' : m[1].includes('额度') ? 'limit' : 'auth', moved: !!m[2] }; // i18n-ignore：同上
}

/** 没跑成的那一轮在侧车里的尾巴（agents/codex/finish.mjs 写的）；提醒卡已经说了原因，正文里不再写一遍。 */
export const FAILED_TAIL = /(?:^|\n\n)\*（(?:任务失败：|连接中断)[\s\S]*）\*$/; // i18n-ignore：同上
