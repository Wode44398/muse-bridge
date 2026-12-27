// 读数据的两份帮手：一直没有回音的到点算没读到；回来的不是接口的数据不当成空；401 去问一次登录还在不在。
import test, { after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'settings-reads-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
const copy = (f, from) => { mkdirSync(join(dir, f, '..'), { recursive: true }); cpSync(fileURLToPath(new URL(from, import.meta.url)), join(dir, f)); };
put('package.json', '{"type":"module"}');
globalThis.$state = Object.assign((v) => v, { raw: (v) => v });
const S = globalThis.__reads = { me: { kind: 'admin' }, asked: 0, auth: null };
put('lib/state.svelte.js', 'export const me = globalThis.__reads.me; export const ui = { offline: false }; export const applyMe = (b) => { me.kind = b.kind; };');
put('lib/api.js', 'const S = globalThis.__reads; export const api = { auth: async () => { S.asked++; if (S.auth) throw S.auth; return {}; } };');
for (const f of ['adminUserChange.js', 'latestRead.js']) copy('lib/' + f, '../../lib/' + f);
for (const f of ['who.js', 'login.js']) copy('settings/' + f, '../' + f);
for (const f of ['source.svelte.js', 'reads.svelte.js']) copy('settings/state/' + f, './' + f);
const load = (f) => import(pathToFileURL(join(dir, 'settings', f)).href);
const { createSource } = await load('state/source.svelte.js'), { createReads } = await load('state/reads.svelte.js');
const { doubtLogin } = await load('login.js'), { ui } = await load('../lib/state.svelte.js');
const no = (status, body) => Object.assign(new Error('HTTP ' + status), { status, body });
let now = 1_000_000;
beforeEach(() => { now += 60_000; mock.method(Date, 'now', () => now); Object.assign(S, { asked: 0, auth: null }); S.me.kind = 'admin'; });
const turn = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('一直没有回音：30 秒算没读到，给得出重试；再读一次照常', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const R = createReads(['a']), src = createSource(() => new Promise(() => {}));
    const p = R.read('a', () => new Promise(() => {}), () => {}), q = src.read();
    await turn(); assert.equal(R.load('a', false), 'loading'); assert.equal(src.load, 'loading');
    mock.timers.tick(30_000);
    assert.equal(await p, false); assert.equal(await q, false);
    assert.equal(R.load('a', false), 'failed'); assert.equal(R.load('a', true), 'stale'); assert.equal(src.load, 'failed');
    let v = 0;
    assert.equal(await R.read('a', async () => 7, (r) => { v = r; }), true); assert.equal(v, 7); assert.equal(R.load('a', false), 'ready');
  } finally { mock.timers.reset(); mock.method(Date, 'now', () => now); }
});

test('200 但回来的是一页 HTML：算没读到，不当成一份空的', async () => {
  const src = createSource(async () => '<html>sign in</html>');
  assert.equal(await src.read(), false); assert.equal(src.load, 'failed'); assert.equal(src.value, undefined);
  const R = createReads(['a']); let put = 0;
  assert.equal(await R.read('a', async () => '<html>sign in</html>', () => { put++; }), false); assert.equal(R.load('a', false), 'failed'); assert.equal(put, 0);
});

test('401：问一次登录还在不在。真失效了换成未登录；没失效的照旧当作没有这一项；十秒内又来的攒着，到点补问一次', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const src = createSource(async () => { throw no(401); });
  assert.equal(await src.read(), true); assert.equal(src.value, null); await turn();
  assert.equal(S.asked, 1); assert.equal(S.me.kind, 'admin');
  for (let i = 0; i < 3; i++) await createReads(['a']).read('a', async () => { throw no(401); }, () => {});
  await turn(); assert.equal(S.asked, 1);
  S.auth = no(401, { kind: 'none' }); now += 10_000; mock.timers.tick(10_000); await turn();
  assert.equal(S.asked, 2); assert.equal(S.me.kind, 'none');
  now += 11_000; await src.read(true); mock.timers.tick(20_000); await turn(); assert.equal(S.asked, 2, '没登录的不问');
  mock.timers.reset();
});

test('404：管理员的接口对没登录的人就是这么答的，也问一次；成员的 404、谁的 403 都不问', async () => {
  now += 60_000;
  S.me.kind = 'user'; for (const s of [403, 404]) await createSource(async () => { throw no(s); }).read();
  S.me.kind = 'admin'; await createSource(async () => { throw no(403); }).read();
  await turn(); assert.equal(S.asked, 0);
  await createSource(async () => { throw no(404); }).read(); await turn(); assert.equal(S.asked, 1);
});

test('只知道没读到、说不出是哪种错的：也问一次；断线时不问，没登录的不问', async () => {
  ui.offline = true; doubtLogin(); await turn(); assert.equal(S.asked, 0);
  ui.offline = false; S.me.kind = 'none'; doubtLogin(); await turn(); assert.equal(S.asked, 0);
  S.me.kind = 'admin'; S.auth = no(401, { kind: 'none' }); doubtLogin(); await turn(); assert.equal(S.asked, 1); assert.equal(S.me.kind, 'none');
});

test('手上这一份的时刻：读到、写过都往后走，读失败不动', async () => {
  const R = createReads(['a']); assert.equal(R.at('a'), 0);
  await R.read('a', async () => { throw new Error('x'); }, () => {}); assert.equal(R.at('a'), 0);
  now += 1000; await R.read('a', async () => 1, () => {}); assert.equal(R.at('a'), now);
  now += 1000; R.outdate('a'); assert.equal(R.at('a'), now);
});
