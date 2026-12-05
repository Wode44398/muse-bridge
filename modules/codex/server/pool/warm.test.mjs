// 当前号常驻：预热跟着「使用中」的号走（不是固定本机账号）；停用 / 没登录的不起；切号后跟着起；空闲回收跳过当前号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome } from './homes.mjs';
import { _setHostFactoryForTest, _resetHostsForTest, reapIdle } from './hosts.mjs';
import { _resetLimitsForTest } from './limits.mjs';
import { warmActive, watchActive, _resetWarmForTest } from './warm.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';

function freshRegistry(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-warm-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetLimitsForTest();
  _resetWarmForTest();
  t.after(() => {
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    rmSync(dir, { recursive: true, force: true });
  });
}

function addLoggedIn(id, extra = {}) {
  const home = createHome(id);
  writeFileSync(path.join(home, 'auth.json'), '{}');
  return accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home, ...extra });
}

function fakeFactory() {
  const started = [];
  const servers = new Map();
  return {
    started,
    factory: (account) => {
      let s = servers.get(account.id);
      if (s) return s;
      s = {
        id: account.id, ready: true, readyAt: 1, proc: { pid: 7 }, turns: new Map(), serverRequests: new Map(), starting: null,
        async ensureStarted() { started.push(account.id); },
        async request(method) { return method === 'account/read' ? { account: { type: 'chatgpt', planType: 'plus' } } : {}; },
        subscribe() { return () => {}; },
        async stop() { return true; },
        resetBackoff() {},
        status() { return { state: 'ready', pid: 7, activeTurns: 0, pendingServerRequests: 0, lastError: null }; },
      };
      servers.set(account.id, s);
      return s;
    },
  };
}

test('预热的是当前号，不是本机账号；停用的、没登录完的不起', async (t) => {
  freshRegistry(t);
  const fake = fakeFactory();
  _setHostFactoryForTest(fake.factory);
  addLoggedIn('cx-plus');
  accounts.setActive('cx-plus');

  const out = await warmActive();
  assert.equal(out?.accountId, 'cx-plus');
  assert.deepEqual(fake.started, ['cx-plus']);

  accounts.updateAccount('cx-plus', { disabled: true });
  fake.started.length = 0;
  assert.equal(await warmActive(), null);
  assert.deepEqual(fake.started, []);

  accounts.upsertAccount({ id: 'cx-new', label: 'x', kind: 'chatgpt', home: createHome('cx-new'), pending: true });
  accounts.setActive('cx-new');
  assert.equal(await warmActive(), null);
  assert.deepEqual(fake.started, []);
});

test('切号后跟着把新的当前号拉起来', async (t) => {
  freshRegistry(t);
  const fake = fakeFactory();
  _setHostFactoryForTest(fake.factory);
  addLoggedIn('cx-a');
  addLoggedIn('cx-b');
  accounts.setActive('cx-a');
  const off = watchActive();
  t.after(off);   // 别留到后面的测试里：那时工厂已换回真的，会拉起真进程
  await warmActive();
  fake.started.length = 0;

  accounts.setActive('cx-b');
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(fake.started.includes('cx-b'), '切到 cx-b 后它被拉起');
});

test('空闲回收跳过当前号，别的空闲号照停', async (t) => {
  freshRegistry(t);
  addLoggedIn('cx-a');
  addLoggedIn('cx-b');
  accounts.setActive('cx-a');
  const stopped = [];
  for (const id of ['cx-a', 'cx-b']) {
    const s = getAppServer(id, { home: accounts.getAccount(id).home, inherit: 'pool' });
    s.proc = { pid: 9 };
    s.readyAt = 1;
    s.stop = async () => { stopped.push(id); return true; };
  }
  t.after(async () => {
    for (const id of ['cx-a', 'cx-b']) {
      const s = getAppServer(id);
      s.proc = null;
      s.stop = async () => true;
      await removeAppServer(id, { graceful: false });
    }
  });
  const out = await reapIdle(Date.now() + 24 * 3600_000);
  assert.deepEqual(out, ['cx-b']);
  assert.deepEqual(stopped, ['cx-b']);
});
