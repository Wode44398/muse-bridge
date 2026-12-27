// @ts-check
// i18n-ignore-file
// 清单的体检：写错的地方逐条报出来，每条带「哪页 › 哪节 › 哪行」和那一行的 id。单测和拨测脚本用，不进正式页面。
// 类型已经拦下字段名写错的（tsc）；这里管跨行、跨页才看得出的。
import { COND_KINDS, condKind, walkWhen } from './when.js';
import { isPageId, parseLoc } from './loc.js';
import { claims, text } from './resolve.js';
import { regRef, rowIds } from './target.js';

/** @typedef {import('../manifest/types').Page} Page */
/** @typedef {import('../manifest/types').Row} Row */
/** @typedef {{ where: string, key: string, msg: string }} Problem  key：在源码里找这一行用的字样 */
/**
 * @typedef {object} Book
 * @property {Page[]} pages
 * @property {import('../manifest/types').Group[]} groups
 * @property {Record<string, import('../manifest/types').Old>} old
 * @property {Record<string, string>} kw
 * @property {Record<string, string>} excluded
 * @property {(import('../manifest/types').Alias | { to: string, miss?: string })[]} [aliases]
 * @property {string[]} [refs] 三份注册表的全部键，写成「claude.键」
 * @property {(ref: import('../manifest/types').Ref) => import('../manifest/types').RegSpec | { load: string } | null | undefined} [describe] 注册表的键换算成哪种行，用来查清单里写的字段对不对得上
 * @property {string[]} [mustAsk] 注册表里标了 confirm 的键
 * @property {string[]} [plugins] Bridge 自带功能的 id
 * @property {(name: string) => boolean} [hasPanel]
 * @property {(name: string) => boolean} [hasSheet]
 * @property {(name: string) => boolean} [hasHero]
 * @property {(label: string) => string} [banned] 用了停用的叫法时回它
 */

const REF = /^[a-z][A-Za-z0-9]*\..+$/;
const ROW_TYPES = ['toggle', 'choice', 'number', 'text', 'action', 'link', 'status', 'list', 'reg', 'panel'];
// 引用注册表的行可以另写的外观字段，各归哪种行。类型在清单里看不出来，tsc 拦不住写错的
const LOOK = { toggle: ['go'], choice: ['as', 'search', 'preview'], number: ['step', 'unit', 'empty', 'slider', 'live'], text: ['placeholder', 'lines', 'picker', 'clear'] };
const REF_FIELDS = ['bind', 'act', 'items', 'preview', 'value'];

/** 看文案时用的身份：只为把写成函数的标签算出来 @type {import('../manifest/types').Cx} */
const ANY = { who: ['admin', 'trusted'], on: 'web', touch: false, wide: true, multiUser: true, single: false, hosted: false, controlled: [], serverHere: false,
  plugin: () => true, agent: () => true, cap: () => true, probe: () => true, read: () => undefined, failed: () => false };

/** @param {Book} book @returns {Problem[]} */
export function checkManifest({ pages, groups, old, kw, excluded, aliases = [], refs, describe, mustAsk = [], plugins, hasPanel, hasSheet, hasHero, banned }) {
  /** @type {Problem[]} */
  const out = [];
  /** @param {string} where @param {string} key @param {string} msg */
  const bad = (where, key, msg) => { out.push({ where, key, msg }); };
  /** @type {Map<string, Page>} */
  const byId = new Map();
  for (const p of pages) {
    if (byId.has(p.id)) bad(p.id, p.id, '页的 id 重复');
    byId.set(p.id, p);
  }

  /** @param {string} where @param {string} key @param {unknown} ref */
  const checkRef = (where, key, ref) => { if (typeof ref !== 'string' || !REF.test(ref)) bad(where, key, `「${String(ref)}」不是「适配层.键」`); };

  /** @param {string} where @param {string} key @param {import('../manifest/types').When | undefined} when */
  const checkWhen = (where, key, when) => {
    if (when === undefined) return;
    if (!Array.isArray(when)) { bad(where, key, 'when 要写成数组'); return; }
    walkWhen(when, (c) => {
      const kind = condKind(c);
      if (!kind) { bad(where, key, `不认识的出现条件 ${JSON.stringify(c)}，一条只写一种：${COND_KINDS.join(' ')}`); return; }
      if (kind === 'is') checkRef(where, key, c.is);
      if (kind === 'plugin' && plugins && !plugins.includes(c.plugin)) bad(where, key, `没有「${c.plugin}」这个自带功能`);
      if (kind === 'any' && !(Array.isArray(c.any) && c.any.every(Array.isArray))) bad(where, key, 'any 里每一项都要是数组：{ any: [[甲], [乙]] }');
      if (kind === 'not' && !Array.isArray(c.not)) bad(where, key, 'not 里要是数组：{ not: [甲] }');
    });
  };

  /** 位置指到的页、标签、行都要在；还没搬的页查不到行，搬完自然开始查 @param {string} where @param {string} key @param {import('../manifest/types').Loc} loc */
  const checkLoc = (where, key, loc) => {
    const p = byId.get(loc.page);
    if (!p) { bad(where, key, `指向的页「${loc.page}」不存在`); return; }
    if (loc.tab && !p.tabs?.some((x) => x.id === loc.tab)) bad(where, key, `「${p.id}」没有「${loc.tab}」这个标签`);
    if (loc.arg && !p.arg) bad(where, key, `「${p.id}」不收参数`);
    const has = (/** @type {Row} */ r) => rowIds(r).includes(/** @type {string} */ (loc.row));
    if (loc.row && !p.legacy && !p.go && !p.dock?.some(has) && !p.sections.some((s) => s.id === loc.row || s.rows.some(has))) {
      bad(where, key, `「${p.id}」里没有「${loc.row}」这一行或这一节`);
    }
  };
  /** @param {string} where @param {string} key @param {import('../manifest/types').Go | undefined} go */
  const checkGo = (where, key, go) => {
    if (!go) return;
    if ('page' in go) checkLoc(where, key, go);
    else if ('act' in go) checkRef(where, key, go.act);
    else if ('url' in go) checkRef(where, key, go.url);
    else {
      checkText(where, key, go.title, `弹层「${go.sheet}」的标题`);
      if (hasSheet && !hasSheet(go.sheet)) bad(where, key, `panels/sheets/ 里没有「${go.sheet}」，扩展的写「家/文件名」`);
    }
  };
  /** @param {string} where @param {string} key @param {any} v @param {string} what */
  const checkText = (where, key, v, what) => {
    let s = '';
    try { s = text(v, ANY); } catch (e) { bad(where, key, `${what}算不出来：${/** @type {Error} */ (e).message}`); return; }
    if (!s) { bad(where, key, `没有${what}`); return; }
    const hit = banned?.(s);
    if (hit) bad(where, key, `「${s}」用了停用的叫法「${hit}」，见 ZH-STYLE 第 4.1 节`);
  };
  /** @param {string} where @param {any} row */
  const checkConfirm = (where, row) => {
    const c = row.confirm;
    // 点开弹层的，弹层就是确认
    if (row.danger && !c && !(row.go && 'sheet' in row.go)) bad(where, row.id, '标了 danger 却没写 confirm');
    if (c && c !== 'ask') {
      if (!c.title || !c.yes) bad(where, row.id, 'confirm 要有 title 和 yes');
      if (c.on && !('bind' in row)) bad(where, row.id, 'confirm.on 只用在能改值的行上');
    }
  };

  /** @type {Map<string, string>} */
  const seen = new Map();
  /** @param {string} where @param {string} id */
  const checkRowId = (where, id) => {
    if (!id || !id.includes('.')) bad(where, id, `行 id「${id}」要写成「域.词」，没有点的是节 id`);
    const first = seen.get(id);
    if (first) bad(where, id, `行 id「${id}」重复，另一处在 ${first}`); else seen.set(id, where);
  };

  /** @param {string} at @param {Row} row @param {{ dock?: boolean }} [o] */
  const checkRow = (at, row, { dock = false } = {}) => {
    const r = /** @type {any} */ (row);
    const id = r.type === 'reg' ? regRef(r) : r.id;
    const where = `${at} › ${id}`;
    if (!ROW_TYPES.includes(r.type)) { bad(where, id, `没有「${r.type}」这种行`); return; }
    if (dock && r.type !== 'action' && r.type !== 'link') bad(where, id, 'dock 里只放动作和跳转');
    // 只有一个标签的行看不出能点：普通动作行尾要有字，危险操作靠红字，往名单里加一项靠加号
    if (!dock && r.type === 'action' && !r.verb && !r.danger && r.icon !== 'plus') bad(where, id, '动作行要写 verb（行尾的字）；危险操作标 danger，往名单里加一项写 icon: \'plus\'');
    for (const x of rowIds(row)) checkRowId(where, x);
    checkWhen(where, id, r.when);
    if (r.type === 'panel') {
      if (hasPanel && !hasPanel(r.panel)) bad(where, id, `panels/ 里没有「${r.panel}」，扩展的写「家/文件名」`);
      for (const u of r.uses || []) checkRef(where, id, u);
      for (const f of r.find || []) { checkText(where, f.row, f.label, `「${f.row}」的标签`); checkWhen(where, f.row, f.when); }
      for (const u of r.uses || []) checkRef(where, id, u);
      return;
    }
    if (r.type === 'reg') {
      if (r.id) bad(where, id, '引用注册表的行不写 id，固定就是「注册表.键」');
      if (refs && !refs.includes(id)) bad(where, id, `注册表里没有「${id}」`);
      if (mustAsk.includes(id) && !r.confirm) bad(where, id, '注册表标了要确认，这里要给 confirm 文案');
      if (r.label) checkText(where, id, r.label, '标签');
      checkConfirm(where, { ...r, id, bind: id });
      if (r.preview !== undefined) checkRef(where, id, r.preview);
      checkGo(where, id, r.go);
      const spec = describe?.(regRef(r));
      if (spec && 'type' in spec) {
        const wrong = Object.entries(LOOK).flatMap(([type, keys]) => (type === spec.type ? [] : keys.filter((k) => r[k] !== undefined)));
        if (wrong.length) bad(where, id, `注册表里它是 ${spec.type}，用不上 ${wrong.join('、')}`);
      }
      return;
    }
    checkText(where, id, r.label, '标签');
    for (const k of REF_FIELDS) if (r[k] !== undefined) checkRef(where, id, r[k]);
    if (r.sub && typeof r.sub === 'object') checkRef(where, id, r.sub.ref);
    checkGo(where, id, r.go);
    checkGo(where, id, r.add);
    checkConfirm(where, r);
    // 依附的行要跟着主项出没，不置灰
    if (r.indent && !r.when) bad(where, id, '写了 indent 就要有 when：主项关着时这一行不出现');
    if (r.type === 'number' && r.min !== undefined && r.max !== undefined && r.min >= r.max) bad(where, id, 'min 要小于 max');
    if (r.options) {
      const vals = r.options.map((/** @type {any} */ o) => o.value);
      if (new Set(vals).size !== vals.length) bad(where, id, '选项的值重复');
      for (const o of r.options) checkWhen(where, id, o.when);
    }
    for (const a of r.acts || []) checkAct(where, id, a);
  };
  /** @param {string} where @param {string} key @param {import('../manifest/types').Act} a */
  const checkAct = (where, key, a) => {
    checkText(where, key, a.label, `「${a.id}」的文字`);
    checkRef(where, key, a.act);
    checkWhen(where, key, a.when);
    if (a.danger && !a.confirm) bad(where, key, `「${a.id}」标了 danger 却没写 confirm`);
  };

  const groupIds = groups.map((g) => String(g.id));
  for (const g of groups) {
    checkWhen(`组 ${g.id}`, g.id, g.when);
    for (const r of [...(g.head || []), ...(g.foot || [])]) checkRow(`组 ${g.id}`, r);
  }

  for (const p of pages) {
    const at = p.id;
    if (!isPageId(p.id)) bad(at, p.id, '页 id 要写成「组/名」，小写字母、数字和连字符');
    if (!groupIds.includes(p.group)) bad(at, p.id, `没有「${p.group}」这个组`);
    checkText(at, p.id, p.title, '标题');
    checkWhen(at, p.id, p.when);
    if (p.parent !== undefined) {
      const up = byId.get(p.parent);
      if (!up) bad(at, p.id, `上一级「${p.parent}」不存在`);
      else if (up.arg) bad(at, p.id, `上一级「${p.parent}」带参数，返回时不知道回到哪一个`);
      const path = [p.id];
      for (let q = up; q; q = byId.get(q.parent || '')) { if (path.includes(q.id)) { bad(at, p.id, `parent 绕成了圈：${path.join(' → ')}`); break; } path.push(q.id); }
    }
    for (const ref of [p.value, p.attention, p.more, p.arg?.title, p.arg?.exists, p.arg?.list, typeof p.wet === 'string' ? p.wet : undefined, ...(p.status || [])]) if (ref !== undefined) checkRef(at, p.id, ref);
    checkGo(at, p.id, p.go);
    if (!(p.id in old)) bad(at, p.id, 'old.js 里没有这一页，旧版没有的要写 null');
    if (p.legacy) {
      if (p.sections.length) bad(at, p.id, '还标着 legacy，却已经写了节：搬完就删掉 legacy');
      walkWhen(p.when, (c, depth) => { if (depth && 'is' in c) bad(at, p.id, '没搬的页，is 只能写在 when 的最外层（求值时整条跳过）'); });
    } else {
      if (p.owes) bad(at, p.id, '已经搬了还留着 owes：键写成行，owes 删掉');
      if (p.hero && hasHero && !hasHero(p.hero)) bad(at, p.id, `panels/heroes/ 里没有「${p.hero}」，扩展的写「家/文件名」`);
      if (p.go ? p.sections.length : !p.sections.length && !p.more && !p.hero) bad(at, p.id, p.go ? '写了 go 的页没有自己的内容，sections 要空着' : '一节都没有');
    }
    const tabs = (p.tabs || []).map((x) => x.id);
    if (new Set(tabs).size !== tabs.length) bad(at, p.id, '标签的 id 重复');
    for (const x of p.tabs || []) { checkText(at, p.id, x.title, `标签「${x.id}」的名字`); checkWhen(at, p.id, x.when); }
    const secs = new Set();
    for (const s of p.sections) {
      const here = `${at} › ${s.id}`;
      if (!s.id || s.id.includes('.')) bad(here, s.id, '节 id 不能空，也不能有点（有点的是行 id）');
      if (secs.has(s.id)) bad(here, s.id, '这一页里节 id 重复');
      secs.add(s.id);
      if (tabs.length ? !s.tab || !tabs.includes(s.tab) : s.tab) bad(here, s.id, tabs.length ? `要写明在哪个标签里：${tabs.join(' ')}` : '本页没有标签，节上不写 tab');
      if (s.title !== undefined) checkText(here, s.id, s.title, '标题');
      checkWhen(here, s.id, s.when);
      for (const a of s.acts || []) checkAct(here, s.id, a);
      if (!s.rows.length) bad(here, s.id, '一行都没有');
      for (const r of s.rows) checkRow(here, r);
    }
    for (const r of p.dock || []) checkRow(`${at} › dock`, r, { dock: true });
  }

  /* —— 旁边几份 —— */
  for (const k of Object.keys(old)) {
    const loc = parseLoc(k);
    if (loc && byId.has(loc.page)) checkLoc('old.js', k, loc); else bad('old.js', k, `没有「${k}」这一页`);
  }
  for (const k of Object.keys(kw)) if (!byId.has(k) && !seen.has(k)) bad('kw/', k, `没有「${k}」这一页或这一行`);
  for (const a of aliases) {
    for (const s of [a.to, typeof a.miss === 'function' ? [a.miss(ANY), a.miss({ ...ANY, who: ['member'] })] : a.miss ?? ''].flat(2)) {
      if (s === '') continue;
      const loc = parseLoc(s);
      if (loc) checkLoc('aliases.js', s, loc); else bad('aliases.js', s, `「${s}」不是地址`);
    }
  }

  /* —— 注册表的键都要有交代 —— */
  if (refs) {
    const owned = claims(pages);
    for (const p of pages) for (const ref of p.owes || []) if (!refs.includes(ref)) bad(p.id, ref.split('.')[1], `owes 里的「${ref}」注册表里没有`);
    for (const [ref, why] of Object.entries(excluded)) {
      if (!refs.includes(ref)) bad('excluded.js', ref, `注册表里已经没有「${ref}」`);
      if (!why) bad('excluded.js', ref, `「${ref}」没写理由`);
      const c = owned.get(ref);
      if (c) bad('excluded.js', ref, `「${ref}」写了不出现，「${c.page}」里又有它`);
    }
    /** @type {Map<string, string>} */
    const twice = new Map();
    for (const p of pages) for (const ref of p.owes || []) { const f = twice.get(ref); if (f) bad(p.id, ref, `「${ref}」在「${f}」的 owes 里也有`); twice.set(ref, p.id); if (seen.has(ref)) bad(p.id, ref, `「${ref}」已经写成行了，从 owes 里去掉`); }
    for (const ref of refs) if (!owned.has(ref) && !(ref in excluded)) {
      bad('注册表', ref, `「${ref}」没有去处：在 settings/manifest/ 里给它一行；那一页还没搬的写进它的 owes；不打算出现的登记进 excluded.js 并写明理由`);
    }
  }
  return out;
}

/** 从源码里找到出问题的那一行，报成「文件:行」 @param {Problem} p @param {{ file: string, src: string }[]} sources @returns {string} */
export function locate(p, sources) {
  const key = p.key;
  // 引用注册表的行源码里只写了键：claude('keepAwake')；用帮手函数拼的页只写了最后一段：sub('accounts')
  const last = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key.slice(key.indexOf('.') + 1);
  for (const s of new Set([`id: '${key}'`, `'${key}'`, key, `'${last}'`])) {
    for (const { file, src } of sources) {
      const i = s ? src.indexOf(s) : -1;
      if (i >= 0) return `${file}:${src.slice(0, i).split('\n').length}`;
    }
  }
  return '';
}
/** @param {Problem[]} problems @param {{ file: string, src: string }[]} sources */
export const report = (problems, sources) => problems.map((p) => [locate(p, sources), p.where, p.msg].filter(Boolean).join('  ')).join('\n');
