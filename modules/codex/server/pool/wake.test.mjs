// 停着的号也读得到额度；没起过名字的号，管理员看到登录邮箱、成员看不到。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome } from './homes.mjs';
import { _setHostFactoryForTest, _resetHostsForTest, reapIdle, touch } from './hosts.mjs';
import { _resetLimitsForTest, _storeForTest, cachedLimits } from './limits.mjs';
import { wakeForLimits, _resetWakeForTest } from './wake.mjs';
import { poolSnapshot } from './index.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';

const ADMIN = { kind: 'admin', key: 'admin' };
const HOUR = 3600_000;
const wake = async (opts) => { const w = wakeForLimits(opts); await w.done; return w.ids; };
const limits = (resetsAt) => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: 32, windowDurationMins: 300, resetsAt } } });

// 用真的进程登记表（readLimits 只认登记在里面的），把会起进程、发请求的两处换掉
function setup(t, { fail = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-wake-'));
  const codexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(dir, 'local');   // 别碰真的 ~/.codex
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetLimitsForTest(); _resetHostsForTest(); _resetWakeForTest();
  const started = [], ids = [];
  const add = (id, extra = {}) => {
    const home = id === 'local' ? process.env.CODEX_HOME : createHome(id);
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'auth.json'), '{}');
    accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home, ...extra });
    const s = getAppServer(id, { home, inherit: 'pool' });
    ids.push(id);
    s.ensureStarted = async () => {
      if (s.proc) return;
      started.push(id);
      if (fail) throw new Error('起不来');
      s.proc = { pid: 9 }; s.ready = true; s.readyAt = 1;
    };
    s.request = async (method) => {
      await s.ensureStarted();
      return method === 'account/rateLimits/read' ? limits(Date.now() / 1000 + 3600) : { account: { type: 'chatgpt', planType: 'plus', email: `${id}@example.test` } };
    };
    return s;
  };
  t.after(async () => {
    for (const id of ids) { const s = getAppServer(id); s.proc = null; s.ready = false; s.stop = async () => true; await removeAppServer(id, { graceful: false }); }
    _setHostFactoryForTest(null); _resetHostsForTest(); _resetWakeForTest(); _resetLimitsForTest();
    if (codexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = codexHome;
    rmSync(dir, { recursive: true, force: true });
  });
  return { add, started };
}

test('没有读数的停着的号：起一次、读到；有读数后不再为它起', async (t) => {
  const { add, started } = setup(t);
  const s = add('cx-idle');
  assert.deepEqual(await wake(), ['cx-idle']);
  assert.equal(cachedLimits('cx-idle').buckets[0].windows[0].usedPercent, 32);
  s.proc = null; s.ready = false;   // 被空闲回收停了
  assert.deepEqual(await wake({ now: Date.now() + HOUR / 2 }), []);
  assert.deepEqual(started, ['cx-idle']);
  // 读数里的窗口已经重置：那个百分比不作数了，再读一次
  assert.deepEqual(await wake({ now: Date.now() + 2 * HOUR }), ['cx-idle']);
});

test('手动刷新：停着的号不管有没有读数都读', async (t) => {
  const { add } = setup(t);
  add('cx-idle');
  _storeForTest('cx-idle', limits(Date.now() / 1000 + 3600), { full: true });
  assert.deepEqual(await wake(), []);
  assert.deepEqual(await wake({ force: true }), ['cx-idle']);
});

test('停用的、API Key 的、没登录完的不起', async (t) => {
  const { add, started } = setup(t);
  add('cx-off', { disabled: true });
  add('cx-key', { kind: 'apikey' });
  add('cx-new', { pending: true });
  assert.deepEqual(await wake({ force: true }), []);
  assert.deepEqual(started, []);
});

test('本机账号和号池里的是同一个 ChatGPT 账号：只读界面上列出来的那个', async (t) => {
  const { add } = setup(t);
  add('local', { kind: 'local', chatgptAccountId: 'acct-1', email: 'me@example.test' });
  add('cx-same', { chatgptAccountId: 'acct-1', email: 'me@example.test' });
  accounts.setActive('cx-same');
  assert.deepEqual(await wake({ force: true }), ['cx-same']);
  accounts.setActive('local');
  accounts.setFreeze('cx-same', { frozen: true });
  assert.deepEqual(await wake({ force: true }), ['local']);
});

test('同一个工作区里两个人的号：两个都列，两个都读', async (t) => {
  const { add } = setup(t);
  add('local', { kind: 'local', chatgptAccountId: 'team', email: 'a@example.test' });
  add('cx-b', { chatgptAccountId: 'team', email: 'b@example.test' });
  assert.deepEqual((await wake({ force: true })).sort(), ['cx-b', 'local']);
});

test('冻结的不自动起，手动刷新才读', async (t) => {
  const { add } = setup(t);
  add('cx-ok'); add('cx-ice');
  accounts.setActive('cx-ok');
  accounts.setFreeze('cx-ice', { frozen: true });
  assert.deepEqual(await wake(), ['cx-ok']);
  assert.deepEqual(await wake({ force: true }), ['cx-ice']);
});

test('同时最多起三个，全部都读到', async (t) => {
  const { add } = setup(t);
  let now = 0, most = 0;
  for (const id of ['cx-1', 'cx-2', 'cx-3', 'cx-4', 'cx-5']) {
    const s = add(id), start = s.ensureStarted;
    s.ensureStarted = async () => { if (s.proc) return; now += 1; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 5)); await start(); now -= 1; };
  }
  assert.equal((await wake()).length, 5);
  assert.equal(most, 3);
  for (const id of ['cx-1', 'cx-5']) assert.ok(cachedLimits(id)?.available);
});

test('只为读数起的进程几分钟没人用就停，设成不回收也停；用过的按平常算', async (t) => {
  const { add } = setup(t);
  accounts.setPoolSettings({ idleStopMinutes: 0 });
  for (const id of ['cx-probe', 'cx-used']) { const s = add(id); s.stop = async () => { s.proc = null; s.ready = false; return true; }; }
  await wake();
  touch('cx-used');
  assert.deepEqual(await reapIdle(Date.now() + 60_000), []);
  assert.deepEqual(await reapIdle(Date.now() + 6 * 60_000), ['cx-probe']);
});

test('排队时被真用起来的不算读数用的；排队时被停用的不起；换过进程的标记作废', async (t) => {
  const { add, started } = setup(t);
  let open; const gate = new Promise((r) => { open = r; });
  const stopped = (s) => { s.stop = async () => { s.proc = null; s.ready = false; return true; }; return s; };
  for (const id of ['cx-1', 'cx-2', 'cx-3']) { const s = stopped(add(id)), start = s.ensureStarted; s.ensureStarted = async () => { await gate; await start(); }; }
  const used = stopped(add('cx-used'));
  add('cx-off');
  const w = wakeForLimits();
  touch('cx-used'); await used.ensureStarted();
  accounts.updateAccount('cx-off', { disabled: true });
  open(); await w.done;
  assert.ok(!started.includes('cx-off'));
  getAppServer('cx-3').proc = { pid: 10 };   // 崩过、又被别处懒启动
  assert.deepEqual((await reapIdle(Date.now() + 6 * 60_000)).sort(), ['cx-1', 'cx-2']);
});

test('起不来的：不抛，隔一段才再试；手动刷新照样试', async (t) => {
  const { add, started } = setup(t, { fail: true });
  t.mock.method(console, 'warn', () => {});
  add('cx-bad');
  const now = Date.now();
  await wake({ now });
  await wake({ now: now + 60_000 });
  assert.equal(started.length, 1);
  await wake({ now: now + 11 * 60_000 });
  await wake({ now: now + 11 * 60_000, force: true });
  assert.equal(started.length, 3);
});

test('占位名换成登录邮箱：只给管理员看，改过名字的照旧', async (t) => {
  const { add } = setup(t);
  const label = accounts.PLACEHOLDER_LABEL;
  add('cx-a', { label, email: 'a@example.test' });
  add('cx-b', { label, email: 'a@example.test', workspaceName: '设计组' });
  add('cx-c', { label: '工作号', email: 'c@example.test' });
  add('cx-d', { label });
  add('cx-k', { label, kind: 'apikey', email: 'k@example.test', shared: true });
  const names = async (ctx) => Object.fromEntries((await poolSnapshot(ctx)).accounts.map((a) => [a.id, a.label]));
  const admin = await names(ADMIN);
  assert.deepEqual([admin['cx-a'], admin['cx-b'], admin['cx-c'], admin['cx-d']], ['a@example.test', 'a@example.test · 设计组', '工作号', label]);
  // 改名框里预填的是显示名：原样存回来不算起名
  accounts.updateAccount('cx-a', { label: 'a@example.test' });
  assert.equal(accounts.getAccount('cx-a').label, label);
  const member = await poolSnapshot({ kind: 'user', key: 'u:bob' });
  assert.deepEqual(member.accounts.map((a) => a.label), [label]);
  assert.ok(!JSON.stringify(member).includes('example.test'));
});
