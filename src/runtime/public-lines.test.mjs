// 公网线路：真起 http 服务模拟几种反向代理（正常、丢 Host、不写来源头、放行访客自填的来源头、指向另一台 Bridge、入口坏了），经管理接口走完整流程。
// 示例域名用注入的 lookup 指到回环；「另一台 Bridge」是另一份身份的 hello。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-lines-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_CLIENT_UPDATE_FEED = '';
process.env.BRIDGE_APK_FEED = '';
for (const k of ['BRIDGE_PUBLIC_ALT_ORIGINS', 'BRIDGE_SHARE_ORIGIN', 'BRIDGE_PUBLIC_ORIGIN', 'BRIDGE_NO_AUTH', 'BRIDGE_SUPERVISED']) delete process.env[k];
const CONFIG = path.join(tmp, 'config.json');
const TOKEN = 'admin-token-for-tests-0123456789';
// 旧格式：逗号分隔的字符串
writeFileSync(CONFIG, JSON.stringify({ port: 8787, token: TOKEN, keepMe: { a: 1 }, publicOrigin: 'https://bridge.example.com', publicAltOrigins: 'https://old.example.com, not a url' }));

const cfg = await import('../config/index.mjs');
const { createRouter } = await import('./router.mjs');
const { registerAdminRoutes } = await import('../routes/admin.mjs');
const { registerAppUpdateRoutes } = await import('../routes/app-update.mjs');
const { registerPublicLineRoutes } = await import('../routes/public-lines.mjs');
const { createServerAddress } = await import('./server-address.mjs');
const { createPublicLines } = await import('./public-lines/service.mjs');
const { _setPublicLinesForTest } = await import('./public-lines.mjs');
const { isLocalDirect, looksLocal } = await import('./local-direct.mjs');
const { createPublicAccess } = await import('./public-access.mjs');
const { busSubscribe } = await import('./bus.mjs');
const { defaultLiterals } = await import('./feedback-upstream.mjs');
const { SYSTEM_DIR } = cfg;

const servers = [];
const listen = (fn) => new Promise((r) => { const s = http.createServer(fn); servers.push(s); s.listen(0, '127.0.0.1', () => r(s.address().port)); });
test.after(() => {
  for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch {}
});

const unreachable = new Set();   // 服务器「不支持从内网绕公网」的那些域名
const lookup = (host, opt, cb) => {
  if (unreachable.has(host) || !host.endsWith('example.com')) return cb(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
  return opt.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
};
const pushed = [];
let clock = 0;   // 给监测拨快时间用
let lines = null;
const boot = () => { lines?.stop(); lines = createPublicLines({ net: { lookup, timeoutMs: 1500 }, now: () => Date.now() + clock }); _setPublicLinesForTest(lines); return lines; };
boot();

const authOk = (req) => req.headers.authorization === 'Bearer ' + TOKEN;
const router = createRouter();
registerPublicLineRoutes(router);
registerAdminRoutes(router, { authOk });
registerAppUpdateRoutes(router, { authOk, identify: (req) => ({ kind: authOk(req) ? 'admin' : 'none' }) });
router.on('POST', '/api/stream', (req, res) => { if (!authOk(req)) { res.writeHead(401); res.end(); return; } res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': hi\n\n'); });
for (const p of ['/api/device/stream', '/d/device-token/control/stream']) router.on('GET', p, (_q, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': hi\n\n'); });
router.on('GET', '/api/thing', (_q, res) => { res.writeHead(200); res.end('ok'); });
const port = await listen((req, res) => router.dispatch(req, res));

// 反向代理：transform 改要转发的头
const proxy = (transform, target = () => port) => listen((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: target(), method: req.method, path: req.url, headers: transform({ ...req.headers }) }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { res.writeHead(502); res.end(); });
  res.on('close', () => up.destroy());
  req.pipe(up);
});
const good = ({ 'cf-connecting-ip': _drop, ...h }) => ({ ...h, 'x-forwarded-for': '198.51.100.20', 'x-forwarded-proto': 'https' });
const P = {
  good: await proxy(good),
  noHost: await proxy((h) => ({ ...good(h), host: '127.0.0.1:' + port })),
  noSource: await proxy((h) => h),
  protoOnly: await proxy(({ 'cf-connecting-ip': _a, 'x-forwarded-for': _b, ...h }) => ({ ...h, 'x-forwarded-proto': 'https' })),
  passCf: await proxy((h) => ({ ...h, 'x-forwarded-for': '198.51.100.20', 'x-forwarded-proto': 'https' })),
  appendXff: await proxy(({ 'cf-connecting-ip': _a, ...h }) => ({ ...h, 'x-forwarded-for': [h['x-forwarded-for'], '198.51.100.20'].filter(Boolean).join(', '), 'x-forwarded-proto': 'https' })),
  dead: await proxy(good, () => 1),
};
const other = createServerAddress({ dataRoot: path.join(tmp, 'other') });
P.other = await listen((req, res) => { const u = new URL(req.url, 'http://x'); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(other.hello(u.searchParams.get('n'), req.headers.host))); });
P.redirect = await listen((_q, res) => { res.writeHead(301, { Location: 'http://127.0.0.1:' + port + '/healthz' }); res.end(); });
P.web = await listen((_q, res) => { res.writeHead(200); res.end('<h1>SECRET-INTERNAL-PAGE</h1>'); });
const L = (name, p) => `http://${name}.example.com:${p}`;

const call = (method, p, body, headers = {}, at = port) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : '';
  const req = http.request({ host: '127.0.0.1', port: at, path: p, method, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
    let s = ''; res.setEncoding('utf8'); res.on('data', (d) => (s += d));
    res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ code: res.statusCode, body: j, text: s }); });
  });
  req.on('error', reject); req.end(data);
});
const A = '/api/admin/public-lines';
const post = (name, body, headers, at) => call('POST', `${A}/${name}`, body, headers, at);
const saved = () => JSON.parse(readFileSync(CONFIG, 'utf8'));
const restore = (patch) => { writeFileSync(CONFIG, JSON.stringify({ port: 8787, token: TOKEN, keepMe: { a: 1 }, publicOrigin: 'https://bridge.example.com', ...patch })); };
const { parseLineConfig, writeLineConfig, activeAltOrigins } = await import('../config/line-config.mjs');
const reset = (patch = {}) => { restore(patch); cfg.setRuntimeLineConfig(parseLineConfig(saved(), {})); clock = 0; boot(); };

test('旧配置：逗号串照认，解析不了的跳过；没有新字段也能列出来', async () => {
  assert.deepEqual(cfg.publicAltOrigins(), ['https://old.example.com']);
  const r = await call('GET', A);
  assert.equal(r.code, 200);
  assert.equal(r.body.primary.origin, 'https://bridge.example.com');
  assert.deepEqual(r.body.lines.map((l) => [l.origin, l.enabled, l.check]), [['https://old.example.com', true, null]]);
  assert.equal(r.body.share.mode, 'primary');
  assert.equal((await call('GET', A, null, { Authorization: '' })).code, 404, '非管理员 404');
  assert.equal((await call('GET', A, null, { 'X-Forwarded-For': '198.51.100.9' })).code, 200, '远程管理员可用');
});

test('配置形状：启用中的恒在 publicAltOrigins（旧版本照读），停用的只在 publicLines；手改以 publicAltOrigins 为准', () => {
  const c = parseLineConfig({ publicAltOrigins: ['https://a.example.com', 'https://b.example.com'], shareOrigin: 'https://a.example.com/' }, {});
  c.lines[0].enabled = false; c.lines[0].label = '甲';
  const raw = writeLineConfig({ publicAltOrigins: ['x'], other: 1 }, c);
  assert.deepEqual(raw.publicAltOrigins, ['https://b.example.com']);
  assert.equal(raw.other, 1);
  assert.deepEqual(parseLineConfig(raw, {}).lines.map((l) => [l.origin, l.enabled, l.label]), [['https://a.example.com', false, '甲'], ['https://b.example.com', true, '']]);
  // 有人手工把停用的那条加回来、把另一条删掉
  assert.deepEqual(parseLineConfig({ ...raw, publicAltOrigins: ['https://a.example.com'] }, {}).lines.map((l) => [l.origin, l.enabled]), [['https://a.example.com', true]]);
  for (const bad of [null, 5, 'x', [], { items: 'x' }, { items: [null, 3, {}] }]) assert.deepEqual(parseLineConfig({ publicLines: bad }, {}).lines, []);
  // 超过上限的手写条目：只用前 4 条，写回时一条不少
  const many = Array.from({ length: 6 }, (_, i) => `https://l${i}.example.com`);
  const m = parseLineConfig({ publicAltOrigins: many }, {});
  assert.equal(activeAltOrigins(m, '').length, 4);
  assert.deepEqual(writeLineConfig({}, m).publicAltOrigins, many);
  // 与主地址相同的不下发，但也不从配置里删
  assert.deepEqual(activeAltOrigins(m, many[0] + '/'), many.slice(1, 5));
});

test('环境变量优先：配置里的不写、不删；接口只读并说明', async () => {
  const env = { BRIDGE_PUBLIC_ALT_ORIGINS: 'https://e.example.com', BRIDGE_SHARE_ORIGIN: 'https://s.example.com/' };
  const c = parseLineConfig({ publicAltOrigins: ['https://f.example.com'], shareOrigin: 'https://f.example.com' }, env);
  assert.deepEqual(c.lines.map((l) => l.origin), ['https://e.example.com']);
  assert.equal(c.share, 'https://s.example.com');
  assert.ok(c.known.includes('https://f.example.com'));
  const raw = writeLineConfig({ publicAltOrigins: ['https://f.example.com'], shareOrigin: 'https://f.example.com' }, c);
  assert.deepEqual([raw.publicAltOrigins, raw.shareOrigin], [['https://f.example.com'], 'https://f.example.com']);
  try {
    cfg.setRuntimeLineConfig(c);
    const g = await call('GET', A);
    assert.equal(g.body.managed.lines.env, 'BRIDGE_PUBLIC_ALT_ORIGINS');
    assert.equal(g.body.managed.share.env, 'BRIDGE_SHARE_ORIGIN');
    assert.equal(g.body.canAdd, false);
    for (const [n, b] of [['add', { origin: L('n', P.good) }], ['remove', { origin: 'https://e.example.com' }], ['update', { origin: 'https://e.example.com', enabled: false }], ['share', { origin: '' }]]) {
      const r = await post(n, b);
      assert.deepEqual([r.code, r.body.code], [409, 'env-managed'], n);
    }
  } finally { reset(); }
});

test('正常的反代：通过并登记，写进配置且其它字段不动，立刻对 server-info 与在线设备生效', async () => {
  reset({ publicAltOrigins: ['https://old.example.com'] });
  const got = []; const off = busSubscribe('u:someone', { write: (s) => got.push(s), writableEnded: false });
  const origin = L('line', P.good);
  const r = await post('add', { origin: origin + '/some/path', label: ' 家用  线路 ' });
  off();
  assert.equal(r.code, 200, r.text);
  assert.equal(r.body.check.ok, true);
  assert.equal(r.body.check.by, 'server');
  assert.deepEqual(r.body.check.warnings.map((w) => w.code), ['http']);
  const line = r.body.state.lines.find((l) => l.origin === origin);
  assert.deepEqual([line.state, line.stateBy, line.enabled, line.label], ['up', 'probe', true, '家用  线路']);
  const c = saved();
  assert.deepEqual(c.publicAltOrigins, ['https://old.example.com', origin]);
  assert.deepEqual([c.keepMe, c.token, c.port], [{ a: 1 }, TOKEN, 8787]);
  assert.deepEqual((await call('GET', '/api/app/server-info')).body.address.alt, ['https://old.example.com', origin]);
  const ev = got.map((s) => JSON.parse(s.replace(/^data: /, ''))).find((e) => e.type === 'server.address');
  assert.deepEqual(ev.alt, ['https://old.example.com', origin]);
  assert.equal(ev.publicOrigin, 'https://bridge.example.com');
  assert.deepEqual([(await post('add', { origin })).body.code, (await post('add', { origin: 'https://bridge.example.com' })).body.code], ['exists', 'is-primary']);
});

test('配错的几种一律不登记，说清是哪一种', async () => {
  reset();
  for (const [p, code, fix] of [['noHost', 'host-lost', true], ['noSource', 'local-direct', true], ['other', 'other-server', false], ['dead', 'upstream', false], ['redirect', 'redirect', false], ['web', 'not-bridge', false]]) {
    const r = await post('add', { origin: L('bad', P[p]) });
    assert.deepEqual([r.code, r.body.code], [422, code], p + ' ' + r.text);
    assert.equal(!!r.body.check.fix, fix, p);
    assert.ok(!r.text.includes('SECRET-INTERNAL-PAGE'), '不把对方返回的内容带回来');
    if (fix) { assert.match(r.body.check.fix.nginx, /X-Forwarded-For \$remote_addr/); assert.match(r.body.check.fix.caddy, /reverse_proxy/); }
  }
  assert.equal(saved().publicAltOrigins, undefined, '配置没动');
  for (const o of ['http://127.0.0.1:' + port, 'http://192.168.1.5', 'https://nas.local', 'http://localhost', 'http://169.254.169.254', 'https://intranet']) assert.equal((await post('add', { origin: o })).body.code, 'private', o);
  for (const o of ['', 'ftp://x.example.com', 'http://']) assert.equal((await post('add', { origin: o })).body.code, 'invalid', o);
});

test('只写了协议头：能用，但提醒没有访客地址', async () => {
  reset();
  const r = await post('check', { origin: L('p', P.protoOnly) });
  assert.equal(r.body.check.ok, true);
  assert.ok(r.body.check.warnings.some((w) => w.code === 'no-client-ip'));
  assert.ok(r.body.check.fix);
  assert.equal(r.body.state.lines.length, 0, '只检查，不登记');
});

test('检查接口：随机数一次性、过期无效、乱猜 404 且限频；命中的不受限频影响；回包不带信息', async () => {
  reset();
  unreachable.add('home.example.com');
  const origin = L('home', P.good);
  const r = await post('add', { origin });
  assert.deepEqual([r.code, r.body.code], [422, 'unreachable']);
  assert.match(r.body.error, /服务器无法访问此地址/);
  const cc = r.body.check.clientCheck;
  assert.ok(cc.url.startsWith(origin + '/api/app/line-check?n='));
  assert.equal((await post('add', { origin, checkId: cc.id })).body.code, 'client-unreachable', '还没人去访问');
  assert.equal((await post('add', { origin: L('else', P.good), checkId: cc.id })).body.code, 'expired', '换个地址冒用不行');
  const codes = [];
  for (let i = 0; i < 70; i++) codes.push((await call('GET', '/api/app/line-check?n=' + 'x'.repeat(43), null, { Authorization: '' })).code);
  assert.equal(codes[0], 404); assert.equal(codes.at(-1), 429);
  // 管理员的客户端代为访问（真经过那个反代）
  const u = new URL(cc.url);
  const hit = () => call('GET', u.pathname + u.search, null, { Host: u.host, Authorization: '' }, P.good);
  const first = await hit();
  assert.deepEqual([first.code, first.body], [200, { ok: true }]);
  assert.ok([404, 429].includes((await hit()).code), '重放无效');
  const done = await post('add', { origin, checkId: cc.id });
  assert.equal(done.code, 200, done.text);
  assert.equal(done.body.check.by, 'client');
  const line = done.body.state.lines[0];
  assert.equal(line.origin, origin);
  assert.equal((await post('add', { origin: L('home2', P.good), checkId: cc.id })).body.code, 'expired', '结论用过一次就没了');
  // 服务器够不着、也没人经它进来：未知，不说断开
  await lines.tick();
  assert.equal(lines.state().lines[0].state, 'unknown');
  // 客户端代查同样认得出不写来源头
  unreachable.add('raw.example.com');
  const bad = await post('add', { origin: L('raw', P.noSource) });
  const bu = new URL(bad.body.check.clientCheck.url);
  await call('GET', bu.pathname + bu.search, null, { Host: bu.host }, P.noSource);
  assert.equal((await post('add', { origin: L('raw', P.noSource), checkId: bad.body.check.clientCheck.id })).body.code, 'local-direct');
  // 过期
  const late = await post('check', { origin });
  clock = 3 * 60_000;
  const lu = new URL(late.body.check.clientCheck.url);
  assert.equal((await call('GET', lu.pathname + lu.search, null, { Host: lu.host }, P.good)).code, 404);
  unreachable.clear();
});

test('状态：够得着过又断了 = 断开；有真实请求进来就不是断开；数得出连着几台设备', async () => {
  reset();
  const origin = L('st', P.good);
  assert.equal((await post('add', { origin })).code, 200);
  const host = new URL(origin).host;
  unreachable.add('st.example.com');
  clock = 60_000; await lines.tick();
  assert.equal(lines.state().lines[0].state, 'down');
  // 被拒的扫描不算有人在用；自己的探测接口也不算
  await call('POST', '/api/stream', {}, { Host: host, Authorization: '' }, P.good);
  await call('GET', '/api/app/hello', null, { Host: host }, P.good);
  assert.equal(lines.state().lines[0].state, 'down');
  await call('GET', '/api/thing', null, { Host: host }, P.good);
  assert.deepEqual([lines.state().lines[0].state, lines.state().lines[0].stateBy], ['up', 'traffic']);
  const open = (ua) => new Promise((r) => { const q = http.request({ host: '127.0.0.1', port: P.good, path: '/api/stream', method: 'POST', headers: { Host: host, Authorization: 'Bearer ' + TOKEN, 'User-Agent': ua } }, (res) => { res.resume(); res.once('data', () => r(q)); }); q.on('error', () => {}); q.end(); });
  // 桌面客户端的设备通道：新老两种路径、同一枚令牌是同一台
  const dev = (p) => new Promise((r) => { const q = http.request({ host: '127.0.0.1', port: P.good, path: p, headers: { Host: host, Authorization: 'Bearer device-token' } }, (res) => { res.resume(); res.once('data', () => r(q)); }); q.on('error', () => {}); q.end(); });
  const d1 = await dev('/api/device/stream');
  assert.equal(lines.state().lines[0].devices, 1);
  const d2 = await dev('/d/device-token/control/stream');
  assert.equal(lines.state().lines[0].devices, 1);
  for (const q of [d1, d2]) q.destroy();
  await new Promise((r) => setTimeout(r, 100));
  const a = await open('Phone'), b = await open('Laptop'), b2 = await open('Laptop');
  const g = await call('GET', A);
  assert.equal(g.body.lines[0].devices, 2, '同一台设备开两个窗口只算一台');
  assert.ok(!/Phone|Laptop/.test(g.text) && !('owner' in g.body.lines[0]));
  clock += 10 * 60_000; await lines.tick();
  assert.equal(lines.state().lines[0].state, 'unknown', '只剩挂着的长连接：说不准，不说断开');
  for (const q of [a, b, b2]) q.destroy();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(lines.state().lines[0].devices, 0);
  assert.equal(lines.state().lines[0].state, 'down');
  const s = lines.state();
  assert.ok(s.monitor.since > 0);
  assert.ok(s.lines[0].history.length >= 1 && s.lines[0].history.every((x) => x.t % s.monitor.bucketMs === 0));
  unreachable.clear();
});

test('停用、启用、备注名、分享地址：即时生效；停用分享用的那条时分享改回主地址', async () => {
  reset();
  const origin = L('sw', P.good);
  await post('add', { origin });
  assert.equal((await post('share', { origin })).code, 200);
  assert.equal(cfg.shareOrigin(), origin);
  assert.equal(saved().shareOrigin, origin);
  assert.equal((await post('update', { origin, label: '备用' })).body.state.lines[0].label, '备用');
  assert.equal((await post('update', { origin: 'https://bridge.example.com', label: '主线' })).body.state.primary.label, '主线');
  const off = await post('update', { origin, enabled: false });
  assert.deepEqual([off.body.state.lines[0].state, off.body.state.share.mode], ['off', 'primary']);
  assert.deepEqual([cfg.publicAltOrigins(), cfg.shareOrigin()], [[], 'https://bridge.example.com']);
  assert.equal((await post('share', { origin })).body.code, 'disabled');
  assert.equal((await post('update', { origin: 'https://bridge.example.com', enabled: false })).body.code, 'is-primary');
  // 重新读配置（相当于重启）：停用的那条还在，备注名也在
  cfg.setRuntimeLineConfig(parseLineConfig(saved(), {})); boot();
  assert.deepEqual(lines.state().lines.map((l) => [l.enabled, l.label, l.check.ok]), [[false, '备用', true]]);
  assert.equal((await post('update', { origin, enabled: true })).code, 200);
  assert.deepEqual(cfg.publicAltOrigins(), [origin]);
  assert.equal((await post('remove', { origin })).code, 200);
  assert.deepEqual([cfg.publicAltOrigins(), saved().publicAltOrigins], [[], []]);
  assert.equal((await post('remove', { origin })).code, 404);
});

test('手写进配置、没写来源头的旧线路：检查报出来但不停用；删除时提醒反代也要停', async () => {
  const origin = L('legacy', P.noSource);
  reset({ publicAltOrigins: [origin] });
  const c = await post('check', { origin });
  assert.deepEqual([c.code, c.body.check.code, c.body.state.lines[0].enabled, c.body.state.lines[0].check.code], [200, 'local-direct', true, 'local-direct']);
  assert.deepEqual(cfg.publicAltOrigins(), [origin]);
  // 重启后内存里的结论没了：存下来的那次仍在，停用、删除都照样提醒
  await post('update', { origin, label: 'x' });
  boot();
  assert.deepEqual([lines.state().lines[0].check.code, lines.state().lines[0].check.ok, !!lines.state().lines[0].check.fix], ['local-direct', false, true]);
  assert.match((await post('update', { origin, enabled: false })).body.notice, /仍可从外部访问/);
  boot();
  assert.match((await post('remove', { origin })).body.notice, /仍可从外部访问/);
  // 从没检查过的同样提醒；检查通过的不提醒
  reset({ publicAltOrigins: ['https://never.example.com'] });
  assert.ok((await post('remove', { origin: 'https://never.example.com' })).body.notice);
  const fine = L('fine', P.good);
  await post('add', { origin: fine });
  assert.equal((await post('update', { origin: fine, enabled: false })).body.notice, undefined);
  assert.equal((await post('remove', { origin: fine })).body.notice, undefined);
});

test('登记时合格、后来被改坏的：到期复查发现后存下来，重启也记得', async () => {
  reset();
  let broken = false;
  const origin = L('later', await proxy((h) => (broken ? h : good(h))));
  await post('add', { origin });
  assert.equal(saved().publicLines.items[0].check.code, undefined);
  broken = true;
  clock = 7 * 3_600_000;
  await lines.tick();
  for (let i = 0; i < 50 && !saved().publicLines.items[0].check.code; i++) await new Promise((r) => setTimeout(r, 20));
  boot();
  assert.deepEqual([lines.state().lines[0].check.code, lines.state().lines[0].enabled], ['local-direct', true]);
  assert.ok((await post('remove', { origin })).body.notice);
});

test('最多 4 条备用', async () => {
  reset({ publicAltOrigins: [1, 2, 3, 4].map((i) => `https://l${i}.example.com`) });
  const r = await post('add', { origin: L('five', P.good) });
  assert.deepEqual([r.code, r.body.code, (await call('GET', A)).body.canAdd], [400, 'limit', false]);
});

test('正经由那条线路连着时，停用、删除先要确认；确认后照做，服务器并不关掉入口', async () => {
  reset();
  const origin = L('cut', P.good), host = new URL(origin).host;
  await post('add', { origin });
  for (const [n, b] of [['remove', { origin }], ['update', { origin, enabled: false }]]) {
    const r = await post(n, b, { Host: host }, P.good);
    assert.deepEqual([r.code, r.body.code], [409, 'self-cut'], n);
    assert.match(r.body.error, /入口不会随之关闭/);
  }
  // 反代没写来源头时也不能被当成本机直连放过去
  assert.equal((await post('remove', { origin }, { Host: host }, P.noSource)).code, 409);
  assert.equal((await call('GET', A, null, { Host: host }, P.good)).body.current, origin);
  assert.equal((await post('update', { origin, label: 'x' }, { Host: host }, P.good)).code, 200, '改备注名不受限');
  assert.equal((await post('update', { origin, enabled: false }, { Host: 'bridge.example.com', 'X-Forwarded-For': '198.51.100.9' })).code, 200, '从主地址来的可以');
  assert.equal((await post('remove', { origin })).code, 200, '本机直连可以');
  await post('add', { origin });
  assert.equal((await post('update', { origin, enabled: false, confirm: true }, { Host: host }, P.good)).code, 200);
  assert.equal((await post('remove', { origin, confirm: true }, { Host: host }, P.good)).code, 200);
  assert.equal((await call('GET', A, null, { Host: host }, P.good)).code, 200, '删掉之后经它照样访问得到');
});

test('同一主机名的 http 与 https 各一条：按协议归类，分不出来的不归', async () => {
  const [plain, secure] = ['http://two.example.com', 'https://two.example.com'];
  reset({ publicAltOrigins: [plain, secure] });
  const from = (proto) => ({ Host: 'two.example.com', 'X-Forwarded-For': '198.51.100.9', ...(proto ? { 'X-Forwarded-Proto': proto } : {}) });
  assert.equal((await call('GET', A, null, from('https'))).body.current, secure);
  assert.equal((await call('GET', A, null, from('http'))).body.current, plain);
  assert.equal((await call('GET', A, null, from(''))).body.current, '');
  assert.equal((await post('update', { origin: secure, enabled: false }, from('https'))).code, 409, '正在用的那条要确认');
  assert.equal((await post('update', { origin: secure, enabled: false }, from(''))).code, 409, '分不出来时也要确认');
  boot();   // 清掉上面几次请求留下的流量
  await call('GET', '/api/thing', null, from('https'));
  assert.deepEqual(lines.state().lines.map((l) => l.lastTrafficAt > 0), [false, true]);
  assert.equal((await post('remove', { origin: plain }, from('https'))).code, 200, '另一条可以删');
});

test('访客能自己填来源地址：能用，但要提醒并附改法', async () => {
  reset();
  for (const p of ['passCf', 'appendXff']) {
    const { check } = (await post('check', { origin: L('p', P[p]) })).body;
    assert.deepEqual([check.ok, check.warnings.map((w) => w.code), !!check.fix], [true, ['http', 'spoofable-ip'], true], p);
  }
  // 见到假来源头就拒绝的入口（例如 Cloudflare）：填不进来，不提醒
  const strict = await listen((req, res) => {
    if (req.headers['cf-connecting-ip']) { res.writeHead(403); res.end(); return; }
    req.pipe(http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: good({ ...req.headers }) }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }));
  });
  assert.deepEqual((await post('check', { origin: L('p', strict) })).body.check.warnings.map((w) => w.code), ['http']);
});

test('反代改写了 Host 的线路是通的：状态正常，毛病由检查结果说', async () => {
  const origin = L('lost', P.noHost);
  reset({ publicAltOrigins: [origin] });
  await lines.tick();
  for (let i = 0; i < 50 && !lines.state().lines[0].check; i++) await new Promise((r) => setTimeout(r, 20));
  const l = lines.state().lines[0];
  assert.deepEqual([l.state, l.probe.ok, l.probe.code, l.check.code], ['up', true, 'host-lost', 'host-lost']);
  assert.equal(l.history[0].down, 0);
});

test('入口坏了：实测只给短原因，整句说明另放', async () => {
  reset({ publicAltOrigins: [L('dead', P.dead)] });
  await lines.tick();
  const { state, probe } = lines.state().lines[0];
  assert.deepEqual([state, probe.error], ['down', 'HTTP 502']);
  assert.match(probe.detail, /目标地址与端口/);
});

test('系统时钟先快后校正：断掉的线路照样报断开，通断与复查不停摆', async () => {
  reset();
  const origin = L('clk', P.good), host = new URL(origin).host;
  clock = 24 * 3_600_000;
  await post('add', { origin });
  await call('GET', '/api/thing', null, { Host: host }, P.good);
  clock = 0;
  const at = lines.state().lines[0].check.at;
  await lines.tick();
  for (let i = 0; i < 50 && lines.state().lines[0].check.at === at; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(lines.state().lines[0].check.at < at, '来源头检查重做了');
  unreachable.add('clk.example.com');
  clock = 60_000; await lines.tick();
  const s = lines.state();
  assert.equal(s.lines[0].state, 'down');
  assert.ok(s.monitor.since <= s.monitor.now);
  const h = s.lines[0].history;
  assert.deepEqual([h.every((x) => x.t <= s.monitor.now), h.reduce((n, x) => n + x.up + x.down, 0)], [true, 2]);
  unreachable.clear();
});

test('手写超过 4 条：标出没下发的；顺序跟 publicAltOrigins 走，停用的留在原位', async () => {
  const u = (n) => `https://l${n}.example.com`;
  reset({ publicAltOrigins: [5, 1, 2, 3, 4].map(u), publicLines: { items: [{ origin: u(1) }, { origin: u(9), off: true }, { origin: u(2) }] } });
  const ls = lines.state().lines;
  assert.deepEqual(ls.map((l) => l.origin), [5, 9, 1, 2, 3, 4].map(u));
  assert.deepEqual(ls.map((l) => l.issued), [true, false, true, true, true, false]);
  assert.deepEqual(cfg.publicAltOrigins(), [5, 1, 2, 3].map(u));
});

test('分享地址写得不对：原样给出来，标为无效；带路径的不当成那条线路', async () => {
  const hk = 'https://hk.example.com';
  for (const [v, want] of [
    ['hk.example.com', { origin: '', mode: 'custom', value: 'hk.example.com', valid: false }],
    [hk + '/x', { origin: '', mode: 'custom', value: hk + '/x', valid: true }],
    ['https://s.example.com/', { origin: 'https://s.example.com', mode: 'custom', value: 'https://s.example.com', valid: true }],
    ['https://HK.example.com:443', { origin: hk, mode: 'line' }],
    ['', { origin: 'https://bridge.example.com', mode: 'primary' }],
  ]) {
    reset({ publicAltOrigins: [hk], shareOrigin: v });
    assert.deepEqual(lines.state().share, want, v);
  }
});

test('反馈外发前抹掉全部公网地址：主地址、备用线路（含停用的）、分享地址', () => {
  reset({ publicAltOrigins: ['https://hk.example.com', 'http://home.example.com:28443'], publicLines: { items: [{ origin: 'https://off.example.com', off: true }] }, shareOrigin: 's.example.com' });
  const got = defaultLiterals();
  for (const h of ['bridge.example.com', 'hk.example.com', 'home.example.com', 'off.example.com', 's.example.com']) assert.ok(got.includes(h), h);
  assert.ok(got.every((x, i) => !i || got[i - 1].length >= x.length), '长的在前');
});

test('审计记下是哪条线路（只有协议、主机名与端口）', async () => {
  reset();
  await post('add', { origin: L('audit', P.good) + '/path?token=x' });
  const dir = path.join(SYSTEM_DIR, 'audit');
  let rows = [];
  for (let i = 0; i < 50 && !rows.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
    try { rows = readdirSync(dir).flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map((s) => JSON.parse(s)).filter((e) => e.action === 'public-lines/add' && /audit/.test(e.meta?.lineOrigin)); } catch {}
  }
  assert.deepEqual(rows[0]?.meta, { lineOrigin: L('audit', P.good) });
});

test('https：给出证书剩余天数，快到期时提醒；证书不对时说明并可由客户端代查', async (t) => {
  const dir = mkdtempSync(path.join(tmp, 'tls-'));
  const mk = (name, days) => execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, name + '.key'), '-out', path.join(dir, name + '.crt'), '-days', String(days), '-subj', '/CN=tls.example.com', '-addext', 'subjectAltName=DNS:tls.example.com'], { stdio: 'ignore', env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } });
  try { mk('long', 90); mk('short', 5); } catch { t.skip('这台机器没有 openssl'); return; }
  const ca = ['long', 'short'].map((n) => readFileSync(path.join(dir, n + '.crt')));
  const serve = (n) => new Promise((r) => {
    const s = https.createServer({ key: readFileSync(path.join(dir, n + '.key')), cert: readFileSync(path.join(dir, n + '.crt')) }, (req, res) => {
      const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: good({ ...req.headers }) }, (x) => { res.writeHead(x.statusCode, x.headers); x.pipe(res); });
      req.pipe(up);
    });
    servers.push(s); s.listen(0, '127.0.0.1', () => r('https://tls.example.com:' + s.address().port));
  });
  const [long, short] = [await serve('long'), await serve('short')];
  reset();
  const bad = await post('check', { origin: long });
  assert.equal(bad.body.check.code, 'certificate', '没有受信任的签发者');
  assert.ok(bad.body.check.clientCheck);
  lines = createPublicLines({ net: { lookup, ca, timeoutMs: 1500 } }); _setPublicLinesForTest(lines);
  const r = await post('add', { origin: long });
  assert.equal(r.code, 200, r.text);
  assert.deepEqual(r.body.check.warnings, []);
  assert.ok([89, 90].includes(r.body.state.lines[0].cert.daysLeft));
  const s = await post('check', { origin: short });
  assert.deepEqual(s.body.check.warnings.map((w) => w.code), ['cert-expiring']);
});

test('环境变量在启动时就生效（真起一个进程读一遍）', () => {
  const dir = mkdtempSync(path.join(tmp, 'env-'));
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ token: TOKEN, publicOrigin: 'https://bridge.example.com', publicAltOrigins: ['https://f.example.com'], shareOrigin: 'https://f.example.com' }));
  const run = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const c = await import(${JSON.stringify(new URL('../config/index.mjs', import.meta.url).href)}); console.log(JSON.stringify([c.publicAltOrigins(), c.shareOrigin()]))`], { encoding: 'utf8', env: { ...process.env, BRIDGE_DATA_ROOT: dir, BRIDGE_USERS_ROOT: path.join(dir, 'users'), ...env } }).trim().split('\n').at(-1));
  assert.deepEqual(run({}), [['https://f.example.com'], 'https://f.example.com']);
  assert.deepEqual(run({ BRIDGE_PUBLIC_ALT_ORIGINS: 'https://e.example.com,https://bridge.example.com', BRIDGE_SHARE_ORIGIN: 'https://e.example.com/' }), [['https://e.example.com'], 'https://e.example.com']);
});

test('本机直连：Host 是公网域名、公网 IP 或登记过的地址一律不算（不管端口、停用没有）；回环与内网名字照旧算', async () => {
  reset({ publicAltOrigins: ['https://on.example.com:8443'], publicLines: { items: [{ origin: 'https://off.example.com', off: true }] }, shareOrigin: 'https://share.example.com' });
  const req = (host, h = {}) => ({ headers: { ...(host ? { host } : {}), ...h }, socket: { remoteAddress: '127.0.0.1' } });
  for (const h of ['bridge.example.com', 'BRIDGE.example.com.:443', 'on.example.com', 'on.example.com:8443', 'off.example.com', 'share.example.com', 'unlisted.example.com', '8.8.8.8:8787', 'a b']) {
    assert.equal(isLocalDirect(req(h)), false, h);
  }
  assert.equal(looksLocal(req('bridge.example.com')), true, '检查来源头时不看 Host');
  for (const h of ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787', '', 'some-pc:8787', 'nas.local', '192.168.1.5:8787']) assert.equal(isLocalDirect(req(h)), true, h);
  for (const h of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip', 'cf-ray', 'x-real-ip', 'forwarded']) assert.equal(isLocalDirect(req('127.0.0.1', { [h]: 'x' })), false, h);
  assert.equal(isLocalDirect({ ...req('127.0.0.1'), socket: { remoteAddress: '192.168.1.9' } }), false);
  assert.equal((await call('GET', '/api/admin/ping')).body.remote, false);
  assert.equal((await call('GET', '/api/admin/ping', null, { Host: 'bridge.example.com' })).body.remote, true);
});

test('自有域名模式：反代配错只给警告，不停用', async () => {
  reset();
  const mk = async (p) => {
    const pa = createPublicAccess({ dataRoot: mkdtempSync(path.join(tmp, 'pa-')), programRoot: tmp, port, external: null, which: () => null, fetch: async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) }), sourceWarning: (u) => lines.sourceWarning(u) });
    try { await pa.init(); await pa.apply({ mode: 'manual', url: L('own', p) }); await pa.tick(); return pa.status(); } finally { pa.dispose(); }
  };
  const bad = await mk(P.noSource);
  assert.deepEqual([bad.mode, bad.status], ['manual', 'running']);
  assert.match(bad.warning, /来源头/);
  assert.equal(bad.hint, bad.warning);
  const dead = await mk(P.dead);
  assert.match(dead.warning, /无法连接服务器/);
});
