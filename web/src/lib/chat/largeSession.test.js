// largeSession.svelte.js：会话记录过大的提示——完整响应记下 / 清掉，短响应不动，关闭后按会话记住。
// 做法同 sessionFamily.state.test.js：用 svelte 编译器把真的模块编成客户端模块再跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const href = (...p) => pathToFileURL(join(svelteRoot, 'src', ...p)).href;
const SV = {
  'svelte/internal/client': href('internal', 'client', 'index.js'),
  'svelte/internal/disclose-version': href('internal', 'disclose-version.js'),
  'svelte/internal/flags/legacy': href('internal', 'flags', 'legacy.js'),
};

const KEY = 'bridge-large-dismissed';
const MB = 1024 * 1024;
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };

const dir = mkdtempSync(join(tmpdir(), 'large-session-test-'));
test.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
const { compileModule } = await import(href('compiler', 'index.js'));
const code = compileModule(readFileSync(join(here, 'largeSession.svelte.js'), 'utf8'), { filename: 'largeSession.svelte.js', generate: 'client' }).js.code
  .replace(/(from\s+|import\s+)['"](svelte\/[\w/-]+)['"]/g, (m, kw, s) => (SV[s] ? `${kw}'${SV[s]}'` : m));
// 每次换一个文件名 = 一次全新的页面加载（localStorage 沿用）
let n = 0;
const load = async () => { const f = join(dir, `m${++n}.js`); writeFileSync(f, code); return import(pathToFileURL(f).href); };

test('完整响应带体积就记下；unchanged 短响应不清掉它', async () => {
  const m = await load();
  m.noteLarge('S1', { id: 'S1', fp: 'x', largeBytes: 538 * MB });
  assert.equal(m.largeBytesOf('S1'), 538 * MB);
  m.noteLarge('S1', { id: 'S1', fp: 'x', unchanged: true });
  assert.equal(m.largeBytesOf('S1'), 538 * MB);
  assert.equal(m.largeBytesOf('S2'), 0);
  assert.equal(m.largeBytesOf(null), 0);
});

test('没有指纹的响应也记；后来的完整响应不带体积就清掉', async () => {
  const m = await load();
  m.noteLarge('S1', { id: 'S1', largeBytes: 300 * MB });
  assert.equal(m.largeBytesOf('S1'), 300 * MB);
  m.noteLarge('S1', { id: 'S1', messages: [] });
  assert.equal(m.largeBytesOf('S1'), 0);
});

test('旧服务端没有这个字段、或响应是空的：不报错也不提示', async () => {
  const m = await load();
  for (const d of [{ id: 'S1', messages: [], fp: 'x' }, null, undefined, {}]) m.noteLarge('S1', d);
  m.noteLarge('', { largeBytes: 300 * MB });
  for (const bad of ['300', NaN, -1, null]) m.noteLarge('S1', { largeBytes: bad });
  assert.equal(m.largeBytesOf('S1'), 0);
  assert.equal(m.largeBytesOf(''), 0);
});

test('关闭后按会话记住：继续变大、重新加载都不再提示，别的会话不受影响', async () => {
  store.clear();
  const m = await load();
  m.noteLarge('S1', { largeBytes: 300 * MB });
  m.noteLarge('S2', { largeBytes: 300 * MB });
  m.dismissLarge('S1');
  assert.equal(m.largeBytesOf('S1'), 0);
  assert.equal(m.largeBytesOf('S2'), 300 * MB);
  const again = await load();
  again.noteLarge('S1', { largeBytes: 900 * MB });
  again.noteLarge('S2', { largeBytes: 300 * MB });
  assert.equal(again.largeBytesOf('S1'), 0);
  assert.equal(again.largeBytesOf('S2'), 300 * MB);
});

test('本机最多留 100 条，先丢最早关闭的', async () => {
  store.clear();
  const m = await load();
  for (let i = 0; i < 130; i++) m.dismissLarge('S' + i);
  m.dismissLarge('S129');
  const saved = JSON.parse(store.get(KEY));
  assert.equal(saved.length, 100);
  assert.equal(saved[0], 'S30');
  assert.equal(saved[99], 'S129');
});

test('另一个窗口关闭过的不会被这个窗口的写入盖掉', async () => {
  store.clear();
  const a = await load(), b = await load();
  a.dismissLarge('S1');
  b.dismissLarge('S2');
  assert.deepEqual(JSON.parse(store.get(KEY)), ['S1', 'S2']);
});

test('存的内容损坏、localStorage 不可用：照样能提示、能关闭', async () => {
  for (const bad of ['{', '{"a":1}', 'null', '[1,null]']) {
    store.set(KEY, bad);
    const m = await load();
    m.noteLarge('S1', { largeBytes: 300 * MB });
    assert.equal(m.largeBytesOf('S1'), 300 * MB, bad);
    m.dismissLarge('S1');
    assert.equal(m.largeBytesOf('S1'), 0, bad);
  }
  const keep = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  try {
    const m = await load();
    m.noteLarge('S1', { largeBytes: 300 * MB });
    m.dismissLarge('S1');
    assert.equal(m.largeBytesOf('S1'), 0);
  } finally { globalThis.localStorage = keep; }
});
