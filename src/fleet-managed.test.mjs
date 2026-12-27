import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-fleet-managed-'));
after(() => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('bridge-fleet-managed-'));
  rmSync(root, { recursive: true, force: true });
});
const src = path.dirname(fileURLToPath(import.meta.url));
const at = (...s) => path.join(root, ...s);
const write = (p, v) => writeFileSync(at(p), JSON.stringify(v));
const master = 'isolated-test-master-credential';
const digest = createHash('sha256').update(master).digest('hex');
const managed = { BRIDGE_FLEET_MANAGED: '1', BRIDGE_FLEET_TOKEN_HASH: digest };
const old = 'isolated-test-prior-credential';
for (const k of Object.keys(process.env)) {
  if (/^(BRIDGE_|CLAUDE|ANTHROPIC_|VERTEX_|GEMINI_|VAULT_PATH|PORT$)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  HOME: root, USERPROFILE: root, APPDATA: root, CLAUDE_CONFIG_DIR: at('.claude'),
  BRIDGE_FLEET_NAME: '  林  星  ', BRIDGE_FLEET_PORTAL: 'https://portal.example.org/',
  BRIDGE_DATA_ROOT: root, BRIDGE_MODULES_BUILTIN: '0', BRIDGE_CLAUDE_IN_CHROME: '0',
  BRIDGE_DEPLOY: 'docker', BRIDGE_FLEET_ALLOWED_AGENTS: 'claude,Dimensio', BRIDGE_PUBLIC_ORIGIN: 'https://instance.example.org', ...managed,
});
write('config.json', { token: old, tokenHash: 'c'.repeat(64), features: { multiUser: true, remoteAdmin: false },
  publicOrigin: 'https://old.example.org', shareOrigin: 'https://share.example.org', publicAltOrigins: ['https://old.example.org'],
  agents: { claude: false, agy: true } });
for (const id of ['dimensio', 'agy']) {
  mkdirSync(at('modules', id), { recursive: true });
  write('modules/' + id + '/bridge-module.json', { id, version: '1', entry: 'index.mjs' });
  writeFileSync(at('modules', id, 'index.mjs'), 'export const runnable=()=>true; export const busyRuns=()=>globalThis.fixtureRuns; export const pendingWork=()=>globalThis.fixturePending;');
}
globalThis.fixtureRuns = 0;
globalThis.fixturePending = { busy: false, planned: false };

const { resolveDeployProfile } = await import('./config/deploy-profile.mjs');
const { fleetAgents, fleetTokenHash, updateHint } = await import('./config/fleet.mjs');
const { FEATURES, TOKEN, TOKEN_HASH, PUBLIC_ORIGIN, publicAltOrigins, knownPublicOrigins, shareOrigin } = await import('./config/index.mjs');
const { createAuth } = await import('./auth.mjs');
const { loadModules, getModule, moduleOffered } = await import('./modules/registry.mjs');
await loadModules();
const agents = await import('./runtime/agent-status.mjs');
const { registerFleetRoutes } = await import('./routes/fleet.mjs');
const { createRouter } = await import('./runtime/router.mjs');

test('单人部署覆盖旧卷的多人标识，非托管保留原规则，只有平台能改开放范围', async () => {
  const profile = (env, multiUser) => resolveDeployProfile({ platform: 'linux', env, config: { features: { multiUser } } });
  assert.equal(profile({}, true).audience, 'shared');
  assert.equal(profile({ BRIDGE_AUDIENCE: 'shared' }, false).audience, 'self');
  assert.equal(profile(managed, true).audience, 'self');
  assert.equal(profile({ ...managed, BRIDGE_AUDIENCE: 'shared' }, false).audience, 'shared');
  assert.deepEqual(FEATURES, { multiUser: false, remoteAdmin: false });
  const { accessState, registerAccountAdminRoutes } = await import('./routes/admin-accounts.mjs');
  const state = accessState();
  assert.ok(state.managed.hint);
  assert.equal(state.pendingRestart, false);
  assert.equal(state.next, false);
  const posts = new Map();
  registerAccountAdminRoutes({ on(method, p, fn) { if (method === 'POST') posts.set(p, fn); } }, { userAction: (fn) => fn });
  assert.ok(posts.get('/api/admin/access')({ multiUser: true }).error);
});

test('托管摘要优先于旧卷明文和旧摘要，错误配置不回退，既有认证实现按新摘要判定', () => {
  assert.equal(fleetTokenHash({ BRIDGE_FLEET_TOKEN_HASH: digest }), '');
  assert.equal(fleetTokenHash({ BRIDGE_FLEET_MANAGED: '1' }), '');
  for (const h of ['', 'G'.repeat(64), 'F'.repeat(64), '0'.repeat(63)]) {
    assert.throws(() => fleetTokenHash({ ...managed, BRIDGE_FLEET_TOKEN_HASH: h }), /摘要/);
  }
  assert.throws(() => fleetTokenHash({ ...managed, BRIDGE_NO_AUTH: '1' }), /免登录/);
  assert.equal(TOKEN, '');
  assert.equal(TOKEN_HASH, digest);
  const auth = createAuth(TOKEN, false, { tokenHash: TOKEN_HASH });
  assert.equal(auth.tokenMatches(master), true);
  assert.equal(auth.tokenMatches(old), false);
  assert.notEqual(auth.gen, createAuth(old, false).gen);
});

test('空卷不另建本地令牌；命令行不展示旧值、不改写、日志不带摘要', () => {
  const fresh = at('empty');
  mkdirSync(fresh);
  const cmd = (args, data = root) => spawnSync(process.execPath, args, {
    cwd: src, env: { ...process.env, BRIDGE_DATA_ROOT: data, BRIDGE_TOKEN: old }, timeout: 10000, encoding: 'utf8', windowsHide: true,
  });
  const cfg = cmd(['--input-type=module', '-e', "import { TOKEN, TOKEN_HASH } from './config/index.mjs'; if (TOKEN || !TOKEN_HASH) process.exit(2)"], fresh);
  assert.equal(cfg.status, 0, cfg.stderr);
  const saved = JSON.parse(readFileSync(path.join(fresh, 'config.json'), 'utf8'));
  assert.ok(!saved.token && !saved.tokenHash);
  const prior = readFileSync(at('config.json'), 'utf8');
  for (const args of [['cli.mjs', 'show-token'], ['cli.mjs', 'token', '--hash']]) {
    const result = cmd(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /托管平台/);
    const output = result.stdout + result.stderr + cfg.stdout + cfg.stderr;
    for (const value of [digest, master, old]) assert.ok(!output.includes(value));
  }
  assert.equal(readFileSync(at('config.json'), 'utf8'), prior);
});

test('分页上限不打开用户已关的分页，平台未提供的扩展不加载', () => {
  assert.equal(fleetAgents({ BRIDGE_FLEET_ALLOWED_AGENTS: 'agy' }), null);
  assert.equal(fleetAgents(managed), null);
  assert.deepEqual(fleetAgents({ ...managed, BRIDGE_FLEET_ALLOWED_AGENTS: '' }), []);
  assert.ok(getModule('dimensio'));
  assert.equal(getModule('agy'), null);
  assert.equal(moduleOffered('agy'), false);
  assert.deepEqual(agents.enabledAgents(), ['dimensio']);
  assert.deepEqual(agents.agentStatusList().map((a) => a.id), ['claude', 'dimensio']);
  assert.equal(agents.agentSwitches().agy, false);
  assert.ok(agents.setAgentSwitch('agy', true).error);
  assert.ok(agents.setAgentSwitch('claude', true).ok);
  assert.deepEqual(agents.enabledAgents(), ['claude', 'dimensio']);
  assert.equal(JSON.parse(readFileSync(at('config.json'), 'utf8')).agents.agy, true);
});

test('托管实例沿用外部更新与入口托管，既有手填地址不覆盖平台地址', async () => {
  const { startupLines, startupTokenLabel } = await import('./cli/access.mjs');
  assert.ok(!startupLines({}).join('').includes(digest));
  assert.match(startupTokenLabel(TOKEN, TOKEN_HASH), /托管平台/);
  assert.equal(PUBLIC_ORIGIN, 'https://instance.example.org');
  assert.equal(shareOrigin(), PUBLIC_ORIGIN);
  assert.deepEqual(publicAltOrigins(), []);
  assert.ok(!knownPublicOrigins().some((o) => /old|share/.test(o)));
  const { createPublicAccess } = await import('./runtime/public-access.mjs');
  const { updateAvailability } = await import('./runtime/service-control.mjs');
  const { serverUpdateForm } = await import('./runtime/server-update.mjs');
  assert.equal(updateHint({}), '');
  assert.equal(updateHint({ ...managed, BRIDGE_UPDATE_HINT: '自定义说明' }), '自定义说明');
  assert.equal(serverUpdateForm(), 'distro');
  assert.match(updateAvailability(), /托管平台/);
  write('public-access.json', { mode: 'manual', url: 'https://prior.example.org' });
  let origin = null;
  const pa = createPublicAccess({ dataRoot: root, programRoot: root, setOrigin: (v) => { origin = v; } });
  try {
    await pa.init();
    assert.equal(pa.status().managedBy.locked, true);
    assert.ok((await pa.apply({ mode: 'manual', url: 'https://someone.example.org' })).error);
    assert.ok(!origin);
  } finally { pa.dispose(); }
});

test('公网线路由平台接管：整份只读并说明原因，不写配置、不回访、不定时探测', async (t) => {
  const { createPublicLines } = await import('./runtime/public-lines/service.mjs');
  const { registerPublicLineAdminRoutes } = await import('./routes/public-lines.mjs');
  const { _setPublicLinesForTest } = await import('./runtime/public-lines.mjs');
  let dialed = 0;
  const net = { lookup: (_h, _o, cb) => { dialed++; cb(new Error('不该访问')); }, timeoutMs: 200 };
  const lines = createPublicLines({ net, publish() {}, publishAdmin() {} });
  _setPublicLinesForTest(lines);
  t.after(() => { lines.stop(); _setPublicLinesForTest(null); });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  lines.start();
  t.mock.timers.tick(5 * 60_000);
  t.mock.timers.reset();
  assert.equal(await lines.sourceWarning('https://elsewhere.example.org'), '');
  const router = createRouter();
  registerPublicLineAdminRoutes(router, { gate: () => true });
  const { Readable } = await import('node:stream');
  const call = async (method, name, body) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: '/api/admin/public-lines' + name, headers: { host: 'instance.example.org' }, socket: {} });
    let status, data;
    await router.dispatch(req, { writeHead(c) { status = c; }, end(s) { data = JSON.parse(s); } });
    return { status, data };
  };
  const before = readFileSync(at('config.json'), 'utf8');
  const origin = 'https://new.example.org', own = 'https://instance.example.org';
  for (const [name, body] of [['/add', { origin }], ['/check', { origin }], ['/check', { origin: own }], ['/share', { origin: '' }], ['/remove', { origin }],
    ['/update', { origin: own, label: '主' }], ['/update', { origin, enabled: false }]]) {
    const r = await call('POST', name, body);
    assert.deepEqual([r.status, r.data.code], [409, 'fleet-managed'], name);
    assert.match(r.data.error, /平台/);
  }
  const { data } = await call('GET', '');
  assert.deepEqual([data.available, data.canAdd, data.managed.by, data.primary.origin, data.lines], [true, false, 'fleet', own, []]);
  assert.ok(data.managed.lines.text && data.managed.share.text && data.managed.lines.env !== data.managed.share.env);
  assert.equal(dialed, 0);
  assert.equal(readFileSync(at('config.json'), 'utf8'), before);
});

test('本机直连：实例内的同机工具照旧，平台转来的请求一律不算', async () => {
  const { isLocalDirect } = await import('./runtime/local-direct.mjs');
  const { ensureHostSecret, hostSecretOk } = await import('./runtime/host-secret.mjs');
  const req = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });
  // dimensio 的 harness、Codex 的 MCP、cli.mjs、容器健康检查：都从容器内访问 127.0.0.1:8787
  for (const host of ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787']) {
    const r = req('127.0.0.1', { host, authorization: 'Bearer ' + ensureHostSecret() });
    assert.ok(isLocalDirect(r) && hostSecretOk(r), host);
  }
  // 平台自己发的：从网桥网关进来，带协议头，Host 是实例地址。拿掉任何一个特征，剩下的仍足以认出它
  // （平台那侧确实带了这些头，由 fleet/channel.test.mjs 钉住；这里不引它，公开导出里没有 fleet/）
  const from = { authorization: 'Bearer ' + master, 'x-forwarded-proto': 'https' };
  const host = 'instance.example.org';
  assert.equal(isLocalDirect(req('172.26.0.1', { ...from, host })), false);
  assert.equal(isLocalDirect(req('172.26.0.1', { host: '127.0.0.1:8787' })), false);
  assert.equal(isLocalDirect(req('127.0.0.1', { ...from, host: '127.0.0.1:8787' })), false);
  assert.equal(isLocalDirect(req('127.0.0.1', { host })), false);
  // 平台凭主令牌认身份，不靠「本机」
  assert.equal(createAuth(TOKEN, false, { tokenHash: TOKEN_HASH }).adminCredential(req('172.26.0.1', { ...from, host })).via, 'master');
});

test('托管门户仅接受有效根地址，主人的自定义名称优先，清空后恢复平台显示名', async () => {
  const { portalOrigin } = await import('./config/fleet-portal.mjs');
  assert.equal(portalOrigin('https://PORTAL.example.org:8443/'), 'https://portal.example.org:8443');
  assert.equal(portalOrigin('http://localhost:3020'), 'http://localhost:3020');
  for (const v of [null, '', 'http://portal.example.org', 'https://example.org/home', 'https://example.org?x=1', 'https://example.org/#a',
    'http://localhost', 'http://localhost:0', 'http://localhost:65536', 'https://user@example.org', 'https://example.org:99999']) {
    assert.equal(portalOrigin(v), '');
  }
  const { registerAuthRoutes } = await import('./routes/auth.mjs');
  const { setProfile } = await import('./runtime/profiles.mjs');
  const router = createRouter();
  registerAuthRoutes(router, { identify: (req) => req.identity });
  const read = async (kind) => {
    let data;
    await router.dispatch({ method: 'GET', url: '/api/auth', identity: { kind, user: kind === 'user' ? 'someone' : null } }, {
      writeHead() {}, end(body) { data = JSON.parse(body); },
    });
    return data;
  };
  const owner = await read('admin');
  assert.equal(owner.features.fleet.portal, 'https://portal.example.org');
  assert.deepEqual([...owner.features.fleet.controlled], ['network', 'update', 'members', 'listen', 'feedback']);
  assert.equal(owner.name, '林 星');
  setProfile('admin', { name: '阿星' });
  assert.equal((await read('admin')).name, '阿星');
  assert.equal(setProfile('admin', { name: '' }).name, '林 星');
  for (const kind of ['user', 'none']) {
    const other = await read(kind);
    assert.equal(other.name, null);
    assert.ok(!('fleet' in other.features));
  }
});

test('未托管及免登录调试实例不注册活动接口', async () => {
  const router = createRouter();
  await registerFleetRoutes(router, { noAuth: true });
  delete process.env.BRIDGE_FLEET_MANAGED;
  try { await registerFleetRoutes(router, { noAuth: false }); }
  finally { process.env.BRIDGE_FLEET_MANAGED = '1'; }
  assert.ok(!router.has('GET', '/api/fleet/activity'));
  assert.ok(!router.has('GET', '/api/fleet/status') && !router.has('POST', '/api/fleet/status'));
});

test('平台信息只有持主令牌的平台能写，主人只读；没收到过时是「不清楚」，不是 0；改名随推送生效', async (t) => {
  const { fleetStatus, setFleetStatus, _resetFleetStatus } = await import('./runtime/fleet-status.mjs');
  const { getProfile } = await import('./runtime/profiles.mjs');
  const { Readable } = await import('node:stream');
  t.after(_resetFleetStatus);
  assert.deepEqual(fleetStatus(), { instance: null, quota: null, usage: null, backup: null, updateAvailable: false, syncedAt: 0, stale: true });
  const router = createRouter();
  t.after(await registerFleetRoutes(router, { identify: ({ kind }) => ({ kind }), noAuth: false, adminCredential: ({ via }) => ({ via }) }));
  const call = async (method, { kind = 'admin', via = 'session', body } = {}) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: '/api/fleet/status', kind, via, headers: {} });
    let status, data;
    await router.dispatch(req, { writeHead(code) { status = code; }, end(s) { data = JSON.parse(s); } });
    return { status, data };
  };
  const push = {
    instance: { id: 'u1', name: '新 名\u0000字', username: 'river' }, updateAvailable: true, secret: 'private-extra',
    quota: { cpu: 1, memoryMiB: 640, pids: 256, storageMiB: 2048, storageEnforce: true, idleMinutes: 30, expiresAt: 0, poolDaily: 5 },
    usage: { cpuPercent: 3.5, memoryBytes: 1e8, storageBytes: null, storageAt: 0, at: 5, poolUsed: 2 },
    backup: { count: 1, max: 8, last: { at: 1000, bytes: 2000 } },
  };
  assert.equal((await call('POST', { body: push })).status, 403);
  assert.equal((await call('POST', { kind: 'none', via: 'master', body: push })).status, 401);
  assert.equal((await call('POST', { via: 'master', body: { quota: {} } })).status, 400);
  assert.equal(fleetStatus().quota, null);
  assert.equal((await call('POST', { via: 'master', body: push })).status, 200);
  assert.equal((await call('GET', { kind: 'user' })).status, 403);
  const { data } = await call('GET');
  assert.equal(data.managed, true);
  assert.equal(data.portal, 'https://portal.example.org');
  assert.equal(data.quota.storageMiB, 2048);
  assert.equal(data.usage.storageBytes, null);
  assert.deepEqual(data.backup.last, { at: 1000, bytes: 2000 });
  assert.equal(data.stale, false);
  assert.ok(!JSON.stringify(data).includes('private-extra'));
  assert.equal(getProfile('admin').name, '新 名字');
  setFleetStatus(push, Date.now() - 6 * 60_000);
  assert.equal(fleetStatus().stale, true);
});

test('仅实例管理员可读活动布尔值，忙闲、启用计划、未知信号分别阻止休眠', async (t) => {
  const { installLoopMonitor, trackRequest } = await import('./runtime/loop-monitor.mjs');
  const { busPublish } = await import('./runtime/bus.mjs');
  const { setCurrentGen, clearCurrentGenIfMatches } = await import('./runtime/gen.mjs');
  const { enqueueFront, clearQueue } = await import('./runtime/claude-queue.mjs');
  const { routineRunning } = await import('./runtime/routines-runner.mjs');
  const { makeScheduleService } = await import('./plugins/schedule.mjs');
  const router = createRouter();
  const dispose = await registerFleetRoutes(router, { identify: ({ kind }) => ({ kind }), noAuth: false });
  t.after(dispose);
  const read = async (kind = 'admin', status = 200) => {
    let data;
    await router.dispatch({ method: 'GET', url: '/api/fleet/activity', kind }, {
      writeHead(code, headers) { assert.equal(code, status); assert.equal(headers['Cache-Control'], 'no-store'); },
      end(body) { assert.ok(!body.includes('private-')); data = JSON.parse(body); },
    });
    return data;
  };
  await read('none', 401);
  await read('user', 403);
  assert.ok((await read()).unknown);
  installLoopMonitor();
  const idle = await read();
  assert.ok(!idle.busy && !idle.scheduled && !idle.unknown);
  assert.ok(idle.wakeable && idle.nextAt === null);
  for (const key of ['admin', 'codex:admin', 'agy:admin']) {
    const gen = { sessionId: 'private-session', done: false };
    setCurrentGen(key, gen);
    assert.ok((await read()).busy);
    clearCurrentGenIfMatches(key, gen);
  }
  globalThis.fixtureRuns = 1;
  assert.ok((await read()).signals.extensions);
  globalThis.fixtureRuns = null;
  assert.ok((await read()).unknown);
  globalThis.fixtureRuns = 0;
  // 轮说完之后还挂着的：后台在干活算忙；约了稍后继续、说不出时刻的，不能放它睡
  globalThis.fixturePending = { busy: true, planned: false };
  assert.ok((await read()).busy);
  globalThis.fixturePending = { busy: false, planned: true };
  const waiting = await read();
  assert.ok(!waiting.busy && waiting.scheduled && !waiting.wakeable && waiting.nextAt === null);
  globalThis.fixturePending = null;
  assert.ok((await read()).unknown);
  globalThis.fixturePending = { busy: false, planned: false };
  busPublish('admin', { type: 'studio.job', id: 'private-job', state: 'running' });
  assert.ok((await read()).signals.media);
  busPublish('admin', { type: 'studio.job', id: 'private-job', state: 'done' });
  enqueueFront('admin', 'private-sid', { text: 'private-message' });
  assert.ok((await read()).signals.queued);
  clearQueue('admin', 'private-sid');
  for (const url of ['/api/files/upload', '/api/upload-chunk', '/api/file?path=private-file', '/s/private-item']) {
    const res = new EventEmitter();
    trackRequest({ method: 'GET', url }, res);
    assert.ok((await read()).signals.transfers);
    res.emit('close');
  }
  routineRunning.add('private-routine');
  assert.ok((await read()).signals.routines);
  routineRunning.clear();
  const cleanup = [];
  const plugin = makeScheduleService({ alive: true, dataDir: at('schedule-test'), runtime: { production: true }, onDispose: (fn) => cleanup.push(fn) });
  try {
    const job = plugin.schedule('test', { daily: '02:00' }, async () => assert.ok((await read()).signals.pluginJobs));
    assert.ok((await read()).signals.pluginSchedules);
    await job.runNow();
  } finally { cleanup.forEach((fn) => fn()); }
  assert.ok(!(await read()).scheduled);
  write('routines.json', [{ enabled: true, nextRun: 9e12, prompt: 'private-contents' }, { enabled: true, nextRun: 8e12 }, { enabled: true, nextRun: null }, { enabled: false, nextRun: 5 }]);
  const planned = await read();
  assert.ok(planned.scheduled && planned.wakeable);
  assert.equal(planned.nextAt, 8e12);
  writeFileSync(at('routines.json'), '{');
  const broken = await read();
  assert.ok(broken.unknown && !broken.wakeable);
  write('routines.json', [{ enabled: false }]);
  assert.deepEqual(await read(), idle);
});
