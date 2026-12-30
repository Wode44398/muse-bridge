// 没受理的几种说法。都带 { status, code, accepted: false }：调用方据此知道没有建任务、没有扣次数、没有请求上游，可以放心重试。
//   busy 429         满了，又不排队：等待队列上限是 0（默认），或这个调用方从不排队
//   queue_full 429   等待队列也满了
//   quota 429        今天的次数用完了：等几秒没用，不给 retryAfter
//   unavailable 503  任务记录写不进磁盘，或读不出来；内容损坏的不给 retryAfter
//   idempotency_conflict 409  这个幂等键已经用在另一个请求上了：原样重试没用，要换一个键
// 种类字段叫 code，不靠文案区分：上游自己的 429 是任务跑起来以后的错误，和这里的不是一回事。

import { KIND_LABEL, bad } from './prepare.mjs';

const refused = (status, code, reason, extra = {}) => Object.assign(new Error(reason + '，请稍后重试'), { status, code, accepted: false, reason, ...extra });

export const busy = ({ kind = null, limit, ...extra }) => refused(429, 'busy', `同时进行的${kind ? KIND_LABEL[kind] : ''}任务已达上限（${limit} 项）`, extra);
export const queueFull = ({ limit, ...extra }) => refused(429, 'queue_full', `等待队列已满（上限 ${limit} 项）`, extra);
export const unavailable = (reason = '任务记录写入失败') => refused(503, 'unavailable', reason, { retryAfter: 5 });
// 查询时读不出来：不带 accepted——查的那个任务可能早就受理了，说成「没受理」会让人换个键再提交一遍
export const unreadable = () => bad('任务记录读取失败，请稍后重试', 503);
// 记录文件的内容坏了：等几秒没用，要管理员来处理（怎么处理写在服务日志里，见 store.mjs）
export const corrupted = (extra = {}) => Object.assign(bad('任务记录文件已损坏，为避免重复计费已停止受理，请联系服务器管理员处理', 503), { corrupt: true, code: 'unavailable', ...extra });
export const idemConflict = () => Object.assign(bad('幂等键已用于另一个请求，本次未受理。请使用新的幂等键', 409), { code: 'idempotency_conflict', accepted: false });
export const quotaErr = (block) => Object.assign(new Error(block.message), { status: 429, code: 'quota', accepted: false, title: block.title });

/** 给同步等结果的调用方（旧接口、Claude 的媒体工具）看的一句话：它们只拿得到文字，要把「能不能重试」说全。 */
export function explain(e, { queueHint = false } = {}) {
  if (!e?.reason || !e.retryAfter) return String(e?.message ?? e);
  // 没开等待队列时换哪个接口都排不上，别指过去
  const canQueue = queueHint && e.capacity?.queue?.limit > 0;
  return `${e.reason}。本次未受理、未扣费，约 ${e.retryAfter} 秒后可重试${canQueue ? '；如需排队，请使用 studio.generate' : ''}`;
}
/** 错误 → 响应体。参数不对这类没有 code 的照旧只有 error。 */
export const errorBody = (e, message = e?.message || String(e)) => ({
  error: message, ...(e?.title ? { title: e.title } : {}),
  ...(e?.accepted === false ? { code: e.code, accepted: false, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}), ...(e.capacity ? { capacity: e.capacity } : {}) } : {}),
});
export const retryHeaders = (e) => (e?.accepted === false && e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
