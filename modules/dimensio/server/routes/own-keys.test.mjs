// 成员自己的 Key 在 dimensio 里（真起一个成员实例）：各人各的实例与数据；服主停用「成员使用自己的 API Key」当场生效、
// 不重启实例，重新启用就恢复，成员自己从浏览器改不了；删号归档时不带凭据。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'dim-own-keys-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'),
  DIMENSIO_DATA_DIR: path.join(root, 'dimensio'), DIMENSIO_CUSTOM_PROVIDERS_DIR: path.join(root, 'dimensio', 'custom-providers'),   // 管理员那份也放临时目录
  BRIDGE_MODULES_SKIP: 'codex,agy,studio', DIMENSIO_TENANT_PORT_BASE: String(20000 + (process.pid % 20000)), HARNESS_PORT: String(45000 + (process.pid % 5000)),
});
for (const k of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY']) delete process.env[k];
for (const d of ['vault', 'dimensio/custom-providers']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), outboundProxy: 'off', features: { multiUser: true }, defaultsVersion: 2 }));

const { loadModules, getModule } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { registerHarnessRoutes, drainHarnesses } = await import('./harness.mjs');
const { contextFor, inLane, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const routines = await import('@bridge/core/routines.mjs');
const { runRoutine } = await import('@bridge/core/runtime/routines-runner.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const { ownKeyHolders } = await import('@bridge/core/runtime/own-keys-holders.mjs');
const { deleteAccount } = await import('@bridge/core/runtime/account-lifecycle.mjs');
const users = await import('@bridge/core/users.mjs');

for (const n of ['alice', 'bob']) { await users.createUser(n, 'pw-12345-' + n, 'user'); users.setAgents(n, ['claude', 'dimensio']); }
const idOf = (n) => users.accountId(users.getUser(n)), home = (n) => path.join(root, 'users', idOf(n));

let mw = null;
registerHarnessRoutes({ use: (fn) => { mw = fn; } }, { identify: (req) => ({ ...userIdentity(req.headers['x-test-user']), ...(req.headers['x-test-actor'] ? { actor: 'admin' } : {}) }) });
const srv = http.createServer((req, res) => { Promise.resolve(mw(req, res, new URL(req.url, 'http://x'))).catch((e) => { res.writeHead(500); res.end(String(e)); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
after(async () => { await drainHarnesses(); srv.closeAllConnections(); srv.close(); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
const call = async (who, method, p, body, headers = {}) => {
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/harness/api${p}`, { method, headers: { 'x-test-user': idOf(who), 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
};
const service = (name) => ({ name, baseUrl: 'http://8.8.8.8/v1', authStyle: 'none', models: [{ id: 'm-1', enabled: true, kind: 'chat' }] });   // 不要 Key 的：保存时一个请求都不发
const customs = async (who) => (await call(who, 'GET', '/info')).body.catalog.filter((p) => p.custom).map((p) => [p.name, p.custom.hidden === true]);

test('各人各的；服主停用当场生效、不重启实例，重新启用就恢复；成员从浏览器改不了这个开关', async () => {
  const made = await call('alice', 'POST', '/custom-providers', service('甲的'));
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual(await customs('alice'), [['甲的', false]]);
  assert.deepEqual(await customs('bob'), []);
  assert.equal((await call('bob', 'GET', '/custom-providers/' + made.body.id)).status, 404);
  assert.equal(ownKeyHolders(), 1);
  // 管理员代发的那一轮里来的：甲在里面填着自己的 Key，整个不给用；乙没填，照旧
  const proxied = { 'x-test-actor': '1' };
  const no = await call('alice', 'GET', '/info', undefined, proxied);
  assert.deepEqual([no.status, /仅限成员本人使用/.test(no.body.error)], [403, true]);
  assert.equal((await call('bob', 'GET', '/info', undefined, proxied)).status, 200);
  // 换到代发 / 换回本人，能用哪几家跟着重算；定时任务内容是代发的，到点同样进不了甲的实例
  const has = (ctx) => ctx.allowDimensio && ctx.agents.includes('dimensio'), as = (n, more) => contextFor({ ...userIdentity(idOf(n)), ...more });
  assert.deepEqual([has(as('alice')), has(inLane(as('alice'), true)), has(inLane(as('alice', { actor: 'admin' }), false)), has(inLane(as('bob'), true))], [true, false, true, true]);
  const ctx = as('alice'), run = async (lent) => {
    const t = routines.create(ctx.dataDir, { agent: 'dimensio', prompt: '写早报', schedule: { type: 'daily', time: '08:00' }, lent });
    await runRoutine(ctx, t.id, 'schedule');
    return /无权限/.test(routines.get(ctx.dataDir, t.id).lastPreview);
  };
  assert.deepEqual([await run(true), await run(false)], [true, false]);

  const since = (await call('alice', 'GET', '/info')).body.build.startedAt;
  setPolicy({ member: { ownKeys: false } });
  for (let i = 0; i < 50 && !(await customs('alice'))[0][1]; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await customs('alice'), [['甲的', true]]);
  assert.equal((await call('alice', 'POST', '/custom-providers', service('再来一个'))).status, 403);
  // 反代会剥掉只有 bridge 能带的那个头
  assert.equal((await call('alice', 'POST', '/family/own-keys', { open: true }, { 'x-dimensio-family-call': '1' })).status, 403);
  assert.deepEqual(await customs('alice'), [['甲的', true]]);

  setPolicy({ member: { ownKeys: true } });
  for (let i = 0; i < 50 && (await customs('alice'))[0][1]; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await customs('alice'), [['甲的', false]]);
  assert.equal((await call('alice', 'GET', '/info')).body.build.startedAt, since, '还是同一个进程');
});

test('删号归档：他存在 dimensio 里的 Key 不进归档，对话与服务清单留着', async () => {
  const dir = path.join(home('alice'), '.bridge', 'dimensio', 'custom-providers');
  for (const f of ['connector-secrets.json', 'connector-secrets.key']) writeFileSync(path.join(dir, f), '{}');
  assert.equal(getModule('dimensio').holdsKeys('u:' + idOf('alice')), true);
  const r = await deleteAccount('alice', { mode: 'archive' });
  assert.equal(r.data, 'archived', r.dataError || '');
  const kept = readdirSync(path.join(r.archive, '.bridge', 'dimensio', 'custom-providers'));
  assert.deepEqual(kept.filter((n) => n.startsWith('connector-secrets')), []);
  assert.ok(existsSync(path.join(r.archive, '.bridge', 'dimensio', 'custom-providers', 'providers.json')));
});
