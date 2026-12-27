// 额度表单的合并规则。开关即时提交、数字整表提交，两者共用同一个响应，
// 所以响应回来时不能整表覆盖，只能更新用户没动过的字段。
export const QUOTA_KEYS = ['dayTurns', 'weekTurns', 'dayCostUsd', 'weekCostUsd', 'dayMedia', 'dayVideo'];
const LIMIT_KEYS = ['maxUserTurns', 'maxParallelPerUser', 'maxRoutinesPerUser'];

export function formOf(policy) {
  const q = policy?.quota || {};
  return {
    ...Object.fromEntries(QUOTA_KEYS.map((k) => [k, q[k] ?? ''])),
    ...Object.fromEntries(LIMIT_KEYS.map((k) => [k, policy?.[k] || ''])),
    timezone: policy?.timezone || '',
  };
}

// number 输入框清空后绑定值是 null，与初始的 '' 同义
const norm = (v) => String(v ?? '').trim();
const same = (a, b) => norm(a) === norm(b);

export const isDirty = (form, base) => Object.keys(base).some((k) => !same(form[k], base[k]));

// base = 上次服务端给的值；sent = 本次随请求提交的整表（只提交开关时不传）。
// 提交后又改过的字段与 sent 不同，仍算未保存。
export function mergeForm(form, base, next, sent = null) {
  return Object.fromEntries(Object.keys(next).map((k) => {
    const untouched = same(form[k], base[k]) || (sent && same(form[k], sent[k]));
    return [k, untouched ? next[k] : form[k]];
  }));
}
