// @ts-check
// 清单 → 这一刻该画什么：求条件、展开注册表的行、把跟着身份和端变的文案定下来。
// 不碰状态：当前值、注册表、适配层的列表都经 env 问。在 $derived 里调，env 里读到的响应式值变了就会重算。
import { FAILED, judge, known } from './when.js';
import { formatLoc } from './loc.js';
import { judgeLoc, regRef } from './target.js';

/** @typedef {import('../manifest/types').At} At */
/** @typedef {import('../manifest/types').Cx} Cx */
/** @typedef {import('../manifest/types').Go} Go */
/** @typedef {import('../manifest/types').Group} Group */
/** @typedef {import('../manifest/types').Loc} Loc */
/** @typedef {import('../manifest/types').Owner} Owner */
/** @typedef {import('../manifest/types').Page} Page */
/** @typedef {import('../manifest/types').Ref} Ref */
/** @typedef {import('../manifest/types').RegSpec} RegSpec */
/** @typedef {import('../manifest/types').Row} Row */
/** @typedef {import('../manifest/types').Section} Section */
/** @typedef {import('../manifest/types').When} When */
/** @typedef {import('./when.js').Tri} Tri */
/** @typedef {import('./when.js').Verdict} Verdict */
/**
 * @typedef {import('./target.js').Env & {
 *   describe(ref: Ref): RegSpec | { load: 'idle' | 'failed' } | null | undefined,
 *   visible(ref: Ref): Tri,
 *   sections?(ref: Ref, at?: At): Section[],
 *   absent?(ref: Ref, at?: At): boolean,
 * }} Env  describe、visible、sections 转给「适配层.键」对应的那个适配层；absent：取到数了，但旧服务器、旧客户端没给这一项
 */
/** 展开时加 { pending: true }：条件还没定的也给出来并标上 pending，每样都带着自己的 when。只给快照和拨测脚本用，画界面时不加 @typedef {{ pending?: boolean }} Opts */
/** @typedef {{ when?: When, pending?: true }} Draft */
/**
 * 画的时候用的行：注册表的行已经换成具体类型；owner、save、loc 一定有。save 是 form 的只能写进草稿，在哪里画都不许即时提交。组顶上、组末尾的行没有地址，loc 是空串
 * @typedef {Exclude<Row, { type: 'reg' }> & Draft & { owner: Owner, save: 'form' | 'now', loc: string, def?: unknown }} FlatRow
 */
/** @typedef {Omit<Section, 'rows' | 'title' | 'note'> & Draft & { title: string, note: string, save: 'form' | 'now', rows: FlatRow[] }} FlatSection */
/** waiting：还有条件没定，先不画那几样，也不留空位；failed：其中有读取失败的，要画「读取失败」和重试；problems：清单写错的地方，开发构建里报到控制台 @typedef {{ waiting: boolean, failed: boolean, problems: { row: string, msg: string }[] }} Marks */

/** @param {import('../manifest/types').Text | undefined} v @param {Cx} cx @param {At} [at] @returns {string} */
export const text = (v, cx, at) => (typeof v === 'function' ? v(cx, at) : v || '');

/** 行上可以写成函数的文案；确认框的文案等点了再算 */
const TEXTS = ['label', 'note', 'unit', 'empty', 'placeholder', 'verb', 'busy', 'done'];

/** @param {Env} env @param {Go | undefined} go @returns {Verdict} */
const judgeGo = (env, go) => (go && 'page' in go ? judgeLoc(env, go) : true);

/**
 * 引用注册表的一行 → 具体类型的行。清单里写了的压过注册表的。
 * @param {import('../manifest/types').RegRow} row @param {RegSpec} spec @returns {any}
 */
export function expandReg(row, spec) {
  const { type: _t, from: _f, key: _k, part: _p, ...own } = row;
  const { confirm, owner, ...shape } = spec;
  // 注册表标了要确认，清单没给文案：不能悄悄变成不问，按「现算」处理，由适配层拦下。单测会先报出来
  return { ...shape, ...(owner ? { owner } : {}), ...(confirm ? { confirm: 'ask' } : {}), ...own, id: regRef(row), bind: regRef(row) };
}

/**
 * 展开一页或一组时共用的几样：求条件并记下没定的，把行、小动作的文案和去处定下来。
 * @param {Env} env @param {At | undefined} at @param {Opts} [o]
 */
function opener(env, at, { pending = false } = {}) {
  const { cx } = env;
  /** @type {Marks} */
  const marks = { waiting: false, failed: false, problems: [] };
  /** 画不画 @param {Verdict} v */
  const yes = (v) => {
    if (typeof v !== 'boolean') { marks.waiting = true; if (v === FAILED) marks.failed = true; }
    return v === true || (pending && v !== false);
  };
  /**
   * 凡是能写 when 的（标签、节、行、选项、小动作、面板条目）都从这里过。不画的回 null；画的去掉 when，外壳不用再管条件
   * @template {{ when?: When }} T @param {T} x @returns {(Omit<T, 'when'> & Draft) | null}
   */
  const pass = (x) => {
    const v = judge(x.when, cx, at);
    if (!yes(v)) return null;
    const { when, ...rest } = x;
    return { ...rest, ...(pending && when?.length ? { when } : {}), ...(v === true ? {} : { pending: /** @type {const} */ (true) }) };
  };
  /** 一串带 when 和 label 的东西 @param {any[]} list @returns {any[]} */
  const each = (list) => list.map(pass).filter((x) => !!x).map((/** @type {any} */ x) => ({ ...x, label: text(x.label, cx, at), ...(x.busy ? { busy: text(x.busy, cx, at) } : {}), ...(x.done ? { done: text(x.done, cx, at) } : {}) }));

  /** @param {Row} row @param {{ owner?: Owner, save?: 'form' | 'now', loc?: Loc }} up 行上没写时用的 @returns {FlatRow | null} */
  const flat = (row, up) => {
    /** @type {any} */
    let r = pass(row);
    if (!r) return null;
    /** @param {Verdict} v */
    const also = (v) => { if (v !== true) r = { ...r, pending: true }; return yes(v); };
    if (row.type === 'reg') {
      const ref = regRef(row);
      if (!also(env.visible(ref))) return null;
      const spec = env.describe(ref);
      if (spec === null) return null;
      if (spec === undefined) { marks.problems.push({ row: ref, msg: '注册表里没有这个键' }); return null; }   // i18n-ignore 给写清单的人看
      if ('load' in spec) { yes(spec.load === 'failed' ? FAILED : undefined); return null; }
      r = expandReg(r, spec);
    }
    if ((r.bind || r.items) && env.absent?.(r.bind || r.items, at)) return null;
    // 跳转的目标看不见，这一行也不出；开关行身的跳转、列表的「添加」只是少一个去处
    if (r.type === 'link' && !also(judgeGo(env, r.go))) return null;
    const out = { ...r, owner: r.owner || up.owner || 'account', save: up.save || 'now', loc: up.loc ? formatLoc({ ...up.loc, row: r.id }) : '' };
    if (r.type !== 'link' && r.go && judgeGo(env, r.go) !== true) delete out.go;
    if (r.add && judgeGo(env, r.add) !== true) delete out.add;
    for (const k of TEXTS) if (typeof out[k] === 'function') out[k] = out[k](cx, at);
    if (typeof out.sub === 'function') out.sub = out.sub(cx, at);
    for (const k of ['options', 'acts', 'find']) if (out[k]) out[k] = each(out[k]);
    return out;
  };
  /** @param {Row[] | undefined} list @param {Parameters<typeof flat>[1]} up */
  const rows = (list, up) => /** @type {FlatRow[]} */ ((list || []).map((r) => flat(r, up)).filter(Boolean));
  return { marks, yes, pass, each, rows };
}

/**
 * 一页此刻的样子。标签、节、行、小动作、浮起的主动作（dock）都已经求过条件，外壳照着画就行。
 * @param {Env} env @param {Loc} loc @param {Opts} [o]
 * @returns {Marks & { state: Tri, title: string, tabs: ({ id: string, title: string } & Draft)[], sections: FlatSection[], dock: FlatRow[] }}
 */
export function resolvePage(env, loc, o) {
  const page = env.page(loc.page);
  const { cx } = env;
  /** @type {At | undefined} */
  const at = loc.arg ? { arg: loc.arg } : undefined;
  const { marks, yes, pass, each, rows } = opener(env, at, o);
  if (!page) return { state: false, title: '', tabs: [], sections: [], dock: [], ...marks };

  const state = judgeLoc(env, loc);
  yes(state);
  const named = page.arg && at ? cx.read(page.arg.title, at) : '';
  const tabs = (page.tabs || []).map(pass).filter((x) => !!x).map((x) => ({ ...x, title: text(x.title, cx, at) }));

  /** @type {FlatSection[]} */
  const sections = [];
  for (const s of merge(page.sections, page.more ? env.sections?.(page.more, at) : [])) {
    if (s.tab && !tabs.some((x) => x.id === s.tab)) continue;
    const sec = pass(s);
    if (!sec) continue;
    const save = s.save || page.save || 'now';
    const list = rows(s.rows, { owner: s.owner || page.owner, save, loc: { ...loc, tab: s.tab } });
    if (!list.length) continue;   // 一行都没有的节连标题一起不画
    sections.push({ ...sec, title: text(s.title, cx, at), note: text(s.note, cx, at), save, ...(s.acts ? { acts: each(s.acts) } : {}), rows: list });
  }
  const dock = rows(page.dock, { owner: page.owner, save: page.save, loc: { ...loc, tab: undefined } });
  return { state: known(state), title: String(named || '') || text(page.title, cx, at), tabs, sections, dock, ...marks };
}

/**
 * 根页上一组的标题，和组顶上、组末尾那几行。组里有哪些页另用 pageState() 逐页问
 * @param {Env} env @param {Group} group @param {Opts} [o]
 * @returns {Marks & { state: Tri, title: string, head: FlatRow[], foot: FlatRow[] }}
 */
export function resolveGroup(env, group, o) {
  const { marks, yes, rows } = opener(env, undefined, o);
  const state = judge(group.when, env.cx);
  const show = yes(state);
  return { state: known(state), title: text(group.title, env.cx), head: show ? rows(group.head, {}) : [], foot: show ? rows(group.foot, {}) : [], ...marks };
}

/** 运行期才有的节：节 id 和清单里已有的相同就接到那一节末尾，不同的排在最后 @param {Section[]} base @param {Section[]} [more] @returns {Section[]} */
function merge(base, more = []) {
  const out = base.map((s) => ({ ...s }));
  for (const m of more) {
    const s = out.find((x) => x.id === m.id);
    if (s) s.rows = [...s.rows, ...m.rows]; else out.push(m);
  }
  return out;
}

/** 注册表的键 → 归哪一页。owed：那页还没搬，键先记在它名下。适配层的 sections() 靠它知道哪些没被认领 @param {Page[]} pages @returns {Map<string, { page: string, owed: boolean }>} */
export function claims(pages) {
  const m = new Map();
  for (const p of pages) {
    for (const ref of p.owes || []) m.set(ref, { page: p.id, owed: true });
    for (const s of p.sections) for (const r of s.rows) if (r.type === 'reg') m.set(regRef(r), { page: p.id, owed: false });
  }
  return m;
}
