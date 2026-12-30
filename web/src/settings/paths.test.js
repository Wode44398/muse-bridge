// 文字里写的「设置 › …」必须是清单里真有的一段：页改名、挪位置、拆开以后，提示不能还把人指到原处。
// 查界面文案、服务端下发的提示、手册、文档、脚本；注释、测试、更新日志（记的是当时的叫法）、旧外壳自己的文字不查。
// 服务端发出去的话没更新的 App 也会看到，改过名的后面括注「（旧版为…）」，括注里的不查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { GROUPS, PAGES } from './manifest/index.js';
import { describe, REPO } from './testkit.js';
import { regRef } from './core/target.js';

/* —— 每一段后面能接什么 —— */

const FACES = ['desktop', 'android', 'web'].flatMap((on) => [true, false].map((many) => ({ on, who: many ? ['member'] : ['admin', 'trusted'], multiUser: many, touch: many, hosted: false, controlled: [], cap: () => many, read: () => '', agent: () => true, plugin: () => true, probe: () => true })));
/** 随端、随身份变的名字各种写法都算 */
const names = (v) => (typeof v === 'function' ? [...new Set(FACES.map((cx) => { try { return v(cx); } catch { return ''; } }))] : [v]).filter((x) => x && !/\{|^ | $/.test(x));
/** @type {Map<string, object>} */
const inside = (list) => new Map(list.flatMap(([v, node]) => names(v).map((n) => [n, node])));
const node = new Map(PAGES.map((p) => [p.id, { id: p.id, get next() { return below(p); } }]));
const cache = new Map();
function below(p) {
  if (!cache.has(p.id)) {
    const rows = [...p.sections.flatMap((s) => s.rows), ...(p.dock || [])], leaf = { next: new Map() };
    cache.set(p.id, inside([
      ...rows.flatMap((r) => (r.type === 'panel' ? (r.find || []).map((f) => [f.label, leaf]) : r.type === 'reg' ? [[r.label || describe(regRef(r))?.label, leaf]] : [[r.label, leaf], ...(r.type === 'link' && 'page' in r.go && !r.go.arg ? [[r.label, node.get(r.go.page)]] : [])])),
      ...p.sections.filter((s) => s.title).map((s) => [s.title, { next: inside(s.rows.flatMap((r) => (r.type === 'panel' ? (r.find || []).map((f) => [f.label, leaf]) : [[r.type === 'reg' ? r.label || describe(regRef(r))?.label : r.label, leaf]]))) }]),
      ...(p.tabs || []).map((x) => [x.title, leaf]),
      ...PAGES.filter((c) => c.parent === p.id).map((c) => [c.title, node.get(c.id)]),
    ]));
  }
  return cache.get(p.id);
}
// 「概况」是「服务器」一组的首页，路径里不写它
const top = (p) => !p.parent || p.parent === 'server/overview';
const roots = new Map([...inside(PAGES.filter((p) => top(p) && p.group !== 'server').map((p) => [p.title, node.get(p.id)])),
  ...inside(GROUPS.filter((g) => g.title).map((g) => [g.title, { next: inside(PAGES.filter((p) => p.group === g.id && top(p)).map((p) => [p.title, node.get(p.id)])) }]))]);

/* —— 读一处 —— */

const { keep } = JSON.parse(readFileSync(new URL('web/scripts/settings-paths.json', REPO), 'utf8'));
const tidy = (s) => s.replace(/\s*[›>→]\s*/g, ' › ');
const KEEP = keep.zh.map(tidy);
/** 从「设置 › 」后面读起，读到对不上的一段就回它；全对回空 @param {string} rest @param {Map<string, any>} from */
function wrongAt(rest, from) {
  let at = from, s = rest;
  for (;;) {
    const q = /^[「『]/.test(s) ? 1 : 0;
    if (/^\$\{|^\{|^<|^\(\?:/.test(s.slice(q))) return '';   // 写着变量：某个插件、某个服务的名字；或者是拿来匹配的正则
    const hit = [...at.keys()].filter((n) => s.startsWith(n, q)).sort((a, b) => b.length - a.length)[0];
    if (!hit) return s.slice(0, 24);
    s = s.slice(q + hit.length).replace(/^[」』]/, '');
    if (!s.startsWith(' › ')) return '';
    s = s.slice(3); at = at.get(hit).next;
  }
}
const FOREIGN = /(ChatGPT|claude\.ai|GitHub|Muse|安卓|Windows|手机系统|系统)\s?的?「?$/;
/** 一行里写错的路径 @param {string} line */
export function wrongPaths(line) {
  const s = tidy(line).replace(/（旧版为[「『].*?[」』]）/g, ''), out = [];
  for (const m of s.matchAll(/(设置|服务器管理|服务端控制台)[」』]? › /g)) {
    if (KEEP.some((k) => s.startsWith(k, m.index)) || FOREIGN.test(s.slice(0, m.index))) continue;
    if (/ › $/.test(s.slice(0, m.index)) && m[1] === '设置') continue;   // 别的路径中间的一段
    const bad = m[1] === '设置' ? wrongAt(s.slice(m.index + m[0].length), roots) : s.slice(m.index, m.index + 24);
    if (bad) out.push(m[1] === '设置' ? `设置 › …「${bad}」` : bad);
  }
  return out;
}

/* —— 查 —— */

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
const TEXT = /^(src|modules|harness|scripts|docs|android|web\/src|fleet)\/.*\.(mjs|js|ts|svelte|md|sh|ps1|java|kt|json|html)$|^(README\.md|\.env\.example|docker-compose\.yml)$/;
const SKIP = /\.test\.|\.baseline\.|^src\/config\/changelog\.json$|^web\/src\/(components\/(settings|admin)\/|components\/(Settings|AgentsPage)\.svelte|desktop\/settings\/|i18n\/)|^harness\/web\/src\/i18n\/|^scripts\/public\/|\/testing\/|node_modules/;
const NOTE = /^\s*(\/\/|\*|\/\*|<!--)/, CODE = /\.(mjs|js|ts|svelte|java|kt)$/;

test('读得懂的写法', () => {
  for (const s of ['请在「设置 › Claude Code › 账号（旧版为『订阅账号池』）」中更新', '设置 › 服务器 › 网络 › 公网访问', '设置 › 服务器 › 成员 › 注册与默认额度', '设置→通知', '设置 ›「通用」›「语言」', '设置 › 模型中心 › ${name}', 'ChatGPT 设置 › 用量', '设置 › 此手机 › 通知'])
    assert.deepEqual(wrongPaths(s), [], s);
  for (const s of ['设置 › Claude › 订阅账号池', '服务器管理 › 用户', '设置 › 扩展 › 功能扩展', '设置 › 服务器 › 网络 › 没有这一节'])
    assert.equal(wrongPaths(s).length, 1, s);
});

test('文字里的设置路径都是清单里真有的', () => {
  const bad = [];
  for (const f of files) {
    if (!TEXT.test(f) || SKIP.test(f)) continue;
    readFileSync(new URL(f, REPO), 'utf8').split(/\r?\n/).forEach((l, i) => {
      if (CODE.test(f) && NOTE.test(l)) return;
      for (const w of wrongPaths(CODE.test(f) ? l.replace(/\s\/\/ .*$/, '') : l)) bad.push(`${f}:${i + 1}  ${w}`);
    });
  }
  assert.deepEqual(bad, []);
});

test('英文里的路径跟着走：每一段都用那一页现在的英文名', async () => {
  const EN = new URL('../i18n/en/', import.meta.url), dict = {};
  for (const f of readdirSync(EN).filter((x) => x.endsWith('.js') && x !== 'index.js' && x !== 'fleet.js')) Object.assign(dict, (await import(new URL(f, EN))).default);
  const ways = (zh) => [dict[zh], ...Object.keys(dict).filter((k) => k.endsWith('::' + zh)).map((k) => dict[k]), zh].filter(Boolean), log = readFileSync(new URL('src/config/changelog.json', REPO), 'utf8'), bad = [];
  for (const [zh, en] of Object.entries(dict)) {
    // 对不上清单的是连着旧服务器时翻译老文案用的，留着不管
    if (!/设置 › /.test(zh) || wrongPaths(zh).length || log.includes(zh.slice(0, 50))) continue;
    for (const m of zh.replace(/（旧版为[「『].*?[」』]）/g, '').matchAll(/设置 › ([^「」，。；（）\n]+)/g)) {
      const first = [...roots.keys()].filter((n) => m[1].startsWith(n)).sort((a, b) => b.length - a.length)[0];
      if (first && !ways(first).some((x) => new RegExp(`Settings\\)?”? [→›] “?${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(en))) bad.push([zh.slice(0, 80), en.slice(0, 160)]);
    }
  }
  assert.deepEqual(bad, []);
});
