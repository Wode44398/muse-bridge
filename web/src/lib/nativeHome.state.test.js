// 原生壁纸层的归属：网页记着「已接管」、原生那边却被别处关掉时，主页会只剩一片底色且一直回不来。
// 把真的 nativeHome.svelte.js 编成客户端模块（依赖换成桩），配一个记账的假 AndroidStore。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(join(svelteRoot, 'src', ...p)).href;
const SV = {
  'svelte/internal/client': url('internal', 'client', 'index.js'),
  'svelte/internal/disclose-version': url('internal', 'disclose-version.js'),
  'svelte/internal/flags/legacy': url('internal', 'flags', 'legacy.js'),
};
const { compileModule } = await import(url('compiler', 'index.js'));
const code = compileModule(readFileSync(join(here, 'nativeHome.svelte.js'), 'utf8'), { filename: 'nativeHome.svelte.js', generate: 'client' }).js.code
  .replace(/(from|import)\s+['"](svelte\/[\w/-]+)['"]/g, (m, k, s) => (SV[s] ? `${k} '${SV[s]}'` : m));

globalThis.document = { documentElement: { classList: { toggle() {} } } };
globalThis.localStorage = { getItem: () => null, setItem() {} };

// 假原生层：只认最后一次吩咐，和真的一样重复吩咐不算数
async function load({ top = true } = {}) {
  const native = { active: false, running: false, scene: '', calls: 0 };
  const win = { AndroidStore: {
    nhWallVersion: () => 4, nhGlass() {}, nhMorph() {},
    nhActive(on) { native.calls++; native.active = on; if (!on) native.running = false; },
    nhRun(on) { native.calls++; native.running = on && native.active; },
    nhSync(j) { native.calls++; native.scene = j; },
  } };
  win.top = top ? win : {};
  globalThis.window = win;
  const dir = mkdtempSync(join(tmpdir(), 'native-home-test-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'state.svelte.js'), 'export const ui = {};');
    writeFileSync(join(dir, 'glass.js'), 'export const setNativeBackdrop = () => {};');
    writeFileSync(join(dir, 'm.js'), code.replace('./liquid/glass.js', './glass.js'));
    return { native, m: await import(pathToFileURL(join(dir, 'm.js')).href) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('壁纸层被别处关掉、场景被改过：主页重新露面时要回来', async () => {
  const { native, m } = await load();
  m.nhActive(true); m.nhRun(true); m.nhSend({ theme: 'light' });
  m.nhRun(false);
  native.active = false; native.scene = '{"theme":"dark"}';
  m.nhRun(true);
  assert.deepEqual([native.active, native.running, native.scene], [true, true, '{"theme":"light"}']);
});

test('原生接口里没有 nhVersion 这个旧名字：旧样稿打包的主页代码认到它就会来开关真的壁纸层', () => {
  const java = readFileSync(join(here, '..', '..', '..', 'android', 'app', 'src', 'main', 'java', 'com', 'claudebridge', 'app', 'MainActivity.java'), 'utf8');
  assert.match(java, /@JavascriptInterface public int nhWallVersion\(\)/);
  assert.doesNotMatch(java, /@JavascriptInterface public \w+ nhVersion\(/);
});

test('没选原生壁纸时，露面不会去申领', async () => {
  const { native, m } = await load();
  m.nhActive(false); m.nhRun(true);
  assert.equal(native.active, false);
});

test('跑在 iframe 里（预览框中的样稿）时一律不碰原生层', async () => {
  const { native, m } = await load({ top: false });
  assert.equal(m.NH_AVAIL, false);
  m.nhActive(false); m.nhActive(true); m.nhRun(true); m.nhSend({}); m.nhGlass('{}'); m.nhMorph('open');
  assert.equal(native.calls, 0);
});
