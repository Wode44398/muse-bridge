// 点会话里引用的文件：能定位就开进右侧工作区，定位不了才全屏；定位回来得晚、人已经走开时什么都不开。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'cx-links-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'codex/thread'), { recursive: true });
mkdirSync(join(root, 'chat'), { recursive: true });
const put = (name, code) => writeFileSync(join(root, name), code);
const load = (name) => import(pathToFileURL(join(root, name)).href);
put('package.json', '{"type":"module"}');
put('codex/thread/links.js', readFileSync(new URL('links.js', import.meta.url), 'utf8'));
put('linkNav.js', 'export const onMdClick = (e, open) => open(e.href);');
put('chat/answerImages.js', 'export const localImages = (fn) => fn;');
put('preview.svelte.js', `export const full = [];
  export const openPreview = (it) => full.push(it.path), kindOf = () => 'text';
  export const codexArtifactUrl = (sid, path) => '/api/codex/artifact?path=' + encodeURIComponent(path) + '&id=' + sid;`);
put('dock.svelte.js', `export const docked = [], codexDock = { sessionId: 'A' };
  export const openCodexDockFiles = (nav) => docked.push(nav.open);`);
put('state.svelte.js', `export const ui = { screen: 'chatgpt' };`);

const { openCodexFile, codexMdClick } = await load('codex/thread/links.js');
const { full } = await load('preview.svelte.js');
const { docked, codexDock } = await load('dock.svelte.js');
const { ui } = await load('state.svelte.js');

const waiting = new Map();   // 路径 → 让这次定位返回；null = 定位不了
globalThis.location = { href: 'http://bridge/', origin: 'http://bridge' };
globalThis.fetch = (url) => {
  const u = new URL(url, location.href);
  assert.equal(u.searchParams.get('locate'), '1');
  const { promise, resolve } = Promise.withResolvers();
  waiting.set(u.searchParams.get('path'), (open) => resolve({ ok: true, json: async () => ({ nav: open && { ws: 'W', rel: '', open } }) }));
  return promise;
};
beforeEach(() => { full.length = docked.length = 0; waiting.clear(); codexDock.sessionId = 'A'; ui.screen = 'chatgpt'; });

test('能定位的进工作区，定位不了的回落全屏', async () => {
  const a = openCodexFile('A', 'C:/p/a.md');
  waiting.get('C:/p/a.md')('a.md');
  await a;
  const b = openCodexFile('A', 'C:/p/gone.md');
  waiting.get('C:/p/gone.md')(null);
  await b;
  assert.deepEqual([docked, full], [['a.md'], ['C:/p/gone.md']]);
});

test('等定位时切到别的会话，两边都不开', async () => {
  const a = openCodexFile('A', 'C:/p/a.md'), b = openCodexFile('A', 'C:/p/gone.md');
  codexDock.sessionId = 'B';
  waiting.get('C:/p/a.md')('a.md');
  waiting.get('C:/p/gone.md')(null);
  await Promise.all([a, b]);
  assert.deepEqual([docked, full], [[], []]);
});

test('等定位时切到别的分页，两边都不开', async () => {
  const a = openCodexFile('A', 'C:/p/a.md'), b = openCodexFile('A', 'C:/p/gone.md');
  ui.screen = 'claude';
  waiting.get('C:/p/a.md')('a.md');
  waiting.get('C:/p/gone.md')(null);
  await Promise.all([a, b]);
  assert.deepEqual([docked, full], [[], []]);
});

test('连点两个，先点的晚回来也不盖掉后点的', async () => {
  const a = openCodexFile('A', 'C:/p/a.md'), b = openCodexFile('A', 'C:/p/b.md');
  waiting.get('C:/p/b.md')('b.md');
  await b;
  waiting.get('C:/p/a.md')('a.md');
  await a;
  assert.deepEqual(docked, ['b.md']);
});

test('正文里的图片点开是全屏放大，链接去掉行号再定位', () => {
  const img = { closest: () => null, dataset: { lpath: 'C:/p/x.png' } };
  codexMdClick({ target: { closest: () => img } }, 'A');
  assert.deepEqual(full, ['C:/p/x.png']);
  codexMdClick({ target: { closest: () => null }, href: 'file:///C:/p/a%20b.js#L12-L20' }, 'A');
  assert.deepEqual([...waiting.keys()], ['C:/p/a b.js']);
});
