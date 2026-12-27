// @ts-check
// 出现条件求值。三种结果：true 成立、false 不成立、undefined 还不知道。不成立压过还不知道，还不知道压过成立。
// 还不知道又分两种：还没读到的等一等就有；读取失败的（FAILED）不重试不会有，外壳要画「读取失败」，不能一直等，也不能当成没有。
// 多数地方只要 holds() 的三种结果；要向人交代原因的用 judge()。

/** @typedef {import('../manifest/types').Cond} Cond */
/** @typedef {import('../manifest/types').When} When */
/** @typedef {import('../manifest/types').Cx} Cx */
/** @typedef {import('../manifest/types').At} At */
/** @typedef {boolean | undefined} Tri */

/** 因为读取失败而不知道 */
export const FAILED = Symbol('读取失败');   // i18n-ignore 不显示，只在调试时看得到
/** @typedef {Tri | typeof FAILED} Verdict  别直接拿去当真假判断：FAILED 在 if 里是真 */

/** 不问原因，只要三种结果 @param {Verdict} v @returns {Tri} */
export const known = (v) => (v === FAILED ? undefined : v);
/** 两个都不知道时记读取失败的那个：它不会自己好 @param {Verdict} was @param {Verdict} now @returns {Verdict} */
const unknown = (was, now) => (was === FAILED || now === FAILED ? FAILED : undefined);

/** 全部成立 @param {Iterable<Verdict>} states @returns {Verdict} */
export function every(states) {
  /** @type {Verdict} */
  let out = true;
  for (const s of states) {
    if (s === false) return false;
    if (s !== true) out = unknown(out, s);
  }
  return out;
}

/** 任一成立 @param {Iterable<Verdict>} states @returns {Verdict} */
export function some(states) {
  /** @type {Verdict} */
  let out = false;
  for (const s of states) {
    if (s === true) return true;
    if (s !== false) out = unknown(out, s);
  }
  return out;
}

/** @param {Verdict} s @returns {Verdict} */
const flip = (s) => (typeof s === 'boolean' ? !s : s);
/** @param {Tri} now @param {boolean} want @returns {Tri} */
const same = (now, want) => (now === undefined ? undefined : now === want);
/** @template T @param {T | T[]} v @returns {T[]} */
const list = (v) => (Array.isArray(v) ? v : [v]);

/** 没有值：还没读到，还是读取失败 @param {Cx} cx @param {import('../manifest/types').Ref | import('../manifest/types').ProbeId} what @param {At} [at] @returns {Verdict} */
const unread = (cx, what, at) => (cx.failed(what, at) ? FAILED : undefined);

/** @type {Record<string, (c: any, cx: Cx, at?: At) => Verdict>} */
const TESTS = {
  who: (c, cx) => (cx.who === undefined ? undefined : list(c.who).some((w) => cx.who?.includes(w))),
  on: (c, cx) => list(c.on).includes(cx.on),
  touch: (c, cx) => cx.touch === c.touch,
  plugin: (c, cx) => cx.plugin(c.plugin),
  agent: (c, cx) => cx.agent(c.agent),
  multiUser: (c, cx) => same(cx.multiUser, c.multiUser),
  single: (c, cx) => cx.single === c.single,
  hosted: (c, cx) => same(cx.hosted, c.hosted),
  unless: (c, cx) => (cx.hosted === undefined ? undefined : !cx.controlled.includes(c.unless)),
  serverHere: (c, cx) => cx.serverHere === c.serverHere,
  cap: (c, cx) => cx.cap(c.cap),
  probe: (c, cx) => cx.probe(c.probe) ?? unread(cx, c.probe),
  is: (c, cx, at) => {
    const v = cx.read(c.is, at);
    if (v === undefined) return unread(cx, c.is, at);
    if (v === null) return false;   // 旧服务器、旧客户端没给这一项
    if ('eq' in c) return v === c.eq;
    if ('in' in c) return c.in.includes(v);
    return !!v;
  },
  any: (c, cx, at) => some(c.any.map((/** @type {When} */ w) => judge(w, cx, at))),
  not: (c, cx, at) => flip(judge(c.not, cx, at)),
};
export const COND_KINDS = Object.freeze(Object.keys(TESTS));

/** 这一条是哪种条件；写错了回 '' @param {object} c @returns {string} */
export function condKind(c) {
  const keys = c && typeof c === 'object' && !Array.isArray(c) ? Object.keys(c) : [];
  const kinds = keys.filter((k) => Object.hasOwn(TESTS, k));
  return kinds.length === 1 && keys.every((k) => k === kinds[0] || (kinds[0] === 'is' && (k === 'eq' || k === 'in'))) ? kinds[0] : '';
}

/** @param {When | undefined} when @param {Cx} cx @param {At} [at] @returns {Tri} */
export const holds = (when, cx, at) => known(judge(when, cx, at));

/** 同 holds()，但读取失败单独回 FAILED @param {When | undefined} when @param {Cx} cx @param {At} [at] @returns {Verdict} */
export function judge(when, cx, at) {
  return every((when || []).map((c) => {
    const kind = condKind(c);
    // 不认识的条件不能当成成立：多半是写错了名字，悄悄放行会把不该给人看的行露出来
    if (!kind) throw new Error('不认识的出现条件：' + JSON.stringify(c));   // i18n-ignore 给写清单的人看，单测先拦下
    return TESTS[kind](c, cx, at);
  }));
}

/** 深一层层走过条件，每条回调一次 @param {When | undefined} when @param {(c: any, depth: number) => void} visit @param {number} [depth] */
export function walkWhen(when, visit, depth = 0) {
  for (const c of /** @type {any[]} */ (Array.isArray(when) ? when : [])) {
    visit(c, depth);
    if (Array.isArray(c?.any)) for (const w of c.any) walkWhen(w, visit, depth + 1);
    if (Array.isArray(c?.not)) walkWhen(c.not, visit, depth + 1);
  }
}

/**
 * 适配层的单元格 → Cx.read() 该回什么。null 只留给「取到数了，但旧服务器、旧客户端没给这一项」；读取失败又没有旧数据的是不知道，由 cellFailed() 说明原因。
 * @param {import('../manifest/types').Cell | null | undefined} cell
 */
export function readCell(cell) {
  if (cell === null) return null;
  if (cell === undefined) return undefined;
  if (cell.value !== undefined) return cell.value;
  return cell.load === 'ready' || cell.load === 'stale' ? null : undefined;
}
/** 适配层的单元格 → Cx.failed() 该回什么 @param {import('../manifest/types').Cell | null | undefined} cell */
export const cellFailed = (cell) => cell?.load === 'failed' && cell.value === undefined;
