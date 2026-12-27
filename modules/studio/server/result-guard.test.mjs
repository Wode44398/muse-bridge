// 上游在结果里回的地址（成片、跳转）归谁管：
//   · 成员自己填的服务：一律只连公网；
//   · 成员在用管理员共享的服务：管理员配的那个主机和端口照常（本机、局域网里的中转站都算），回到别的内网地址就不取；
//   · 管理员自己用：和以前一样，不加限制。
// 真适配器 + 本机假上游。「公网」用 8.8.8.8 冒充：连它落到假中转站。
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-result-guard-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_VERTEX_RELAY = '';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio';
for (const k of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY']) delete process.env[k];   // 跑测试的终端自己可能挂着代理
mkdirSync(path.join(tmp, 'vault'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
  port: 18996, token: 'test-token-not-real', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true },
  policy: { quota: {}, maxUserTurns: 0, maxParallelPerUser: 0, maxRoutinesPerUser: 0, member: { media: true, video: true } },
}));

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
const P = await import('./providers.mjs');
const jobs = await import('./jobs.mjs');
const { providerLog } = await import('./log.mjs');
const { generateOpenRouterImage } = await import('./adapters/openrouter-image.mjs');
const { publicDispatcher } = await import('@bridge/core/runtime/public-net.mjs');
const media = await import('@bridge/core/vertex-media.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { writeConfig } = await import('./model-config/index.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const users = await import('@bridge/core/users.mjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MODEL = 'some-image-model';
const admin = contextFor({ kind: 'admin' });
let bob, relay, other, relayAt, otherAt;
let answer = '', submits = 0;          // 假中转站这次在结果里回哪个地址、收到过几次提交
const seen = [];          // 「别的内网服务」收到过的请求
const listen = (fn) => new Promise((r) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => r(s)); });
const realConnect = net.connect;

before(async () => {
  await users.createUser('bob', 'password123', 'user'); users.setAgents('bob', ['claude', 'studio']);
  bob = contextFor(userIdentity('bob'));
  other = await listen((req, res) => { seen.push(req.url); res.setHeader('content-type', 'image/png'); res.end(PNG); });
  relay = await listen((req, res) => {
    if (req.url.startsWith('/to?')) { res.writeHead(302, { location: decodeURIComponent(req.url.slice(4)) }); res.end(); return; }
    if (req.url.startsWith('/files/')) { res.setHeader('content-type', 'image/png'); res.end(PNG); return; }
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/submit')) submits += 1;
    req.resume().on('end', () => res.end(JSON.stringify({ id: 't-1', data: [{ url: answer, state: 'ok' }] })));
  });
  relayAt = `http://127.0.0.1:${relay.address().port}`;
  otherAt = `http://127.0.0.1:${other.address().port}`;
  mock.method(net, 'connect', (o, ...rest) => realConnect.call(net, o?.host === '8.8.8.8' ? { ...o, host: '127.0.0.1', port: relay.address().port, lookup: undefined } : o, ...rest));
});
after(() => { mock.restoreAll(); for (const s of [relay, other]) { s.closeAllConnections(); s.close(); } });

const service = (owner, baseUrl, shared = false) => P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '中转站', baseUrl, apiKey: 'k-000000', shared, retries: 0,
  models: [{ id: MODEL, kind: 'image' }] }, owner).id;
async function run(ctx, id, url) {
  answer = url; seen.length = 0;
  const { job, done } = jobs.startJob(ctx, { kind: 'image', key: `${id}/${MODEL}`, prompt: 'x' });
  const r = await done;
  return { ...r, id: job.id, bytes: r.result?.[0]?.id ? media.get(r.result[0].id, ctx.media) : null };
}
const to = (url) => 'http://8.8.8.8/to?' + encodeURIComponent(url);

test('成员自己的服务：结果地址或跳转落在本机、内网，不取，也说得清原因', async () => {
  const id = service(bob.key, 'http://8.8.8.8/v1');
  assert.equal((await run(bob, id, 'http://8.8.8.8/files/a.png')).state, 'done', '公网的照常');
  assert.equal((await run(bob, id, to('http://8.8.8.8/files/a.png'))).state, 'done', '跳到公网的照常');
  for (const url of [`${otherAt}/a.png`, to(`${otherAt}/a.png`), 'http://169.254.169.254/latest/meta-data/']) {
    const r = await run(bob, id, url);
    assert.equal(r.state, 'error', url);
    assert.match(r.error, /内网或本机地址/, url);
    assert.deepEqual([r.result?.length || 0, seen.length], [0, 0], url);
  }
  P.deleteProvider(id, bob.key);
});

test('成员用管理员共享的服务：管理员配的那个地址照常出图，回到别的内网地址不取，报错不带地址', async () => {
  const id = service('admin', `${relayAt}/v1`, true);
  assert.equal((await run(bob, id, `${relayAt}/files/a.png`)).state, 'done', '本机、局域网里的中转站照常');
  assert.equal((await run(bob, id, `${relayAt}/to?` + encodeURIComponent(`${relayAt}/files/a.png`))).state, 'done');
  assert.equal((await run(bob, id, 'http://8.8.8.8/files/a.png')).state, 'done', '公网的结果照常');
  for (const url of [`${otherAt}/a.png`, `${relayAt}/to?` + encodeURIComponent(`${otherAt}/a.png`), `http://localhost:${other.address().port}/a.png`]) {
    const r = await run(bob, id, url);
    assert.equal(r.state, 'error', url);
    assert.equal(seen.length, 0, url);
    assert.ok(!/127\.0\.0\.1|localhost/.test(r.error), r.error);
    assert.match(providerLog('admin', id)[0].error, /127\.0\.0\.1|localhost/, '管理员的调用日志写明是哪个地址');
  }
  P.deleteProvider(id, 'admin');
});

test('要轮询的任务：结果地址被拦以后，管理员改好地址就能接着查，不用重新生成', async () => {
  const id = service('admin', `${relayAt}/v1`, true);
  writeConfig('admin', { key: `${id}/${MODEL}`, recipe: { submit: { method: 'POST', path: '/submit', body: { prompt: '{{prompt}}' } },
    poll: { method: 'GET', path: '/poll', status: '$.data[0].state', done: ['ok'], intervalSec: 1 }, result: { from: 'poll', url: '$.data[0].url' } } });
  jobs._setJobPollForTests({ pollMs: 1 });
  const r = await run(bob, id, `${otherAt}/a.png`);
  assert.deepEqual([r.state, r.resumable, seen.length], ['error', true, 0]);
  answer = `${relayAt}/files/a.png`;
  submits = 0;
  jobs.resumeJob(bob, r.id);
  assert.equal((await jobs._jobDoneForTests(r.id)).state, 'done');
  assert.equal(submits, 0);
  jobs._setJobPollForTests({});
  P.deleteProvider(id, 'admin');
});

test('OpenRouter 那条自己发请求的路：被拦时说的是同一句话', async () => {
  await assert.rejects(generateOpenRouterImage({ model: 'x', prompt: 'x', apiKey: 'k', baseUrl: otherAt, dispatcher: publicDispatcher() }), /内网或本机地址/);
});

test('管理员自己用：本机、局域网里的服务和结果地址都照旧', async () => {
  const id = service('admin', `${relayAt}/v1`);
  for (const url of [`${relayAt}/files/a.png`, `${otherAt}/a.png`, `${relayAt}/to?` + encodeURIComponent(`${otherAt}/b.png`)]) assert.equal((await run(admin, id, url)).state, 'done', url);
  P.deleteProvider(id, 'admin');
});

test('共享的本机图像模型：成员照常出图', async () => {
  const local = await listen((req, res) => {
    res.setHeader('content-type', 'application/json');
    req.resume().on('end', () => res.end(JSON.stringify(req.url.endsWith('/health') ? { service: 'bridge-qwen-image', state: 'ready' }
      : { service: 'bridge-qwen-image', images: [{ image: PNG.toString('base64'), mime: 'image/png', width: 1, height: 1 }] })));
  });
  const plug = provideModelService('local-models', '本机模型', { id: 'image', name: '本机模型', protocol: 'openai', baseUrl: `http://127.0.0.1:${local.address().port}`, apiKey: 'k', agents: [],
    takeover: { studio: 'local' }, models: [{ id: 'qwen-image-2.1-local', local: true }] });
  const p = P.createProvider({ dialect: 'local', name: '本机', shared: true, models: [{ id: 'qwen-image-2.1-local', kind: 'image' }] }, 'admin');
  try {
    const r = await jobs.startJob(bob, { kind: 'image', key: `${p.id}/qwen-image-2.1-local`, prompt: 'x' }).done;
    assert.equal(r.state, 'done', r.error);
  } finally { plug.dispose(); P.deleteProvider(p.id, 'admin'); local.closeAllConnections(); local.close(); }
});
