// @ts-check
// 外面给的一个名字（新地址、旧分区名）落到哪一页；反过来，新地址在旧外壳里是哪个分区。
import * as aliases from '../manifest/aliases.js';
import { parseLoc } from './loc.js';
import { FAILED, every, judge, known } from './when.js';

/** @typedef {import('../manifest/types').Loc} Loc */
/** @typedef {import('../manifest/types').Page} Page */
/** @typedef {import('../manifest/types').Cx} Cx */
/** @typedef {import('../manifest/types').Old} Old */
/** @typedef {import('./when.js').Tri} Tri */
/** @typedef {import('./when.js').Verdict} Verdict */
/** @typedef {{ page: (id: string) => Page | undefined, cx: Cx, old: Record<string, Old> }} Env */

/** 桌面客户端用一套旧外壳，手机和网页用另一套 @param {Old | undefined} old @param {Cx['on']} on @returns {string | null | undefined} */
const forShell = (old, on) => (old && typeof old === 'object' ? old[on === 'desktop' ? 'desktop' : 'other'] : old);

/**
 * 这一页现在看不看得见。
 * 没搬的页点开是旧外壳那一页，它自己会判断要靠数据的条件，这里的 is 先当成立：对应的适配层多半还没写，按「还不知道」会永远等下去。
 * @param {Env} env @param {Page | undefined} page @returns {Verdict}
 */
function judgePage(env, page) {
  if (!page) return false;
  if (!page.legacy) return judge(page.when, env.cx);
  const old = forShell(env.old[page.id], env.cx.on);
  if (old === null) return false;   // 旧版里没有，搬完才出现
  // 旧版在服务器管理里的，进不去服务器管理时叠上去只有报错
  const inside = old?.startsWith('admin:') ? [{ probe: /** @type {const} */ ('serverAdmin') }] : [];
  return judge([...(page.when || []).filter((c) => !('is' in c)), ...inside], env.cx);
}
/** @param {Env} env @param {Page | undefined} page @returns {Tri} */
export const pageState = (env, page) => known(judgePage(env, page));

/** 这个位置现在到不到得了：带参数的页还要看那个对象在不在 @param {Env} env @param {Loc} loc @returns {Verdict} */
export function judgeLoc(env, loc) {
  const page = env.page(loc.page);
  if (!page?.arg) return judgePage(env, page);
  if (!loc.arg) return false;
  return every([judgePage(env, page), page.legacy ? true : judge([{ is: page.arg.exists }], env.cx, { arg: loc.arg })]);
}
/** @param {Env} env @param {Loc} loc @returns {Tri} */
export const locState = (env, loc) => known(judgeLoc(env, loc));

/** 只写了行没写标签时补上标签，否则目标行在没选中的标签里，永远等不到 @param {Env} env @param {Loc} loc @returns {Loc} */
function withTab(env, loc) {
  if (!loc.row || loc.tab) return loc;
  const sec = env.page(loc.page)?.sections.find((s) => s.id === loc.row || s.rows.some((r) => rowIds(r).includes(/** @type {string} */ (loc.row))));
  return sec?.tab ? { ...loc, tab: sec.tab } : loc;
}

/** 一行占用的全部 data-row：引用注册表的行按规则拼，面板带上它里面搜得到的 @param {import('../manifest/types').Row} r @returns {string[]} */
export function rowIds(r) {
  if (r.type === 'reg') return [regRef(r)];
  return r.type === 'panel' ? [r.id, ...(r.find || []).map((f) => f.row)] : [r.id];
}
/** @param {import('../manifest/types').RegRow} r @returns {import('../manifest/types').Ref} */
export const regRef = (r) => `${r.from}.${r.key}${r.part ? '.' + r.part : ''}`;

/**
 * openSettings 收到的字符串 → 候选位置。次序：登记过的新地址；旧名字；都不是就到根页。
 * @param {Env} env @param {string | null | undefined} name @param {import('../manifest/types').ExtNav} [nav] extensionsNav 此刻的内容
 * @returns {import('../manifest/types').Alias}
 */
export function aliasOf(env, name, nav) {
  const s = String(name || '');
  const loc = parseLoc(s);
  if (loc && env.page(loc.page)) return { to: s };
  if (s === 'extensions') return aliases.extensions(nav);
  if (s.startsWith('admin:')) return adminAlias(...s.slice('admin:'.length).split('/'));   // openServerAdmin(页, 节)
  if (Object.hasOwn(aliases.NAMES, s)) return aliases.NAMES[s];
  for (const p of aliases.PATTERNS) { const m = p.re.exec(s); if (m) return p.make(m); }
  return { to: '' };
}
/** openServerAdmin(页, 节) @param {string} [page] @param {string} [section] @returns {import('../manifest/types').Alias} */
export function adminAlias(page = 'overview', section = '') {
  return aliases.ADMIN[section ? `${page}/${section}` : page] || aliases.ADMIN[page] || aliases.ADMIN.overview;
}

/**
 * 候选里挑一个到得了的。都到不了就去 miss，再到不了沿最后那个的上级往上找，最后是根页。
 * loc: null 是根页。wait: true 表示条件还不知道：先停在那一页等，知道了再算一次。
 * failed: true（同时 wait 也是 true）表示是读取失败才不知道的：停在那一页画「读取失败」和重试，别转圈等，也别当成没有而退走。
 * @param {Env} env @param {import('../manifest/types').Alias} alias @returns {{ loc: Loc | null, wait: boolean, failed: boolean }}
 */
export function land(env, { to, miss }) {
  const tries = [to].flat();
  if (miss !== undefined) tries.push(typeof miss === 'function' ? miss(env.cx) : miss);
  /** @param {Loc | null} loc @param {Verdict} v */
  const at = (loc, v) => ({ loc, wait: v !== true, failed: v === FAILED });
  /** @type {Loc | null} */
  let last = null;
  for (const s of tries) {
    const loc = parseLoc(s);
    if (!loc) return at(null, true);   // '' 是根页，不再往上找
    const v = judgeLoc(env, loc);
    if (v !== false) return at(withTab(env, loc), v);
    last = loc;
  }
  for (let p = env.page(env.page(last?.page || '')?.parent || ''); p; p = env.page(p.parent || '')) {
    const v = judgePage(env, p);
    if (v !== false) return at({ page: p.id }, v);
  }
  return at(null, true);
}

/**
 * 新位置在旧外壳里是哪里：旧分区名、'ext:<类型>[/<插件>]' 或 'admin:<页>[/<节>]'。换不出来回 null，由旧外壳开它的首页。
 * @param {Env} env @param {Loc} loc @returns {string | null}
 */
export function toOld(env, loc) {
  const raw = forShell(env.old[`${loc.page}#${loc.tab}`] ?? env.old[loc.page], env.cx.on);
  if (!raw) return null;
  if (!raw.includes('{arg}')) return raw;
  if (loc.arg) return raw.replace('{arg}', () => /** @type {string} */ (loc.arg));
  const up = env.page(loc.page)?.parent;
  return up ? toOld(env, { page: up }) : null;
}
