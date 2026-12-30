// 配方任务的「继续查询」现场：提交成功后记下轮询与取结果要用的东西，服务重启或轮询超时后只查结果、不重新提交。
//
// 现场形状：{ via: 'recipe', model, kind, params, submit（提交响应 JSON）, recipe: { poll, result, auth? } }
// 只存模板与提交响应，不存拼好的地址 / 请求头：auth.query 会把 Key 拼进地址；Key 每次从服务配置现取。

import { parseExpr } from './template.mjs';
import { getPath } from './path.mjs';

const ANY_RE = /\{\{([^{}]*)\}\}/g;
// 现场跟着任务记录落盘（每人只留最近 50 份），太大的提交响应不存，这个任务就不能继续查询
const MAX_STATE = 64_000;
const ID_KEYS = ['task_id', 'taskId', 'job_id', 'jobId', 'request_id', 'requestId', 'generation_id', 'generationId', 'prediction_id', 'id'];

/** 模板里的全部字符串（对象、数组逐层找）。 */
export function strings(t, out = []) {
  if (typeof t === 'string') out.push(t);
  else if (Array.isArray(t)) for (const x of t) strings(x, out);
  else if (t && typeof t === 'object') for (const x of Object.values(t)) strings(x, out);
  return out;
}
const scalar = (v) => ((typeof v === 'string' && v) || (typeof v === 'number' && Number.isFinite(v)) ? String(v).slice(0, 200) : '');

/** 上游任务号：先看轮询模板里取了提交响应的哪个值（地址类的跳过），再按常见键名找；都没有回空串。 */
export function upstreamIdOf(recipe, submit) {
  const p = recipe?.poll || {};
  for (const s of strings([p.path, p.url, p.query, p.body, p.headers])) {
    for (const m of s.matchAll(ANY_RE)) {
      let e;
      try { e = parseExpr(m[1]); } catch { continue; }
      if (e.root !== 'submit') continue;
      const v = scalar(getPath(submit, e.path));
      if (v && !/^https?:/i.test(v)) return v;
    }
  }
  for (const box of [submit, submit?.data, submit?.result, submit?.output]) {
    if (!box || typeof box !== 'object' || Array.isArray(box)) continue;
    for (const k of ID_KEYS) { const v = scalar(box[k]); if (v) return v; }
  }
  return '';
}

/** 继续查询的现场；存不下（太大、或响应里带了 Key）回 null。 */
export function resumeState(recipe, req, submit, key) {
  if (!recipe?.poll) return null;
  const state = {
    via: 'recipe', model: req.model, kind: req.kind, params: req.params || {}, submit,
    recipe: { poll: recipe.poll, result: recipe.result, ...(recipe.auth ? { auth: recipe.auth } : {}) },
  };
  let text;
  try { text = JSON.stringify(state); } catch { return null; }
  if (!text || text.length > MAX_STATE) return null;
  if (key && text.includes(key)) return null;
  return state;
}
