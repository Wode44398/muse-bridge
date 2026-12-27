// 沙箱里那个进程怎么起、登录怎么进出、会话库怎么读。真沙箱只有 Linux 上有：这里核对拼出来的挂载与参数，读文件、读库走真的那几个函数。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { addKey, addLogin, creds, ctxOf, idOf, launch, memFile, own, reset, root, seats, tenants, tokenDoc } from '../testing/member-harness.mjs';

const { _setDbStartForTest, askActivity, stopDbReaders } = await import('./db.mjs');
const { hasProtectedSubagents, readDbActivity, readSubagentTreeFresh } = await import('../subagents.mjs');
const { agyProcessEpoch, noteAgyProcessGone, noteAgyProcessStart } = await import('../proc-epoch.mjs');
const { PROGRAM_ROOT } = await import('@bridge/core/runtime/paths.mjs');
const alice = idOf('alice');
beforeEach(reset);

test('挂载：最上面那层是内存盘上这个账号的，会话目录从硬盘逐个挂进来；程序目录只读地露出工具服务用得到的那几样', () => {
  const seat = seats.seatOf(ctxOf('alice'), addLogin('alice', 'a1')), data = seats.agyData(alice);
  const p = launch.seatPlan(seat, { top: '/mem/top' });
  assert.deepEqual(p.binds[0], ['/mem/top', data], '先挂最上层，后面的才挂得进去');
  assert.deepEqual(p.binds.slice(1).map(([a, b]) => [a === b, path.relative(data, a)]), [...seats.KEEP.map((k) => [true, k]), [true, path.join('..', 'config')]]);
  assert.deepEqual(p.args, ['acp', '--process-per-session', '--gemini-dir', path.dirname(data), '--log-file', path.join(data, 'log', `acp-${seat.accountId}.log`)]);
  assert.deepEqual(p.readable.map((f) => path.relative(PROGRAM_ROOT, f).split(path.sep).join('/')), ['src/modules', 'modules/agy/server/mcp', 'node_modules', 'package.json'], 'config.json、别的数据不在里面');
  assert.deepEqual(Object.keys(p.env), ['BRIDGE_CWD']);
  const temp = launch.seatPlan({ ...seat, slot: 'usage-x', temp: true }, { top: '/mem/t2' });
  assert.deepEqual([temp.binds.map(([, b]) => path.relative(path.dirname(data), b)), temp.readable], [['antigravity-cli', 'config'], []], '读额度用的：会话目录不挂');
});

test('登录：Google 的写成官方那几份文件，Key 只进环境变量；拿不出来就说要重新登录', () => {
  const ctx = ctxOf('alice'), g = seats.seatOf(ctx, addLogin('alice', 'a2')), k = seats.seatOf(ctx, addKey('alice', 'AIzaSy-alice-key-0123456789'));
  assert.deepEqual(creds.putLogin(g).env, {});
  assert.equal(creds.readUnder(creds.topDir(g), 'antigravity-oauth-token'), tokenDoc('a2'));
  assert.deepEqual(creds.putLogin(k).env, { GEMINI_API_KEY: 'AIzaSy-alice-key-0123456789' });
  assert.equal(creds.readUnder(creds.topDir(k), 'antigravity-oauth-token'), '');
  own.removeOwn(alice, 'agy', g.accountId);
  assert.throws(() => creds.putLogin(g), /需重新登录/);
  for (const s of [g, k]) creds.dropLogin(s);
});

test('读沙箱里写得到的文件：太大的、不是普通文件的、哪一层换成了链接的都不读', () => {
  const base = path.join(root, 'ru'), other = path.join(root, 'secret');
  mkdirSync(path.join(base, 'a'), { recursive: true }); mkdirSync(other, { recursive: true });
  writeFileSync(path.join(base, 'a', 'ok'), 'x'); writeFileSync(path.join(base, 'big'), 'x'.repeat(300 << 10)); writeFileSync(path.join(other, 'key'), 'SECRET');
  assert.deepEqual([creds.readUnder(base, 'a/ok'), creds.readUnder(base, 'big'), creds.readUnder(base, 'a'), creds.readUnder(base, 'none')], ['x', '', '', '']);
  symlinkSync(other, path.join(base, 'link'), 'junction');
  if (process.platform === 'linux') assert.equal(creds.readUnder(base, 'link/key'), '');
  let made = true; try { symlinkSync(path.join(other, 'key'), path.join(base, 'direct')); } catch { made = false; }   // Windows 上建文件链接要权限
  if (made) assert.equal(creds.readUnder(base, 'direct'), '');
});

test('会话库不在服务进程里打开：交给小进程读，第一次先按「可能还有后台」处理，读回来就准；小进程停了再问会重起', async () => {
  const worker = fileURLToPath(new URL('./db-worker.mjs', import.meta.url)), sid = '22222222-2222-4222-8222-222222222222', data = seats.agyData(alice);
  let n = 0;
  _setDbStartForTest(() => { n++; return spawn(process.execPath, ['--no-warnings', worker], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); });
  mkdirSync(path.join(data, 'conversations'), { recursive: true });
  const file = path.join(data, 'conversations', sid + '.db'), db = new DatabaseSync(file);
  db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0)');
  db.prepare('INSERT INTO steps VALUES (0, 101, 3), (1, 15, 2)').run(); db.close();
  assert.deepEqual([readDbActivity(data, sid).pending, hasProtectedSubagents(data, sid)], [true, true]);
  await readSubagentTreeFresh(data, sid);
  const a = readDbActivity(data, sid);
  assert.deepEqual([a.pending, a.totalSteps, a.hasActiveSteps, n], [undefined, 2, true, 1]);
  stopDbReaders(alice);
  assert.equal((await askActivity(file)).totalSteps, 2);
  assert.equal(await askActivity(path.join(data, 'conversations', 'none.db')), null);
  assert.equal(n >= 2, true);
  stopDbReaders();
});

test('几个进程共用一份数据：按最早还活着的那个判断后台命令断没断', () => {
  const dir = path.join(root, 'epoch'), [a, b] = [{}, {}];
  noteAgyProcessStart(dir, 1000, a); noteAgyProcessStart(dir, 5000, b);
  assert.equal(agyProcessEpoch(dir), 1000);
  noteAgyProcessGone(dir, a);
  assert.equal(agyProcessEpoch(dir), 5000);
  noteAgyProcessGone(dir, a);
  noteAgyProcessStart(dir, 9000, a);
  assert.equal(agyProcessEpoch(dir), 5000);
  noteAgyProcessStart(dir + '2', 7000);
  assert.equal(agyProcessEpoch(dir + '2'), 7000, '一个目录一个进程的照旧');
});

test('上一条命没收干净的登录：启动时续过期的存回去、明文删掉；不认识的账号的也删', async () => {
  const id = addLogin('alice', 'a3'), stray = memFile(alice, 'o-gone');
  for (const f of [memFile(alice, id), stray, memFile(alice, 'usage-' + id)]) { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, tokenDoc(f === stray ? 'x' : 'a3-new', '2027-01-01T00:00:00Z')); }
  // sweepLogins 从真的运行期目录里找，那里只有 Linux 有：这里照它逐个收
  for (const slot of [id, 'o-gone', 'usage-' + id]) creds.dropLogin({ member: alice, accountId: slot, slot, kind: 'google', temp: !slot.startsWith('o-') });
  assert.match(own.ownSecret(alice, 'agy', id).files['antigravity-oauth-token'], /refresh-a3-new/);
  for (const f of [memFile(alice, id), stray, memFile(alice, 'usage-' + id)]) assert.equal(creds.readUnder(path.dirname(f), 'antigravity-oauth-token'), '');
  assert.equal(tenants.tenantStats().count, 0);
});
