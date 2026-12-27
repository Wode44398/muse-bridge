// 真清单过一遍体检：结构、注册表的键、叫法、谁能引谁。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, GROUPS, PAGES } from './manifest/index.js';
import KW from './manifest/kw/index.js';
import OLD from './manifest/old.js';
import EXCLUDED from './manifest/excluded.js';
import { ADMIN, NAMES, PATTERNS, extensions } from './manifest/aliases.js';
import { parseLoc } from './core/loc.js';
import { nameOf, pathOf } from './panels/names.js';
import { checkManifest, report } from './core/check.js';
import { ALL_REFS, describe, HERE, MUST_ASK, REGISTRY_SIZE, REPO, SOURCES } from './testkit.js';

const read = (rel) => readFileSync(new URL(rel, REPO), 'utf8');
const repoFiles = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'web/src'], { cwd: fileURLToPath(REPO), encoding: 'utf8', maxBuffer: 1e8 })
  .split('\n').filter((f) => /\.(js|svelte)$/.test(f) && !/\.test\.js$/.test(f) && !f.startsWith('web/src/visuals/') && existsSync(new URL(f, REPO)));

/** 目录里有没有这个组件：panels/ 和各扩展自己的 panels/，扩展的带家名 */
const component = (kind) => (name) => existsSync(new URL(pathOf(name, kind), HERE));

// ZH-STYLE 第 4.1 节的「停用」一列。两个字以内的（设备、后端）只在整个标签就是它时算，不然「我的设备」也会中
const banned = (() => {
  const md = read('web/src/i18n/ZH-STYLE.md');
  const sec = md.slice(md.indexOf('### 4.1'), md.indexOf('## 5.'));
  const words = sec.split('\n').filter((l) => /^\| (?!意思|-)/.test(l)).flatMap((l) => l.split('|')[3].split('、')).map((s) => s.trim()).filter(Boolean);
  assert.ok(words.includes('服务端') && words.length > 15, 'ZH-STYLE 4.1 的表格写法变了？');
  return (label) => words.find((w) => (w.length > 2 ? label.includes(w) : label === w)) || '';
})();

test('清单没有写错的地方', () => {
  const plugins = [...read('src/plugins/catalog.mjs').matchAll(/^ {4}id: '([a-z-]+)'/gm)].map((m) => m[1]);
  assert.ok(plugins.length > 15);
  const problems = checkManifest({
    pages: PAGES, groups: GROUPS, old: OLD, kw: KW, excluded: EXCLUDED, refs: ALL_REFS, describe, mustAsk: MUST_ASK, plugins,
    // 「设备」是带参数的页在名字读到之前的标题，读到就换成那台设备的名字
    banned: (label) => (label === '设备' ? '' : banned(label)),
    aliases: [...Object.values(NAMES), ...Object.values(ADMIN), ...PATTERNS.map((p) => p.make(['', 'maxLive', 'x'])),
      extensions(), extensions({ id: 'x' }), extensions({ type: 'module' }), extensions({ type: 'module', section: 'pages' }), extensions({ type: 'connector' })],
    hasPanel: component('panel'), hasSheet: component('sheet'), hasHero: component('hero'),
  });
  assert.equal(problems.length, 0, '\n' + report(problems, SOURCES));
});

test('面板的名字：扩展的带家名，几家同名的分得开；路径和名字来回换得回来', () => {
  assert.equal(nameOf('./Accounts.svelte'), 'Accounts');
  assert.equal(nameOf('../ext/codex/panels/Accounts.svelte'), 'codex/Accounts');
  assert.equal(nameOf('../ext/agy/panels/Accounts.svelte'), 'agy/Accounts');
  for (const [name, kind, path] of [['Hub', 'panel', 'panels/Hub.svelte'], ['Rename', 'sheet', 'panels/sheets/Rename.svelte'], ['codex/Rename', 'sheet', 'ext/codex/panels/sheets/Rename.svelte'], ['agy/Agent', 'hero', 'ext/agy/panels/heroes/Agent.svelte']]) {
    assert.equal(pathOf(name, kind), path); assert.equal(nameOf('../' + path), name);
  }
});

test('三份注册表 81 个键都数到了', () => {
  // 数目变了不是错：说明有人加减了键，上一条会指出它归哪；这里只防收集方式失灵、悄悄少收一份
  for (const [k, least] of Object.entries({ claude: 30, studio: 15, dimensio: 20 })) assert.ok(REGISTRY_SIZE[k] >= least, `${k} 只收到 ${REGISTRY_SIZE[k]} 个`);
  assert.equal(new Set(ALL_REFS).size, ALL_REFS.length);
});

test('每份清单、每份搜索词都接进了总表', () => {
  const names = (d) => readdirSync(new URL(d, HERE)).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
  const helpers = ['index', 'make', 'old', 'aliases', 'excluded'];
  assert.deepEqual(names('manifest/').filter((n) => !helpers.includes(n)).sort(), Object.keys(FILES).sort());
  assert.deepEqual(names('manifest/kw/').filter((n) => n !== 'index').sort(), Object.keys(FILES).sort());
});

test('每一页都有搜索词；要先选对象、只能从上一级进去的除外', () => {
  assert.deepEqual(PAGES.filter((p) => !KW[p.id] && !p.arg && !/-new$/.test(p.id)).map((p) => p.id), []);
});

test('清单和 core/ 都开着类型检查', () => {
  for (const d of ['manifest/', 'core/']) {
    for (const f of readdirSync(new URL(d, HERE)).filter((n) => n.endsWith('.js') && !n.endsWith('.test.js'))) {
      const src = readFileSync(new URL(d + f, HERE), 'utf8');
      assert.match(src, /^\/\/ @ts-check\r?\n/, `${d}${f} 第一行要写 // @ts-check`);
      assert.doesNotMatch(src, /^export default [[{(]/m, `${d}${f}：先存进标了类型的常量再导出，不然 tsc 报错指不到行`);
    }
  }
});

test('路径改名表：每条都指得到新位置，写法不重复', () => {
  const { paths } = JSON.parse(read('web/scripts/settings-paths.json'));
  assert.ok(paths.length > 100);
  const pages = new Map(PAGES.map((p) => [p.id, p]));
  for (const p of paths) {
    const loc = parseLoc(p.to), page = loc && pages.get(loc.page);
    assert.ok(page, `「${p.zh}」指到的「${p.to}」不存在`);
    if (loc.tab) assert.ok(page.tabs?.some((x) => x.id === loc.tab), `${p.to} 的标签不存在`);
  }
  for (const k of ['zh', 'en']) { const all = paths.map((p) => p[k]).filter(Boolean); assert.deepEqual(all.filter((x, i) => all.indexOf(x) !== i), []); }
});

// 旧设置目录里的文件登记全没全由 web/scripts/settings-parity.mjs 查：它分得清是不是这次改的
test('指纹记录和清单一一对应', () => {
  const dir = new URL('parity/', HERE);
  const names = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.deepEqual(names.map((f) => f.slice(0, -5)).sort(), [...Object.keys(FILES), 'shell'].sort());
});

/* —— 谁能引谁 —— */

const SELF = 'web/src/settings/';
const specs = (src) => [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g)].map((m) => m[2]);
const target = (from, spec) => (spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(from), spec)) : spec);
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('依赖边界', () => {
  const wrong = [];
  for (const f of repoFiles) {
    const mine = f.startsWith(SELF), rel = f.slice(SELF.length);
    if (rel === 'testkit.js' && mine) continue;
    for (const spec of specs(code(f))) {
      const to = target(f, spec);
      const inside = to.startsWith(SELF) ? to.slice(SELF.length) : '';
      const say = (why) => wrong.push(`${f} 引了 ${spec}：${why}`);
      if (!mine) {
        const old = /^web\/src\/(components\/settings|desktop\/settings)\//.test(f);
        // 开发用的假客户端桥必须排在一切之前装上，只有应用入口能引；生产构建里它是空模块
        const dev = f === 'web/src/app-main.js' && inside === 'dev/installBridge.js';
        // 打开设置的入口当场把对象换成地址；只有这一个纯函数文件，小窗引了也带不进别的
        const nav = f === 'web/src/lib/settingsNav.svelte.js' && inside === 'core/loc.js';
        if (inside && !dev && !nav && !['index.js', 'palette.js'].includes(inside) && !(old && inside.startsWith('state/'))) say('设置目录以外只许引 index.js 和 palette.js，旧外壳的薄包装另可引 state/');
      } else if (rel.startsWith('manifest/')) {
        if (!inside.startsWith('manifest/') && to !== 'web/src/lib/i18n.js') say('清单是纯数据，只许引 lib/i18n.js');
      } else if (rel.startsWith('core/')) {
        if (!/^(core|manifest)\//.test(inside)) say('core/ 只许引 manifest/');
      } else if (rel !== 'ui.js' && to.startsWith('web/src/look/')) say('look 只经 ui.js 引');
    }
  }
  assert.deepEqual(wrong, []);
});
