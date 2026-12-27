// 本机没登录 agy 时借号池槽位号的登录（GitHub muse-bridge#10）：借 / 续 / 换 / 撤的规则，以及常驻进程「探 → 借 → 重起」整条链路
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-borrow-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.AGY_BIN = path.join(HERE, '..', 'testing', 'fake-acp-agent.mjs');
process.env.AGY_NO_UPSTREAM = '1';
delete process.env.SSH_CONNECTION;

const accounts = await import('./accounts.mjs');
const slots = await import('./slots.mjs');
const bl = await import('./borrow-login.mjs');
const { AcpClient } = await import('../acp/client.mjs');

const clients = [];
after(() => {
  for (const c of clients) { try { c.shutdown(); } catch {} }
  rmSync(tmp, { recursive: true, force: true });
  // 假 agent 子进程的句柄偶尔拖住事件循环：同类测试的收尾办法
  setTimeout(() => process.exit(0), 200).unref();
});

let n = 0;
function freshPool() {
  n += 1;
  slots._setSlotsRootForTest(path.join(tmp, `slots-${n}`));
  accounts._setAccountsFileForTest(path.join(tmp, `accounts-${n}.json`));
}
// 照真实槽位登录后的样子放三份文件（2026-12-04 实测格式）
function addSlot(email) {
  const res = accounts.addAccount({ label: email, source: 'slot', email });
  assert.ok(res.ok, JSON.stringify(res));
  const dir = path.join(slots.slotDirFor(res.id), '.gemini', 'antigravity-cli');
  mkdirSync(path.join(dir, 'cache'), { recursive: true });
  writeFileSync(path.join(dir, 'antigravity-oauth-token'), JSON.stringify({
    token: { access_token: 'at-' + email, token_type: 'Bearer', refresh_token: 'rt-' + email, expiry: '2099-01-01T00:00:00Z' },
    auth_method: 'consumer', id_token_email: email,
  }));
  writeFileSync(path.join(dir, 'cache', 'acp-auth-state.json'), JSON.stringify({ methodId: 'oauth-personal' }));
  writeFileSync(path.join(dir, 'cache', 'onboarding.json'), JSON.stringify({ onboardingComplete: false }));
  return res.id;
}
const tokenOf = (dir) => JSON.parse(readFileSync(path.join(dir, 'antigravity-oauth-token'), 'utf8'));
const newDataDir = (name) => { const d = path.join(tmp, name + '-' + (++n)); mkdirSync(d, { recursive: true }); return d; };

test('借登录的规则：没号不借、借了接着用、别人的登录不碰、真登录顶掉借来的、借的号没了换一个、都没了撤掉', () => {
  freshPool();
  const dir = newDataDir('data');
  assert.equal(bl.loginState(dir), 'none');
  assert.equal(bl.canBorrow(), false, '池里只有默认账号');
  assert.equal(bl.installBorrowedLogin(dir), null);

  const a = addSlot('a@example.com');
  assert.deepEqual(bl.borrowCandidates().map((c) => c.accountId), [a]);
  const got = bl.installBorrowedLogin(dir);
  assert.equal(got.accountId, a);
  assert.equal(bl.loginState(dir), 'borrowed');
  assert.equal(tokenOf(dir).id_token_email, 'a@example.com');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'cache', 'acp-auth-state.json'), 'utf8')).methodId, 'oauth-personal');
  assert.deepEqual(bl.borrowedFrom(dir), { accountId: a, email: 'a@example.com' });

  // agy 自己刷新过 access token：再借一次不该拿槽位里的旧文件盖回去
  const t = tokenOf(dir); t.token.access_token = 'refreshed'; writeFileSync(path.join(dir, 'antigravity-oauth-token'), JSON.stringify(t));
  assert.equal(bl.installBorrowedLogin(dir).accountId, a);
  assert.equal(tokenOf(dir).token.access_token, 'refreshed');

  // 这台机器上有人真登录了（换成了别的 refresh token）：认它，不再当借来的
  const own = tokenOf(dir); own.token.refresh_token = 'rt-real-login'; writeFileSync(path.join(dir, 'antigravity-oauth-token'), JSON.stringify(own));
  assert.equal(bl.loginState(dir), 'own');
  assert.equal(bl.installBorrowedLogin(dir), null, '真登录不覆盖');
  assert.equal(tokenOf(dir).token.refresh_token, 'rt-real-login');
  assert.equal(bl.releaseBorrowedLogin(dir), false, '真登录不撤');

  // 借的号被删 → 换另一个槽位号；全删了 → 撤掉借来的
  const dir2 = newDataDir('data');
  bl.installBorrowedLogin(dir2);
  const b = addSlot('b@example.com');
  accounts.deleteAccount(a); slots.deleteSlotDir(a);
  assert.equal(bl.installBorrowedLogin(dir2).accountId, b);
  assert.equal(tokenOf(dir2).id_token_email, 'b@example.com');
  accounts.deleteAccount(b); slots.deleteSlotDir(b);
  assert.equal(bl.installBorrowedLogin(dir2), null);
  assert.equal(bl.loginState(dir2), 'none');
  assert.equal(existsSync(path.join(dir2, 'antigravity-oauth-token')), false);
});

test('借哪个号：激活号优先，冻结的排最后', () => {
  freshPool();
  const a = addSlot('a2@example.com');
  const b = addSlot('b2@example.com');
  accounts.setActive(b);
  assert.deepEqual(bl.borrowCandidates().map((c) => c.accountId), [b, a]);
  accounts.setActive(a);
  accounts.setFreeze(a, { frozen: true });
  assert.deepEqual(bl.borrowCandidates().map((c) => c.accountId), [b, a]);
});

test('常驻进程：本机没登录 → 探出 Authentication required → 借槽位号重起 → 会话照常；重启时直接按借来的起', async () => {
  freshPool();
  const a = addSlot('host@example.com');
  const dataDir = newDataDir('agy-cli');
  const seen = [];
  const client = new AcpClient({
    daemonCwd: path.join(tmp, 'daemon-' + n, 'daemon-cwd'),
    logFile: null,
    dataDir,
    poolLogin: true,
    onLoginSource: (src) => seen.push(src ? src.accountId : null),
    env: { ...process.env, FAKE_ACP_LOGIN_DIR: dataDir, FAKE_ACP_STATE_FILE: path.join(tmp, 'state-' + n + '.json') },
  });
  clients.push(client);
  await client.ensureStarted();
  assert.equal(client.loginSource?.accountId, a, '借上了槽位号');
  assert.equal(client.status().loginSource.email, 'host@example.com');
  assert.equal(client.authState, 'authed');
  assert.equal(bl.loginState(dataDir), 'borrowed');
  assert.deepEqual(seen, [null, a], '先报没借、借上后报借的号');

  const projectDir = path.join(tmp, 'proj'); mkdirSync(projectDir, { recursive: true });
  const snap = await client.createSession({ cwd: projectDir });
  assert.ok(snap.sessionId, '借来的登录能开会话');

  await client.restart({ remountIdle: false });
  assert.equal(client.loginSource?.accountId, a, '重启直接按借来的登录起');
  const snap2 = await client.createSession({ cwd: projectDir });
  assert.ok(snap2.sessionId);
});

test('常驻进程：本机自己登录着（钥匙串，目录里没有凭据文件）→ 探一下就照常用，不借、不往目录里写东西', async () => {
  freshPool();
  addSlot('unused@example.com');
  const dataDir = newDataDir('agy-keyring');
  const client = new AcpClient({
    daemonCwd: path.join(tmp, 'daemon-' + n, 'daemon-cwd'),
    logFile: null,
    dataDir,
    poolLogin: true,
    env: { ...process.env, FAKE_ACP_STATE_FILE: path.join(tmp, 'state-' + n + '.json') },
  });
  clients.push(client);
  await client.ensureStarted();
  assert.equal(client.loginSource, null);
  assert.equal(client.authState, 'authed');
  assert.equal(existsSync(path.join(dataDir, 'antigravity-oauth-token')), false);
});

test('号池「默认账号」在主进程借着别的号时退出路由、不当激活号', () => {
  freshPool();
  const local = accounts.localAccountId();
  const a = addSlot('route@example.com');
  accounts.setActive(local);
  assert.equal(accounts.activeAccountId(), local);
  accounts.setLocalSignedOut(true);
  assert.equal(accounts.activeAccountId(), a, '激活号实际落到槽位号上');
  assert.equal(accounts.listAccounts().find((x) => x.id === a).active, true, 'safeView 的 active 随实际激活号落到槽位号上');
  assert.equal(accounts.listAccounts().find((x) => x.id === local).active, false);
  assert.ok(!accounts.routableAccounts().some((x) => x.id === local), '默认账号不参与路由');
  accounts.setLocalSignedOut(false);
  assert.equal(accounts.activeAccountId(), local);
});

test('一时的登录报错：记成没登录后，状态接口的重查能改回来；真没登录时保持没登录', async () => {
  freshPool();
  const dataDir = newDataDir('agy-recheck');
  const client = new AcpClient({
    daemonCwd: path.join(tmp, 'daemon-' + n, 'daemon-cwd'),
    logFile: null,
    dataDir,
    env: { ...process.env, SSH_CONNECTION: 'test', FAKE_ACP_LOGIN_DIR: dataDir, FAKE_ACP_STATE_FILE: path.join(tmp, 'state-' + n + '.json') },
  });
  clients.push(client);
  await client.ensureStarted();
  await assert.rejects(client.request('session/list', {}), /Authentication required/);
  assert.equal(client.authState, 'logged_out');

  await client.recheckAuth();
  assert.equal(client.authState, 'logged_out', '确实没登录：不改');

  writeFileSync(path.join(dataDir, 'antigravity-oauth-token'), JSON.stringify({ token: { refresh_token: 'x' }, auth_method: 'consumer' }));
  await client.recheckAuth();
  assert.equal(client.authState, 'logged_out', '刚问过：隔一会儿才再问');
  await client.recheckAuth({ force: true });
  assert.equal(client.authState, 'authed', '点「刷新」不等间隔');
});

test('登出时还在路上的列表请求后到：不把状态改回已登录', async () => {
  const client = new AcpClient({ daemonCwd: path.join(tmp, 'daemon-late'), logFile: null });
  clients.push(client);
  client._send = () => {};
  client.ready = true; client.proc = { pid: 0 };
  const list = client._requestRaw('session/list', {});
  const out = client.logout();
  await new Promise((r) => setImmediate(r));
  const [listId, outId] = [...client.pending.keys()];
  client._handleLine(JSON.stringify({ id: outId, result: {} }));
  await out;
  client._handleLine(JSON.stringify({ id: listId, result: { sessions: [] } }));
  await list;
  assert.equal(client.authState, 'logged_out');
  const again = client._requestRaw('session/list', {});
  client._handleLine(JSON.stringify({ id: [...client.pending.keys()][0], result: { sessions: [] } }));
  await again;
  assert.equal(client.authState, 'authed', '登出之后才发的，成功了才算登录着');
  client.ready = false; client.proc = null;
});
