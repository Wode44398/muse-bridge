// i18n-ignore-file（开发专用，不翻译）
// 清单此刻应该画成什么样，换成脚本读得懂的普通对象。展开用的就是外壳那一套；这里另把「没出的行是哪一条条件不成立」说出来，
// 否则条件写错时外壳和对照一起漏，看不出来。
import { adapterOf, isLocal, splitRef } from '../adapters/index.js';
import { cx, env, extendManifest, manifest } from '../context.svelte.js';
import { formatLoc, parseLoc } from '../core/loc.js';
import { resolvePage, text } from '../core/resolve.js';
import { pageState, regRef, toOld } from '../core/target.js';
import { unread } from '../core/unread.js';
import { holds } from '../core/when.js';
import { draftCount } from '../draft.svelte.js';
import { viewCell } from '../write.svelte.js';

const WRITES = ['toggle', 'choice', 'number', 'text'];
const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/** @param {string} address */
export function expect(address) {
  const loc = parseLoc(address), page = loc && env.page(loc.page);
  if (!page) return { state: false, tabs: [], sections: [], hidden: [], problems: [] };
  const at = loc.arg ? { arg: loc.arg } : undefined;
  const view = resolvePage(env, loc);
  const one = (r) => {
    const ref = r.bind || '', c = ref ? viewCell(ref, at) : null, a = ref ? adapterOf(ref) : null;
    const options = r.type === 'choice' ? (r.options || c?.options || []).map((o) => ({ value: o.value, label: text(o.label, cx, at), off: !!o.off })) : undefined;
    return plain({ id: r.id, type: r.type, label: r.label, ref, act: r.act || r.go?.act || '', save: r.save, qa: r.qa || '', as: r.as || '', slider: !!r.slider, preview: r.preview || '', invert: !!r.invert,
      min: r.min, max: r.max, step: r.step, empty: r.empty, lines: r.lines, secret: !!r.secret,
      writes: WRITES.includes(r.type), local: !!a && isLocal(a, splitRef(ref)[1]), leaves: !!a?.leaves?.includes(splitRef(ref)[1]),
      value: c?.value, load: c?.load, blank: unread(c), state: c?.state, lock: !!c?.lock, error: c?.error, ...(options ? { options } : {}),
      confirm: r.confirm ? (r.confirm === 'ask' ? 'ask' : { on: r.confirm.on }) : null, find: (r.find || []).map((f) => f.row),
      acts: (r.acts || []).map((x) => text(x.label, cx, at)), items: r.type === 'list' ? itemsOf(r, at) : undefined });
  };
  /** 列表里的每一项：有开关的照一行开关的样子给，拨测逐项去拨 */
  const itemsOf = (r, at) => (adapterOf(r.items)?.items?.(splitRef(r.items)[1], at) || []).map((i) => {
    const its = { ...at, item: i.id }, c = i.toggle ? viewCell(i.toggle, its) : null, a = i.toggle ? adapterOf(i.toggle) : null;
    return { id: `${r.id}:${i.id}`, title: i.title, ref: i.toggle || '', at: its, value: c?.value, local: !!a && isLocal(a, splitRef(i.toggle)[1]), acts: (i.acts || []).map((x) => text(x.label, cx, its)) };
  });
  const shown = new Set([...view.sections.flatMap((s) => s.rows), ...view.dock].map((r) => r.id));
  const why = (when) => (when || []).filter((c) => holds([c], cx, at) !== true).map((c) => JSON.stringify(c) + (holds([c], cx, at) === undefined ? '（还不知道）' : ''));
  const hidden = page.sections.flatMap((s) => s.rows.map((r) => ({ id: r.type === 'reg' ? regRef(r) : r.id, why: [...why(s.when), ...why(r.when)] }))).filter((r) => !shown.has(r.id));
  return { at, state: view.state ?? null, failed: view.failed, waiting: view.waiting, title: view.title, legacy: !!page.legacy,
    tabs: view.tabs.map((x) => x.id), sections: view.sections.map((s) => ({ id: s.id, tab: s.tab || '', fold: !!s.fold, title: s.title, acts: (s.acts || []).map((x) => ({ id: `${s.id}.${x.id}`, label: x.label })), rows: s.rows.map(one) })), dock: view.dock.map(one),
    hidden, problems: view.problems, edits: draftCount(formatLoc({ page: loc.page, arg: loc.arg })) };
}
/** 改成这个值会不会先问。列表里的一项写「行:项」 */
export function asks(address, id, next) {
  const v = expect(address), rows = v.sections.flatMap((s) => s.rows);
  const row = rows.find((r) => r.id === id) || rows.find((r) => r.items?.some((i) => i.id === id));
  if (!row?.confirm) return false;
  const it = row.items?.find((i) => i.id === id), ref = it?.ref || row.ref, at = it?.at || v.at;
  if (row.confirm === 'ask') return !!adapterOf(ref)?.ask?.(splitRef(ref)[1], next, at);
  return !row.confirm.on || row.confirm.on.includes(next);
}
/** 一项此刻的值与写操作状态 */
export const cell = (ref, at) => { const c = viewCell(ref, at); return c ? plain({ value: c.value, next: c.next, state: c.state, load: c.load, error: c.error }) : c; };
/** 全部页：看不看得见、搬没搬、在旧外壳里是哪里 */
export const pages = () => manifest.pages.map((p) => ({ id: p.id, parent: p.parent || '', group: p.group, title: text(p.title, cx), legacy: !!p.legacy, arg: !!p.arg, go: !!p.go,
  state: p.arg ? null : pageState(env, p) ?? null, old: toOld(env, { page: p.id }), rows: p.sections.flatMap((s) => s.rows.map((r) => (r.type === 'reg' ? regRef(r) : r.id))) }));
export const who = () => plain({ who: cx.who, on: cx.on, touch: cx.touch, wide: cx.wide, single: cx.single });
/** 带参数的去掉参数：没有适配层答「那个对象在不在」，会一直等下去 @param {string[]} ids */
export const unlegacy = (ids) => extendManifest(manifest.pages.filter((p) => ids.includes(p.id)).map(({ legacy, owes, arg, ...p }) => p));
