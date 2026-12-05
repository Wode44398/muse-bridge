import test from 'node:test';
import assert from 'node:assert/strict';
import { getAppServer, listAppServers, readUsage, removeAppServer, LOCAL_ID } from './instances.mjs';
import { CodexAppServer } from './turn.mjs';

test('工厂：默认实例 local；同 id 取回同一个；新 id 新建并带上 home / label', async () => {
  const local = getAppServer();
  assert.ok(local instanceof CodexAppServer);
  assert.equal(local.id, LOCAL_ID);
  assert.equal(local.home, null);
  assert.equal(getAppServer(LOCAL_ID), local);
  const other = getAppServer('acc-x', { home: '/tmp/never-started', label: '号 X', id: 'ignored' });
  assert.equal(other.id, 'acc-x');
  assert.equal(other.home, '/tmp/never-started');
  assert.equal(other.label, '号 X');
  assert.ok(listAppServers().includes(other));
  assert.equal(await removeAppServer('acc-x'), true);
  assert.ok(!listAppServers().includes(other));
});

test('readUsage：进程没在跑不拉起；有缓存回缓存并标 stale，没有就回 not-running', async (t) => {
  const server = getAppServer(LOCAL_ID);
  let started = 0;
  server.ensureStarted = async () => { started++; };
  t.after(() => { delete server.ensureStarted; delete server._requestRaw; server.proc = null; });

  const cold = await readUsage();
  assert.deepEqual(cold, { available: false, buckets: [], updatedAt: null, reason: 'not-running' });
  assert.equal(started, 0);

  // 跑着：照常读，60 秒内复用
  server.proc = { pid: 1 };
  let reads = 0;
  server._requestRaw = async (method) => {
    reads++;
    assert.equal(method, 'account/rateLimits/read');
    return { rateLimits: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1 } } };
  };
  const live = await readUsage();
  assert.equal(live.available, true);
  assert.equal(live.buckets[0].windows[0].usedPercent, 40);
  assert.equal((await readUsage()).updatedAt, live.updatedAt);
  assert.equal(reads, 1);

  // 停了且缓存过期：回上次的数据，标 stale，不读也不起
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
  server.proc = null;
  const stale = await readUsage();
  assert.equal(stale.stale, true);
  assert.equal(stale.buckets[0].windows[0].usedPercent, 40);
  assert.equal(reads, 1);
});
