// 任务历史：留多少、怎么翻页。都是纯函数，任务表在 ../jobs.mjs。

import { bad } from './prepare.mjs';
import { KINDS } from '../presets.mjs';

export const FINAL = new Set(['done', 'error', 'canceled']);
const STATES = ['queued', 'running', ...FINAL];
const KEEP = 300;             // 已结束的留最近这么多条；幂等键跟着任务走，所以也是键的有效期
const KEEP_RESUMABLE = 50;    // 继续查询的现场带着模板与提交响应，比任务本身大得多；上游的结果也早过期了
const RECENT = 50;            // 不分页时带几条已结束的
const PAGE = 30, MAX_PAGE = 100;

const byEnd = (a, b) => (b.finishedAt || 0) - (a.finishedAt || 0);
const endedOf = (list) => list.filter((j) => FINAL.has(j.state)).sort(byEnd);
/** 该收拾的：drop = 过期的任务；stale = 任务留着、继续查询的现场不留。没结束的一条不动。
 *  按结束时间算新旧：排了很久的刚结束时在列表里很靠后，按受理先后裁会把它的结果当场丢掉。 */
export function sweep(list) {
  const ended = endedOf(list);
  return { drop: ended.slice(KEEP), stale: ended.slice(0, KEEP).filter((j) => j.resume).slice(KEEP_RESUMABLE) };
}
/** 不分页的那份：没结束的全部 + 最近结束的几十条，次序不变。没结束的不能截：排得久的截掉就看不到也取消不了。 */
export function recentOf(list) {
  const old = new Set(endedOf(list).slice(RECENT));
  return old.size ? list.filter((j) => !old.has(j)) : list;
}

const newer = (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
/** 翻页：新的在前，cursor = 上一页最后一条的 '<受理时间>_<id>'。按大小比、不按位置找：那一条被裁掉了也接得上。
 *  条件写错直接抛：当成没给会回第一页，照着游标翻的调用方就没完没了。 */
export function pageOf(list, { limit, cursor, kind, state } = {}) {
  const n = limit ? Number(limit) : PAGE;
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE) throw bad(`limit 须为 1–${MAX_PAGE} 的整数`);
  if (kind && !KINDS.includes(kind)) throw bad('kind 只能是 ' + KINDS.join(' / '));
  if (state && !STATES.includes(state)) throw bad('state 只能是 ' + STATES.join(' / '));
  const at = cursor ? /^(\d{1,16})_([0-9a-fA-F-]{8,64})$/.exec(cursor) : null;
  if (cursor && !at) throw bad('cursor 无效，请使用上一页返回的值');
  const after = at && { createdAt: Number(at[1]), id: at[2] };
  const rest = list.filter((j) => (!kind || j.kind === kind) && (!state || j.state === state) && (!after || newer(after, j) < 0)).sort(newer);
  const items = rest.slice(0, n), last = items.at(-1);
  return { items, cursor: rest.length > n ? `${last.createdAt}_${last.id}` : null };
}
