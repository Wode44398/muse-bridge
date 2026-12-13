// 账号库读坏时不能被当成空表写回（issue #3 第 2 条），以及账号数据目录配在用户根里面时那一层名字不当账号目录：
//   · users.json 坏了：建号被拒，原文件一个字节都不变；读到的仍是上一次的好内容；修好后照常建号；
//   · profiles.json 坏了：改资料被拒，原文件不变；
//   · users:import 遇到坏的 users.json 直接报错，不写；
//   · config.json 读不出来时改额度策略不写回（只带 policy 的一份会冲掉令牌）；
//   · systemDir = <usersRoot>/_accounts 时，_accounts 不能注册成登录名，也不会被当成成员目录。
// 只用临时目录（BRIDGE_DATA_ROOT / BRIDGE_USERS_ROOT / BRIDGE_SYSTEM_DIR 全指进去）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-storeguard-'));
// users.mjs 用 fs.watch 盯着账号数据目录：进程退出那一刻再删（同 account-lifecycle.test.mjs 的说明）
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_SYSTEM_DIR = path.join(tmp, 'users', '_accounts');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_CLIENT_UPDATE_FEED = '';
for (const k of ['BRIDGE_SUPERVISED', 'INVOCATION_ID', 'JOURNAL_STREAM', 'pm_id', 'PM2_HOME', 'BRIDGE_AUDIENCE', 'BRIDGE_EDITION']) delete process.env[k];
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: 'store-guard-master-token-0123456789', features: { multiUser: true } }, null, 2));
const SYS = process.env.BRIDGE_SYSTEM_DIR;
mkdirSync(SYS, { recursive: true });
const USERS_FILE = path.join(SYS, 'users.json');
writeFileSync(USERS_FILE, JSON.stringify({ alice: { name: 'alice', salt: 'x', hash: 'y', created: 1, disabled: false } }, null, 2));

// 故意读坏文件，error 日志是预期的
const errors = [];
const origError = console.error;
console.error = (...a) => errors.push(a.join(' '));
process.on('exit', () => { console.error = origError; });

const config = await import('./config/index.mjs');
const users = await import('./users.mjs');
const profiles = await import('./runtime/profiles.mjs');
const { importUsers } = await import('./users-migrate.mjs');

test('账号数据目录走 BRIDGE_SYSTEM_DIR；它占掉的那层名字不能当账号', () => {
  assert.equal(path.resolve(config.SYSTEM_DIR), path.resolve(SYS));
  assert.equal(config.SYSTEM_DIR_MEMBER_NAME, '_accounts');
  assert.equal(users.validName('_accounts'), false);
  assert.equal(users.validName('alice2'), true);
  assert.ok(users.getUser('alice'), '老账号照常读到');
});

test('users.json 坏了：建号被拒、原文件不变、读到上一次的内容；修好后恢复', async () => {
  const good = readFileSync(USERS_FILE, 'utf8');
  const broken = good.slice(0, Math.floor(good.length / 2));
  writeFileSync(USERS_FILE, broken);
  await assert.rejects(users.createUser('bob', 'password-123', 'user'), (e) => e && e.name === 'StoreUnreadableError');
  assert.equal(readFileSync(USERS_FILE, 'utf8'), broken, '坏文件没被覆盖');
  assert.ok(users.getUser('alice'), '读坏期间用上一次读到的内容，不是空表');
  assert.ok(errors.some((s) => s.includes('读取失败') && s.includes('users.json')), '记了 error 日志');
  writeFileSync(USERS_FILE, good);
  const r = await users.createUser('bob', 'password-123', 'user');
  assert.equal(r.ok, true, JSON.stringify(r));
  const now = JSON.parse(readFileSync(USERS_FILE, 'utf8'));
  assert.ok(now.alice && now.bob, '修好后写入保留了原有账号');
});

test('profiles.json 坏了：改资料被拒、原文件不变', () => {
  const f = path.join(SYS, 'profiles.json');
  writeFileSync(f, '{"u:alice":{"name":"A"}');
  // 资料读有 2 秒缓存：等它过期太慢，换一个本进程还没读过的状态——直接写时 writeStore 会先读一遍
  assert.throws(() => profiles.setProfile('u:carol', { name: 'C' }), (e) => e && e.name === 'StoreUnreadableError');
  assert.equal(readFileSync(f, 'utf8'), '{"u:alice":{"name":"A"}');
});

test('users:import 遇到坏的 users.json：报错、不写', () => {
  const sys = path.join(tmp, 'import-sys');
  const from = path.join(tmp, 'import-from');
  mkdirSync(sys, { recursive: true });
  mkdirSync(from, { recursive: true });
  writeFileSync(path.join(from, 'bridge-users-export.json'), JSON.stringify({ version: 1, from: { platform: 'linux', usersRoot: '/old/users' }, users: [{ name: 'dave', id: 'dave', record: { name: 'dave', salt: 's', hash: 'h' }, usage: null, hasFiles: false }] }));
  writeFileSync(path.join(sys, 'users.json'), '{"x":');
  assert.throws(() => importUsers({ usersRoot: path.join(tmp, 'import-users'), systemDir: sys, from, log: () => {} }), /users\.json/);
  assert.equal(readFileSync(path.join(sys, 'users.json'), 'utf8'), '{"x":');
  // 文件不存在 = 空账号库，照常导入
  rmSync(path.join(sys, 'users.json'));
  assert.deepEqual(importUsers({ usersRoot: path.join(tmp, 'import-users'), systemDir: sys, from, log: () => {} }), ['dave']);
  assert.ok(JSON.parse(readFileSync(path.join(sys, 'users.json'), 'utf8')).dave);
});

test('users:import：账号 id 与配在用户根里的账号数据目录重名时跳过', () => {
  const root = path.join(tmp, 'import2-users');
  const sys = path.join(root, 'acctdata');
  const from = path.join(tmp, 'import2-from');
  mkdirSync(from, { recursive: true });
  writeFileSync(path.join(from, 'bridge-users-export.json'), JSON.stringify({ version: 1, from: { platform: 'linux', usersRoot: '/old/users' }, users: [{ name: 'acctdata', id: 'acctdata', record: { name: 'acctdata', salt: 's', hash: 'h' }, usage: null, hasFiles: false }] }));
  const logs = [];
  assert.deepEqual(importUsers({ usersRoot: root, systemDir: sys, from, overwrite: true, log: (s) => logs.push(s) }), []);
  assert.ok(logs.some((s) => s.includes('重名')), logs.join('\n'));
});

test('config.json 读不出来时，改额度策略不写回（不会冲掉令牌等其它配置）', async () => {
  const { setPolicy, getPolicy } = await import('./runtime/policy.mjs');
  const cfg = path.join(tmp, 'config.json');
  const good = readFileSync(cfg, 'utf8');
  const before = getPolicy();
  writeFileSync(cfg, '{"token": "store-guard-master');
  const r = setPolicy({ maxUserTurns: 7 });
  assert.ok(r.error, '返回错误');
  assert.equal(readFileSync(cfg, 'utf8'), '{"token": "store-guard-master', '原文件不变');
  assert.deepEqual(getPolicy(), before, '内存里的策略也没变');
  writeFileSync(cfg, good);
  assert.equal(setPolicy({ maxUserTurns: 7 }).ok, true);
  const saved = JSON.parse(readFileSync(cfg, 'utf8'));
  assert.equal(saved.policy.maxUserTurns, 7);
  assert.equal(saved.token, 'store-guard-master-token-0123456789', '其它配置原样保留');
});

test('config.json 写回额度策略后仍是 0600（POSIX；里面有令牌和各家密钥）', { skip: process.platform === 'win32' }, async () => {
  const { statSync, chmodSync } = await import('node:fs');
  const { setPolicy } = await import('./runtime/policy.mjs');
  const cfg = path.join(tmp, 'config.json');
  chmodSync(cfg, 0o600);
  assert.equal(setPolicy({ maxUserTurns: 9 }).ok, true);
  assert.equal(statSync(cfg).mode & 0o777, 0o600);
});

test('users.json 坏了时凭邀请码注册：回 503，邀请码退回未用', async () => {
  const http = await import('node:http');
  const { createAuth } = await import('./auth.mjs');
  const { makeIdentify } = await import('./runtime/identity.mjs');
  const { createRouter } = await import('./runtime/router.mjs');
  const { registerAuthRoutes } = await import('./routes/auth.mjs');
  const { setPolicy } = await import('./runtime/policy.mjs');
  assert.equal(setPolicy({ register: true }).ok, true);
  const auth = createAuth('store-guard-master-token-0123456789', false, { isAdminSession: users.isAdminSession });
  const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
  const router = createRouter();
  registerAuthRoutes(router, { ...auth, adminGen: auth.gen, identify });
  const server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const code = users.createInvite('user');
    assert.ok(code);
    const good = readFileSync(USERS_FILE, 'utf8');
    writeFileSync(USERS_FILE, '{"alice":');
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'erin', password: 'password-123', password2: 'password-123', invite: code }) });
    assert.equal(r.status, 503);
    const body = await r.json();
    assert.ok(body.error && !body.error.includes(SYS), '说明里不带服务端路径');
    assert.equal(readFileSync(USERS_FILE, 'utf8'), '{"alice":', '坏文件没被覆盖');
    const inv = users.listInvites().find((x) => x.code === code);
    assert.equal(inv.used, false, '邀请码退回未用');
    writeFileSync(USERS_FILE, good);
  } finally { server.closeAllConnections?.(); server.close(); }
});
