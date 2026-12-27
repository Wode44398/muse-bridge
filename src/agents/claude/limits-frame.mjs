// 流式额度帧（type 'limits'）：额度事件 / SDK usage / 每轮收尾时发给前端。
//   limits / updatedAt / noFiveHour：激活号的（设置页账户卡、没升级的旧前端都看它，口径不变）；
//   session：这个会话实际在用的号的那一份——用量弹层看它。智能分派下各会话各绑各的号，
//            激活号只是兜底，拿激活号的读数给弹层就会对不上这个会话真在花的号。
// 自定义 API 不带 session：第三方服务跟号池的额度窗口无关。

import { statusState } from '../../runtime/status.mjs';
import { sessionLimitsView } from '../../runtime/claude-upstream.mjs';
import { pickStatus } from '../../runtime/member-accounts.mjs';

export function limitsFrame(run) {
  const { custom, ctx, engineAcct, pick, servedAcct } = run.plan;
  const sid = run.gen && run.gen.sessionId;
  // 进沙箱的成员：额度按这一轮真在用的那个号报，另带用的是谁的（自己的带号名，服主的不带）
  if (pick) {
    const own = pick.side === 'own', account = own ? pick.acct : servedAcct(sid), st = pickStatus(pick, account);
    return { type: 'limits', limits: st.limits, updatedAt: st.updatedAt, noFiveHour: st.noFiveHour,
      ...(sid ? { session: { sessionId: sid, account: own ? account : '', side: pick.side, ...(own ? { label: pick.label } : {}), ...st } } : {}) };
  }
  const frame = { type: 'limits', limits: statusState.limits, updatedAt: statusState.updatedAt, noFiveHour: statusState.noFiveHour };
  if (sid && !custom) frame.session = sessionLimitsView(sid, { fallback: engineAcct, withLabel: !!ctx && ctx.kind === 'admin' });
  return frame;
}
