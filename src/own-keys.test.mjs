// 成员自己的 API Key（runtime/own-keys.mjs）：服主能单独关、关了哪条路都取不出来、重新打开就恢复；只有本人用得了——
// 管理员代他发的不行，他自己的定时任务与自动续跑照常；和「登录自己的订阅账号」两个开关互不相干。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = mkdtempSync(path.join(os.tmpdir(), 'own-keys-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.VAULT_PATH = path.join(root, 'vault');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'no-login');
process.env.BRIDGE_CLAUDE_WARM_MS = '0';
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY']) delete process.env[k];
for (const d of ['vault', 'users/_system']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2, claudeAccounts: [{ id: 'a-1', label: '服主的号', token: 'HOST-TOKEN' }], claudeActiveAccount: 'a-1' }));

const claude = await import('./agents/claude.mjs');
const { makeFakeSdk } = await import('./agents/testing/fake-claude-sdk.mjs');
const { frames } = await import('./agents/testing/chat-kit.mjs');
const { INTERNAL_IDENTITY, REPLAY_AS_HEADER, contextFor, identityFromReplayTag, identityOfCtx, replayHeadersOf, userIdentity } = await import('./runtime/identity.mjs');
const { setQueueReplayer } = await import('./runtime/claude-queue.mjs');
const { getPolicy, setPolicy } = await import('./runtime/policy.mjs');
const P = await import('./runtime/claude-providers.mjs');
const proxy = await import('./runtime/claude-providers-proxy.mjs');
const K = await import('./runtime/own-keys.mjs');
const users = await import('./users.mjs');
const routines = await import('./routines.mjs');
const { runRoutine } = await import('./runtime/routines-runner.mjs');
const { registerClaudeProviderRoutes } = await import('./routes/claude-providers.mjs');

const sdk = makeFakeSdk({ recorder: () => () => {}, snapshotOptions: () => null });
const started = [];
claude._setQueryForTest((q) => { started.push(q.options); return sdk.query(q); });

await users.createUser('alice', 'pw-alice-123', 'user'); users.setAgents('alice', ['claude', 'studio']);
const uid = users.accountId(users.getUser('alice')), A = 'u:' + uid;
const own = () => contextFor(userIdentity(uid));                                 // 本人、定时任务、续跑都是这个
const byAdmin = () => contextFor({ ...userIdentity(uid), actor: 'admin' });     // 管理员代发
const SECRET = 'sk-alice-very-secret-0001';

// 假上游：8.8.8.8 冒充公网，连它落到本机
const got = [];
const up = http.createServer((req, res) => { got.push(req.headers['x-api-key'] || req.headers.authorization || ''); req.resume().on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: 'm-1', usage: { input_tokens: 1, output_tokens: 1 } })); }); });
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const dial = net.connect;
net.connect = (o, ...a) => dial.call(net, o?.host === '8.8.8.8' ? { ...o, host: '127.0.0.1', port: up.address().port, lookup: undefined } : o, ...a);
after(() => { net.connect = dial; up.closeAllConnections(); up.close(); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

const mine = P.createProvider({ name: '我的服务', protocol: 'anthropic', baseUrl: 'http://8.8.8.8', apiKey: SECRET, retries: 0, models: [{ id: 'm-1', enabled: true }] }, A);
const lent = P.createProvider({ name: '服主的服务', protocol: 'anthropic', baseUrl: 'http://8.8.8.8', apiKey: 'sk-host-key-0001', shared: true, retries: 0, models: [{ id: 'm-2', enabled: true }] }, 'admin');
const MINE = P.customModelId(mine.id, 'm-1'), LENT = P.customModelId(lent.id, 'm-2');
const ids = (ctx) => P.customModelsView(P.customOwner(ctx)).map((m) => m.id);

/** 照 CLI 的样子经本机代理打一次，回 HTTP 状态 */
async function hit(ctx, model) {
  // 不经 resolveCustomModel：关掉之前就起着的 CLI 手里拿的就是这条地址
  const [, pid, mid] = /^custom:([^:]+):(.+)$/.exec(model), provider = P.getProvider(pid, A) || P.getProvider(pid, 'admin'), r = { model: provider.models.find((m) => m.id === mid) };
  const env = await proxy.providerEngineEnv({}, { provider, model: r.model, effort: '', owner: P.customOwner(ctx) });
  got.length = 0;
  const res = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: r.model.id, max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }) });
  return { status: res.status, text: await res.text(), keys: [...got] };
}
async function send(ctx, model) {
  const events = [];
  const res = { headersSent: false, writableEnded: false, writeHead() { this.headersSent = true; }, setHeader() {}, on() {}, once() {}, off() {}, removeListener() {}, end(x) { if (x) this.write(x); this.writableEnded = true; },
    write(s) { for (const b of String(s).split('\n\n')) if (b.startsWith('data: ')) { try { events.push(JSON.parse(b.slice(6))); } catch {} } return true; } };
  const sid = randomUUID();
  sdk.script(async function* (io) { const f = frames(sid, { cwd: ctx.cwd }); await io.user(); yield f.init(io); yield* f.say('好的'); yield f.result({ result: '好的' }); }, {});
  started.length = 0;
  await claude.runClaudeChat({ method: 'POST', url: '/api/chat', headers: {}, on() {} }, res, { message: '一', model, ctx });
  return events.find((e) => e.type === 'error');
}
const routes = {};
let who = null;   // 接口按谁的身份调；没给 = 本人
registerClaudeProviderRoutes({ on: (m, p, fn) => { routes[m + ' ' + p.replace('/api/claude/providers', '')] = fn; } }, { identify: () => who || userIdentity(uid) });
const call = (route, body = {}) => new Promise((resolve) => {
  let code = 0;
  routes[route](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {} }), { writeHead(c) { code = c; }, end(s) { resolve({ code, ...JSON.parse(s) }); } }, new URL('http://x/?id=' + mine.id));
});

test('默认开着：本人能用，请求带的是他自己的 Key；Key 不出接口、不在明文文件里', async () => {
  assert.equal(getPolicy().member.ownKeys, true);
  assert.deepEqual(ids(own()).sort(), [MINE, LENT].sort());
  assert.deepEqual((await hit(own(), MINE)).keys, [SECRET]);
  assert.equal(await send(own(), MINE), undefined);
  const page = await call('GET ');
  assert.equal(page.own.ok, true);
  assert.equal(page.providers[0].keyTail, '0001');
  assert.ok(!JSON.stringify(page).includes(SECRET));
  const walk = (d) => readdirSync(d).flatMap((n) => { const f = path.join(d, n); return statSync(f).isDirectory() ? walk(f) : [f]; });
  for (const f of walk(path.join(root, 'claude-providers'))) assert.ok(!readFileSync(f, 'utf8').includes(SECRET), f);
});

test('服主关掉：菜单、对话、代理、接口哪条路都用不了，说得清原因；服主共享的照常；重新打开就恢复', async () => {
  const flips = [];
  const off = K.onOwnKeysChange((on) => flips.push(on));
  const base = await hit(own(), MINE);
  setPolicy({ member: { ownKeys: false } });
  assert.deepEqual(flips, [false]);
  assert.deepEqual(ids(own()), [LENT]);
  assert.equal(P.providerKey(mine.id, A), '');
  // 关之前就起着的 CLI 手里还有那条地址：下一个请求当场拒
  const r = await hit(own(), MINE);
  assert.equal(base.status, 200);
  assert.deepEqual([r.status, r.keys], [400, []]);
  assert.match(r.text, /管理员已停用成员自己的 API Key/);
  const e = await send(own(), MINE);
  assert.match(e.message, /管理员已停用成员自己的 API Key.*服务器提供的模型/);
  assert.equal(started.length, 0);
  assert.deepEqual((await hit(own(), LENT)).keys, ['sk-host-key-0001']);
  for (const [route, body] of [['POST /create', { baseUrl: 'http://8.8.8.8', models: [] }], ['POST /update', { id: mine.id, patch: { name: 'x' } }], ['POST /test', { id: mine.id }], ['POST /models', { id: mine.id }], ['POST /detect', { id: mine.id }]]) {
    got.length = 0;
    const x = await call(route, body);
    assert.deepEqual([x.code, got.length], [403, 0], route);
  }
  const page = await call('GET ');
  assert.deepEqual([page.own.ok, page.own.why, page.providers.length], [false, 'disabled', 1], '列表还在，本人能删');
  setPolicy({ member: { ownKeys: true } });
  off();
  assert.deepEqual((await hit(own(), MINE)).keys, [SECRET], '填过的还在');
});

test('代发这一点跟着走：那一轮里的 agent 去调接口、开子会话，以及之后的重放，都不算成员本人', async () => {
  const id = identityOfCtx(byAdmin()), again = identityFromReplayTag(replayHeadersOf({ headers: {}, [INTERNAL_IDENTITY]: id })[REPLAY_AS_HEADER]);
  for (const x of [id, again]) assert.deepEqual([contextFor(x).actor, contextFor(x).key, ids(contextFor(x))], ['admin', A, [LENT]]);
  const self = identityFromReplayTag(replayHeadersOf({ headers: {}, [INTERNAL_IDENTITY]: identityOfCtx(own()) })[REPLAY_AS_HEADER]);
  assert.equal(contextFor(self).actor, A);
  who = id;
  try {
    const page = await call('GET ');
    assert.deepEqual([page.providers, page.own.why], [[], 'proxy']);
    got.length = 0;
    assert.equal((await call('POST /test', { id: mine.id })).code, 403);
    await call('POST /delete', { id: mine.id });
    assert.deepEqual(got, []);
  } finally { who = null; }
  assert.equal((await call('GET ')).providers.length, 1, '删不掉他的');
});

test('管理员代发的用不了成员自己的 Key，本人的定时任务、断网与重启后的续跑照常', async () => {
  assert.deepEqual(ids(byAdmin()), [LENT]);
  assert.equal(P.resolveCustomModel(MINE, P.customOwner(byAdmin())), null);
  const e = await send(byAdmin(), MINE);
  assert.match(e.message, /仅限成员本人使用.*服务器提供的模型/);
  const r = await hit(byAdmin(), MINE);
  assert.deepEqual([r.status, r.keys], [400, []]);
  assert.deepEqual((await hit(byAdmin(), LENT)).keys, ['sk-host-key-0001'], '服主共享的照常');
  // 断网、额度重置、重启后的续跑，和到点的定时任务，都是 bridge 照记下的归属重放一条（claude-queue.replayChat）
  let replayed = null;
  setQueueReplayer(async (rq) => { replayed = { ctx: contextFor(identityFromReplayTag(rq.headers[REPLAY_AS_HEADER])), model: rq.body.model }; return { status: 503, detail: '' }; });
  const c = own();
  const t = routines.create(c.dataDir, { name: '早报', prompt: '写早报', model: MINE, schedule: { type: 'daily', time: '08:00' } });
  await runRoutine(c, t.id, 'schedule');
  setQueueReplayer(null);
  assert.equal(replayed.model, MINE);
  assert.equal(await send(replayed.ctx, MINE), undefined);
  assert.deepEqual((await hit(replayed.ctx, MINE)).keys, [SECRET]);
});

test('两个开关各管各的', () => {
  setPolicy({ member: { ownAccounts: true, ownKeys: false } });
  assert.deepEqual([K.ownKeysOpen(A), getPolicy().member.ownAccounts], [false, true]);
  setPolicy({ member: { ownAccounts: false, ownKeys: true } });
  assert.deepEqual([K.ownKeysOpen(A), getPolicy().member.ownAccounts], [true, false]);
});
