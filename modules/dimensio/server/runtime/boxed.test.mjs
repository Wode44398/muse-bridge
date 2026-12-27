// 成员的 dimensio 在沙箱里要用的两扇门与模型清单（boxed.mjs）。真沙箱只有 Linux 上有，这里照沙箱里的样子拼环境、真起一个
// dimensio 进程，走一遍「dimensio → 门 → 假上游」：手里没有任何厂商 Key，服务器共享的和他自己的各走各的，用量当场记。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'dim-boxed-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const body = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
// 假的 bridge（门往回转的那一头）与假上游；上游回一段流式回答，末尾带用量
const back = [], bridge = await listen(async (req, res) => { back.push([req.method, req.url, req.headers.authorization, await body(req)]); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
const got = [];
let answer = null;
const up = await listen(async (req, res) => {
  const text = await body(req);
  got.push({ url: req.url, auth: req.headers.authorization || req.headers['x-api-key'], model: (() => { try { return JSON.parse(text).model; } catch { return ''; } })() });
  if (answer) return answer(res);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '收到' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 7 } })}\n\ndata: [DONE]\n\n`);
});
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), PORT: String(bridge.address().port), BRIDGE_MODULES_SKIP: 'codex,agy,studio,dimensio' });
for (const k of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY']) delete process.env[k];
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), outboundProxy: 'off', features: { multiUser: true }, defaultsVersion: 2, memberBox: { enabled: true } }));

const users = await import('@bridge/core/users.mjs');
const { _forceBoxForTest, doorUrl, ensureDoor } = await import('@bridge/core/runtime/member-box.mjs');
const { provideModelService, serviceHash } = await import('@bridge/core/runtime/model-services.mjs');
const { holdShared } = await import('@bridge/core/runtime/member-accounts/lease.mjs');
const { tokenMeter } = await import('@bridge/core/runtime/member-accounts/meter.mjs');
const { mintAgentDeviceToken } = await import('@bridge/core/runtime/agent-device-token.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const { harnessDir } = await import('../harness-dir.mjs');
const { CORE_REGISTER_URL } = await import('@bridge/core/modules/core-resolve.mjs');
const B = await import('./boxed.mjs');

_forceBoxForTest(true);
await ensureDoor();
for (const n of ['alice', 'bob']) { await users.createUser(n, 'pw-12345-' + n, 'user'); users.setAgents(n, ['claude', 'dimensio']); }
const alice = users.accountId(users.getUser('alice')), bob = users.accountId(users.getUser('bob'));
const base = `http://127.0.0.1:${up.address().port}`;
const lent = { id: 'lent', name: '共享的', protocol: 'openai', baseUrl: base + '/k1/v1', apiKey: 'sk-host-0001', agents: ['dimensio'], members: true, models: ['m-1'], upstream: 'llm.corp.internal' };
provideModelService('t', '测试', lent);
provideModelService('t', '测试', { ...lent, id: 'private', name: '没共享的', baseUrl: base + '/k2/v1', apiKey: 'sk-host-0002', members: false });
provideModelService('t', '测试', { ...lent, id: 'claudish', protocol: 'anthropic', baseUrl: base + '/k3', apiKey: 'sk-host-0003', upstream: 'api.anthropic.com' });
provideModelService('t', '测试', { ...lent, id: 'mine', name: '甲自己的', baseUrl: base + '/gwkey/h-1/openai', apiKey: 'sk-alice-01', members: false }, { owner: 'u:' + alice });
const idOf = (sid) => 'custom-' + serviceHash('t', sid, 8);
const children = [];
after(() => { for (const c of children) c.kill(); for (const s of [bridge, up]) { s.closeAllConnections(); s.close(); } setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

const ask = (id, sid, { route = '/chat/completions', model = 'm-1', method = 'POST', headers = {} } = {}) => fetch(doorUrl(id, 'models', `/${idOf(sid)}${route}`), { method, headers: { 'content-type': 'application/json', authorization: 'Bearer door', ...headers }, ...(method === 'POST' ? { body: JSON.stringify({ model, messages: [], stream: true }) } : {}) });
const spent = () => users.usageWindow(alice).today.tokens;

test('清单：服务器共享的与他自己的都在，地址都是门、不带 Key；没共享的、别人的不在；认不出的上游主机不写', () => {
  const list = B.boxedProviders(alice).providers, text = JSON.stringify(list);
  assert.deepEqual(list.map((p) => [p.name, p.own === true, p.apiKey]), [['共享的', false, 'door'], ['共享的', false, 'door'], ['甲自己的', true, 'door']]);
  for (const p of list) assert.ok(p.baseUrl.startsWith(doorUrl(alice, '').slice(0, -1)), p.baseUrl);
  assert.doesNotMatch(text, /sk-|gwkey|corp\.internal|没共享的/);
  assert.equal(list[1].upstream, 'api.anthropic.com');
  assert.deepEqual(B.boxedProviders(bob).providers.map((p) => p.name), ['共享的', '共享的']);
});

test('models 这扇门：dimensio 开着、还共享着、型号在册、额度够才代发；Key 由服务端填，用了多少当场记', async () => {
  assert.equal((await ask(alice, 'lent')).status, 403, '没有 dimensio 在跑');
  const free = holdShared(alice);
  try {
    const n = spent(), r = await ask(alice, 'lent', { headers: { 'x-bridge-agent': 'claude' } });
    assert.equal(r.status, 200);
    assert.match(await r.text(), /收到/);
    assert.deepEqual(got.splice(0), [{ url: '/k1/v1/chat/completions', auth: 'Bearer sk-host-0001', model: 'm-1' }]);
    assert.equal(spent() - n, 107);
    for (const [why, id, sid, o] of [['没共享', alice, 'private'], ['别人自己的', bob, 'mine'], ['别的接口', alice, 'lent', { route: '/files' }], ['往上爬', alice, 'lent', { route: '/%2e%2e/%2e%2e/k2/v1/chat/completions' }],
      ['读', alice, 'lent', { route: '/chat/completions', method: 'GET' }], ['批处理', alice, 'claudish', { route: '/v1/messages/batches' }]]) assert.equal((await ask(id, sid, o)).status, 404, why);
    assert.equal((await ask(alice, 'lent', { model: 'm-secret' })).status, 403);
    assert.equal((await ask(bob, 'lent')).status, 403, '别人的 dimensio 开着不算数');
    assert.deepEqual(got, []);
    // Anthropic 的地址带不带 /v1 都拼得对
    const v1 = provideModelService('t', '测试', { ...lent, id: 'claudish-v1', protocol: 'anthropic', baseUrl: base + '/k4/v1' });
    for (const sid of ['claudish', 'claudish-v1']) await (await ask(alice, sid, { route: '/v1/messages' })).text();
    v1.dispose();
    assert.deepEqual(got.splice(0).map((x) => x.url), ['/k3/v1/messages', '/k4/v1/messages']);

    // 上游报错：状态码照给，地址与主机名不给
    answer = (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `limited at ${base}/k1 on llm.corp.internal` })); };
    const bad = await ask(alice, 'lent'), text = await bad.text();
    assert.equal(bad.status, 429);
    assert.doesNotMatch(text, /corp\.internal|127\.0\.0\.1/);
    // 上游不报用量：按收发的正文估，不能当没花
    answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(400) } }] })}\n\n`); };
    const m = spent();
    await (await ask(alice, 'lent')).text();
    assert.ok(spent() - m >= 100, String(spent() - m));
    answer = null; got.length = 0;

    setPolicy({ quota: { dayCostUsd: 1 } });
    users.addSpend(alice, { tokens: 0, costUsd: 2 });
    const over = await ask(alice, 'lent');
    assert.deepEqual([over.status, /今日额度已用尽/.test(await over.text()), got.length], [403, true, 0]);
    setPolicy({ quota: { dayCostUsd: 0 } });
  } finally { free(); answer = null; got.length = 0; }
});

test('用量读法：三种接口的流式与整段都读得到；断在半路按已经输出的算', () => {
  const run = (sse, sent, ...parts) => { const t = tokenMeter({ sse, sent }); for (const p of parts) t.feed(Buffer.from(p)); return t.total(); };
  const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
  assert.equal(run(true, 9, ev({ type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 3 } } }), ev({ type: 'message_delta', usage: { output_tokens: 20 } })), 120);
  assert.equal(run(true, 9, ev({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 3 } } }), ev({ delta: { text: 'y'.repeat(80) } })), 30, '没等到末尾那条');
  assert.equal(run(true, 9, ev({ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }), ev({ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6, thoughtsTokenCount: 4 } })), 15);
  assert.equal(run(false, 9, '{"choices":[{"message":{"content":"ok"}}],\n "usage":', '{"prompt_tokens":8,"completion_tokens":2}}'), 10);
  assert.equal(run(false, 40, '{"choices":[{"message":{"content":"' + 'z'.repeat(40) + '"}}]}'), 20);
  assert.equal(run(false, 0, '{"choices":[{"message":{"content":"' + 'z'.repeat(12 << 20) + '"}}],"usage":{"prompt_tokens":8,"completion_tokens":2}}'), 10, '一段十几兆的也读得完');
  assert.equal(run(false, 0, '{"choices":[{"message":{"content":"' + 'z'.repeat(40)), 19, '断在半路：没有完整的 JSON，照收到的字节数算');
});

test('bridge 这扇门：只通同机实例的那两类接口，凭据得是他本人的', async () => {
  const go = (id, p, token) => fetch(doorUrl(id, 'bridge', p), { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' });
  const mine = mintAgentDeviceToken(alice, 'dimensio'), his = mintAgentDeviceToken(bob, 'dimensio');
  assert.equal((await go(alice, '/api/internal/devices?by=dimensio', mine)).status, 200);
  assert.equal((await go(alice, '/agent/manual/%E8%B4%A6%E5%8F%B7', mine)).status, 200);
  assert.deepEqual(back.splice(0).map((x) => [x[1], x[2] === 'Bearer ' + mine]), [['/api/internal/devices?by=dimensio', true], ['/agent/manual/%E8%B4%A6%E5%8F%B7', true]]);
  for (const [p, t] of [['/api/internal/devices', his], ['/api/internal/devices', ''], ['/api/admin/users', mine], ['/agent/../api/admin/users', mine], ['/agent/%2e%2e/api/admin/users', mine], ['/api/auth', mine]]) assert.equal((await go(alice, p, t)).status, 404, p);
  // 管理员对他关掉了 dimensio：手里的凭据当场不作数
  users.setAgents('alice', ['claude']);
  assert.equal((await go(alice, '/api/internal/devices', mine)).status, 404);
  users.setAgents('alice', ['claude', 'dimensio']);
  assert.deepEqual(back, []);
});

test('真起一个 dimensio 走一遍：手里没有厂商 Key，用服务器共享的一轮跑得通，账本记着花的是服务器的', { timeout: 60_000 }, async () => {
  const dir = path.join(root, 'inst'), list = path.join(root, 'list');
  for (const d of [dir, list, path.join(dir, 'ws')]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(list, 'plugin-providers.json'), JSON.stringify(B.boxedProviders(alice)));
  const probe = net.createServer(); await new Promise((r) => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise((r) => probe.close(r));
  const vars = B.boxedVars(alice);
  assert.equal(vars.HARNESS_ENV_FILE, '/dev/null');
  assert.doesNotMatch(JSON.stringify(vars), /sk-/);
  const token = 'tok-' + 'a'.repeat(40);
  const child = spawn(process.execPath, ['--import', CORE_REGISTER_URL, 'server/index.ts'], { cwd: harnessDir(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '', TEMP: os.tmpdir(), TMP: os.tmpdir(), ...vars, PORT: String(port), DIMENSIO_HOST: '127.0.0.1', DIMENSIO_INTERNAL_TOKEN: token, DIMENSIO_TENANT: '1', DIMENSIO_OWN_KEYS: '1',
    HARNESS_ENV_FILE: path.join(root, 'none.env'), DIMENSIO_SHARED_PROVIDERS_DIR: list, DIMENSIO_DATA_DIR: dir, WORKSPACE_DIR: path.join(dir, 'ws'), PROJECTS_ROOT: path.join(dir, 'ws'), DIMENSIO_QUICK_ROOT: path.join(dir, 'quick'), DIMENSIO_GLOBAL_GUIDE: path.join(dir, 'GUIDE.md'),
  } });
  children.push(child);
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const call = async (p, b) => { const r = await fetch(`http://127.0.0.1:${port}/api${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-dimensio-internal-token': token, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); const t = await r.text(); return { status: r.status, text: t, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
  for (let i = 0; ; i++) { try { if ((await call('/info')).status === 200) break; } catch {} if (i > 200) throw new Error('没起来：' + log.slice(-800)); await new Promise((r) => setTimeout(r, 100)); }
  const info = (await call('/info')).json;
  assert.deepEqual(info.catalog.filter((p) => p.custom).map((p) => p.name), ['共享的', '共享的', '甲自己的']);
  assert.deepEqual(Object.entries(info.providers).filter(([k, v]) => v && !k.startsWith('custom-')), [], '一家厂商的 Key 都没有');
  const free = holdShared(alice);
  try {
    const n = spent(), r = await call('/run', { message: '你好', config: { provider: idOf('lent'), model: 'm-1' } });
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.match(r.text, /收到/);
    assert.ok(got.length && got.every((x) => x.auth === 'Bearer sk-host-0001' && x.url === '/k1/v1/chat/completions'), JSON.stringify(got));
    assert.ok(spent() - n >= 107);
    const sid = /"sessionId":"([^"]+)"/.exec(r.text)?.[1];
    let rec = null;
    for (let i = 0; i < 50 && !rec?.usage; i++) { try { rec = JSON.parse(readFileSync(path.join(dir, 'sessions', sid + '.json'), 'utf8')); } catch {} await new Promise((x) => setTimeout(x, 100)); }
    assert.deepEqual([...new Set(Object.values(rec.usage).map((x) => x.src))], ['shared']);
  } finally { free(); }
});
