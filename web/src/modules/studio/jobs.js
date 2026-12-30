// 任务的排队与计时（纯函数，不碰状态，便于单测）。
// 「等待」单指这台服务器的并发队列：旧版服务端也有一瞬 queued，但不带 queue 字段，照旧按「正在开始」显示。
import { t } from '../../lib/i18n.js';

const ts = (x) => (typeof x === 'number' ? x : Date.parse(x) || 0);

/** 占不到并发名额、还没提交给服务商的任务 */
export const isWaiting = (j) => j?.state === 'queued' && !!j.queue;

/**
 * 前面还有几项。服务端只在受理时报一次位置，别的任务补位或取消后不再逐个通知，
 * 所以按本地任务表现数：同一个账号的等待任务里，比它早受理的都排在它前面。
 */
export function queueAhead(job, jobs) {
  if (!isWaiting(job)) return 0;
  const at = ts(job.createdAt), pos = Number(job.queue.position) || 0;
  return (jobs || []).filter((x) => {
    if (x.id === job.id || !isWaiting(x)) return false;
    const other = ts(x.createdAt);
    return other < at || (other === at && (Number(x.queue.position) || 0) < pos);
  }).length;
}

export function queueText(job, jobs) {
  const n = queueAhead(job, jobs);
  return n ? t('排队中，前方 {n} 项', { n }) : t('排队中');
}

/** 计时的起点：等待的时间不算在生成用时里；旧记录没有 startedAt，退回创建时间 */
export const jobStart = (j) => ts(j?.startedAt) || ts(j?.createdAt);

/** 已经生成了多少秒；还在等待时为 0 */
export function ranSeconds(j, now) {
  if (isWaiting(j)) return 0;
  return Math.max(0, (now - jobStart(j)) / 1000, Number(j?.elapsed) || 0);
}

/**
 * 把晚到的旧快照拦下：开跑的事件可能比创建回包先到，回包里的「排队中」不能把任务拉回去。
 * 运行中的任务不会再回到等待。
 */
export function fresher(prev, raw) {
  if (prev?.state !== 'running' || raw?.state !== 'queued') return raw;
  const { state, queue, startedAt, progress, ...rest } = raw;
  return rest;
}
