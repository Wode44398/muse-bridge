// 个人主机版（不设 BRIDGE_FLEET_MANAGED）必须和没有托管功能时完全一样。
// 每个用例都起一个干净的子进程：配置在模块加载时就定下来了，同一进程里切环境变量测不出真实启动的样子。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-unmanaged-'));
after(() => rmSync(root, { recursive: true, force: true }));
const src = path.dirname(fileURLToPath(import.meta.url));
const REGISTER = '--import=' + new URL('./modules/register.mjs', import.meta.url).href;
// 平台相关变量全都在、唯独没有总开关：这些值一个都不许生效
const strays = {
  BRIDGE_FLEET_TOKEN_HASH: 'f'.repeat(64), BRIDGE_FLEET_ALLOWED_AGENTS: '', BRIDGE_FLEET_NAME: '平台起的名字', BRIDGE_FLEET_PORTAL: 'https://portal.example.org',
};
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRIDGE_|CLAUDE|ANTHROPIC_|VERTEX_|GEMINI_|VAULT_PATH|PV_|PORT$|NODE_)/.test(k)));

function probe(name, config, env = {}) {
  const dir = path.join(root, name);
  spawnSync(process.execPath, ['-e', `require('node:fs').mkdirSync(${JSON.stringify(dir)},{recursive:true})`]);
  if (config) writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  const code = `
    const c = await import('./config/index.mjs');
    const { createRouter } = await import('./runtime/router.mjs');
    const { registerAuthRoutes } = await import('./routes/auth.mjs');
    const { registerFleetRoutes } = await import('./routes/fleet.mjs');
    const { agentSwitches } = await import('./runtime/agent-status.mjs');
    const { getProfile } = await import('./runtime/profiles.mjs');
    const { audienceManaged } = await import('./routes/admin-accounts.mjs');
    const { updateHint } = await import('./config/fleet.mjs');
    const { startupTokenLabel, startupIngressLabel } = await import('./cli/access.mjs');
    const router = createRouter();
    registerAuthRoutes(router, { identify: () => ({ kind: 'admin', user: null }) });
    await registerFleetRoutes(router, { identify: () => ({ kind: 'admin' }), noAuth: false });
    let auth;
    await router.dispatch({ method: 'GET', url: '/api/auth', headers: {} }, { writeHead() {}, end(b) { auth = JSON.parse(b); } });
    process.stdout.write('\\n@@' + JSON.stringify({
      features: c.FEATURES, token: c.TOKEN, hash: c.TOKEN_HASH, origin: c.PUBLIC_ORIGIN, share: c.shareOrigin(), alt: c.publicAltOrigins(), pv: c.PV_PUBLIC_DOMAIN,
      audience: c.DEPLOY.audienceSource, auth: auth.features, name: auth.name, profile: getProfile('admin').name,
      routes: ['activity', 'status'].map((r) => router.has('GET', '/api/fleet/' + r)), off: Object.values(agentSwitches()).filter((v) => !v).length,
      managed: audienceManaged({ config: {} }), hint: updateHint(), label: startupTokenLabel(c.TOKEN, c.TOKEN_HASH), ingress: startupIngressLabel(),
    }));`;
  const r = spawnSync(process.execPath, [REGISTER, '--input-type=module', '-e', code], {
    cwd: src, encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: { ...clean, BRIDGE_DATA_ROOT: dir, HOME: dir, USERPROFILE: dir, BRIDGE_MODULES_SKIP: 'all', ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return { ...JSON.parse(r.stdout.split('@@')[1]), dir };
}

const config = {
  token: 'personal-token-value', features: { multiUser: true, remoteAdmin: false }, publicOrigin: 'https://bridge.example.org', pvPublicDomain: 'Example.org',
  shareOrigin: 'https://hk.example.org/', publicAltOrigins: ['https://hk.example.org'],
};

test('配置、公网地址、备用线路、分页开关和启动日志不受遗留的平台变量影响', () => {
  const plain = probe('a', config);
  const { dir: _a, ...x } = plain;
  const { dir: _b, ...y } = probe('b', config, strays);
  assert.deepEqual(y, x);
  assert.deepEqual(x.features, { multiUser: true, remoteAdmin: false });
  assert.equal(x.token, 'personal-token-value');
  assert.equal(x.hash, '');
  assert.equal(x.origin, 'https://bridge.example.org');
  assert.equal(x.share, 'https://hk.example.org');
  assert.deepEqual(x.alt, ['https://hk.example.org']);
  assert.equal(x.pv, 'example.org');
  assert.deepEqual(Object.keys(x.auth).sort(), ['multiUser', 'register', 'remoteAdmin']);
  assert.equal(x.name, null);
  assert.equal(x.profile, null);
  assert.deepEqual(x.routes, [false, false]);
  assert.equal(x.off, 0);
  assert.equal(x.managed, null);
  assert.equal(x.hint, '');
  assert.match(x.label, /^pers…/);
  assert.match(x.ingress, /快速隧道/);
});

test('启动日志：没设托管变量不出声；误设为托管、或写成 true 之类不起作用的值，都说明一句', async () => {
  const { fleetNotice, fleetManaged } = await import('./config/fleet.mjs');
  for (const v of [undefined, '', '0', 'false', 'off']) assert.equal(fleetNotice({ BRIDGE_FLEET_MANAGED: v }), '', String(v));
  assert.match(fleetNotice({ BRIDGE_FLEET_MANAGED: '1' }), /平台托管.*个人主机请去掉/);
  for (const v of ['true', 'yes', '2']) {
    assert.equal(fleetManaged({ BRIDGE_FLEET_MANAGED: v }), false);
    assert.match(fleetNotice({ BRIDGE_FLEET_MANAGED: v }), /已忽略/);
  }
});

test('首次启动照样生成访问令牌；多用户开关仍以本机设置为准，没设过才看部署形态', () => {
  const fresh = probe('c', null, strays);
  assert.ok(fresh.token.length >= 24);
  assert.equal(JSON.parse(readFileSync(path.join(fresh.dir, 'config.json'), 'utf8')).token, fresh.token);
  for (const [deploy, multiUser, want] of [['server', false, false], ['desktop', true, true], ['docker', undefined, false]]) {
    const r = probe(deploy, { ...config, features: { multiUser } }, { BRIDGE_DEPLOY: deploy });
    assert.equal(r.features.multiUser, want, deploy);
    assert.equal(r.features.remoteAdmin, true);
  }
  assert.equal(probe('env', { token: config.token }, { BRIDGE_AUDIENCE: 'shared' }).features.multiUser, true);
});
