// 成员的 Antigravity 账号页：只有他自己的账号，没有「服务器账号」这一边；两种账号各归一个开关；两组模型的额度各说各的；管理员那边一格都没变。
// 真的适配层与自带账号池编成客户端模块，接口、会话状态换成桩；页面上出哪些行用真的清单和真的展开（搭法同 ext/codex/pool.test.js）。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolvePage } from '../../core/resolve.js';
import { envOf, makeCx } from '../../testkit.js';

const SRC = fileURLToPath(new URL('../../../', import.meta.url));
const svelteRoot = dirname(createRequire(join(SRC, '..', 'package.json')).resolve('svelte/package.json'));
const SV = { 'svelte': 'index-client.js', 'svelte/internal/client': 'internal/client/index.js', 'svelte/internal/disclose-version': 'internal/disclose-version.js', 'svelte/internal/flags/legacy': 'internal/flags/legacy.js' };
const { compileModule } = await import(pathToFileURL(join(svelteRoot, 'src/compiler/index.js')).href);

const dir = mkdtempSync(join(tmpdir(), 'agy-pool-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, code) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), code); };
const build = (f, code = readFileSync(join(SRC, f), 'utf8')) => put(f, compileModule(code, { filename: f, generate: 'client' }).js.code.replace(/(from\s+|import\s+)['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, k, s) => (SV[s] ? `${k}'${pathToFileURL(join(svelteRoot, 'src', SV[s])).href}'` : m)));
const copy = (f) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(SRC, f), join(dir, f)); };

const S = globalThis.__agypool = { me: { kind: 'user' }, pool: null, own: null, calls: [] };
put('package.json', '{"type":"module"}');
put('lib/state.svelte.js', 'export const me = globalThis.__agypool.me; export const ui = { offline: false }; export const applyMe = () => {};');
put('lib/api.js', `const S = globalThis.__agypool; const on = (m, u, b) => { S.calls.push([m, u, b]); if (u.startsWith('/api/own-accounts') && S.own === 404) throw Object.assign(new Error('Not found'), { status: 404 }); return u.startsWith('/api/own-accounts') ? S.own : u.endsWith('/usage') || u.includes('/usage?') ? { usage: {} } : S.pool; }; export const api = { get: async (u) => on('GET', u), post: async (u, b) => on('POST', u, b), auth: async () => ({}) };`);
put('lib/bus.js', 'export const busOn = () => () => {};');
put('lib/layout.svelte.js', 'export const layout = { side: true };');
put('lib/i18n.js', "export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (_, k) => p?.[k] ?? ''); export const tc = (_, s, p) => t(s, p); export const tr = (s) => s; export const isEn = () => false; export const locale = () => 'zh-CN';");
put('lib/poolFreeze.svelte.js', "export const isFrozenNow = (a) => !!a?.frozen; export const frozenShort = () => '已冻结'; export const watchFreezeClock = () => () => {}; export const freezeLabel = () => ''; export const setFrozen = async () => ({}); export const freezeChoices = () => [];");
put('settings/state/serverView.js', "export const resetNote = () => ''; export const whenText = () => '';");
for (const f of ['lib/agy/pool-logic.js', 'lib/accountDisplay.js', 'lib/adminUserChange.js', 'lib/latestRead.js', 'settings/who.js', 'settings/login.js', 'settings/adapters/cell.js', 'settings/state/pool.js', 'settings/state/quota.js']) copy(f);
build('lib/agy/pool.svelte.js', `
import * as L from './pool-logic.js';
export const agyPool = $state({ accounts: [], usage: {}, router: null, loaded: false, localAuthed: false, manualTokenSupported: false });
export const adoptAgyPool = (r) => { agyPool.accounts = r?.accounts || []; agyPool.router = r?.router || null; agyPool.loaded = true; };
export const adoptAgyUsage = (r) => { agyPool.usage = r?.usage || {}; };
export const dropAgyPool = () => {}, acctById = (id) => agyPool.accounts.find((a) => a.id === id), visibleAgyAccounts = (l) => l;
export const routerEnabled = () => !!agyPool.router?.settings?.enabled, routerStrategy = () => agyPool.router?.settings?.strategy || 'smart', smartRouting = () => routerEnabled() && routerStrategy() === 'smart', runningOn = () => 0;
export const accLabel = L.agyAccLabel, agyHhmm = L.agyHhmm, agyPlanPill = L.agyPlanPill, planChoices = L.agyPlanChoices, routeStrategies = L.agyRouteStrategies, whyText = L.agyWhyText, routeLogTitle = L.agyRouteLogTitle, routeLogSub = L.agyRouteLogSub;`);
for (const f of ['settings/state/reads.svelte.js', 'settings/state/own-pool.svelte.js', 'settings/ext/agy/pool.svelte.js']) build(f);
const { default: A } = await import(pathToFileURL(join(dir, 'settings/ext/agy/pool.svelte.js')).href);

const use = (p, stale = false) => ({ gemini_5h: { usedPct: p, resetAt: 0 }, gemini_weekly: { usedPct: p / 2, resetAt: 0 }, tp_5h: { usedPct: 5, resetAt: 0 }, tp_weekly: null, error: stale ? '用量读取失败' : null, stale });
const goo = (o) => ({ id: 'o-1', label: '自己的号', kind: 'google', email: 'x@example.com', plan: 'pro', usage: use(10), closed: false, block: null, active: true, ...o });
const key = (o) => ({ id: 'o-2', label: '我的 Key', kind: 'apikey', email: '', plan: '', usage: null, closed: false, block: null, active: false, ...o });
const ok = { ok: true, why: '' }, no = (why) => ({ ok: false, why });
const view = (o) => ({ ok: true, agent: 'agy', gate: ok, ways: { login: ok, key: ok }, shared: { available: false }, prefs: { source: '', autoNext: false }, using: { side: 'own', account: 'o-1', label: '自己的号' }, accounts: [], login: null, ...o });
async function as(kind, { own = null, shared = [] } = {}) {
  S.me.kind = kind; S.own = own;
  S.pool = { accounts: shared, router: { settings: { enabled: false, strategy: 'smart' }, log: [] } };
  assert.equal(await A.reread(), true); assert.equal(await A.load(), true);
  S.calls = [];
}
const val = (k, arg) => A.cell(k, { arg })?.value;
/** 这一页此刻出哪些行 */
function rows(page, arg) {
  const who = S.me.kind === 'admin' ? ['admin', 'trusted'] : ['member'], read = (ref, at) => (ref === 'agents.need.agy' ? '' : ref.startsWith('agyPool.') ? A.cell(ref.slice(8), at)?.value : undefined);
  return resolvePage({ ...envOf(makeCx({ who, read })), absent: () => false }, { page, ...(arg ? { arg } : {}) }).sections.flatMap((s) => s.rows.filter((r) => !r.pending).map((r) => r.id));
}
const ACCTS = 'agents/agy/accounts', ONE = 'agents/agy/account';

test('没开沙箱：只说明为什么加不了，别的都不出', async () => {
  await as('user', { own: view({ gate: no('off'), ways: { login: no('off'), key: no('off') }, using: { side: 'shared' } }) });
  assert.match(val('closed'), /未启用成员沙箱/);
  assert.deepEqual(rows(ACCTS), ['agyOwn.closed']);
});

test('老服务器没有这个接口：说明要更新，不能整页空着', async () => {
  await as('user', { own: 404 });
  assert.match(val('closed'), /服务器版本较旧/);
  assert.deepEqual(rows(ACCTS), ['agyOwn.closed']);
});

test('开放了、还没有账号：能加；没有「使用的账号」可选', async () => {
  await as('user', { own: view({ using: { side: 'none' } }) });
  assert.deepEqual(rows(ACCTS), ['agyPool.list', 'agyOwn.add']);
  assert.equal(val('size'), '暂无自己的账号');
});

test('有两个账号：明细、当前、分派都在；登录 Google 的重新登录，API Key 的换 Key；没有套餐可改', async () => {
  await as('user', { own: view({ accounts: [goo(), key()] }) });
  assert.deepEqual(A.items('list').map((x) => [x.id, x.value]), [['o-1', '使用中'], ['o-2', '备用']]);
  assert.deepEqual(rows(ACCTS), ['agyPool.list', 'agyOwn.add', 'agyPool.auto']);
  assert.deepEqual(val('accounts').map((a) => [a.plan, a.uses.map((u) => u.p)]), [['Pro', [0.1, 0.05, 0.05, null]], ['API Key', [null, null, null, null]]]);
  assert.deepEqual(rows(ONE, 'o-1'), ['agyAccount.email', 'agyOwnAccount.login', 'agyAccount.label', 'agyAccount.order', 'agyAccount.freeze', 'agyOwnAccount.remove']);
  assert.deepEqual(rows(ONE, 'o-2'), ['agyOwnAccount.key', 'agyAccount.use', 'agyAccount.label', 'agyAccount.order', 'agyAccount.freeze', 'agyOwnAccount.remove']);
});

test('自动切换默认关，成员打开时先说明条款没写清；管理员照旧不问', async () => {
  await as('user', { own: view({ accounts: [goo(), key()] }) });
  assert.equal(val('auto'), false);
  assert.match(A.ask('auto', true).body, /未说明是否允许/);
  assert.equal(A.ask('auto', false), null);
  await A.send('auto', true);
  assert.deepEqual(S.calls, [['POST', '/api/own-accounts/prefs', { agent: 'agy', autoNext: true }]]);
  S.me.kind = 'admin';
  assert.equal(A.ask('auto', true), null);
});

test('改动只发到他自己的接口上；刷新用量等各账号都读完', async () => {
  await as('user', { own: view({ accounts: [goo(), key()] }) });
  await A.send('label', '新名字', { arg: 'o-1' }); await A.send('freeze', { frozen: true, forMs: 60 }, { arg: 'o-2' });
  for (const k of ['activate', 'moveUp', 'delete', 'refresh']) await A.act(k, { arg: 'o-2' });
  assert.deepEqual(S.calls.map(([, u]) => u.replace('/api/own-accounts', '')), ['/update', '/freeze', '/active', '/move', '/remove', '?agent=agy&force=1']);
});

test('用不了的各说各的：只用尽一组模型的说清是哪一组，失效的给出去处，读不到新的说明是旧读数', async () => {
  const soon = Date.now() + 3600_000;
  await as('user', { own: view({ accounts: [goo({ block: { type: 'limit', until: soon, group: 'gemini' }, usage: use(100, true) }), key({ block: { type: 'auth', until: soon, group: '' } }), goo({ id: 'o-3', active: false, block: { type: 'gone', until: soon, group: '' } }), goo({ id: 'o-4', active: false, block: { type: 'verify', until: soon } }), goo({ id: 'o-5', active: false, block: { type: 'limit', until: soon, group: '' } })] }) });
  const [a, b, c, d, e] = val('accounts');
  assert.match(a.status, /^Gemini · \d\d:\d\d 恢复$/);
  assert.deepEqual([b.status, b.todo.act, b.todo.go.sheet, b.todo.go.arg], ['登录已失效', '更换 API Key', 'agy/OwnAgy', 'o-2']);
  assert.deepEqual([c.status, d.status], ['账号已被 Google 停用', '账号需要验证']);
  assert.match(e.status, /^\d\d:\d\d 恢复$/);
  assert.match(val('note'), /上次读取/);
});

test('服主只关了登录 Google：API Key 照样能加；停用的那个只剩移除', async () => {
  await as('user', { own: view({ ways: { login: no('disabled'), key: ok }, accounts: [goo({ closed: true }), key()], using: { side: 'own', account: 'o-2' } }) });
  assert.equal(val('closed'), ''); assert.equal(val('canAdd'), true);
  assert.equal(A.items('list')[0].value, '管理员已停用');
  assert.deepEqual(rows(ONE, 'o-1'), ['agyAccount.email', 'agyOwnAccount.remove']);
  // 两种都关了：还看得到、删得掉
  await as('user', { own: view({ gate: no('disabled'), ways: { login: no('disabled'), key: no('disabled') }, accounts: [goo({ closed: true })], using: { side: 'none' } }) });
  assert.deepEqual(rows(ACCTS), ['agyOwn.closed', 'agyPool.list']);
});

test('管理员：成员专用的几格一律没有，页面和以前一样，改动发到账号池', async () => {
  await as('admin', { shared: [{ id: 'local', label: '本机', source: 'local', active: true }, { id: 'g-1', label: '甲', source: 'oauth', email: 'a@example.com' }] });
  for (const k of ['own', 'held', 'canAdd', 'shut', 'relogin', 'rekey']) assert.equal(val(k, 'g-1'), false, k);
  assert.deepEqual(rows(ACCTS), ['agyPool.list', 'agyPool.add', 'agyPool.auto']);
  assert.deepEqual(rows(ONE, 'g-1'), ['agyAccount.email', 'agyAccount.use', 'agyAccount.label', 'agyAccount.plan', 'agyAccount.order', 'agyAccount.freeze', 'agyAccount.reauth', 'agyAccount.delete']);
  await A.send('label', '乙', { arg: 'g-1' });
  assert.equal(S.calls[0][1], '/api/agy/pool/update');
});
