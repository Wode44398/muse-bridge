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

const S = globalThis.__cxpool = { me: { kind: 'user' }, pool: null, own: null, posts: [], cards: null, reads: 0, use: null };
put('package.json', '{"type":"module"}');
put('lib/state.svelte.js', 'export const me = globalThis.__cxpool.me; export const ui = { offline: false }; export const applyMe = () => {};');
put('lib/api.js', `const S = globalThis.__cxpool; export const api = { get: async (u) => { if (u.includes('/reset-cards')) { S.reads += 1; if (S.cards) return S.cards(new URL(u, 'http://x').searchParams.get('id')); throw Object.assign(new Error('not found'), { status: 404 }); } if (!u.startsWith('/api/own-accounts')) return S.pool; if (S.own) return S.own; throw Object.assign(new Error('not found'), { status: 404 }); }, post: async (u, b) => { S.posts.push([u, b]); if (u.endsWith('/reset-credit') && S.use) return S.use(b); return u.startsWith('/api/own-accounts') ? S.own : {}; }, auth: async () => ({}) };`);
put('lib/bus.js', 'export const busOn = () => () => {};');
put('lib/layout.svelte.js', 'export const layout = { side: true };');
put('lib/i18n.js', "export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (_, k) => p?.[k] ?? ''); export const tc = (_, s, p) => t(s, p); export const tr = (s) => s; export const isEn = () => false; export const locale = () => 'zh-CN';");
put('lib/poolFreeze.svelte.js', "export const isFrozenNow = (a) => !!a?.frozen; export const frozenShort = () => '已冻结'; export const watchFreezeClock = () => () => {};");
put('settings/state/serverView.js', "export const resetNote = () => ''; export const whenText = (ms) => `<${ms}>`;");
build('root.svelte.js', "import { flushSync } from 'svelte'; export const mount = (fn) => { const off = $effect.root(fn); flushSync(); return off; }; export const flush = () => flushSync();");
build('lib/codex/settings.svelte.js', 'export const cx = $state({ pool: null }); export const adoptCodexPool = (r) => { cx.pool = r; }; export const dropCodex = () => { cx.pool = null; };');
for (const f of ['lib/codex/reset-cards.js', 'lib/codex/settings-logic.js', 'lib/accountDisplay.js', 'lib/adminUserChange.js', 'lib/latestRead.js', 'settings/who.js', 'settings/login.js', 'settings/adapters/cell.js', 'settings/state/pool.js', 'settings/state/quota.js']) copy(f);
for (const f of ['settings/state/reads.svelte.js', 'settings/state/own-pool.svelte.js', 'settings/ext/codex/pool.svelte.js']) build(f);
const { default: A } = await import(pathToFileURL(join(dir, 'settings/ext/codex/pool.svelte.js')).href);
const { mount, flush } = await import(pathToFileURL(join(dir, 'root.svelte.js')).href);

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

test('管理员：登录失效的账号写明失效、给重新登录，不当成额度用尽等它恢复；名下有多少会话读得到', async () => {
  const until = Date.now() + 60_000, base = { kind: 'chatgpt', plan: 'pro', limits: win(10) };
  await as('admin', { shared: [{ ...base, id: 'cx-a', label: '甲', threads: 0 }, { ...base, id: 'cx-b', label: '乙', cooling: { until, reason: 'auth' }, threads: 97 }, { ...base, id: 'cx-c', label: '丙', cooling: { until, reason: 'rate-limit' } }] });
  const [, b, c] = val('accounts');
  assert.deepEqual([b.status, b.st, b.todo.act, b.todo.go.arg], ['登录已失效', 'error', '重新登录', 'cx-b']);
  assert.match(c.status, /恢复$/);
  assert.equal(val('login', 'cx-b'), '登录已失效'); assert.equal(A.cell('cooling', { arg: 'cx-b' }), null);
  assert.equal(A.cell('login', { arg: 'cx-c' }), null); assert.match(val('cooling', 'cx-c'), /已达用量上限/);
  assert.deepEqual(['cx-a', 'cx-b', 'cx-c'].map((id) => val('threads', id)), [0, 97, 0]);
});

/* —— 重置卡 —— */

const tick = () => new Promise((r) => setTimeout(r, 0));
const gone = (code, error) => Object.assign(new Error('HTTP 409'), { status: 409, body: { code, error } });
const plus = (id, more) => ({ id, label: id, kind: 'chatgpt', plan: 'plus', limits: win(100), resetCredits: 0, ...more });
/** 打开某个账号的页 */
async function openPage(id, accounts, cards) {
  S.cards = cards; S.use = null; S.reads = 0;
  await as('admin', { shared: accounts });
  const off = mount(() => A.open({}, { arg: id }));
  await tick(); flush();
  return off;
}
const cardRows = (id) => A.items('cards', { arg: id }).map((x) => [x.id, x.title, x.value || '', !!x.acts]);

test('重置卡：一张没有也有这一节，写明没有；API Key、停用、没登录的账号不出', async () => {
  const off = await openPage('r-0', [plus('r-0'), plus('r-key', { kind: 'apikey' }), plus('r-off', { disabled: true })], () => ({ count: 0, cards: [] }));
  assert.ok(rows(ONE, 'r-0').includes('codexAccount.resets')); assert.deepEqual(A.items('cards', { arg: 'r-0' }), []); assert.equal(A.cell('cards', { arg: 'r-0' }).load, 'ready');
  for (const id of ['r-key', 'r-off']) assert.ok(!rows(ONE, id).includes('codexAccount.resets'), id);
  off();
});

test('重置卡：逐张列到期时间，官方的英文名换成中文；明细给不全时写还有几张', async () => {
  const off = await openPage('r-1', [plus('r-1', { resetCredits: 3 })], () => ({ count: 3, cards: [{ id: 'a', title: 'Full reset', description: '', expiresAt: 9e12 }, { id: 'b', title: 'Bonus', description: 'x', expiresAt: null }] }));
  assert.deepEqual(cardRows('r-1'), [['a', '完整重置', '<9000000000000> 到期', true], ['b', 'Bonus', '永不过期', true], ['more', '另有 1 张', '', false]]);
  assert.match(A.items('cards', { arg: 'r-1' })[0].acts[0].confirm.body, /当前剩余：5 小时 0%。/);
  off();
});

test('重置卡：旧服务器没有明细接口，照张数列一项，用的时候不指定哪一张', async () => {
  const off = await openPage('r-2', [plus('r-2', { resetCredits: 2 })], null);
  assert.deepEqual(cardRows('r-2'), [['next', '完整重置', '剩余 2 张', true]]);
  S.use = () => ({ ok: true, result: { outcome: 'nothingToReset' }, limits: win(100) });   // 旧服务器没用成也回 200
  await assert.rejects(A.act('useReset', { arg: 'r-2', item: 'next' }), (e) => e.body.code === 'nothingToReset');
  S.use = () => ({ ok: true, result: null }); await assert.rejects(A.act('useReset', { arg: 'r-2', item: 'next' }), (e) => e.body.code === 'unknown');
  S.use = () => ({ ok: true, result: { outcome: 'reset' }, limits: win(0) });
  assert.equal((await A.act('useReset', { arg: 'r-2', item: 'next' })).toast, '额度已重置');
  assert.deepEqual(Object.keys(S.posts[0][1]).sort(), ['confirm', 'id', 'idempotencyKey']);
  off();
});

test('重置卡：用掉后按回包更新，不等重读；没等到回音的再试带同一个编号', async () => {
  const off = await openPage('r-3', [plus('r-3', { resetCredits: 2 })], () => ({ count: 2, cards: [{ id: 'a' }, { id: 'b' }] }));
  S.use = () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(A.act('useReset', { arg: 'r-3', item: 'a' }));
  S.use = () => ({ ok: true, outcome: 'reset', count: 1, cards: [{ id: 'b' }], limits: win(0) });
  S.pool.accounts[0].resetCredits = 1;
  const r = await A.act('useReset', { arg: 'r-3', item: 'a' });
  assert.equal(r.toast, '额度已重置，剩余 1 张重置卡');
  assert.deepEqual(cardRows('r-3').map((x) => x[0]), ['b']);
  const sent = S.posts.map((x) => x[1]);
  assert.equal(sent[0].creditId, 'a'); assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey);
  await A.act('useReset', { arg: 'r-3', item: 'b' });
  assert.notEqual(S.posts[2][1].idempotencyKey, sent[1].idempotencyKey);
  off();
});

test('重置卡：无需重置的报在那一行上；卡已经不在了的，重读后用提示条说', async () => {
  let left = { count: 1, cards: [{ id: 'a' }] };
  const off = await openPage('r-4', [plus('r-4', { resetCredits: 1 })], () => left);
  S.use = () => { throw gone('nothingToReset', '当前额度无需重置，重置卡未使用'); };
  await assert.rejects(A.act('useReset', { arg: 'r-4', item: 'a' }), (e) => e.body.code === 'nothingToReset');
  S.use = () => { left = { count: 0, cards: [] }; throw gone('noCredit', '该重置卡已使用或已过期'); };
  assert.equal((await A.act('useReset', { arg: 'r-4', item: 'a' })).toast, '该重置卡已使用或已过期');
  assert.deepEqual(cardRows('r-4'), []);
  off();
  // 没等到结果、其实用掉了：重读后卡不在了，不留一行让人再点
  left = { count: 1, cards: [{ id: 'a' }] };
  const off2 = await openPage('r-7', [plus('r-7', { resetCredits: 1 })], () => left);
  S.use = () => { left = { count: 0, cards: [] }; throw Object.assign(new Error('HTTP 502'), { status: 502, body: { code: 'unknown', error: '未能确认' } }); };
  assert.equal((await A.act('useReset', { arg: 'r-7', item: 'a' })).toast, '该重置卡已使用或已过期');
  off2();
});

test('重置卡：额度用尽又有卡的，待处理里给出「使用重置卡」；没卡的只写恢复时间', async () => {
  const cooling = { until: Date.now() + 60_000, reason: 'rate-limit' };
  await as('admin', { shared: [plus('r-5', { cooling, resetCredits: 1 }), plus('r-6', { cooling })] });
  const [a, b] = val('accounts');
  assert.deepEqual([a.todo.act, a.todo.go], ['使用重置卡', { page: ONE, arg: 'r-5', row: 'resets' }]);
  assert.equal(b.todo.act, undefined);
});

test('重置卡：没等到结果、卡一张没少，不说成已使用——哪怕明细这次读不到或刚恢复', async () => {
  const known = { count: 2, cards: [{ id: 'a' }, { id: 'b' }] }, bare = { count: 2, cards: null }, few = { count: 3, cards: [{ id: 'b' }] };
  for (const [i, [before, after, item]] of [[bare, known, 'next'], [known, bare, 'a'], [known, few, 'a']].entries()) {
    let now = before; const id = `r-8${i}`;
    const off = await openPage(id, [plus(id, { resetCredits: 2 })], () => now);
    S.use = () => { now = after; throw Object.assign(new Error('HTTP 502'), { status: 502, body: { code: 'unknown', error: '未能确认' } }); };
    await assert.rejects(A.act('useReset', { arg: id, item }), (e) => e.body.code === 'unknown', id);
    off();
  }
});
