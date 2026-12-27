// 成员自己的模型中心（members.mjs、registry.mjs createHub）：各人一份、互不可见；Key 加密存、不出接口；线路轮换与主机同一套；
// 只连公网；没放行时用不了、能删；删号一起没。真的走一遍 Claude 本机代理 → 网关 → 线路池 → 假上游。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = mkdtempSync(path.join(os.tmpdir(), 'member-hub-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.VAULT_PATH = path.join(root, 'vault');
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY']) delete process.env[k];
for (const d of ['vault', 'users/_system']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2 }));

const box = await import('../member-box.mjs');
const { _closeDoorForTest, doorUrl } = await import('../member-box/door.mjs');
const R = await import('./registry.mjs');
const M = await import('./members.mjs');
const G = await import('./gateway.mjs');
const L = await import('./studio-link.mjs');
const P = await import('../claude-providers.mjs');
const proxy = await import('../claude-providers-proxy.mjs');
const { providersRev } = P;
const { modelServices, modelServicesRev } = await import('../model-services.mjs');
const { contextFor, userIdentity } = await import('../identity.mjs');
const { lentKey } = await import('../principal.mjs');
await import('../../collab/claude-driver.mjs');
const { getDriver } = await import('../../collab/drivers.mjs');
const { setPolicy } = await import('../policy.mjs');
const { deleteAccount } = await import('../account-lifecycle.mjs');
const users = await import('../../users.mjs');
const { registerModelHubRoutes } = await import('../../routes/model-hub.mjs');
await import('../member-accounts/lifecycle.mjs');

// 假上游：8.8.8.8 冒充公网。Key 带 bad 的回 401
const got = [];
const up = http.createServer((req, res) => {
  const key = String(req.headers.authorization || '').replace('Bearer ', '');
  got.push({ key, url: req.url });
  req.resume().on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (key.includes('bad')) { res.statusCode = 401; res.end('{"error":{"message":"invalid key"}}'); return; }
    if (req.url.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'm-chat' }, { id: 'gpt-image-2' }] })); return; }
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'm-chat', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const dial = net.connect;
net.connect = (o, ...a) => dial.call(net, o?.host === '8.8.8.8' ? { ...o, host: '127.0.0.1', port: up.address().port, lookup: undefined } : o, ...a);
after(async () => { net.connect = dial; up.closeAllConnections(); up.close(); await G._stopGatewayForTests(); _closeDoorForTest(); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

await R.initModelHub();
await box.ensureDoor();
for (const n of ['alice', 'bob']) { await users.createUser(n, 'pw-12345-' + n, 'user'); users.setAgents(n, ['claude', 'studio']); }
const idOf = (n) => users.accountId(users.getUser(n)), A = 'u:' + idOf('alice'), B = 'u:' + idOf('bob');

let who = null;
const routes = {};
registerModelHubRoutes({ on: (m, p, fn) => { routes[m + ' ' + p.replace('/api/model-hub', '')] = fn; } }, { identify: () => who });
const api = (name, route, body = {}, query = '') => new Promise((resolve) => {
  who = name === 'admin' ? { kind: 'admin', user: null } : name === 'proxy' ? { ...userIdentity(idOf('alice')), actor: 'admin' } : userIdentity(idOf(name));   // proxy = 管理员代 alice 发的那一轮里来的
  let code = 0;
  routes[route](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {}, method: 'POST' }), { writeHead(c) { code = c; }, end(s) { resolve({ code, ...JSON.parse(s) }); } }, new URL('http://x/' + query));
});
const input = (key, extra = {}) => ({ name: '我的中转', baseUrl: 'http://8.8.8.8/v1', kind: 'openai', key, catalog: [{ id: 'm-chat', kind: 'text' }], assign: [{ id: 'm-chat', agents: ['claude', 'dimensio'] }], ...extra });
const view = (owner) => P.customModelsView(owner).map((m) => m.providerName + '/' + m.name);
/** 照 Claude 官方程序的样子经本机代理打一次 */
async function ask(owner, pid) {
  got.length = 0;
  const p = P.findProvider(pid, owner);
  const env = await proxy.providerEngineEnv({}, { provider: p || { id: pid, models: [] }, model: p?.models[0] || { id: 'm-chat' }, effort: '', owner });
  // 不进真沙箱：地址里的门照样能从本机连
  const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm-chat', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }) });
  return { status: r.status, text: await r.text(), keys: got.map((x) => x.key) };
}
const pidOf = (owner) => P.customModelsView(owner)[0]?.provider;
const files = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => { const f = path.join(d, n); return statSync(f).isDirectory() ? files(f) : [f]; }) : []);

test('沙箱没开：入口写明原因，建不了；开了就能用', async () => {
  const page = await api('alice', 'GET ');
  assert.deepEqual([page.code, page.member, page.own.ok, page.own.why, page.services], [200, true, false, 'off', []]);
  assert.match(page.own.text, /启用成员沙箱/);
  const r = await api('alice', 'POST /create', input('k-alice-1'));
  assert.deepEqual([r.code, existsSync(path.join(root, 'model-hub', 'users'))], [403, false]);
  box._forceBoxForTest(true);
  assert.equal((await api('alice', 'GET ')).own.ok, true);
});

test('各建各的：自己看得到、用得了；别人和管理员看不到、拿 id 来也当不存在；请求带的是本人的 Key', async () => {
  const hostRev = modelServicesRev(), hostSign = providersRev('admin');
  const a = await api('alice', 'POST /create', input('k-alice-1')), b = await api('bob', 'POST /create', input('k-bob-1', { name: 'Bob 的' }));
  assert.deepEqual([a.code, b.code], [200, 200], a.error || b.error);
  assert.deepEqual([view(A), view(B), view('admin')], [['我的中转/m-chat'], ['Bob 的/m-chat'], []]);
  assert.deepEqual([modelServices('claude').length, modelServicesRev(), providersRev('admin')], [0, hostRev, hostSign], '主机那边一点没动，会话不用重起');
  assert.equal((await api('admin', 'GET ')).services.length, 0);
  assert.doesNotMatch(JSON.stringify(P.customModelsView(A)), /127\.0\.0\.1/, '本机网关带着键的地址不给界面');
  assert.deepEqual(await ask(A, pidOf(A)), { status: 200, text: (await ask(A, pidOf(A))).text, keys: ['k-alice-1'] });
  assert.deepEqual((await ask(B, pidOf(B))).keys, ['k-bob-1']);
  // 别人的服务 id：接口、网关、本机代理一律当不存在
  const sid = b.service.id;
  for (const [route, body] of [['POST /update', { id: sid, patch: { name: 'x' } }], ['POST /delete', { id: sid }], ['POST /test', { id: sid, model: 'm-chat' }], ['POST /detect', { id: sid }], ['POST /line/reset', { id: sid }], ['POST /adopt', { from: 'claude', id: pidOf(B) }]]) {
    assert.equal((await api('alice', route, body)).code, 404, route);
    assert.notEqual((await api('admin', route, body)).code, 200, route);
  }
  assert.equal((await api('alice', 'GET /catalog', {}, '?id=' + sid)).code, 404);
  // 管理员代 alice 发的那一轮里来的：看不到她的，也动不了
  got.length = 0;
  for (const [route, body] of [['GET ', {}], ['POST /test', { id: a.service.id, model: 'm-chat' }], ['POST /delete', { id: a.service.id }]]) {
    const r = await api('proxy', route, body);
    assert.deepEqual([r.code, /仅限成员本人使用/.test(r.error), got.length], [403, true, 0], route);
  }
  got.length = 0;
  const say = (url) => fetch(url + '/chat/completions', { method: 'POST', body: '{"model":"m-chat","messages":[]}' }).then((r) => r.status);
  assert.equal(await say(G.gatewayUrl(sid, 'openai', A)), 404);
  assert.equal(await say(G.gatewayUrl(sid, 'openai')), 404, '主机的键也找不到成员的服务');
  assert.equal(await say(doorUrl(idOf('alice'), 'hub', `/${sid}/openai`)), 404);
  assert.equal((await ask(A, pidOf(B))).status, 400);
  assert.deepEqual(got.map((x) => x.key), []);
  assert.equal(await say(doorUrl(idOf('bob'), 'hub', `/${sid}/openai`)), 200, '沙箱里的程序从门进来，用的是自己的');
});

test('Key 加密存：不在任何明文文件里，也不出接口；主机的服务能力里也没有', async () => {
  const page = await api('alice', 'GET ');
  assert.equal(page.services[0].lines[0].keyTail, '…ce-1');
  assert.doesNotMatch(JSON.stringify(page), /k-alice-1/);
  for (const f of files(root)) assert.doesNotMatch(readFileSync(f, 'latin1'), /k-alice-1|k-bob-1/, f);
  assert.deepEqual([page.vertex, page.builtins, page.plugins, page.codexHub, page.agyHub], [null, null, [], false, false]);
  for (const route of ['POST /vertex', 'POST /prefs', 'POST /builtin', 'GET /builtins', 'GET /search', 'POST /chatgpt/login']) if (routes[route]) assert.equal((await api('alice', route)).code, 403, route);
  const id = page.services[0].id;
  assert.equal((await api('alice', 'POST /assign', { id, changes: [{ id: 'm-chat', agents: ['agy'] }] })).code, 400);
  assert.equal((await api('alice', 'POST /update', { id, patch: { members: true } })).service.members, false, '成员的服务不能共享给别人');
});

test('线路轮换和主机同一套：第一把 Key 失效自动换下一把，状态各记各的', async () => {
  const id = (await api('alice', 'GET ')).services[0].id, line = (await api('alice', 'GET ')).services[0].lines[0];
  const r = await api('alice', 'POST /update', { id, patch: { lines: [{ label: '坏的', key: 'k-bad-0000' }, { id: line.id, label: '好的' }] } });
  assert.equal(r.code, 200, r.error);
  assert.deepEqual((await ask(A, pidOf(A))).keys, ['k-bad-0000', 'k-alice-1']);
  assert.deepEqual((await ask(A, pidOf(A))).keys, ['k-alice-1'], '坏的那把冷却着，不再试');
  const lines = (await api('alice', 'GET ')).services[0].lines;
  assert.deepEqual(lines.map((l) => [l.label, l.state.fail, l.state.coolUntil > Date.now()]), [['坏的', 1, true], ['好的', 0, false]]);
  await api('alice', 'POST /line/reset', { id, lineId: lines[0].id });
  assert.deepEqual((await ask(A, pidOf(A))).keys, ['k-bad-0000', 'k-alice-1']);
});

test('只连公网：存、识别、测试、真请求都拦，不会替他去连本机', async () => {
  const inner = `http://127.0.0.1:${up.address().port}/v1`;
  got.length = 0;
  for (const [route, body] of [['POST /create', input('k', { baseUrl: inner })], ['POST /detect', { draft: { baseUrl: inner, key: 'k' } }], ['POST /detect', { draft: { baseUrl: 'http://169.254.169.254/latest', key: 'k' } }],
    ['POST /update', { id: (await api('alice', 'GET ')).services[0].id, patch: { lines: [{ label: 'x', key: 'k', baseUrl: inner }] } }]]) {
    const r = await api('alice', route, body);
    assert.equal(r.code, 400, route); assert.match(r.error, /内网或本机地址/, route);
  }
  const t = await api('alice', 'POST /test', { draft: { kind: 'openai', baseUrl: inner, line: { key: 'k' } }, model: 'm-chat' });
  assert.equal(t.result.ok, false);
  assert.equal(got.length, 0);
  // 登记里已经是内网地址的（旧数据、手改过文件）：发请求那一刻仍然拦
  const hub = M.memberHub(B), s = hub.createHubService({ name: '内网', kind: 'openai', baseUrl: inner, lines: [{ key: 'k-in' }], models: ['m-chat'], agents: ['claude'] });
  const r = await fetch(G.gatewayUrl(s.id, 'openai', B) + '/chat/completions', { method: 'POST', body: '{"model":"m-chat","messages":[]}' });
  assert.deepEqual([r.status, got.length], [502, 0]);
  hub.deleteHubV2(s.id);
});

test('服主停用「自己的 API Key」：不发布、网关不认、接口只收删除；重新打开原样恢复', async () => {
  const pid = pidOf(A), sid = (await api('alice', 'GET ')).services[0].id;
  const model = P.customModelId(pid, 'm-chat'), offered = (ctx) => getDriver('claude').models(ctx).models.map((m) => m.id).includes(model), alice = contextFor(userIdentity(idOf('alice')));
  assert.deepEqual([offered(alice), offered(contextFor({ ...userIdentity(idOf('alice')), actor: 'admin' }))], [true, false], '给别的 agent 挑的清单：本人的有，代发的没有');
  assert.match(P.customClosedReason(model, lentKey(A)), /仅限成员本人使用/);
  setPolicy({ member: { ownKeys: false } });
  assert.deepEqual([view(A), offered(alice)], [[], false]);
  const no = await ask(A, pid);
  assert.deepEqual([no.status, /管理员已停用成员自己的 API Key/.test(no.text), got.length], [400, true, 0], '说得清为什么，不说服务没了');
  assert.equal(P.customClosedReason(P.customModelId('p-0123456789', 'm-chat'), A), '');
  assert.equal((await fetch(G.gatewayUrl(sid, 'openai', A) + '/chat/completions', { method: 'POST', body: '{}' })).status, 404);
  const page = await api('alice', 'GET ');
  assert.deepEqual([page.own.why, page.services.length], ['disabled', 1]);
  for (const route of ['POST /create', 'POST /update', 'POST /test', 'POST /detect', 'POST /assign', 'POST /models', 'POST /balance', 'POST /adopt']) assert.equal((await api('alice', route, { id: sid })).code, 403, route);
  assert.equal((await api('bob', 'POST /delete', { id: (await api('bob', 'GET ')).services[0].id })).code, 200, '关着也能删');
  setPolicy({ member: { ownKeys: true } });
  assert.deepEqual(view(A), ['我的中转/m-chat']);
  assert.equal((await ask(A, pid)).status, 200);
});

test('媒体模型进他自己的 Media Studio；老的自定义服务能收进来，Key 照抄', async () => {
  const store = {};
  L._setStudioBridgeForTests((owner) => ({
    dialectFor: () => ({ dialect: 'openai', preset: 'openai-compat', kinds: ['image'], baseUrl: '' }),
    list: () => Object.values(store[owner] || {}), detect: async () => ({ dialect: 'openai', kinds: ['image'], models: [] }),
    upsert: (x) => { (store[owner] ||= {})[x.hubRef] = x; return { id: 'p-' + x.hubRef.slice(2), dialect: 'openai', skipped: [] }; },
    remove: (ref) => { delete store[owner]?.[ref]; }, release() {},
  }));
  try {
    const r = await api('alice', 'POST /create', input('k-media-1', { name: '带图', catalog: [{ id: 'gpt-image-2', kind: 'image' }], assign: [{ id: 'gpt-image-2', agents: ['studio'] }] }));
    assert.equal(r.code, 200, r.error);
    assert.deepEqual([Object.keys(store), Object.values(store[A])[0].apiKey, Object.values(store[A])[0].shared], [[A], 'k-media-1', false]);
    await api('alice', 'POST /delete', { id: r.service.id });
    assert.deepEqual(store[A], {});
    const old = P.createProvider({ name: '老服务', protocol: 'openai', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-old-1', models: [{ id: 'm-old', enabled: true }] }, A);
    assert.deepEqual((await api('alice', 'GET ')).claude.map((p) => p.name), ['老服务']);
    const ad = await api('alice', 'POST /adopt', { from: 'claude', id: old.id });
    assert.equal(ad.code, 200, ad.error);
    assert.deepEqual([ad.service.models[0].agents, (await api('alice', 'GET ')).dimensio], [['claude'], null], '他用不上 dimensio：不替他勾，也不出这个去向');
    assert.deepEqual((await api('alice', 'GET ')).claude, []);
    assert.equal(M.memberHub(A)._hubKeyForTests(ad.service.id, ad.service.lines[0].id), 'k-old-1');
    // 删掉它：当初并进来的原件连同 Key 一起没，不留一份他看不到、也删不掉的
    assert.equal(P.providerKey(old.id, A), 'k-old-1', '原件还留着给老会话用');
    assert.equal((await api('alice', 'POST /delete', { id: ad.service.id })).code, 200);
    assert.deepEqual([P.getProvider(old.id, A), P.providerKey(old.id, A), (await api('alice', 'GET ')).claude], [null, '', []]);
    // 并过去的那一份已经不在了的老记录：原件照样列出来
    const lost = P.createProvider({ name: '落单的', protocol: 'openai', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-old-2', models: [{ id: 'm-old', enabled: true }] }, A);
    M.memberHub(A).markMigrated('claude', lost.id, 'h-00000000');
    assert.deepEqual((await api('alice', 'GET ')).claude.map((p) => p.name), ['落单的']);
    P.deleteProvider(lost.id, A);
  } finally { L._setStudioBridgeForTests(undefined); }
});

test('删号：登记、目录、Key 一起没，网关的键作废', async () => {
  const sid = (await api('alice', 'GET ')).services[0].id, url = G.gatewayUrl(sid, 'openai', A), id = idOf('alice');
  await deleteAccount('alice', { mode: 'archive' });
  assert.equal(existsSync(path.join(root, 'model-hub', 'users', id)), false);
  assert.equal(existsSync(path.join(root, 'users', '_system', 'member-accounts', id)), false);
  assert.equal((await fetch(url + '/chat/completions', { method: 'POST', body: '{}' })).status, 404);
  assert.equal(files(path.join(root, 'users', '_archive')).some((f) => /model-hub/.test(f)), false);
});

test('数人与关沙箱：存着模型中心 Key 的也算在内；关掉沙箱时 Key 一并删掉，登记留着、显示缺少 Key', async () => {
  const { ownKeyHolders } = await import('../own-keys-holders.mjs');
  const own = await import('../member-accounts.mjs');
  assert.deepEqual([ownKeyHolders(), own.membersWithOwn()], [0, 0]);
  const r = await api('bob', 'POST /create', input('k-bob-2'));
  assert.equal(r.code, 200, r.error);
  assert.deepEqual([ownKeyHolders(), own.membersWithOwn()], [1, 1]);
  own.dropAllMembers();
  const line = (await api('bob', 'GET ')).services[0].lines[0];
  assert.deepEqual([line.hasKey, own.membersWithOwn()], [false, 0]);
});
