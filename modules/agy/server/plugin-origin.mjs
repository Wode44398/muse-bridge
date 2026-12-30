// 插件（ctx.chat.run({ agent:'agy' })）开的会话：来源记在侧车 origin = { kind:'plugin', plugin, label, attended }。
// attended = 最近一轮是不是用户本人发起的。插件的一轮写 false，用户在里面发话（新一轮或中途插话）写 true。
// 没人看着的会话，后续轮（子代理续接、兜底唤醒）也不推通知、不出审批卡：这些轮不带插件的参数，只能靠侧车认。
import { getSessionMeta, noteSessionMeta } from './sessions.mjs';

// 这一轮有没有用户本人参与：不是协作 / 插件 / 后台唤醒发起的，或中途插过话
export const turnByUser = (gen) => !!gen?.userTouched || !(gen?.family || gen?.internalWake || gen?.backgroundWake);

export function unattendedSession(ctx, sessionId) {
  const o = sessionId ? getSessionMeta(ctx?.agyDir, sessionId)?.origin : null;
  return o?.kind === 'plugin' && !o.attended;
}

// 会话开跑时要写进侧车的来源；不用改就回 {}
export function originPatch(gen, savedMeta) {
  const o = gen?.family?.origin;
  if (o?.kind === 'plugin') return { origin: { kind: 'plugin', plugin: o.plugin, label: o.label, attended: false } };
  const prev = savedMeta?.origin;
  return prev?.kind === 'plugin' && !prev.attended && turnByUser(gen) ? { origin: { ...prev, attended: true } } : {};
}

export function noteAttended(ctx, sessionId) {
  if (unattendedSession(ctx, sessionId)) noteSessionMeta(ctx.agyDir, sessionId, { origin: { ...getSessionMeta(ctx.agyDir, sessionId).origin, attended: true } });
}

// 这一轮的通知要不要压下
export const quietTurn = (ctx, gen) => !turnByUser(gen) && (gen?.family?.origin?.kind === 'plugin' || unattendedSession(ctx, gen?.sessionId));
