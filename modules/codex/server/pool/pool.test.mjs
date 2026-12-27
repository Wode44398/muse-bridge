import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { homesRoot, createHome, removeHome, baselineConfig, stashRollouts, orphansRoot } from './homes.mjs';
import { pickAccount, nextAccount, eligible, setModelSupport } from './router.mjs';
import { reachedFromRaw, _storeForTest, _resetLimitsForTest, markLimited, cooling, headroom, isLimitError } from './limits.mjs';
import { _setHostFactoryForTest, _resetHostsForTest } from './hosts.mjs';
import { startDeviceLogin, cancelLogin, loginStatus, deleteAccount, addApiKeyAccount, cleanupPending, _resetLoginForTest } from './login.mjs';

const ADMIN = { kind: 'admin', key: 'admin' };
const MEMBER = { kind: 'user', key: 'u:bob' };

function freshRegistry(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-pool-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetLimitsForTest();
  t.after(() => {
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    _resetLoginForTest();
    setModelSupport(() => true);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// 号池里的号要「登录完成」才可选：home 里放一个 auth.json（内容不读）。给成员借的用 API Key 的号：ChatGPT 登录的另有一个总开关，
// 默认关（lend.mjs，用例在 ../member/member.test.mjs）
function addLoggedIn(id, extra = {}) {
  const home = createHome(id);
  writeFileSync(path.join(home, 'auth.json'), '{}');
  return accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home, ...extra });
}

test('注册表：本机账号恒在、不能删；可改字段只认白名单', (t) => {
  freshRegistry(t);
  const list = accounts.listAccounts();
  assert.equal(list[0].id, 'local');
  assert.equal(accounts.removeAccount('local'), false);
  addLoggedIn('cx-a');
  accounts.updateAccount('cx-a', { label: '  工作号 ', shared: true, home: 'C:/evil', kind: 'local' });
  const a = accounts.getAccount('cx-a');
  assert.equal(a.label, '工作号');
  assert.equal(a.shared, true);
  assert.equal(a.kind, 'chatgpt');
  assert.notEqual(a.home, 'C:/evil');
  assert.equal(accounts.setActive('nope'), false);
  assert.ok(accounts.moveAccount('cx-a', 0));
  assert.equal(accounts.listAccounts()[0].id, 'cx-a');
});

test('设置：数值夹到范围、未知键丢掉', (t) => {
  freshRegistry(t);
  const s = accounts.setPoolSettings({ idleStopMinutes: 99999, memberMaxRuns: 0, goalsEnabled: 'yes', bogus: 1 });
  assert.equal(s.idleStopMinutes, 24 * 60);
  assert.equal(s.memberMaxRuns, 1);
  assert.equal(s.goalsEnabled, false);
  assert.equal(s.bogus, undefined);
});

test('home：基线配置；号池目录以外的不删', (t) => {
  freshRegistry(t);
  const toml = baselineConfig({ kind: 'chatgpt', features: { default_mode_request_user_input: true, 'bad key': true } });
  assert.match(toml.split('[')[0], /^model_context_window = 872000$/m);
  assert.match(toml, /cli_auth_credentials_store = "file"/);
  assert.match(toml, /model_provider = "openai"/);
  assert.match(toml, /\[features\]\ndefault_mode_request_user_input = true/);
  assert.doesNotMatch(toml, /bad key/);
  assert.throws(() => removeHome(os.tmpdir()), /拒绝/);
  assert.throws(() => removeHome(homesRoot()), /拒绝/);
  const home = createHome('cx-z');
  assert.ok(existsSync(path.join(home, 'config.toml')));
  mkdirSync(path.join(home, 'sessions', '2026', '11', '23'), { recursive: true });
  writeFileSync(path.join(home, 'sessions', '2026', '11', '23', 'rollout-x.jsonl'), '{}\n');
  const dest = stashRollouts('cx-z', home);
  assert.ok(dest.startsWith(orphansRoot()));
  assert.ok(existsSync(path.join(dest, '2026', '11', '23', 'rollout-x.jsonl')));
  removeHome(home);
  assert.equal(existsSync(home), false);
});

test('选号关：管理员用当前号；成员只能用共享号，没有就说明原因', (t) => {
  freshRegistry(t);
  assert.deepEqual(pickAccount(ADMIN), { accountId: 'local', reason: 'active' });
  assert.equal(pickAccount(MEMBER).reason, 'none-shared');
  addLoggedIn('cx-a', { shared: true, kind: 'apikey' });
  assert.equal(pickAccount(MEMBER).accountId, 'cx-a');
  accounts.updateAccount('local', { disabled: true });
  assert.equal(pickAccount(ADMIN).accountId, 'cx-a', '当前号停用了就顺延');
});

test('选号开：primary / fill / smart；冷却、停用、未登录、模型不支持的都排除', (t) => {
  freshRegistry(t);
  accounts.updateAccount('local', { disabled: true });
  addLoggedIn('cx-a');
  addLoggedIn('cx-b');
  accounts.upsertAccount({ id: 'cx-c', label: 'c', kind: 'chatgpt', home: createHome('cx-c') }); // 没登录
  accounts.setRouterSettings({ enabled: true, strategy: 'primary' });
  assert.equal(pickAccount(ADMIN).accountId, 'cx-a');
  markLimited('cx-a', { until: Date.now() + 60_000 });
  assert.ok(cooling('cx-a'));
  assert.equal(pickAccount(ADMIN).accountId, 'cx-b');
  assert.deepEqual(eligible(ADMIN).map((a) => a.id), ['cx-b']);

  _resetLimitsForTest();
  accounts.setRouterSettings({ strategy: 'fill' });
  accounts.setActive('cx-b');
  assert.equal(pickAccount(ADMIN).accountId, 'cx-b');
  markLimited('cx-b');
  assert.equal(pickAccount(ADMIN).accountId, 'cx-a');
  assert.equal(accounts.activeAccountId(), 'cx-a', 'fill 撞线后把当前号顺延');

  _resetLimitsForTest();
  accounts.setRouterSettings({ strategy: 'smart' });
  const win = (used) => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: used, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 } } });
  _storeForTest('cx-a', win(80), { full: true });
  _storeForTest('cx-b', win(10), { full: true });
  assert.equal(pickAccount(ADMIN).accountId, 'cx-b');
  setModelSupport((id, model) => !(id === 'cx-b' && model === 'gpt-x'));
  assert.equal(pickAccount(ADMIN, { model: 'gpt-x' }).accountId, 'cx-a');
  // 哪个号都没有这个模型：不按模型筛（模型之后按号的目录夹紧），别回「没有可用的号」
  setModelSupport(() => false);
  assert.ok(pickAccount(ADMIN, { model: 'gpt-nowhere' }).accountId);
});

test('冻结：选号关着也不用它、当前号被冻就顺延、留一个能用的号、到点自动解冻', (t) => {
  freshRegistry(t);
  addLoggedIn('cx-a');
  addLoggedIn('cx-b');
  accounts.setActive('cx-a');
  assert.equal(pickAccount(ADMIN).accountId, 'cx-a');
  const r = accounts.setFreeze('cx-a', { frozen: true, forMs: 3600_000 });
  assert.equal(r.ok, true);
  assert.equal(r.switchedTo, 'local', '当前号被冻：顺延到列表里第一个能用的号');
  assert.equal(accounts.setActive('cx-a'), false, '冻结的号不能切过去');
  accounts.setActive('cx-b');
  assert.equal(pickAccount(ADMIN).accountId, 'cx-b');
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  assert.deepEqual(eligible(ADMIN).map((a) => a.id).includes('cx-a'), false);
  assert.notEqual(nextAccount(ADMIN, 'cx-b'), 'cx-a', '撞线换号不换到冻结的号');
  accounts.updateAccount('local', { disabled: true });
  assert.equal(accounts.setFreeze('cx-b', { frozen: true }).error, '至少保留一个未冻结的账号');
  // 过期的冻结记录读回来当没冻结
  const a = accounts.getAccount('cx-a');
  accounts.upsertAccount({ ...a, freeze: { at: Date.now() - 7200_000, until: Date.now() - 1000 } });
  accounts._setRegistryFileForTest(path.join(accounts.registryDir(), 'accounts.json'));
  assert.equal(accounts.accountIsFrozen(accounts.getAccount('cx-a')), false);
  assert.ok(eligible(ADMIN).some((x) => x.id === 'cx-a'));
});

test('撞线换号：只在选号与无缝换号都开时给下一个号', (t) => {
  freshRegistry(t);
  addLoggedIn('cx-a');
  assert.equal(nextAccount(ADMIN, 'local'), null);
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  addLoggedIn('cx-b');
  assert.equal(nextAccount(ADMIN, 'local'), 'cx-a');
  accounts.setRouterSettings({ seamless: false });
  assert.equal(nextAccount(ADMIN, 'local'), null);
});

test('额度：撞线判定、推送稀疏合并、完整快照整份替换', (t) => {
  freshRegistry(t);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(reachedFromRaw({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 3 } } }).reached, false);
  const hit = reachedFromRaw({ rateLimits: { primary: { usedPercent: 100, resetsAt: reset } } });
  assert.equal(hit.reached, true);
  assert.equal(hit.until, reset * 1000);
  assert.equal(reachedFromRaw({ rateLimits: { rateLimitReachedType: 'primary' } }).reached, true);
  assert.equal(reachedFromRaw({ ordinaryUsageAllowed: false }).reached, true);

  _storeForTest('local', { rateLimits: { limitId: 'codex', spendControlReached: true, primary: { usedPercent: 50, resetsAt: reset }, secondary: { usedPercent: 20, resetsAt: reset } }, rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 50, resetsAt: reset }, secondary: { usedPercent: 20, resetsAt: reset } } } }, { full: true });
  // 推送里没带 secondary（null）不清掉已知值
  _storeForTest('local', { rateLimits: { limitId: 'codex', primary: { usedPercent: 60, resetsAt: reset }, secondary: null }, rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 60, resetsAt: reset }, secondary: null } } });
  assert.equal(headroom('local').remaining, 40);
  // 撞线 → 冷却；完整快照显示恢复了 → 冷却解除
  _storeForTest('local', { rateLimitsByLimitId: { codex: { limitId: 'codex', rateLimitReachedType: 'primary', primary: { usedPercent: 100, resetsAt: reset } } } }, { full: true });
  assert.ok(cooling('local'));
  _storeForTest('local', { rateLimitsByLimitId: { codex: { limitId: 'codex', rateLimitReachedType: null, primary: { usedPercent: 1, resetsAt: reset } } } }, { full: true });
  assert.equal(cooling('local'), null);
  assert.ok(isLimitError('You have hit your usage limit'));
  assert.ok(!isLimitError('network down'));
  assert.ok(!isLimitError('app-server exited: stderr … 429 bytes'), '错误文本里碰巧有 429 不算撞线');
  assert.ok(isLimitError('stream error', 'usageLimitExceeded'), '认 Codex 给的错误分类');
});

// 假的 app-server：只记请求、按脚本回；能从外面推通知
function fakeServerFactory(script) {
  const servers = new Map();
  return {
    servers,
    factory: (account) => {
      let s = servers.get(account.id);
      if (s) return s;
      const subs = new Set();
      s = {
        id: account.id, ready: true, readyAt: 1, proc: { pid: 1 }, turns: new Map(), serverRequests: new Map(), starting: null,
        calls: [], stopped: 0,
        async ensureStarted() {},
        async request(method, params) { s.calls.push({ method, params }); return script(account.id, method, params, s); },
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
        push(method, params) { for (const fn of subs) fn(method, params); },
        async stop() { s.stopped++; return true; },
        resetBackoff() {},
        status() { return { state: 'ready', pid: 1, activeTurns: 0, pendingServerRequests: 0, lastError: null }; },
      };
      servers.set(account.id, s);
      return s;
    },
  };
}

test('设备码登录：成功登记并补全信息；失败 / 取消丢掉新 home；同一账号重复加入被拒', async (t) => {
  freshRegistry(t);
  let n = 0;
  const fake = fakeServerFactory((id, method) => {
    if (method === 'account/login/start') return { type: 'chatgptDeviceCode', loginId: 'L' + (++n), verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' };
    if (method === 'account/read') return { account: { type: 'chatgpt', email: 'a@b.c', planType: 'plus' }, workspaceRouting: { chatgptAccountId: 'acct-1' } };
    if (method === 'account/login/cancel') return { status: 'canceled' };
    return {};
  });
  _setHostFactoryForTest(fake.factory);

  const flow = await startDeviceLogin({ label: '工作号' });
  assert.equal(flow.state, 'pending');
  assert.equal(flow.userCode, 'ABCD-1234');
  assert.equal(accounts.getAccount(flow.accountId).pending, true);
  await assert.rejects(startDeviceLogin({ accountId: flow.accountId }), /已有一个登录流程/);
  fake.servers.get(flow.accountId).push('account/login/completed', { loginId: 'L1', success: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loginStatus(flow.flowId).state, 'done');
  const a = accounts.getAccount(flow.accountId);
  assert.equal(a.pending, false);
  assert.equal(a.email, 'a@b.c');
  assert.equal(a.plan, 'plus');
  assert.match(readFileSync(path.join(a.home, 'config.toml'), 'utf8'), /^model_context_window = 872000$/m);
  assert.equal(a.chatgptAccountId, 'acct-1');

  // 同一个 ChatGPT 账号再加一次：新 home 登出并丢弃
  const dup = await startDeviceLogin({});
  const dupHome = accounts.getAccount(dup.accountId).home;
  fake.servers.get(dup.accountId).push('account/login/completed', { loginId: 'L2', success: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loginStatus(dup.flowId).state, 'duplicate');
  assert.equal(accounts.getAccount(dup.accountId), null);
  assert.equal(existsSync(dupHome), false);
  assert.ok(fake.servers.get(dup.accountId).calls.some((c) => c.method === 'account/logout'));

  // 取消：新 home 丢掉
  const third = await startDeviceLogin({});
  const thirdHome = accounts.getAccount(third.accountId).home;
  await cancelLogin(third.flowId);
  assert.equal(loginStatus(third.flowId).state, 'cancelled');
  assert.equal(accounts.getAccount(third.accountId), null);
  assert.equal(existsSync(thirdHome), false);
  assert.ok(fake.servers.get(third.accountId).calls.some((c) => c.method === 'account/login/cancel' && c.params.loginId === 'L3'));
});

test('删号：登出、会话记录挪进 orphans、删 home；本机账号不能删；在跑的不删', async (t) => {
  freshRegistry(t);
  const fake = fakeServerFactory(() => ({}));
  _setHostFactoryForTest(fake.factory);
  await assert.rejects(deleteAccount('local'), /本机账号不能删除/);
  const a = addLoggedIn('cx-a');
  mkdirSync(path.join(a.home, 'sessions'), { recursive: true });
  writeFileSync(path.join(a.home, 'sessions', 'rollout-1.jsonl'), '{}\n');
  fake.factory(a).turns.set('t1', {});
  await assert.rejects(deleteAccount('cx-a'), /还有任务在跑/);
  fake.servers.get('cx-a').turns.clear();
  const r = await deleteAccount('cx-a');
  assert.ok(r.ok);
  assert.ok(fake.servers.get('cx-a').calls.some((c) => c.method === 'account/logout'));
  assert.equal(existsSync(a.home), false);
  assert.ok(existsSync(path.join(r.orphan, 'rollout-1.jsonl')));
  assert.equal(accounts.getAccount('cx-a'), null);
});

test('API key 号：先校验再登录；校验失败不留东西；启动时清掉登录到一半的号', async (t) => {
  freshRegistry(t);
  const fake = fakeServerFactory(() => ({ type: 'apiKey' }));
  _setHostFactoryForTest(fake.factory);
  await assert.rejects(addApiKeyAccount({ apiKey: 'nope' }), /格式不对/);
  await assert.rejects(addApiKeyAccount({ apiKey: 'sk-test-0123456789' }, { fetchImpl: async () => ({ status: 401, ok: false }) }), /无效/);
  assert.equal(accounts.listAccounts().length, 1);
  const a = await addApiKeyAccount({ apiKey: 'sk-test-0123456789', label: 'key' }, { fetchImpl: async () => ({ status: 200, ok: true }) });
  assert.equal(a.kind, 'apikey');
  assert.doesNotMatch(readFileSync(path.join(a.home, 'config.toml'), 'utf8'), /model_context_window/);
  assert.equal(a.pending, false);
  const login = fake.servers.get(a.id).calls.find((c) => c.method === 'account/login/start');
  assert.deepEqual(login.params, { type: 'apiKey', apiKey: 'sk-test-0123456789' });
  assert.doesNotMatch(readFileSync(path.join(path.dirname(homesRoot()), 'accounts.json'), 'utf8'), /sk-test/, 'key 不进注册表');

  accounts.upsertAccount({ id: 'cx-half', kind: 'chatgpt', home: createHome('cx-half'), pending: true });
  await cleanupPending();
  assert.equal(accounts.getAccount('cx-half'), null);
});

test('号池快照只向管理员标记与本机相同的工作区，不暴露工作区 ID', async (t) => {
  freshRegistry(t);
  const { poolSnapshot } = await import('./index.mjs');
  accounts.noteAccountInfo('local', { chatgptAccountId: 'ws1' });
  addLoggedIn('cx-a', { shared: true, chatgptAccountId: 'ws1' });
  addLoggedIn('cx-b', { shared: true, chatgptAccountId: 'ws2' });
  const admin = await poolSnapshot(ADMIN);
  assert.deepEqual(admin.accounts.map((a) => a.sameAsLocal), [undefined, true, false]);
  addLoggedIn('cx-c', { shared: true, kind: 'apikey' });
  const member = await poolSnapshot(MEMBER);
  assert.deepEqual(member.accounts.map((a) => a.id), ['cx-c']);
  assert.ok(member.accounts.every((a) => !('sameAsLocal' in a)));
  assert.ok(admin.accounts.every((a) => !('chatgptAccountId' in a)));
});
