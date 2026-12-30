// 本机图像模型被「本机模型」插件接管（12-04 第二轮契约 §2）：model-services 里有服务声明 takeover: { studio: 'local' } 时，
// 状态与生成改打插件地址（按 baseUrl 拼路径、带插件 Key 与 x-bridge-agent: studio）；unloaded 当可用、生成不先查 ready、
// 排队 / 加载的阶段带进进度；启停与部署参数回 409；服务撤掉后退回老路（本机 PORT + runtime.key），老路行为不变。
// 两个假 HTTP 服务：一个扮插件的图像路由、一个扮 Studio 自己起的 Python（老路）。不起真模型、不碰真数据根。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// 假服务：记下每个请求（方法、路径、头、正文），按 handler 回包
function fakeServer(handler) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      const [code, out, delay] = await handler(req, body);
      const send = () => { res.writeHead(code, { 'Content-Type': typeof out === 'string' ? 'text/html' : 'application/json' }); res.end(typeof out === 'string' ? out : JSON.stringify(out)); };
      if (delay) setTimeout(send, delay); else send();
    });
  });
  // unref：不让假服务拖住进程（node:test 等事件循环空了才跑 after）
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { srv.unref(); resolve({ srv, calls, port: srv.address().port }); }));
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-local-image-takeover-'));
const home = path.join(tmp, 'home');
mkdirSync(home, { recursive: true });
writeFileSync(path.join(home, 'runtime.key'), 'self-key-123');

// 老路的假 Python：/health 回 ready
const self = await fakeServer(async (req) => (req.url === '/health'
  ? [200, { service: 'bridge-qwen-image', state: 'off-test', pid: 1, step: 0, steps: 0, phase: 'idle', settings: { dtype: 'bfloat16' } }]
  : [404, { error: 'nope' }]));
// 插件的图像路由：行为由 plugin.reply 决定
const plugin = { health: null, generate: null };
const plug = await fakeServer(async (req, body) => {
  if (req.url === '/image/qwen-image-2.1-local/health') return plugin.health();
  if (req.url === '/image/qwen-image-2.1-local/generate') return plugin.generate(body);
  return [404, { error: 'no route' }];
});

process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_LOCAL_IMAGE_HOME = home;
process.env.BRIDGE_LOCAL_IMAGE_PORT = String(self.port);

const S = await import('@bridge/core/runtime/model-services.mjs');
const L = await import('./local-image.mjs');
const { localAdapter } = await import('./local.mjs');
const { registerLocalImageRoutes } = await import('../routes/local-image.mjs');

after(async () => {
  // 客户端走默认的 keep-alive 连接池：先掐掉连接，不然 close 一直等
  for (const x of [self, plug]) { x.srv.closeAllConnections(); await new Promise((r) => x.srv.close(r)); }
  // 临时数据根不删：在这里删会让进程退不掉（疑是核心对数据根的后台监听，没细查；同仓库别的测试也留着临时目录）
});

const provide = () => S.provideModelService('local-models', '本机模型', {
  id: 'image', name: '本机模型 · 图像', protocol: 'openai', baseUrl: `http://127.0.0.1:${plug.port}/image/qwen-image-2.1-local`,
  apiKey: 'plugin-route-key', authStyle: 'bearer', agents: [], takeover: { studio: 'local' },
  models: [{ id: 'qwen-image-2.1-local', label: 'Qwen Image 2.1', local: true, loaded: false }],
});
const MANAGED = { pluginId: 'local-models', pluginName: '本机模型' };

function response() {
  return { code: 0, body: '', headersSent: false, writableEnded: false,
    writeHead(code) { this.code = code; this.headersSent = true; },
    end(body = '') { this.body += body; this.writableEnded = true; },
    write(body) { this.body += body; },
  };
}
function routes() {
  const list = [];
  registerLocalImageRoutes({ on: (method, p, handler) => list.push({ method, path: p, handler }) }, { identify: (req) => req.identity });
  return Object.fromEntries(list.map((r) => [r.path.split('/').pop(), r.handler]));
}
const admin = { identity: { kind: 'admin', user: null }, on() {}, headers: {} };

test('没接管：老路照旧——打本机 PORT 的 /health、Key 读 runtime.key、不带 x-bridge-agent、没有 managedBy；生成前先查 ready，提示语不再指向「本机部署」', async () => {
  assert.equal(L.localImageManagedBy(), null);
  const n = self.calls.length;
  const s = await L.localImageStatus();
  const c = self.calls.at(-1);
  assert.equal(self.calls.length, n + 1);
  assert.equal(c.url, '/health');
  assert.equal(c.headers.authorization, 'Bearer self-key-123');
  assert.equal(c.headers['x-bridge-agent'], undefined);
  assert.equal(s.installed, false, '没有 venv 与权重 = 没装');
  assert.equal(s.state, 'off-test');
  assert.equal(s.endpoint, `http://127.0.0.1:${self.port}`);
  assert.equal(s.port, self.port);
  assert.equal(s.home, home);
  assert.equal('managedBy' in s, false);
  await assert.rejects(() => L.generateLocalImage({ prompt: 'x', imageSize: '1K', steps: 1 }), (e) => {
    assert.doesNotMatch(e.message, /本机部署/);
    return true;
  });
  await assert.rejects(() => localAdapter.test(), /本机尚未安装模型/);
});

test('接管：status 打插件地址（带路径前缀）、带插件 Key 与 x-bridge-agent: studio；unloaded 当可用，installed 恒真、带 managedBy', async () => {
  const svc = provide();
  try {
    assert.deepEqual(L.localImageManagedBy(), MANAGED);
    plugin.health = () => [200, { service: 'bridge-qwen-image', state: 'unloaded', phase: 'idle', managed: 'local-models' }];
    const selfBefore = self.calls.length;
    const s = await L.localImageStatus();
    assert.equal(self.calls.length, selfBefore, '老路的 Python 一次都没被打');
    const c = plug.calls.at(-1);
    assert.equal(c.method, 'GET');
    assert.equal(c.url, '/image/qwen-image-2.1-local/health');
    assert.equal(c.headers.authorization, 'Bearer plugin-route-key');
    assert.equal(c.headers['x-bridge-agent'], 'studio');
    assert.equal(s.installed, true);
    assert.equal(s.localInstalled, false, '本机自带那套文件仍按真实情况报');
    assert.equal(s.state, 'unloaded');
    assert.deepEqual(s.managedBy, MANAGED);
    assert.equal('managed' in s, false);
    assert.match((await localAdapter.test()).detail, /生成时自动加载/);

    // 排队 / 加载：state starting + phase queued | loading，带 pct、note
    plugin.health = () => [200, { service: 'bridge-qwen-image', state: 'starting', phase: 'queued', pct: 0, step: 0, steps: 0, note: '等 Qwen3.8 这一轮说完' }];
    const q = await L.localImageStatus();
    assert.equal(q.state, 'starting'); assert.equal(q.phase, 'queued'); assert.equal(q.note, '等 Qwen3.8 这一轮说完');
    assert.match((await localAdapter.test()).detail, /排队等显卡/);
    // 回的不是本机图像服务 / 插件不应答：state error，说清是插件
    plugin.health = () => [200, { service: 'something-else' }];
    const bad = await L.localImageStatus();
    assert.equal(bad.state, 'error');
    assert.match(bad.error, /「本机模型」插件没有应答/);
    await assert.rejects(() => localAdapter.test(), /插件没有应答/);
  } finally { svc.dispose(); }
});

test('接管：生成不先查 ready（插件回 unloaded 也直接 POST /generate），进度带上排队 / 加载阶段与 pct；结果照常解出', async () => {
  const svc = provide();
  try {
    let healthHits = 0;
    plugin.health = () => { healthHits++; return [200, { service: 'bridge-qwen-image', state: 'starting', phase: 'loading', pct: 42.4, step: 0, steps: 0 }]; };
    plugin.generate = (body) => [200, { images: [{ image: PNG, seed: body.seed === -1 ? 7 : body.seed, width: body.width, height: body.height, steps: body.steps, seconds: 1.5 }] }, 2300];
    const progress = [];
    const out = await localAdapter.run(
      { prompt: '一只猫', negative: '', params: { imageSize: '1K', aspectRatio: '1:1', steps: 1 }, inputs: [], thread: null },
      { id: 'p-local' },
      { progress: (p) => progress.push(p) },
    );
    const gen = plug.calls.find((c) => c.url === '/image/qwen-image-2.1-local/generate');
    assert.ok(gen, '直接打了 /generate');
    assert.equal(gen.method, 'POST');
    assert.equal(gen.headers.authorization, 'Bearer plugin-route-key');
    assert.equal(gen.headers['x-bridge-agent'], 'studio');
    assert.equal(gen.body.prompt, '一只猫');
    assert.equal(gen.body.width, 1024); assert.equal(gen.body.height, 1024); assert.equal(gen.body.steps, 1);
    assert.equal(out.assets.length, 1);
    assert.equal(out.assets[0].mime, 'image/png');
    assert.equal(out.assets[0].meta.seed, 7);
    assert.ok(healthHits >= 1, '生成期间照旧 2 秒一次轮询进度');
    const d = progress.at(-1)?.detail;
    assert.equal(d.phase, 'loading');
    assert.equal(d.pct, 42);
  } finally { svc.dispose(); }
});

test('接管：插件回的错误照原话抛（{ error } 与 OpenAI 形状都认）；不是 JSON 的错误页报状态码', async () => {
  const svc = provide();
  try {
    plugin.health = () => [200, { service: 'bridge-qwen-image', state: 'unloaded', phase: 'idle' }];
    plugin.generate = () => [409, { error: '显卡正在生成别的图，稍后再试' }];
    await assert.rejects(() => L.generateLocalImage({ prompt: 'x', imageSize: '1K', steps: 1 }), /显卡正在生成别的图/);
    plugin.generate = () => [504, { error: { message: '排队超时' } }];
    await assert.rejects(() => L.generateLocalImage({ prompt: 'x', imageSize: '1K', steps: 1 }), /排队超时/);
    plugin.generate = () => [502, '<html>Bad Gateway</html>'];
    await assert.rejects(() => L.generateLocalImage({ prompt: 'x', imageSize: '1K', steps: 1 }), /HTTP 502/);
  } finally { svc.dispose(); }
});

test('接管：「本机部署」的 start / stop / settings 回 409（先于读 body）、status 带 managedBy；controlLocalImage 直接调也拒', async () => {
  const svc = provide();
  try {
    plugin.health = () => [200, { service: 'bridge-qwen-image', state: 'ready', phase: 'idle', step: 0, steps: 0, settings: { dtype: 'float16' } }];
    const r = routes();
    for (const action of ['start', 'stop', 'settings']) {
      const res = response();
      await r[action](admin, res);
      assert.equal(res.code, 409, action);
      const body = JSON.parse(res.body);
      assert.equal(body.error, '由「本机模型」插件管理：到 设置 › 管理插件（旧版为「扩展 › 功能扩展」）的 本机模型 里改');
      assert.deepEqual(body.managedBy, MANAGED);
    }
    const res = response();
    await r.status(admin, res);
    assert.equal(res.code, 200);
    const st = JSON.parse(res.body);
    assert.equal(st.ok, true); assert.equal(st.state, 'ready'); assert.deepEqual(st.managedBy, MANAGED);
    assert.deepEqual(st.runningSettings, { dtype: 'float16' });
    for (const action of ['start', 'stop', 'settings']) {
      await assert.rejects(() => L.controlLocalImage(action, {}), (e) => e.status === 409 && /插件管理/.test(e.message));
    }
    // 没登录 / 成员照旧 401 / 403（鉴权在 409 之前）
    const anon = response();
    await r.start({ identity: { kind: 'none' }, headers: {} }, anon);
    assert.equal(anon.code, 401);
  } finally { svc.dispose(); }
});

test('插件撤掉服务（停用 / 卸载）：下一次调用就退回老路，什么都不用迁', async () => {
  const svc = provide();
  plugin.health = () => [200, { service: 'bridge-qwen-image', state: 'unloaded', phase: 'idle' }];
  assert.equal((await L.localImageStatus()).state, 'unloaded');
  svc.dispose();
  assert.equal(L.localImageManagedBy(), null);
  const s = await L.localImageStatus();
  assert.equal(s.state, 'off-test');
  assert.equal('managedBy' in s, false);
  assert.equal(self.calls.at(-1).url, '/health');
});
