// 成员的 Codex 账号页：他自己的几个和服务器给他的分得清；两种账号各归一个开关；关了功能改得回来、删得掉；管理员那边一格都没变。
// 真的适配层与自带账号池编成客户端模块，接口、会话状态换成桩；页面上出哪些行用真的清单和真的展开。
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

const dir = mkdtempSync(join(tmpdir(), 'codex-pool-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (f, code) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), code); };
const build = (f, code = readFileSync(join(SRC, f), 'utf8')) => put(f, compileModule(code, { filename: f, generate: 'client' }).js.code.replace(/(from\s+|import\s+)['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, k, s) => (SV[s] ? `${k}'${pathToFileURL(join(svelteRoot, 'src', SV[s])).href}'` : m)));
const copy = (f) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); cpSync(join(SRC, f), join(dir, f)); };

const S = globalThis.__cxpool = { me: { kind: 'user' }, pool: null, own: null, posts: [] };
put('package.json', '{"type":"module"}');
put('lib/state.svelte.js', 'export const me = globalThis.__cxpool.me; export const ui = { offline: false }; export const applyMe = () => {};');
put('lib/api.js', `const S = globalThis.__cxpool; export const api = { get: async (u) => { if (!u.startsWith('/api/own-accounts')) return S.pool; if (S.own) return S.own; throw Object.assign(new Error('not found'), { status: 404 }); }, post: async (u, b) => { S.posts.push([u, b]); return u.startsWith('/api/own-accounts') ? S.own : {}; }, auth: async () => ({}) };`);
put('lib/bus.js', 'export const busOn = () => () => {};');
put('lib/layout.svelte.js', 'export const layout = { side: true };');
put('lib/i18n.js', "export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (_, k) => p?.[k] ?? ''); export const tc = (_, s, p) => t(s, p); export const tr = (s) => s; export const isEn = () => false; export const locale = () => 'zh-CN';");
put('lib/poolFreeze.svelte.js', "export const isFrozenNow = (a) => !!a?.frozen; export const frozenShort = () => '已冻结'; export const watchFreezeClock = () => () => {};");
put('settings/state/serverView.js', "export const resetNote = () => '';");
build('lib/codex/settings.svelte.js', 'export const cx = $state({ pool: null }); export const adoptCodexPool = (r) => { cx.pool = r; }; export const dropCodex = () => { cx.pool = null; };');
for (const f of ['lib/codex/settings-logic.js', 'lib/accountDisplay.js', 'lib/adminUserChange.js', 'lib/latestRead.js', 'settings/who.js', 'settings/login.js', 'settings/adapters/cell.js', 'settings/state/pool.js', 'settings/state/quota.js']) copy(f);
for (const f of ['settings/state/reads.svelte.js', 'settings/state/own-pool.svelte.js', 'settings/ext/codex/pool.svelte.js']) build(f);
const { default: A } = await import(pathToFileURL(join(dir, 'settings/ext/codex/pool.svelte.js')).href);

const win = (p) => ({ available: true, buckets: [{ id: 'codex', name: 'Codex', windows: [{ id: 'primary', durationMins: 300, usedPercent: p, resetsAt: 0 }] }] });
const lentOne = { id: 'cx-1', label: '公用', kind: 'apikey', plan: null, limits: win(40) };
const gpt = (o) => ({ id: 'o-1', label: '自己的号', kind: 'chatgpt', email: 'x@example.com', plan: 'plus', limits: win(10), closed: false, block: null, active: true, ...o });
const key = (o) => ({ id: 'o-2', label: '我的 Key', kind: 'apikey', email: '', plan: null, limits: null, closed: false, block: null, active: false, ...o });
const ok = { ok: true, why: '' }, no = (why) => ({ ok: false, why });
const view = (o) => ({ ok: true, agent: 'codex', gate: ok, ways: { login: ok, key: ok }, shared: { available: true }, prefs: { source: '', autoNext: true }, using: { side: 'shared' }, accounts: [], login: null, ...o });
async function as(kind, { own = null, shared = [lentOne], mine = [] } = {}) {
  S.me.kind = kind; S.own = own; S.posts = [];
  S.pool = kind === 'admin' ? { accounts: shared.map((a) => ({ ...a, loggedIn: true })), activeId: shared[0]?.id, router: { enabled: false, strategy: 'smart' } } : { accounts: [...shared, ...mine.map((a) => ({ id: a.id, label: a.label, kind: a.kind, own: true, limits: a.limits }))], activeId: '', side: 'shared', boxed: true };
  assert.equal(await A.reread(), true); assert.equal(await A.load(), true);
}
const val = (k, arg) => A.cell(k, { arg })?.value;
/** 这一页此刻出哪些行 */
function rows(page, arg) {
  const who = S.me.kind === 'admin' ? ['admin', 'trusted'] : ['member'], read = (ref, at) => (ref === 'agents.need.codex' ? '' : ref.startsWith('codexPool.') ? A.cell(ref.slice(10), at)?.value : undefined);
  return resolvePage({ ...envOf(makeCx({ who, read })), absent: () => false }, { page, ...(arg ? { arg } : {}) }).sections.flatMap((s) => s.rows.filter((r) => !r.pending).map((r) => r.id));
}
const ACCTS = 'agents/codex/accounts', ONE = 'agents/codex/account';

test('没开沙箱：只说明为什么加不了；用量和个数照旧是共享给他的那几个', async () => {
  await as('user', { own: view({ gate: no('off'), ways: { login: no('off'), key: no('off') } }) });
  assert.match(val('closed'), /未启用成员沙箱/);
  assert.equal(val('size'), '1 个账号'); assert.equal(val('count'), 1);
  assert.deepEqual(rows(ACCTS), ['codexPool.shared.list', 'codexOwn.closed']);
});

test('开放了：能加；服务器给的和他自己的分两份列，各有各的数', async () => {
  const mine = [gpt(), key()];
  await as('user', { own: view({ accounts: mine, prefs: { source: 'own', autoNext: true }, using: { side: 'own', account: 'o-1', label: '自己的号' } }), mine });
  assert.deepEqual(A.items('shared.list').map((x) => x.id), ['cx-1']);
  assert.deepEqual(A.items('list').map((x) => [x.id, x.value]), [['o-1', '使用中'], ['o-2', '备用']]);
  assert.equal(val('size'), '2 个账号');
  assert.deepEqual(rows(ACCTS), ['codexPool.shared.list', 'codexOwn.source', 'codexOwn.ownToShared', 'codexPool.list', 'codexOwn.add', 'codexPool.auto', 'codexPool.strategy']);
  // ChatGPT 账号重新登录，API Key 换 Key；别的和服主的账号页一样
  assert.deepEqual(rows(ONE, 'o-1'), ['codexOwnAccount.email', 'codexOwnAccount.login', 'codexAccount.label', 'codexAccount.order', 'codexAccount.freeze', 'codexOwnAccount.remove']);
  assert.deepEqual(rows(ONE, 'o-2'), ['codexOwnAccount.key', 'codexAccount.use', 'codexAccount.label', 'codexAccount.order', 'codexAccount.freeze', 'codexOwnAccount.remove']);
});

test('改动只发到他自己的接口上', async () => {
  await as('user', { own: view({ accounts: [gpt(), key()] }) });
  await A.send('label', '新名字', { arg: 'o-1' }); await A.send('freeze', { frozen: true, forMs: 60 }, { arg: 'o-2' }); await A.send('source', 'own'); await A.send('auto', false);
  for (const k of ['activate', 'moveUp', 'delete']) await A.act(k, { arg: 'o-2' });
  assert.deepEqual(S.posts.map(([u]) => u.replace('/api/own-accounts/', '')), ['update', 'freeze', 'prefs', 'prefs', 'active', 'move', 'remove']);
  assert.deepEqual(S.posts[0][1], { agent: 'codex', id: 'o-1', label: '新名字' });
  assert.deepEqual(S.posts[3][1], { agent: 'codex', autoNext: false });
});

test('服主只关了登录 ChatGPT：API Key 照样能加，不说「未开放」；那个账号标明停用，仍删得掉', async () => {
  await as('user', { own: view({ gate: no('disabled'), ways: { login: no('disabled'), key: ok }, accounts: [gpt({ closed: true })], prefs: { source: 'own' }, using: { side: 'none' } }) });
  assert.equal(val('closed'), ''); assert.equal(val('canAdd'), true);
  assert.equal(A.items('list')[0].value, '管理员已停用');
  const at = rows(ACCTS);
  for (const id of ['codexOwn.source', 'codexOwn.add', 'codexPool.list']) assert.ok(at.includes(id), id);
  assert.deepEqual(rows(ONE, 'o-1'), ['codexOwnAccount.email', 'codexOwnAccount.remove']);
  // 两种都有：停用的那个只剩移除，另一个照常
  await as('user', { own: view({ ways: { login: no('disabled'), key: ok }, accounts: [gpt({ closed: true }), key()], prefs: { source: 'own' }, using: { side: 'own', account: 'o-2' } }) });
  assert.deepEqual(rows(ONE, 'o-1'), ['codexOwnAccount.email', 'codexOwnAccount.remove']);
  assert.deepEqual(rows(ONE, 'o-2'), ['codexOwnAccount.key', 'codexAccount.use', 'codexAccount.label', 'codexAccount.order', 'codexAccount.freeze', 'codexOwnAccount.remove']);
});

test('凭据丢了的：ChatGPT 账号叫人重新登录，API Key 叫人换 Key；那一种又被停用时只说停用，不给点了会被拒的入口', async () => {
  await as('user', { own: view({ accounts: [gpt({ broken: true }), key({ broken: true })] }) });
  assert.deepEqual(val('accounts').map((a) => [a.status, a.todo?.act]), [['需重新登录', '重新登录'], ['需重新登录', '更换 API Key']]);
  await as('user', { own: view({ ways: { login: no('disabled'), key: ok }, accounts: [gpt({ broken: true, closed: true }), key()] }) });
  assert.deepEqual([val('accounts')[0].status, val('accounts')[0].todo], ['管理员已停用', null]);
});

test('服务器还没有这个接口：个数照旧数共享给他的，不出空的', async () => {
  await as('user', { own: view({}) });
  S.own = null; await A.reread();
  assert.deepEqual([val('size'), val('count')], ['1 个账号', 1]);
});

test('撞线与登录失效：写清恢复时间；失效的给出对应的去处', async () => {
  await as('user', { own: view({ accounts: [gpt({ block: { type: 'auth', until: 0 } }), key({ block: { type: 'limit', until: Date.now() + 3600_000 } })] }) });
  const [a, b] = val('accounts');
  assert.deepEqual([a.status, a.todo.act, a.todo.go.sheet], ['登录已失效', '重新登录', 'codex/OwnCodex']);
  assert.match(b.status, /恢复$/);
});

test('管理员：成员专用的几格一律没有，页面和以前一样，改动发到账号池', async () => {
  await as('admin', { shared: [{ ...lentOne, kind: 'chatgpt', shared: true }, { id: 'local', label: '本机', kind: 'local', limits: null }] });
  for (const k of ['own', 'held', 'canAdd', 'choose', 'shut', 'relogin', 'rekey']) assert.equal(val(k, 'cx-1'), false, k);
  assert.ok(!rows(ACCTS).some((x) => x.startsWith('codexOwn')));
  assert.deepEqual(rows(ONE, 'cx-1').filter((x) => x.startsWith('codexOwnAccount')), []);
  for (const id of ['codexAccount.login', 'codexAccount.host', 'codexAccount.shared', 'codexAccount.disabled', 'codexAccount.delete']) assert.ok(rows(ONE, 'cx-1').includes(id), id);
  await A.send('label', '甲', { arg: 'cx-1' });
  assert.equal(S.posts[0][0], '/api/codex/pool/update');
});
