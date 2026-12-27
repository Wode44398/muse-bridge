// 成员自己的账号池：服主关了功能以后还改得回来、删得掉；标「使用中」的是真会用到的那个；移除的后果写得对；网络慢时轮询收得到。
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'own-pool-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, src) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), src); };
const copy = (f) => { mkdirSync(join(dir, f, '..'), { recursive: true }); cpSync(fileURLToPath(new URL('../../' + f, import.meta.url)), join(dir, f)); };
put('package.json', '{"type":"module"}');
// $derived 换成取值时现算：这里不画界面，只看算得对不对
globalThis.$state = Object.assign((v) => v, { raw: (v) => v });
const S = globalThis.__own = { get: null, posts: [] };
put('lib/state.svelte.js', "export const me = { kind: 'user' }; export const ui = { offline: false }; export const applyMe = () => {};");
put('lib/api.js', 'const S = globalThis.__own; export const api = { get: (u) => S.get(u), post: async (u, b) => { S.posts.push([u, b]); return S.view; }, auth: async () => ({}) };');
put('lib/bus.js', 'export const busOn = () => () => {};');
put('lib/layout.svelte.js', 'export const layout = { side: true };');
put('lib/i18n.js', "export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (_, k) => p?.[k] ?? ''); export const tc = (_, s, p) => t(s, p); export const tr = (s) => s; export const isEn = () => false;");
put('lib/poolFreeze.svelte.js', "export const isFrozenNow = (a) => !!a.frozen; export const frozenShort = () => '已冻结';");
put('settings/state/pool.js', 'export const drawable = () => false; export const itemOf = (a) => a;');
for (const f of ['lib/adminUserChange.js', 'lib/latestRead.js', 'settings/who.js', 'settings/login.js', 'settings/adapters/cell.js', 'settings/state/reads.svelte.js']) copy(f);
{
  const { readFileSync } = await import('node:fs');
  // 派生值改成函数，用到的地方加括号
  let src = readFileSync(new URL('./own-pool.svelte.js', import.meta.url), 'utf8');
  src = src.replace('const raws = $derived(data?.accounts || []), list = $derived(raws.map(view));', 'const raws$ = () => data?.accounts || [], list$ = () => raws$().map(view);')
    .replace(/\braws\b(?!\$)/g, 'raws$()').replace(/\blist\b(?!\$|:)/g, 'list$()');
  put('settings/state/own-pool.svelte.js', src);
}
const { createOwnPool } = await import(pathToFileURL(join(dir, 'settings/state/own-pool.svelte.js')).href);
const make = () => createOwnPool('claude', { page: 'p', sheet: 's', usesOf: () => [], planOf: () => ({ text: '', times: 0 }), blockOf: () => null });
const A = (id, o) => ({ id, label: id, ...o });
const view = (o) => ({ ok: true, gate: { ok: true, why: '' }, shared: { available: true }, prefs: { source: '', autoNext: true }, using: { side: 'shared' }, accounts: [], login: null, ...o });
const open = async (v) => { S.get = async () => v; S.view = v; const p = make(); await p.load(); return p; };
const val = (p, k, at) => p.cell(k, at)?.value;
beforeEach(() => { S.posts = []; });

test('服主关了功能：选着自己的照样看得到来源、改得回服务器账号、删得掉；登录、排序、冻结收起来', async () => {
  const p = await open(view({ gate: { ok: false, why: 'disabled' }, prefs: { source: 'own' }, using: { side: 'none' }, accounts: [A('一'), A('二')] }));
  assert.equal(val(p, 'own'), false);
  assert.equal(val(p, 'held'), true);
  assert.equal(val(p, 'choose'), true);
  assert.equal(val(p, 'source'), 'own');
  const opts = p.cell('source').options;
  assert.equal(opts.find((o) => o.value === 'shared').off, undefined, '服务器账号选得动');
  assert.ok(opts.find((o) => o.value === 'own').off);
  assert.equal(val(p, 'closed'), '管理员未开放此功能');
  for (const k of ['many', 'idle']) assert.equal(val(p, k, { arg: '二' }), false, k);
  await p.send('source', 'shared'); await p.act('delete', { arg: '一' });
  assert.deepEqual(S.posts.map(([u]) => u), ['/api/own-accounts/prefs', '/api/own-accounts/remove']);
});

test('功能没开、也从没加过账号：只说明原因，别的都不出', async () => {
  const p = await open(view({ gate: { ok: false, why: 'unsupported' } }));
  for (const k of ['own', 'held', 'choose']) assert.equal(val(p, k), false, k);
  assert.match(val(p, 'closed'), /不支持成员沙箱/);
});

test('「使用中」标的是真会用到的那个，不是名义上的当前账号', async () => {
  const p = await open(view({ prefs: { source: 'own' }, using: { side: 'own', account: '二', label: '二' }, accounts: [A('一', { active: true }), A('二')] }));
  assert.deepEqual(val(p, 'accounts').map((a) => a.status), ['备用', '使用中']);
});

test('移除账号写的后果：正用着的最后一个才提醒，服主没提供账号时不叫人去改用服务器账号', async () => {
  const text = async (o) => val(await open(view(o)), 'dropText');
  assert.doesNotMatch(await text({ accounts: [A('一')], prefs: { source: 'shared' } }), /最后一个/);
  assert.doesNotMatch(await text({ accounts: [A('一'), A('二')], prefs: { source: 'own' } }), /最后一个/);
  assert.match(await text({ accounts: [A('一')], prefs: { source: 'own' } }), /改用服务器账号/);
  assert.match(await text({ accounts: [A('一')], prefs: { source: 'own' }, shared: { available: false } }), /重新添加账号/);
});

test('只剩一个而它冻着：解得开', async () => {
  const p = await open(view({ accounts: [A('一', { frozen: true })] }));
  assert.equal(val(p, 'many'), false);
  assert.equal(val(p, 'thaw', { arg: '一' }), true);
});

test('回音比轮询间隔还慢：等在路上的那次，不把它作废', async () => {
  const p = make(); let back; const calls = [];
  S.get = () => { calls.push(1); return new Promise((r) => { back = r; }); };
  const first = p.load(), again = p.load();
  assert.equal(calls.length, 1);
  back(view({ login: { id: 'f1', state: 'waiting', url: 'https://claude.ai/x' } }));
  await first; await again;
  assert.equal(p.data.login.state, 'waiting');
});
