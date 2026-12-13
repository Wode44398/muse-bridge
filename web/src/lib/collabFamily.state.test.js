// 会话父子关系的小 store（lib/collabFamily.svelte.js）：起页拉一次、总线 family 去抖重拉、hello 重拉、
// 接口 403 后不再问（直到下一次 hello）、originOf 按子会话认「谁开的」。
// 做法同 lib/collab/hub.state.test.js：svelte 编译器把真的模块编成客户端代码，总线与接口换成桩；时间用假时钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const fixImports = (code) => code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m));

async function load() {
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  const compiler = await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
  const dir = mkdtempSync(join(tmpdir(), 'collab-family-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  mkdirSync(join(dir, 'lib', 'collab'), { recursive: true });
  writeFileSync(join(dir, 'lib', 'bus.js'), `const fns = new Set();
export const busOn = (fn) => { fns.add(fn); return () => fns.delete(fn); };
export const emit = (ev) => { for (const fn of [...fns]) fn(ev); };`);
  writeFileSync(join(dir, 'lib', 'collab', 'api.js'), `export const calls = [];
export const ctl = { links: [], fail: 0, hold: null };
export async function getFamily(agent) {
  calls.push(agent);
  if (ctl.hold) await ctl.hold;
  if (ctl.fail) throw Object.assign(new Error('HTTP ' + ctl.fail), { status: ctl.fail });
  return { links: JSON.parse(JSON.stringify(ctl.links)), inbox: {} };
}
export const isGone = (e) => !!e && (e.status === 401 || e.status === 403 || e.status === 404);`);
  for (const f of ['envelope.js', 'agents.js']) writeFileSync(join(dir, 'lib', 'collab', f), readFileSync(join(here, 'collab', f), 'utf8'));
  writeFileSync(join(dir, 'lib', 'collabRelay.js'), readFileSync(join(here, 'collabRelay.js'), 'utf8'));
  const src = readFileSync(join(here, 'collabFamily.svelte.js'), 'utf8');
  writeFileSync(join(dir, 'lib', 'collabFamily.svelte.js'), fixImports(compiler.compileModule(src, { filename: 'collabFamily.svelte.js', generate: 'client' }).js.code));
  const at = (f) => import(pathToFileURL(join(dir, 'lib', f)).href);
  const [m, bus, api] = await Promise.all([at('collabFamily.svelte.js'), at('bus.js'), at('collab/api.js')]);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
  return { m, emit: bus.emit, api, settle, dispose() { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

const LINKS = [
  { id: 'a-1', agent: 'agy', parent: 'c-1', parentAgent: 'claude', parentTitle: '界面联调', title: '画图', name: 'draw', toolUseId: 'toolu_1' },
  { id: 'cx-2', agent: 'codex', parent: 'a-1', parentAgent: 'agy', title: '跑测试', name: 'tests' },
];

test('起页拉一次；originOf 认谁开的；family 事件去抖后重拉；hello 重拉', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await load();
  t.after(h.dispose);
  h.api.ctl.links = LINKS;
  h.m.watchFamily('agy');
  h.m.watchFamily('agy');
  await h.settle();
  assert.deepEqual(h.api.calls, ['agy'], '同一家只拉一次');
  assert.deepEqual(h.m.originOf('agy', 'a-1'), { agent: 'claude', sessionId: 'c-1', title: '界面联调' });
  assert.equal(h.m.originOf('agy', 'cx-2'), null, '子会话不是这一家的不算');
  assert.equal(h.m.originOf('agy', ''), null);
  assert.equal(h.m.familyLinks('agy').length, 2);
  assert.deepEqual(h.m.familyLinks('codex'), []);
  h.api.ctl.links = [...LINKS, { id: 'a-5', agent: 'agy', parent: 'cx-2', parentAgent: 'codex', title: 'x', name: 'x' }];
  h.emit({ type: 'family', sessionId: 'cx-2', child: 'a-5' });
  h.emit({ type: 'family', sessionId: 'cx-2', child: 'a-5' });
  await h.settle();
  assert.equal(h.api.calls.length, 1, '去抖：还没到点');
  t.mock.timers.tick(500);
  await h.settle();
  assert.equal(h.api.calls.length, 2);
  assert.deepEqual(h.m.originOf('agy', 'a-5'), { agent: 'codex', sessionId: 'cx-2', title: '' });
  h.emit({ type: 'hello' });
  t.mock.timers.tick(200);
  await h.settle();
  assert.equal(h.api.calls.length, 3);
});

test('接口 403：当作没有这套功能，不再问；下一次 hello 再试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await load();
  t.after(h.dispose);
  h.api.ctl.fail = 403;
  h.m.watchFamily('codex');
  await h.settle();
  assert.deepEqual(h.m.familyLinks('codex'), []);
  h.emit({ type: 'family' });
  t.mock.timers.tick(500);
  await h.settle();
  assert.equal(h.api.calls.length, 1, '不再问');
  h.api.ctl.fail = 0;
  h.api.ctl.links = LINKS;
  h.emit({ type: 'hello' });
  t.mock.timers.tick(200);
  await h.settle();
  assert.equal(h.api.calls.length, 2);
  assert.deepEqual(h.m.originOf('codex', 'cx-2'), { agent: 'agy', sessionId: 'a-1', title: '' });
});

test('请求还没回来时到了 family 事件：回来后补拉一次，不漏那次变化', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await load();
  t.after(h.dispose);
  let release;
  h.api.ctl.hold = new Promise((r) => { release = r; });
  h.api.ctl.links = LINKS;
  h.m.watchFamily('agy');
  // 请求在路上：family 事件到了（多带 toolUseId 也不碍事）、去抖到点
  h.emit({ type: 'family', sessionId: 'c-1', child: 'a-9', toolUseId: 'toolu_9' });
  t.mock.timers.tick(500);
  await h.settle();
  assert.equal(h.api.calls.length, 1, '还在路上：不另发');
  h.api.ctl.hold = null;
  release();
  await h.settle();
  assert.equal(h.api.calls.length, 2, '第一次回来后补拉了一次');
  await h.settle();
  assert.equal(h.api.calls.length, 2, '只补一次');
});
