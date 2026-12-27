// 成员沙箱里逐家放开的接口：只收有开关的两家，存进 config.json 且不动别的键，存着的与正在生效的不一样就标成待重启。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const root = mkdtempSync(path.join(os.tmpdir(), 'admin-accounts-'));
after(() => { rmSync(root, { recursive: true, force: true }); });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), BRIDGE_MODULES_SKIP: 'codex,agy,studio,dimensio' });
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2, memberBox: { enabled: true, readOnly: ['/opt/node'], agents: ['codex', 'agy'] } }));

const { registerAccountAdminRoutes } = await import('./admin-accounts.mjs');
const { _forceBoxForTest } = await import('../runtime/member-box.mjs');
const routes = {};
registerAccountAdminRoutes({ on: (_m, p, fn) => { routes[p] = fn; } }, { gate: () => true, userAction: (fn) => fn, touched: (_b, r) => r });
const set = (b) => routes['/api/admin/access/box/agent'](b);
const saved = () => JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8')).memberBox;
_forceBoxForTest(true);

test('关掉 Codex、关掉 Antigravity，再都打开：别的键原样，和正在生效的不同才算待重启', () => {
  let r = set({ agent: 'codex', open: false });
  assert.deepEqual(r.box.agents, [{ id: 'codex', open: false, pendingRestart: true }, { id: 'agy', open: true, pendingRestart: false }]);
  assert.equal(r.box.pendingRestart, true);
  assert.deepEqual(saved(), { enabled: true, readOnly: ['/opt/node'], agents: ['agy'], agentsOff: ['codex'] });
  set({ agent: 'agy', open: false });
  assert.deepEqual(saved().agentsOff, ['codex', 'agy']);
  set({ agent: 'codex', open: true });
  r = set({ agent: 'agy', open: true });
  assert.equal(r.box.pendingRestart, false);
  assert.deepEqual(saved(), { enabled: true, readOnly: ['/opt/node'], agents: ['codex', 'agy'], agentsOff: [] });
});

test('没有开关的分页、缺参数一律拒绝，配置不动', () => {
  const before = saved();
  for (const b of [{ agent: 'claude', open: false }, { agent: 'dimensio', open: false }, { agent: 'codex' }, { open: true }, {}]) assert.ok(set(b).error, JSON.stringify(b));
  assert.deepEqual(saved(), before);
});
