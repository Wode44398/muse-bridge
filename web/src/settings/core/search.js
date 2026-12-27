// @ts-check
// 搜索：此刻看得见的页、行和面板里登记的条目 → 一张表；再按关键词挑。
import { formatLoc } from './loc.js';
import { resolveGroup, resolvePage, text } from './resolve.js';
import { pageState } from './target.js';

/** @typedef {import('../manifest/types').Page} Page */
/** @typedef {import('./resolve.js').FlatRow} FlatRow */
/**
 * @typedef {import('./resolve.js').Env & {
 *   items?(ref: string): import('../manifest/types').Item[],
 *   frozen?(adapter: string): boolean,
 * }} Env  items：带参数的页有哪几个对象（插件面板）；frozen：这个适配层此刻只有快照或还没加载（dimensio、没打开过的扩展），行只能跳过去
 */
/** @typedef {{ loc: string, label: string, path: string[], words: string, row?: FlatRow, here: boolean }} Entry  here：可以就地改。整表保存的行不行：改动要进那一页的草稿，由保存条一起提交 */

const IN_PLACE = ['toggle', 'choice', 'number', 'text'];

/**
 * @param {Env} env @param {{ pages: Page[], groups: import('../manifest/types').Group[], kw: Record<string, string> }} book
 * @returns {Entry[]}
 */
export function entries(env, { pages, groups, kw }) {
  const { cx } = env;
  /** @type {Entry[]} */
  const out = [];
  const groupName = new Map(groups.map((g) => [g.id, text(g.title, cx)]));
  for (const page of pages) {
    if (pageState(env, page) !== true) continue;
    /** @type {string[]} */
    const above = [];
    for (let p = env.page(page.parent || ''); p; p = env.page(p.parent || '')) above.unshift(text(p.title, cx));
    const group = groupName.get(page.group);
    if (group) above.unshift(group);
    const words = kw[page.id] || '';
    // 带参数的页要先有对象：能列出来的（插件面板）一个对象一条，列不出来的（某个成员）不进搜索
    if (page.arg) {
      if (page.arg.list) for (const it of env.items?.(page.arg.list) || []) out.push({ loc: formatLoc({ page: page.id, arg: it.id }), label: it.title, path: above, words, here: false });
      continue;
    }
    const title = text(page.title, cx);
    out.push({ loc: page.id, label: title, path: above, words, here: false });
    if (page.legacy || page.go) continue;
    const path = [...above, title];
    const { sections, dock } = resolvePage(env, { page: page.id });
    for (const s of [...sections, { title: '', tab: undefined, rows: dock }]) {
      for (const r of s.rows) {
        if (r.type === 'panel') {
          for (const f of r.find || []) out.push({ loc: formatLoc({ page: page.id, tab: s.tab, row: f.row }), label: String(f.label), path, words: `${s.title} ${kw[f.row] || ''}`, here: false });
          continue;
        }
        const here = IN_PLACE.includes(r.type) && r.save !== 'form' && !env.frozen?.(('bind' in r ? r.bind : r.id).split('.')[0]);
        out.push({ loc: r.loc, label: String(r.label), path, words: `${s.title} ${kw[r.id] || ''}`, row: r, here });
      }
    }
  }
  // 组顶上、组末尾的行不在任何一页里，搜到了直接去它指的那一处
  for (const g of groups) {
    const { title, head, foot } = resolveGroup(env, g);
    for (const r of [...head, ...foot]) {
      if (r.type !== 'link' || !('page' in r.go)) continue;
      const loc = formatLoc(r.go);
      if (!out.some((e) => e.loc === loc)) out.push({ loc, label: String(r.label), path: title ? [title] : [], words: kw[r.id] || '', here: false });
    }
  }
  return out;
}

/** @param {string} s */
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * 标签开头匹配的在前，其次标签包含、搜索词、路径；整句对不上时按空格拆开，每个词都要找得到（「通知 声音」）。
 * 同一档里保持清单的次序。
 * @param {Entry[]} list @param {string} query @param {number} [limit] @returns {Entry[]}
 */
export function find(list, query, limit = 40) {
  const q = norm(query);
  if (!q) return [];
  const terms = q.split(' ');
  /** @type {Entry[][]} */
  const ranks = [[], [], [], [], []];
  for (const e of list) {
    const label = norm(e.label), words = norm(e.words), path = norm(e.path.join(' '));
    const rank = label.startsWith(q) ? 0 : label.includes(q) ? 1 : words.includes(q) ? 2 : path.includes(q) ? 3
      : terms.length > 1 && terms.every((x) => label.includes(x) || words.includes(x) || path.includes(x)) ? 4 : -1;
    if (rank >= 0) ranks[rank].push(e);
  }
  return ranks.flat().slice(0, limit);
}
