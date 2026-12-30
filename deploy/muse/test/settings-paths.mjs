// 设置页的现行目录与路径核对：说明书写到「设置 → …」的位置，每一段都得是 bridge 现行设置清单（web/src/settings/manifest/）里真有的。
// 读法与 bridge 的 web/src/settings/paths.test.js 一致（那份只查 bridge 自己的文字，不查 deploy/muse/）。只用 Node 自带模块，发版流水线不装依赖也能跑。
//   node deploy/muse/test/settings-paths.mjs            打印现行目录（改说明书时对照）
//   node deploy/muse/test/settings-paths.mjs <文件…>    列出文件里对不上的路径
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const load = (p) => import(pathToFileURL(path.join(ROOT, p)));
const { GROUPS, PAGES } = await load('web/src/settings/manifest/index.js');
const { describe } = await load('web/src/settings/testkit.js');
const { regRef } = await load('web/src/settings/core/target.js');

// 名字随端、随身份变的，各种写法都算
const FACES = ['desktop', 'android', 'web'].flatMap((on) => [true, false].map((many) => ({ on, who: many ? ['member'] : ['admin', 'trusted'], multiUser: many, touch: many, hosted: false, controlled: [], cap: () => many, read: () => '', agent: () => true, plugin: () => true, probe: () => true })));
export const names = (v) => (typeof v === 'function' ? [...new Set(FACES.map((cx) => { try { return v(cx); } catch { return ''; } }))] : [v]).filter((x) => x && !/\{|^ | $/.test(x));
const labelOf = (r) => (r.type === 'reg' ? r.label || describe(regRef(r))?.label : r.label);
const found = (r) => (r.type === 'panel' ? (r.find || []).map((f) => f.label) : [labelOf(r)]);

const inside = (list) => new Map(list.flatMap(([v, node]) => names(v).map((n) => [n, node])));
const node = new Map(PAGES.map((p) => [p.id, { get next() { return below(p); } }]));
const cache = new Map();
function below(p) {
  if (!cache.has(p.id)) {
    const leaf = { next: new Map() }, rows = [...p.sections.flatMap((s) => s.rows), ...(p.dock || [])];
    cache.set(p.id, inside([
      ...rows.flatMap((r) => [...found(r).map((l) => [l, leaf]), ...(r.type === 'link' && 'page' in r.go && !r.go.arg ? [[r.label, node.get(r.go.page)]] : [])]),
      ...p.sections.filter((s) => s.title).map((s) => [s.title, { next: inside(s.rows.flatMap((r) => found(r).map((l) => [l, leaf]))) }]),
      ...PAGES.filter((c) => c.parent === p.id).map((c) => [c.title, node.get(c.id)]),
    ]));
  }
  return cache.get(p.id);
}
// 「概况」是「服务器」一组的首页，路径里不写它
const top = (p) => !p.parent || p.parent === 'server/overview';
export const topPages = PAGES.filter(top);
const roots = new Map([...inside(topPages.filter((p) => p.group !== 'server').map((p) => [p.title, node.get(p.id)])),
  ...inside(GROUPS.filter((g) => g.title).map((g) => [g.title, { next: inside(topPages.filter((p) => p.group === g.id).map((p) => [p.title, node.get(p.id)])) }]))]);
// Muse 插件的面板（设置 → 安卓 App）标题随 plugins.json 下发，不在清单里
roots.set('安卓 App', { next: new Map() });

const tidy = (s) => s.replace(/\s*[›→]\s*/g, ' › ');
function wrongAt(rest) {
  let at = roots, s = rest;
  for (;;) {
    const q = /^[「『]/.test(s) ? 1 : 0;
    if (/^[<{]|^某|^…/.test(s.slice(q))) return '';   // 写着「某个插件」「<名字>」
    const hit = [...at.keys()].filter((n) => s.startsWith(n, q)).sort((a, b) => b.length - a.length)[0];
    if (!hit) return s.slice(0, 24);
    s = s.slice(q + hit.length).replace(/^[」』]/, '');
    if (!s.startsWith(' › ')) return '';
    s = s.slice(3); at = at.get(hit).next;
  }
}
const FOREIGN = /(ChatGPT|claude\.ai|GitHub|Muse|安卓|iPhone|Windows|手机|浏览器|系统|插件)\s?的?(\*\*)?「?$/;
/** 一段文字里对不上的设置路径 */
export function wrongPaths(text) {
  const s = tidy(text).replace(/（旧版(?:为|叫|在)[^）]*）/g, ''), out = [];
  for (const m of s.matchAll(/(设置|服务器管理|服务端控制台|控制台)[」』]? › /g)) {
    const before = s.slice(0, m.index);
    if (FOREIGN.test(before) || / › $/.test(before)) continue;
    const bad = m[1] === '设置' ? wrongAt(s.slice(m.index + m[0].length)) : s.slice(m.index, m.index + 24);
    if (bad) out.push(m[1] === '设置' ? `设置 › …「${bad}」` : bad);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (files.length) {
    let n = 0;
    for (const f of files) readFileSync(f, 'utf8').split(/\r?\n/).forEach((l, i) => { for (const w of wrongPaths(l)) { n++; console.log(`${f}:${i + 1}  ${w}`); } });
    console.log(`共 ${n} 处对不上`);
    process.exitCode = n ? 1 : 0;
  } else {
    const EN = path.join(ROOT, 'web/src/i18n/en'), dict = {};
    for (const f of readdirSync(EN).filter((x) => x.endsWith('.js') && x !== 'index.js')) Object.assign(dict, (await load('web/src/i18n/en/' + f)).default);
    const en = (zh) => dict[zh] || dict[Object.keys(dict).find((k) => k.endsWith('::' + zh))] || '';
    const both = (v) => names(v).map((n) => `${n}（${en(n)}）`).join(' / ');
    const help = (r) => names(r.help || r.note || r.desc || '').map((h) => ' — ' + h).join('');
    const show = (p, pre) => {
      console.log(`\n## ${pre} → ${both(p.title)}   [${p.id}]${names(p.desc || p.note || '').map((h) => '  ' + h).join('')}`);
      for (const s of p.sections) { if (s.title) console.log(`  · 节：${both(s.title)}`); for (const r of s.rows) for (const l of found(r)) if (l) console.log(`    - ${both(l)}${help(r)}`); }
      for (const c of PAGES.filter((c) => c.parent === p.id && !(p.id === 'server/overview' && top(c)))) show(c, `${pre} → ${names(p.title)[0]}`);
    };
    for (const g of GROUPS) { console.log(`\n# 组：${g.title ? both(g.title) : '（无标题）'}`); for (const p of topPages.filter((p) => p.group === g.id)) show(p, g.id === 'server' ? '设置 → 服务器' : '设置'); }
  }
}
