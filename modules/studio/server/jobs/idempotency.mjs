// 幂等键：调用方给每次「要生成」起一个键，断线、超时、没收到回执时拿同一个键重发，只会得到原来那个任务。
// 键和请求摘要就记在任务自己身上（job.idem，和任务一次写盘写进去），不另存一张表：
// 不会出现「键记下了、任务没了」或反过来；任务被裁掉时键跟着过期（见 history.mjs）。

import { createHash } from 'node:crypto';
import { bad } from './prepare.mjs';

const KEY_RE = /^[\w.:-]{8,128}$/;
/** 没给回 ''；给了但写法不对抛 400——当成没给就等于悄悄丢掉防重复。 */
export function checkKey(v) {
  if (v == null) return '';
  if (typeof v !== 'string' || !KEY_RE.test(v)) throw bad('幂等键（idempotencyKey）须为 8–128 位，仅可包含字母、数字和 . _ : -');
  return v;
}

// 对象的键排过序再拼：同一个请求换个 JSON 库重发，字段顺序可能不一样
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join()}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join()}}`
    : JSON.stringify(v ?? null));
const FIELDS = ['kind', 'key', 'prompt', 'negative', 'params', 'inputs', 'thread', 'parent'];
/** 请求摘要：按发来的原文算，不看解析结果——两次之间默认模型或服务变了，重发的仍是同一个请求。 */
export const bodyHash = (body) => createHash('sha256').update(canon(FIELDS.map((k) => body?.[k]))).digest('hex');

export const findByKey = (list, key) => list.find((j) => j.idem?.key === key) || null;
