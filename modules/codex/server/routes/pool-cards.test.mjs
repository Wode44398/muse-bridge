// 重置卡的接口：只有管理员看得到、用得了；用的时候没带 confirm 一律不发出去；报错带着原因代号。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'cx-cards-'))), data = path.join(root, 'data'), users = path.join(root, 'users');
const put = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v)); return f; };
put(path.join(data, 'config.json'), { port: 18993, token: 'codex-cards-test-token-0123456', usersRoot: users, features: { multiUser: true }, defaultsVersion: 2 });
put(path.join(users, '_system/users.json'), { lin: { id: 'lin', name: 'lin', salt: 'x', hash: 'x', created: 1, disabled: false, tier: 'pro', trustAck: 1, agents: ['claude', 'codex'] } });
Object.assign(process.env, { BRIDGE_DATA_ROOT: data, CODEX_HOME: path.join(root, 'codex-home'), BRIDGE_MODULES_SKIP: 'studio,agy,dimensio', CODEX_BIN: process.execPath });   // 没装 Codex 的机器上这一页是关着的；进程换成假的，不会真去跑它
delete process.env.BRIDGE_USERS_ROOT; delete process.env.BRIDGE_SYSTEM_DIR;
put(path.join(data, 'codex/homes/cx-1/auth.json'), {});
put(path.join(data, 'codex/accounts.json'), { v: 1, activeId: 'local', accounts: [{ id: 'cx-1', label: '甲', kind: 'chatgpt', shared: true, home: path.join(data, 'codex/homes/cx-1') }] });

const { loadModules } = await import('@bridge/core/modules/registry.mjs'); await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerCodexPoolRoutes } = await import('./pool.mjs');
const { _setHostFactoryForTest, _resetHostsForTest } = await import('../pool/hosts.mjs');
const used = []; let outcome = 'reset';
_setHostFactoryForTest(() => ({
  ready: true, readyAt: 1, proc: { pid: 1 }, turns: new Map(), serverRequests: new Map(), async ensureStarted() {}, subscribe: () => () => {},
  status: () => ({ state: 'ready', pid: 1, activeTurns: 0 }),
  async request(method, params) {
    if (method === 'account/rateLimitResetCredit/consume') { used.push(params); return { outcome }; }
    return method === 'account/rateLimits/read' ? { rateLimits: null, rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'a', status: 'available', grantedAt: 1, expiresAt: 2 }] } } : { account: null };
  },
}));
const router = createRouter(); registerCodexPoolRoutes(router, { identify: (req) => (req.headers['x-who'] === 'admin' ? { kind: 'admin' } : { kind: 'user', user: 'lin', name: 'lin', tier: 'pro', agents: ['claude', 'codex'] }) });
const server = http.createServer((req, res) => router.dispatch(req, res)); await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); _setHostFactoryForTest(null); _resetHostsForTest(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
const call = async (who, url, body) => { const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/codex/pool/' + url, { headers: { 'x-who': who }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() }; };

test('成员看不到、用不了，共享给他的账号也一样', async () => {
  assert.equal((await call('lin', 'usage')).status, 200, '成员能用 Codex，下面的 403 是这两个接口自己挡的');
  assert.equal((await call('lin', 'reset-cards?id=cx-1')).status, 403);
  assert.equal((await call('lin', 'reset-credit', { id: 'cx-1', confirm: true })).status, 403);
  assert.equal(used.length, 0);
});

test('管理员：列得出；没带 confirm 不用；用了带回剩下的', async () => {
  assert.deepEqual((await call('admin', 'reset-cards?id=cx-1')).body, { count: 1, cards: [{ id: 'a', title: '', description: '', grantedAt: 1000, expiresAt: 2000 }] });
  assert.equal((await call('admin', 'reset-credit', { id: 'cx-1', creditId: 'a' })).status, 400);
  assert.equal(used.length, 0);
  const r = await call('admin', 'reset-credit', { id: 'cx-1', creditId: 'a', confirm: true });
  assert.deepEqual([r.status, r.body.ok, r.body.count, used[0].creditId], [200, true, 1, 'a']);
});

test('没真的重置：不是 2xx，带原因代号', async () => {
  outcome = 'nothingToReset';
  const r = await call('admin', 'reset-credit', { id: 'cx-1', confirm: true });
  assert.deepEqual([r.status, r.body.code], [409, 'nothingToReset']);
  assert.equal((await call('admin', 'reset-cards?id=nope')).status, 404);
});
