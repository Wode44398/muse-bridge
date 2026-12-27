// 夹具：拨测用的假回包。字段照真接口录一次，换掉内容再用；这里管怎么录、怎么核对。单测在 ../fixtures.test.mjs。
//
// 一份夹具（fixtures/<批次>-<名字>.json）：
//   pages    哪几页拨测时用它，写清单里的页 id；外壳演练用的写 "shell"
//   replies  假回包：{ "GET /api/…": { shape, body, status? } }。shape 是录下来的字段名与类型，body 是自己写的中性内容。
//            没录到的不写 shape，写 unrecorded: "为什么没录、对着哪段代码核对的"；录到了又手工放宽的写 amended 说明依据
//   writes   改某一行该发出什么：{ "<行 id>": { "request": "POST /api/…", "body": {…}, "reply": {…} } }。
//            body 里写 "$next" 的位置，要等于这次改成的值；列表里逐项的开关写「行 id」就是每一项都照它，"$item" 的位置要等于那一项的 id；
//            只管其中一项的写「行 id:项 id」
//   store    打开这几页之前先放进 localStorage 的：{ "<键>": 值 }，对象会转成 JSON。用在要先选好某样东西才有的页（流体壁纸），看完这一页就还原
//   unclaimed 清单里本来就没有、运行时才补出来的行（dimensio 没被认领的偏好）：["<行 id>"]，writes 里可以写它们
//   linked   改了某一行，同一页里别的行本来就会跟着变：{ "<行 id>": ["<行 id>"] }。不写的都算接错了键

import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../fixtures/', import.meta.url);
/** 全部夹具：[{ name, pages, replies, writes }] */
export const fixtures = () => readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => ({ name: f.slice(0, -5), ...JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) }));

const TYPE = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
// 用编号、名字、路径当键的表：键本身是数据，录下来就把真名字带进仓库了，合成一格
const isName = (k) => /^[a-zA-Z_$][\w$]{0,40}$/.test(k) && !/\d{4,}/.test(k) && !/[0-9a-f]{8,}/.test(k);

/** 真回包 → 只剩字段名和类型。同一数组里的各项并成一份，有的有、有的没有的字段名后面带 ? */
export function shapeOf(v) {
  const t = TYPE(v);
  if (t === 'array') return v.length ? [v.map(shapeOf).reduce(union)] : [];
  if (t !== 'object') return t;
  const names = Object.keys(v);
  if (names.some((k) => !isName(k))) return { '*': names.map((k) => shapeOf(v[k])).reduce(union) };
  return Object.fromEntries(names.map((k) => [k, shapeOf(v[k])]));
}
const bare = (k) => k.replace(/\?$/, '');
export function union(a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (Array.isArray(a) && Array.isArray(b)) return !a.length ? b : !b.length ? a : [union(a[0], b[0])];
  const obj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) {
    if (a['*'] !== undefined || b['*'] !== undefined) { const all = [...Object.values(a), ...Object.values(b)]; return { '*': all.reduce(union) }; }
    const out = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)].map(bare))) {
      const [x, y] = [a, b].map((o) => (k in o ? [o[k], false] : k + '?' in o ? [o[k + '?'], true] : null));
      out[k + (x && y && !x[1] && !y[1] ? '' : '?')] = x && y ? union(x[0], y[0]) : (x || y)[0];
    }
    return out;
  }
  const alts = new Map([a, b].flatMap((x) => (x?.any ? x.any : [x])).map((x) => [JSON.stringify(x), x]));
  return { any: [...alts.values()] };
}

/** 假回包和录下来的形状对不对得上，回问题列表 */
export function mismatch(shape, v, at = '') {
  const t = TYPE(v), here = at || '最外层';
  if (shape?.any && Object.keys(shape).length === 1) return shape.any.some((s) => !mismatch(s, v, at).length) ? [] : [`${here}：录下来的几种类型都对不上，写的是 ${t}`];
  if (typeof shape === 'string') return shape === t ? [] : [`${here}：录下来是 ${shape}，写的是 ${t}`];
  if (Array.isArray(shape)) return t !== 'array' ? [`${here}：录下来是 array，写的是 ${t}`] : shape.length ? v.flatMap((x, i) => mismatch(shape[0], x, `${at}[${i}]`)) : [];
  if (t !== 'object') return [`${here}：录下来是 object，写的是 ${t}`];
  if ('*' in shape) return Object.entries(v).flatMap(([k, x]) => mismatch(shape['*'], x, `${at}.${k}`));
  const out = [];
  for (const [k, s] of Object.entries(shape)) {
    const name = bare(k);
    if (name in v) out.push(...mismatch(s, v[name], at ? `${at}.${name}` : name));
    else if (name === k) out.push(`${at ? at + '.' : ''}${k}：真接口有，夹具里没写`);
  }
  for (const k of Object.keys(v)) if (!(k in shape) && !(k + '?' in shape)) out.push(`${at ? at + '.' : ''}${k}：真接口没有这个字段`);
  return out;
}

/** 照形状造一份占位内容，录完以后改成像样的中性假数据 */
export function draftOf(shape) {
  if (shape?.any && Object.keys(shape).length === 1) return draftOf(shape.any.find((s) => s !== 'null') ?? 'null');
  if (Array.isArray(shape)) return shape.map(draftOf);
  if (shape && typeof shape === 'object') return Object.fromEntries(Object.entries(shape).map(([k, s]) => [k === '*' ? 'example' : bare(k), draftOf(s)]));
  return { string: '示例', number: 1, boolean: false }[shape] ?? null;
}

/** 一份夹具自己的毛病。pages、rows 是清单里现有的，写错名字的夹具永远不会被用到 */
export function problems(fx, { pages, rows } = {}) {
  const out = [];
  if (!fx.pages?.length) out.push('没写 pages');
  for (const p of fx.pages || []) if (pages && p !== 'shell' && !pages.includes(p)) out.push(`清单里没有「${p}」这一页`);
  for (const [at, r] of Object.entries(fx.replies || {})) {
    if (!/^GET \/api\//.test(at)) out.push(`${at}：replies 只写 GET，写请求的回包写在 writes 里`);
    if (r.shape === undefined && !r.unrecorded) out.push(`${at}：没有录下来的 shape，也没写 unrecorded 说明原因`);
    else if (r.shape !== undefined) out.push(...mismatch(r.shape, r.body).map((m) => `${at} ${m}`));
  }
  for (const [id, w] of Object.entries(fx.writes || {})) {
    if (rows && !rows.includes(id.split(':')[0]) && !fx.unclaimed?.includes(id)) out.push(`清单里没有「${id}」这一行`);
    if (!/^(POST|PUT|PATCH|DELETE) \/api\//.test(w.request || '')) out.push(`${id}：request 要写「方法 /api/…」`);
  }
  for (const [id, list] of Object.entries(fx.linked || {})) for (const x of [id, ...list]) if (rows && !rows.includes(x.split(':')[0])) out.push(`linked：清单里没有「${x}」这一行`);
  return out;
}

/** 本机存储改动前后哪几个键变了；里面是一整块 JSON 的，写到是哪个字段。快照缓存、地址簿自己会变，不算 @returns {string[]} */
export function changedKeys(was, now) {
  const obj = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  return Object.keys({ ...was, ...now }).filter((k) => was[k] !== now[k] && !/^(bridge-(lk\d*:|server-book)|code-landing)/.test(k)).flatMap((k) => {
    const a = obj(was[k]), b = obj(now[k]);
    const inner = a && b ? Object.keys({ ...a, ...b }).filter((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f])) : [];
    return inner.length ? inner.map((f) => `${k}.${f}`) : [k];
  });
}

/** 发出去的内容对不对：$next 的位置等于改成的值，$item 的位置等于列表里那一项的 id，其余逐字段相等。回问题列表 */
export function wrongBody(want, got, next, at = '', item = '') {
  if (want === '$item') want = item;
  if (want === '$next') return JSON.stringify(got) === JSON.stringify(next) ? [] : [`${at || 'body'} 应为 ${JSON.stringify(next)}，发的是 ${JSON.stringify(got)}`];
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    if (!got || typeof got !== 'object') return [`${at || 'body'} 应为对象，发的是 ${JSON.stringify(got)}`];
    return [...Object.entries(want).flatMap(([k, w]) => wrongBody(w, got[k], next, at ? `${at}.${k}` : k, item)), ...Object.keys(got).filter((k) => !(k in want)).map((k) => `${at ? at + '.' : ''}${k}：多发了这个字段`)];
  }
  return JSON.stringify(want) === JSON.stringify(got) ? [] : [`${at || 'body'} 应为 ${JSON.stringify(want)}，发的是 ${JSON.stringify(got)}`];
}
