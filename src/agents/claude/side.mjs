// 这一轮花的是谁的：记进用量来源台账；按他打开的开关换到另一边、或者又换回来时，在对话里说一声。
import { noteTurnUsage } from '../../runtime/audit-log.mjs';
import { lendsSubscription } from '../../runtime/claude-account.mjs';
import { noteSource, ownGate, sideDown, takeLent } from '../../runtime/member-accounts.mjs';
import { boxed } from '../../runtime/member-box.mjs';

/** 上一轮收尾以后才入账的（点停止时断开的那个请求、收轮后的输入建议）：补进用量事件，不能算到这一轮头上。 */
function settleLeftover(run, sid) {
  const { ctx, billTo } = run.plan;
  if (!sid || !billTo || run.gen.lentOpen) return;
  run.gen.lentOpen = true;
  const id = boxed(ctx), rest = id ? takeLent(id, sid) : null;
  if (rest?.tokens) noteTurnUsage(ctx, { billTo, tokens: rest.tokens, cost: rest.costUsd, source: 'chat' });
}

export function noteClaudeSide(run) {
  const { ctx, pick, selfPaid, custom } = run.plan;
  const sid = run.gen && run.gen.sessionId;
  if (!ctx || ctx.kind !== 'user') return;
  settleLeftover(run, sid);
  // 服主中途收回「登录自己的账号」或「使用服务器的 Claude 订阅」时由 member-accounts/lifecycle.mjs 叫。后一项只管没进沙箱的
  //（令牌在进程的环境变量里），进沙箱的由门当场拦下
  const stop = (text) => () => { run.send({ type: 'sys_line', level: 'notice', tag: 'account', text }); run.gen.abort.abort(); };
  if (run.gen) {
    run.gen.closeOwn = pick?.side === 'own' ? stop('管理员已停用成员自带账号，本轮已停止。') : null;
    // 环境里另有 API Key、网关令牌时，官方程序用的是那一份；但请求经代理换号的（seamless），带什么去都换成号池的订阅
    const e = !pick && !custom && run.plan.engineEnv;
    run.gen.closeLent = e?.CLAUDE_CODE_OAUTH_TOKEN && (run.plan.seamless || (!e.ANTHROPIC_API_KEY && !e.ANTHROPIC_AUTH_TOKEN)) ? stop('管理员已停止提供服务器的 Claude 订阅，本轮已停止。') : null;
    // 起轮要等上一轮退干净，等的时候开关可能已经关了
    if (run.gen.closeOwn && ownGate(ctx).why === 'disabled') run.gen.closeOwn();
    if (run.gen.closeLent && !lendsSubscription(ctx)) run.gen.closeLent();
  }
  const side = pick ? pick.side : selfPaid ? 'own' : 'shared';
  const ref = pick ? pick.acct : custom ? custom.provider.id : '';
  // 新会话开跑时还没有 id：先说，等 init 拿到 id 再记
  const prev = sid ? noteSource(ctx, { agent: 'claude', sid, side, ref, auto: !!pick?.moved, at: run.gen.startedAt }) : null;
  if (!pick || run.sideSaid) return;
  const o = side === 'own' ? 'o' : 's';
  const crossed = pick.moved && !(prev && prev.o === o && prev.x);
  const back = !pick.moved && prev && prev.x && prev.o !== o;
  if (!crossed && !back) return;
  run.sideSaid = true;
  const own = side === 'own' ? `自己的账号「${pick.label}」` : '服务器账号';
  run.send({ type: 'sys_line', level: 'notice', tag: 'account', text: crossed
    ? `${side === 'own' ? '服务器账号' : '自己的账号'}不可用（${pick.reason}），已改用${own}。`
    : `${sideDown(ctx, pick, run.plan.model) ? '已改用' : '已恢复使用'}${own}。` });
}

/**
 * 停放着的（或还在等后台任务的）进程被新消息接走：凭据没换才接得上，但为什么用这一边可能变了
 *（上一条是他自己选的服务器账号，这一条是自己的用不了才改用的）。换成这一条的选号，该说的照样说。
 */
export function takeSide(run, pick) {
  run.plan.pick = pick;
  run.sideSaid = false;
  noteClaudeSide(run);
}
