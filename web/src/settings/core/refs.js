// @ts-check
// 一页要用到哪些数据：外壳据此知道进页时该让哪几个适配层取数。
import { walkWhen } from './when.js';
import { regRef } from './target.js';

/** @typedef {import('../manifest/types').Ref} Ref */

/** 「适配层.键」只切第一个点：键里可以再有点 @param {string} ref @returns {[string, string]} */
export function splitRef(ref) {
  const i = ref.indexOf('.');
  return [ref.slice(0, i), ref.slice(i + 1)];
}

/** @param {{ when?: import('../manifest/types').When }[]} list @param {Set<string>} out */
function fromWhen(list, out) {
  for (const x of list) walkWhen(x.when, (c) => { if (typeof c?.is === 'string') out.add(c.is); });
}

/** 一页引用的全部「适配层.键」，动作不算：动作点了才用得到 @param {import('../manifest/types').Page} page @returns {Set<Ref>} */
export function refsOf(page) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {unknown} r */
  const add = (r) => { if (typeof r === 'string') out.add(r); };
  for (const r of [page.value, page.attention, page.more, page.arg?.title, page.arg?.exists, page.wet, ...(page.status || [])]) add(r);
  fromWhen([page, ...(page.tabs || []), ...page.sections, ...page.sections.flatMap((s) => s.acts || [])], out);
  for (const row of [...page.sections.flatMap((s) => s.rows), ...(page.dock || [])]) {
    const r = /** @type {any} */ (row);
    if (row.type === 'reg') out.add(regRef(row));
    add(r.bind); add(r.items); add(r.value); add(r.sub?.ref); r.uses?.forEach(add);
    fromWhen([r, ...(r.acts || []), ...(r.options || []), ...(r.find || [])], out);
  }
  return /** @type {Set<Ref>} */ (out);
}
/** 同上，只要适配层的名字 @param {import('../manifest/types').Page} page @returns {string[]} */
export const adaptersOf = (page) => [...new Set([...refsOf(page)].map((r) => splitRef(r)[0]))];
