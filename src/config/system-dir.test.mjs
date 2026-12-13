// 账号数据目录（config/system-dir.mjs + config/index.mjs 的 SYSTEM_DIR）的契约：
//   · 取值顺序：环境变量 BRIDGE_SYSTEM_DIR > config.json 的 systemDir > <usersRoot>/_system（缺省，老部署零变化）；
//   · 与用户根相同、或用户根在它里面、或放在用户根里而第一层名字不以 _ 开头：拒绝启动；
//   · 配在用户根里面时，它占掉的第一层名字不是任何人的账号目录；
//   · 第一次换位置：新目录空、老 _system 有数据就整份复制过去，老目录不删、写迁出标记；新目录已有东西就不碰；
//   · 迁出标记在、新目录又空了（被清空 / 盘没挂上）：不再复制过期副本，报错停下；改回老位置时删标记。
// 只用临时目录；config/index.mjs 那几条在子进程里跑（它在 import 时就定下 SYSTEM_DIR）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSystemDir, systemDirProblem, systemDirMemberName, seedSystemDir, MOVED_MARKER, readMovedMarker } from './system-dir.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-sysdir-'));
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const dirOf = () => mkdtempSync(path.join(tmp, 'd-'));

test('取值顺序：环境变量 > config.systemDir > <usersRoot>/_system', () => {
  const usersRoot = path.join(tmp, 'users');
  assert.equal(resolveSystemDir({ env: {}, config: {}, usersRoot }), path.join(usersRoot, '_system'));
  assert.equal(resolveSystemDir({ env: {}, config: { systemDir: '' }, usersRoot }), path.join(usersRoot, '_system'));
  assert.equal(resolveSystemDir({ env: {}, config: { systemDir: '/srv/acct' }, usersRoot }), '/srv/acct');
  assert.equal(resolveSystemDir({ env: { BRIDGE_SYSTEM_DIR: '/env/acct' }, config: { systemDir: '/srv/acct' }, usersRoot }), '/env/acct');
});

test('不合法的位置：等于用户根、用户根在它里面、在用户根里而第一层不以 _ 开头', () => {
  const root = path.join(tmp, 'users');
  assert.equal(systemDirProblem(root, path.join(root, '_system')), '');
  assert.equal(systemDirProblem(root, path.join(tmp, 'acct')), '');
  assert.notEqual(systemDirProblem(root, root), '');
  assert.notEqual(systemDirProblem(root, root + path.sep), '');
  assert.notEqual(systemDirProblem(root, tmp), '', '用户根在账号数据目录里面');
  assert.equal(systemDirProblem(root, path.join(root, '_accounts')), '');
  assert.equal(systemDirProblem(root, path.join(root, '_sys', 'data')), '');
  assert.notEqual(systemDirProblem(root, path.join(root, 'accounts')), '', '第一层可能就是成员目录');
  assert.notEqual(systemDirProblem(root, path.join(root, 'alice', 'accounts')), '', '放进某个成员目录里');
});

test('配在用户根里面：占掉的第一层名字', () => {
  const root = path.join(tmp, 'users');
  assert.equal(systemDirMemberName(root, path.join(root, '_system')), '_system');
  assert.equal(systemDirMemberName(root, path.join(root, 'Accounts')), 'accounts');
  assert.equal(systemDirMemberName(root, path.join(root, 'sys', 'data')), 'sys');
  assert.equal(systemDirMemberName(root, path.join(tmp, 'elsewhere')), '');
  assert.equal(systemDirMemberName(root, path.join(tmp, 'users2', 'x')), '', '同前缀的兄弟目录不算在里面');
});

test('第一次换位置：复制老 _system，老目录原样保留并记一行日志', () => {
  const base = dirOf();
  const usersRoot = path.join(base, 'users');
  const legacy = path.join(usersRoot, '_system');
  mkdirSync(path.join(legacy, 'audit'), { recursive: true });
  writeFileSync(path.join(legacy, 'users.json'), '{"alice":{"name":"alice"}}');
  writeFileSync(path.join(legacy, 'audit', '2026-12.jsonl'), '{"a":1}\n');
  const systemDir = path.join(base, 'acct');
  const logs = [];
  const r = seedSystemDir({ systemDir, usersRoot, log: (s) => logs.push(s) });
  assert.equal(r.copied, true);
  assert.equal(readFileSync(path.join(systemDir, 'users.json'), 'utf8'), '{"alice":{"name":"alice"}}');
  assert.equal(readFileSync(path.join(systemDir, 'audit', '2026-12.jsonl'), 'utf8'), '{"a":1}\n');
  assert.equal(readFileSync(path.join(legacy, 'users.json'), 'utf8'), '{"alice":{"name":"alice"}}', '老目录不删');
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes(legacy) && logs[0].includes(systemDir));
  assert.deepEqual(readdirSync(base).filter((x) => x.includes('.seed-')), [], '不留临时目录');
  assert.equal(path.resolve(readMovedMarker(legacy).to), path.resolve(systemDir), '老目录里写了迁出标记');
  assert.equal(existsSync(path.join(systemDir, MOVED_MARKER)), false, '标记不进新目录');
  // 再启动一次：新目录已经有东西，不再复制
  writeFileSync(path.join(legacy, 'users.json'), '{"changed":{}}');
  assert.equal(seedSystemDir({ systemDir, usersRoot, log: (s) => logs.push(s) }).copied, false);
  assert.equal(readFileSync(path.join(systemDir, 'users.json'), 'utf8'), '{"alice":{"name":"alice"}}');
  assert.equal(logs.length, 1);
});

test('新目录存在但是空的：照样复制；已有数据：不碰', () => {
  const base = dirOf();
  const usersRoot = path.join(base, 'users');
  mkdirSync(path.join(usersRoot, '_system'), { recursive: true });
  writeFileSync(path.join(usersRoot, '_system', 'users.json'), '{"a":{}}');
  const empty = path.join(base, 'empty');
  mkdirSync(empty);
  assert.equal(seedSystemDir({ systemDir: empty, usersRoot, log: () => {} }).copied, true);
  assert.equal(readFileSync(path.join(empty, 'users.json'), 'utf8'), '{"a":{}}');
  const busy = path.join(base, 'busy');
  mkdirSync(busy);
  writeFileSync(path.join(busy, 'users.json'), '{"mine":{}}');
  assert.equal(seedSystemDir({ systemDir: busy, usersRoot, log: () => {} }).copied, false);
  assert.equal(readFileSync(path.join(busy, 'users.json'), 'utf8'), '{"mine":{}}');
});

test('缺省位置、老目录不存在或是空的：什么都不做', () => {
  const base = dirOf();
  const usersRoot = path.join(base, 'users');
  assert.equal(seedSystemDir({ systemDir: path.join(usersRoot, '_system'), usersRoot, log: () => {} }).copied, false);
  assert.equal(seedSystemDir({ systemDir: path.join(base, 'acct'), usersRoot, log: () => {} }).copied, false);
  mkdirSync(path.join(usersRoot, '_system'), { recursive: true });
  assert.equal(seedSystemDir({ systemDir: path.join(base, 'acct'), usersRoot, log: () => {} }).copied, false);
  assert.equal(existsSync(path.join(base, 'acct')), false);
});

test('迁出之后新目录又空了：不再复制过期的老目录，报错；改回老位置时删标记', () => {
  const base = dirOf();
  const usersRoot = path.join(base, 'users');
  const legacy = path.join(usersRoot, '_system');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(legacy, 'users.json'), '{"old":{}}');
  const systemDir = path.join(base, 'acct');
  assert.equal(seedSystemDir({ systemDir, usersRoot, log: () => {} }).copied, true);
  // 新目录被清空（或盘没挂上，路径下什么都没有）
  rmSync(systemDir, { recursive: true, force: true });
  const r = seedSystemDir({ systemDir, usersRoot, log: () => {} });
  assert.equal(r.copied, false);
  assert.ok(r.error && r.error.includes(MOVED_MARKER), r.error);
  assert.equal(existsSync(systemDir), false, '没把过期副本复制回去');
  mkdirSync(systemDir);
  assert.ok(seedSystemDir({ systemDir, usersRoot, log: () => {} }).error, '空目录同样拒绝');
  assert.deepEqual(readdirSync(systemDir), []);
  // 改回老位置：老目录重新是正本，标记删掉
  const logs = [];
  assert.equal(seedSystemDir({ systemDir: legacy, usersRoot, log: (x) => logs.push(x) }).copied, false);
  assert.equal(existsSync(path.join(legacy, MOVED_MARKER)), false);
  assert.equal(logs.length, 1);
});

// ── config/index.mjs 接上之后（子进程：干净的环境变量 + 临时数据根）──
const PROBE = "const m = await import('./src/config/index.mjs'); console.log('@@' + JSON.stringify({ dir: m.SYSTEM_DIR, member: m.SYSTEM_DIR_MEMBER_NAME }));";
function boot(base, extraEnv = {}, config = null) {
  const env = { ...process.env, BRIDGE_DATA_ROOT: base, BRIDGE_USERS_ROOT: path.join(base, 'users'), BRIDGE_CLAUDE_IN_CHROME: '0', ...extraEnv };
  for (const k of ['BRIDGE_SYSTEM_DIR', 'BRIDGE_SUPERVISED', 'INVOCATION_ID', 'JOURNAL_STREAM', 'pm_id', 'PM2_HOME', 'BRIDGE_AUDIENCE', 'BRIDGE_EDITION']) if (!(k in extraEnv)) delete env[k];
  if (config) writeFileSync(path.join(base, 'config.json'), JSON.stringify(config));
  return spawnSync(process.execPath, ['--import', './src/modules/register.mjs', '--input-type=module', '-e', PROBE], { cwd: REPO, env, encoding: 'utf8', timeout: 60_000 });
}
const parse = (r) => { const line = String(r.stdout).split(/\r?\n/).find((l) => l.startsWith('@@')); assert.ok(line, `子进程没输出：${r.stderr}`); return JSON.parse(line.slice(2)); };

test('启动：什么都没配 = <usersRoot>/_system', () => {
  const base = dirOf();
  const r = boot(base, {}, { port: 8787, token: 'x'.repeat(32) });
  assert.equal(r.status, 0, r.stderr);
  const o = parse(r);
  assert.equal(path.resolve(o.dir), path.join(base, 'users', '_system'));
  assert.equal(o.member, '_system');
});

test('启动：config.systemDir 生效并把老 _system 复制过去；环境变量优先', () => {
  const base = dirOf();
  const legacy = path.join(base, 'users', '_system');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(legacy, 'users.json'), '{"alice":{"name":"alice"}}');
  const acct = path.join(base, 'acct');
  const r = boot(base, {}, { port: 8787, token: 'x'.repeat(32), systemDir: acct });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(path.resolve(parse(r).dir), acct);
  assert.equal(parse(r).member, '');
  assert.equal(readFileSync(path.join(acct, 'users.json'), 'utf8'), '{"alice":{"name":"alice"}}');
  assert.ok(existsSync(path.join(legacy, 'users.json')), '老目录不删');
  assert.ok(String(r.stdout).includes('已把'), '记一行日志');
  // 环境变量优先（另起一个数据根：上面那个已经迁出过，再换第三个位置会被迁出标记拦下）
  const base2 = dirOf();
  const envDir = path.join(base2, 'from-env');
  const r2 = boot(base2, { BRIDGE_SYSTEM_DIR: envDir }, { port: 8787, token: 'x'.repeat(32), systemDir: path.join(base2, 'acct') });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(path.resolve(parse(r2).dir), envDir);
});

test('启动：systemDir 就是用户根时拒绝启动', () => {
  const base = dirOf();
  const r = boot(base, {}, { port: 8787, token: 'x'.repeat(32), systemDir: path.join(base, 'users') });
  assert.notEqual(r.status, 0);
  assert.ok(String(r.stderr).includes('Refusing to start'), r.stderr);
});

test('启动：迁出过的账号数据目录又空了时拒绝启动', () => {
  const base = dirOf();
  const legacy = path.join(base, 'users', '_system');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(legacy, 'users.json'), '{"alice":{"name":"alice"}}');
  const acct = path.join(base, 'acct');
  const cfg = { port: 8787, token: 'x'.repeat(32), systemDir: acct };
  assert.equal(boot(base, {}, cfg).status, 0);
  rmSync(acct, { recursive: true, force: true });
  const r = boot(base);
  assert.notEqual(r.status, 0);
  assert.ok(String(r.stderr).includes('Refusing to start'), r.stderr);
  assert.equal(existsSync(path.join(acct, 'users.json')), false);
});

test('启动：账号数据目录放进成员目录时拒绝启动', () => {
  const base = dirOf();
  const r = boot(base, {}, { port: 8787, token: 'x'.repeat(32), systemDir: path.join(base, 'users', 'alice', 'accounts') });
  assert.notEqual(r.status, 0);
  assert.ok(String(r.stderr).includes('Refusing to start'), r.stderr);
});
