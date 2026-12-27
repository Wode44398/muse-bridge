// node --test web/src/look/boundary.test.js —— 这套控件的边界。
// 平台前端没有主应用：look/ 只要间接引到一次接口、状态、分页，那边就会去连一个不存在的后端，还会把几百个文件拖进包里。
// 所以顺着 import 一路查到底，用白名单：黑名单总会漏掉新加的状态模块。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dict from '../i18n/en/look.js';
import { SI } from './testkit.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), WEB = path.resolve(HERE, '../..');
const rel = (f) => path.relative(WEB, f).split(path.sep).join('/'), read = (f) => readFileSync(f, 'utf8');
const own = readdirSync(HERE).filter((f) => /\.(svelte|js)$/.test(f) && !/\.test\.|testkit/.test(f)).map((f) => path.join(HERE, f));
const bare = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

// 能引的共用文件。要加：先确认它（和它引的）不碰主应用的状态、接口、地址，再写进来；平台那边的 web/scripts/fleet-bundle.mjs 也要放行
const ALLOWED = [
  /^src\/look\/(?!dev\/)[\w.-]+\.(svelte|js|css)$/,
  /^src\/look\/fonts\/song\.css$/,
  /^src\/lib\/(motion|fadeOverflow|settingsIcons|i18n|distro)\.js$/,
  /^src\/i18n\/en\/index\.js$/,                     // i18n.js 只在英文界面时动态加载
  /^src\/visuals\/assets\/mascot\/claude-小人-图标\.svg$/,
  /^public\/(favicon|assets\/icons\/[\w-]+)\.svg$/,
];
const PACKAGES = /^svelte(\/(transition|reactivity))?$/;

function imports(file) {
  const s = bare(read(file)), out = [];
  for (const m of s.matchAll(/(?:^|[\n;{}>])\s*(?:import|export)\s+(?:[\w*${}\s,]+?\s+from\s+)?['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of s.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  for (const m of s.matchAll(/@import\s+['"]([^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

test('只引白名单里的共用文件，顺着引到底也一样', () => {
  const from = new Map(own.map((f) => [f, null])), queue = [...own], bad = [];
  while (queue.length) {
    const f = queue.shift();
    if (!/\.(svelte|js|css)$/.test(f) || rel(f) === 'src/i18n/en/index.js') continue;
    for (const spec of imports(f)) {
      if (!spec.startsWith('.')) { if (!PACKAGES.test(spec)) bad.push(`${rel(f)} → ${spec}`); continue; }
      const to = path.resolve(path.dirname(f), spec); if (from.has(to)) continue;
      from.set(to, f); queue.push(to);
      const chain = []; for (let at = to; at; at = from.get(at)) chain.unshift(rel(at));
      if (!existsSync(to)) bad.push('不存在：' + chain.join(' → ')); else if (!ALLOWED.some((re) => re.test(rel(to)))) bad.push(chain.join(' → '));
    }
  }
  assert.deepEqual(bad, []);
  for (const must of ['src/lib/motion.js', 'src/look/tokens.css', 'src/look/fonts/song.css', 'public/favicon.svg']) assert.ok([...from.keys()].some((f) => rel(f) === must), '没查到 ' + must + '，提取 import 的正则可能失效了');
});

test('主应用的状态、接口、分页一个都不在白名单里', () => {
  for (const f of ['state.svelte.js', 'api.js', 'server.js', 'chat.svelte.js', 'chat/kernel.js', 'chatPrefs.js', 'nav.js', 'bus.js', 'layout.svelte.js', 'dragdrop.svelte.js']) assert.ok(!ALLOWED.some((re) => re.test('src/lib/' + f)), f);
});

test('陈列页只有它自己引，而且只在开发构建里挂', () => {
  for (const f of own) assert.ok(!imports(f).some((s) => s.includes('/dev/')), rel(f));
  const main = read(path.join(WEB, 'src/app-main.js')); assert.match(main, /devQ = import\.meta\.env\.DEV \?/); assert.match(main, /devQ\?\.has\('look'\)/);
});

test('样式只认自己的类：不写 :root，不碰没带前缀的类，变量都带 --lk-', () => {
  const css = ['tokens.css', 'look.css'].map((f) => read(path.join(HERE, f))).join('\n').replace(/\/\*[\s\S]*?\*\//g, ''); assert.ok(!/:root/.test(css));
  const bad = [];
  for (const m of css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{};]+)\{/g)) { const head = m[1].trim(); if (!head || head.startsWith('@')) continue; if (!/\.look\b|\.lk-|\[class\*="lk-"\]/.test(head)) bad.push(head); }
  assert.deepEqual(bad, []);
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) assert.match(m[1], /^lk-/);
  const vars = [...css.matchAll(/(?:^|[\s{;])(--[\w-]+)\s*:/g)].map((m) => m[1]).filter((v) => !v.startsWith('--lk-')); assert.deepEqual([...new Set(vars)], ['--gap']);   // --gap 只写在缩略图那一排自己身上
});

test('组件里用到的类都有样式', () => {
  const css = read(path.join(HERE, 'look.css')), have = new Set([...css.matchAll(/\.(lk-[\w-]+)/g)].map((m) => m[1])), missing = new Set();
  for (const f of own) for (const m of bare(read(f)).replace(/--lk-[\w-]+/g, '').matchAll(/(?<![\w-])lk-[a-z][\w-]*/g)) if (!have.has(m[0])) missing.add(`${m[0]}（${path.basename(f)}）`);
  assert.deepEqual([...missing], ['lk-mk（Mark.svelte）']);   // 品牌标只要一个名字，不需要样式
});

test('图形由属性推出来，不带计时器', () => {
  const free = new Set(['Act.svelte']);   // 「已…」停 2.4 秒再换回来
  for (const f of own) if (!free.has(path.basename(f))) assert.ok(!/\bset(Timeout|Interval)\b/.test(bare(read(f))), rel(f));
});

test('弹簧积分只有 lib/motion.js 那一份', () => {
  for (const f of own) assert.ok(!/1\s*\/\s*240|stiffness\s*\*|\*\s*\(\s*\w+\.x\s*-/.test(bare(read(f))), rel(f));
});

test('出口齐全；用到的图标都画过；英文字典自己齐全', () => {
  const index = read(path.join(HERE, 'index.js')); for (const f of own) if (f.endsWith('.svelte')) assert.match(index, new RegExp(`from '\\./${path.basename(f).replace('.', '\\.')}'`), f);
  const extra = new Set([...read(path.join(HERE, 'Ic.svelte')).matchAll(/(?:^|[\s,{])([a-z]+): '</g)].map((m) => m[1])), icons = new Set([...extra, ...SI]);
  for (const f of own) for (const m of read(f).matchAll(/<Ic n="([a-z]+)"/g)) assert.ok(icons.has(m[1]), `${path.basename(f)} 用了没有的图标 ${m[1]}`);
  const missing = []; for (const f of own) { const s = bare(read(f)); for (const m of s.matchAll(/(?<![\w$.])t\('((?:[^'\\]|\\.)*)'/g)) if (!(m[1] in dict)) missing.push(m[1]); for (const m of s.matchAll(/(?<![\w$.])tc\('([^']+)',\s*'([^']+)'/g)) if (!(`${m[1]}::${m[2]}` in dict)) missing.push(m[1] + '::' + m[2]); }
  assert.deepEqual(missing, []);
});
