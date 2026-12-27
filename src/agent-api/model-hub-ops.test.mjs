// hub.* 操作（ops/model-hub.mjs）：经进程内请求走真的 /api/model-hub/* 路由，谁动哪一份由路由按身份定；
// 线路按 id 合并（没提到的照旧、Key 不丢），返回里不带 Key。上游一律 mock 全局 fetch。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-hub-ops-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio,studio';
mkdirSync(path.join(tmp, 'vault'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 18996, token: 'test-token-not-real', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true } }, null, 2));

const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { setInternalRouter } = await import('./internal.mjs');
const { callOp, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');
const { registerModelHubRoutes } = await import('../routes/model-hub.mjs');
const H = await import('../runtime/model-hub/registry.mjs');

const identify = (req) => req[INTERNAL_IDENTITY] || { kind: 'none' };
const router = createRouter();
registerModelHubRoutes(router, { identify });
setInternalRouter(router);
H._resetHubForTests(path.join(tmp, 'model-hub'));

const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
const env = { via: 'mcp', identity: adminId };
const run = (op, args = {}, ctx = admin) => callOp(ctx, op, args, env);
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e && e.stack)); return e.code; } };

const svc = H.createHubService({ name: '家里Win11', kind: 'openai', baseUrl: 'http://100.64.0.9:8090/v1', lines: [{ label: '主 Key', key: 'sk-old-aaaa1111' }], models: [{ id: 'basalt-x' }] });

test('管理员动的是服务器那一份；成员只有自己那一份，看不到服务器的；12-13 起同机 agent 实例（主机身份）也能用', async () => {
  const { createUser, getUser, accountId } = await import('../users.mjs'), { userIdentity } = await import('../runtime/identity.mjs');
  await createUser('amy', 'pw-amy-12345', 'user');
  const id = userIdentity(accountId(getUser('amy'))), as = (op, args) => callOp(contextFor(id), op, args, { via: 'mcp', identity: id });
  assert.deepEqual((await as('hub.services', {})).services, []);
  assert.equal(await code(as('hub.service_update', { id: svc.id, name: '改掉' })), 'not_found');
  const inst = contextFor(adminId); inst.agentCaller = 'dimensio';
  assert.notEqual(await code(run('hub.services', {}, inst)), 'forbidden');
});

test('hub.services：列出地址与线路，不带 Key；按名字也能找', async () => {
  const r = await run('hub.services');
  const s = r.services.find((x) => x.id === svc.id);
  assert.equal(s.baseUrl, 'http://100.64.0.9:8090/v1');
  assert.equal(s.lines[0].hasKey, true);
  assert.ok(!JSON.stringify(r).includes('sk-old'));
  const one = await run('hub.services', { id: '家里Win11' });
  assert.equal(one.service.id, svc.id);
  assert.ok(one.service.models.some((m) => m.id === 'basalt-x'));
  assert.equal(await code(run('hub.services', { id: 'nope' })), 'not_found');
});

test('hub.service_update：改地址回报改动；线路按 id 合并、Key 不丢；加新线路要 key', async () => {
  const r = await run('hub.service_update', { id: svc.id, baseUrl: 'https://basalt.example.com/v1' });
  assert.deepEqual(r.changed, [{ key: 'baseUrl', from: 'http://100.64.0.9:8090/v1', to: 'https://basalt.example.com/v1' }]);
  const lid = r.service.lines[0].id;
  const r2 = await run('hub.service_update', { id: svc.id, lines: [{ id: lid, label: '家里' }, { label: '备用', key: 'sk-new-bbbb2222' }] });
  assert.equal(r2.service.lines.length, 2);
  assert.equal(r2.service.lines[0].label, '家里');
  assert.ok(r2.service.lines.every((l) => l.hasKey), '原线路的 Key 不丢');
  assert.ok(!JSON.stringify(r2).includes('sk-new'));
  assert.equal(await code(run('hub.service_update', { id: svc.id, lines: [{ label: 'x' }] })), 'bad_args');
  assert.equal(await code(run('hub.service_update', { id: svc.id, lines: [{ id: 'l-ffffffff' }] })), 'bad_args');
  assert.equal(await code(run('hub.service_update', { id: svc.id })), 'bad_args');
  assert.equal(await code(run('hub.service_update', { id: svc.id, baseUrl: 'not a url' })), 'bad_args');
  const r3 = await run('hub.service_update', { id: svc.id, lines: [{ id: r2.service.lines[1].id, remove: true }] });
  assert.equal(r3.service.lines.length, 1);
});

test('hub.service_test：默认用文本模型、打到新地址', async () => {
  const realFetch = globalThis.fetch;
  let hit = '';
  globalThis.fetch = async (url) => { hit = String(url); return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  try {
    const r = await run('hub.service_test', { id: svc.id });
    assert.equal(r.model, 'basalt-x');
    assert.equal(r.result.ok, true, JSON.stringify(r.result));
    assert.ok(hit.startsWith('https://basalt.example.com/v1/'), hit);
  } finally { globalThis.fetch = realFetch; }
});
