// 路径 → 检查的映射。跑法：node --test scripts/check/
// 用一份假的仓库文件表，不读真仓库：映射规则改了，这里的期望跟着改。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePlan, reproOf, quoteArg } from './plan.mjs';
import { buildTestIndex } from './tests-index.mjs';
import { globToRegExp, matchAny } from './glob.mjs';

const FAKE = {
  'src/collab/groups.mjs': "export const x = 1;",
  'src/collab/groups.test.mjs': "import { x } from './groups.mjs';",
  'src/collab/groups/derive.mjs': "export const d = 1;",
  'src/collab/groups/derive.test.mjs': "import { d } from './derive.mjs';",
  'src/collab/presence.mjs': '',
  'src/collab/presence.test.mjs': "import '../collab/presence.mjs';",
  'src/runtime/sse.mjs': '',
  'src/stage/anchors.json': '{}',
  'src/stage/anchors.test.mjs': '',
  'modules/codex/server/collab.test.mjs': "const p = await import('@bridge/core/collab/presence.mjs');",
  'web/src/lib/collab/viewCore.js': '',
  'web/src/lib/collab/viewCore.test.js': "import { a } from './viewCore.js';",
  'web/src/components/collab/Row.svelte': '',
  'web/src/components/collab/home.render.test.js': "const src = readFileSync(join(HERE, 'Row.svelte'));",
  'web/src/i18n/en/collab.js': '',
  'web/demokit/check/analyze.mjs': '',
  'harness/server/session-family.ts': '',
  'harness/server/session-family.test.ts': 'import { f } from "./session-family.ts";',
  'harness/web/src/components/feed/SessionCard.svelte': '',
  'scripts/check/plan.mjs': '',
  'docs/readme.md': '',
  'package.json': '{}',
};
const exists = (p) => p in FAKE;
const index = buildTestIndex({ files: Object.keys(FAKE), readFile: (p) => FAKE[p], exists });
const plan = (files, opts = {}) => makePlan({ files, index, exists, ...opts });
const ids = (p) => p.checks.map((c) => c.id);
const check = (p, id) => p.checks.find((c) => c.id === id);

test('通配：** 跨目录含零层，* 不跨目录，{a,b} 是或', () => {
  assert.ok(matchAny('src/a/b/c.mjs', ['src/**/*.mjs']));
  assert.ok(matchAny('src/c.mjs', ['src/**/*.mjs']));
  assert.ok(!matchAny('src/a/c.mjs', ['src/*.mjs']));
  assert.ok(matchAny('web/src/x.svelte', ['web/src/**/*.{svelte,js}']));
  assert.ok(!matchAny('web/src/x.ts', ['web/src/**/*.{svelte,js}']));
  assert.ok(globToRegExp('.*/**').test('.scratch/a/b.mjs'));
  assert.ok(!globToRegExp('.*/**').test('src/a.mjs'));
});

test('改服务端源码：语法检查、没引入的名字、引用它的单测、导出兼容，不跑前端的检查', () => {
  const p = plan(['src/collab/groups.mjs']);
  assert.deepEqual(ids(p), ['syntax', 'names', 'unit:server', 'core-compat']);
  assert.deepEqual(check(p, 'unit:server').files, ['src/collab/groups.test.mjs', 'src/collab/groups/derive.test.mjs']);
  assert.match(check(p, 'unit:server').repro, /^node --import \.\/src\/modules\/register\.mjs --test /);
});

test('扩展经 @bridge/core 引核心，也算直接引用', () => {
  const p = plan(['src/collab/presence.mjs']);
  assert.deepEqual(check(p, 'unit:server').files, ['modules/codex/server/collab.test.mjs', 'src/collab/presence.test.mjs']);
});

test('子目录里的实现文件带上所在目录的入口单测', () => {
  const p = plan(['src/collab/groups/derive.mjs']);
  assert.deepEqual(check(p, 'unit:server').files, ['src/collab/groups.test.mjs', 'src/collab/groups/derive.test.mjs']);
});

test('改前端组件：多语言体检、演出台锚点、同目录的渲染测试、构建到临时目录', () => {
  const p = plan(['web/src/components/collab/Row.svelte']);
  assert.deepEqual(ids(p), ['names', 'i18n', 'stage-anchors', 'unit:web', 'web-build']);
  assert.deepEqual(check(p, 'unit:web').files, ['web/src/components/collab/home.render.test.js']);
  assert.deepEqual(check(p, 'i18n').argv.slice(-2), ['--compile', 'web/src/components/collab/Row.svelte']);
  assert.deepEqual(check(p, 'web-build').env, { BRIDGE_APK_OUT: '{tmp}' });
});

test('改英文字典：只跑字典检查，不交给逐文件的多语言体检', () => {
  const p = plan(['web/src/i18n/en/collab.js']);
  assert.ok(ids(p).includes('i18n-dict'));
  assert.ok(!ids(p).includes('i18n'));
});

test('改演出台宿主文件：跑演出体检', () => {
  assert.ok(ids(plan(['src/runtime/sse.mjs'])).includes('stage'));
  assert.ok(ids(plan(['src/stage/anchors.json'])).includes('stage-anchors'));
});

test('改 dimensio：服务端走 harness 的测试跑法（cwd=harness），前端跑多语言与 svelte-check 基线', () => {
  const p = plan(['harness/server/session-family.ts']);
  assert.deepEqual(ids(p), ['unit:harness', 'hx-typecheck']);
  const c = check(p, 'unit:harness');
  assert.equal(c.cwd, 'harness');
  assert.ok(c.argv.includes('server/session-family.test.ts'));
  assert.match(c.repro, /^cd harness && node --import \.\/server\/test-setup\.ts/);
  assert.deepEqual(ids(plan(['harness/web/src/components/feed/SessionCard.svelte'])), ['names', 'i18n', 'hx-svelte', 'web-build']);
});

test('改样稿台：默认档不起浏览器，判据自测列为没跑；--full 才跑', () => {
  const p = plan(['web/demokit/check/analyze.mjs']);
  assert.ok(!ids(p).includes('demokit-selftest'));
  assert.ok(p.skipped.some((s) => s.id === 'demokit-selftest'));
  assert.ok(ids(plan(['web/demokit/check/analyze.mjs'], { full: true })).includes('demokit-selftest'));
});

test('仓库外的样稿目录：拷到临时目录跑样稿闪动检测，排在最后、单独跑', () => {
  const demo = 'E:/demos/foo-demo/src/Scene.svelte';
  const p = plan([demo, 'src/collab/groups.mjs'], { demoDirOf: (f) => (f.startsWith('E:/demos/foo-demo') ? 'E:/demos/foo-demo' : null) });
  const last = p.checks.at(-1);
  assert.equal(last.id, 'demo-check');
  assert.deepEqual(last.argv, ['node', 'scripts/check/demo-check.mjs', 'E:/demos/foo-demo', '{tmp}']);
  assert.equal(last.exclusive, true);
});

test('package.json：SDK 契约；文档：没有对应检查', () => {
  assert.deepEqual(ids(plan(['package.json'])), ['sdk-contract']);
  const p = plan(['docs/readme.md']);
  assert.deepEqual(p.checks, []);
  assert.deepEqual(p.unmatched, ['docs/readme.md']);
});

test('已删除的文件：不交给语法检查，仍能触发引用它的单测', () => {
  const p = plan(['src/collab/gone.mjs']);
  assert.ok(!ids(p).includes('syntax'));
  assert.ok(ids(p).includes('core-compat'));
});

test('没有相关单测的文件记进 noTests；目录太大时不整目录兜底', () => {
  const p = plan(['scripts/check/plan.mjs']);
  assert.deepEqual(p.noTests, ['scripts/check/plan.mjs']);
});

test('--full：全量单测取代按文件挑的单测，全量项都跑；默认档把全量项列为没跑', () => {
  const full = plan(['src/collab/groups.mjs'], { full: true });
  assert.ok(!ids(full).includes('unit:server'));
  for (const id of ['unit-all:server', 'unit-all:web', 'unit-all:harness', 'unit-all:scripts', 'i18n-all', 'stage', 'web-build']) {
    assert.ok(ids(full).includes(id), id);
  }
  const quick = plan(['src/collab/groups.mjs']);
  assert.ok(quick.skipped.some((s) => s.id === 'unit-all:server' && /--full/.test(s.why)));
  assert.match(quick.skipped.find((s) => s.id === 'unit-all:server').repro, /find src modules/);
});

test('没引入的名字：平常只查改到的，--full 查全仓', () => {
  const argv = (opts) => check(plan(['src/collab/groups.mjs'], opts), 'names').argv.slice(1);
  assert.deepEqual([argv({}), argv({ full: true })], [['scripts/check/names.mjs', 'src/collab/groups.mjs'], ['scripts/check/names.mjs', '--all']]);
});

test('重现命令：带空格、引号的参数加单引号；临时目录换成 mktemp', () => {
  assert.equal(quoteArg('src/a.mjs'), 'src/a.mjs');
  assert.equal(quoteArg('E:/bridge build/x'), "'E:/bridge build/x'");
  assert.equal(quoteArg("it's"), `'it'\\''s'`);
  assert.equal(reproOf({ argv: ['node', 'x.mjs', '--out', '{tmp}'], cwd: 'web' }), 'cd web && node x.mjs --out "$(mktemp -d)"');
});

test('--full 的意思传得到每条检查的命令里', () => {
  const parity = (opts) => check(plan(['web/src/settings/x.js'], opts), 'settings#3').argv;
  assert.ok(parity({}).includes('--changed'));
  assert.ok(!parity({ full: true }).includes('--changed'));
});
