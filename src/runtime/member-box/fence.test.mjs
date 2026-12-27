// 成员目录护栏的契约：落点还在他目录里的操作和没装护栏时一样；指到外面的链接一律当不存在，读不到、写不进、删不掉。
// 靠 Linux 的 O_PATH 与 /proc/self/fd，别的系统上没有这个功能，整份跳过。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync, symlinkSync, rmSync, renameSync, lstatSync, realpathSync, copyFileSync, cpSync, appendFileSync, createReadStream, createWriteStream, openSync, closeSync, mkdtempSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';

const skip = process.platform !== 'linux' ? '只在 Linux 上有' : false;
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-fence-'));
process.once('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });   // 最后再删一次：有的模块收尾后还会写日志
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
const A = path.join(tmp, 'users', 'alice'), B = path.join(tmp, 'users', 'bob'), SYS = path.join(tmp, 'users', '_system');
const secret = path.join(SYS, 'users.json'), bobs = path.join(B, 'diary.txt');
const j = (...p) => path.join(A, ...p);
const enoent = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';

before(async () => {
  if (skip) return;
  for (const d of [path.join(A, '.bridge', 'claude'), path.join(A, 'work', 'deep'), B, SYS]) mkdirSync(d, { recursive: true });
  writeFileSync(secret, '{"admin":"SECRET"}');
  writeFileSync(bobs, 'BOB');
  writeFileSync(j('work', 'a.txt'), 'alice');
  symlinkSync(secret, j('leak.json'));
  symlinkSync(SYS, j('leakdir'));
  symlinkSync(B, j('.bridge', 'claude', 'projects'));
  symlinkSync('work/a.txt', j('ok-link'));
  symlinkSync(j('work'), j('ok-dir'));
  symlinkSync(path.join(SYS, 'new.json'), j('dangling'));
  const { installFence } = await import('./fence.mjs');
  assert.equal(installFence(), true);
});

test('自己目录里的读写照常，目录里互相指的链接也照常', { skip }, async () => {
  assert.equal(readFileSync(j('work', 'a.txt'), 'utf8'), 'alice');
  assert.equal(readFileSync(j('ok-link'), 'utf8'), 'alice');
  assert.equal(readFileSync(j('ok-dir', 'a.txt'), 'utf8'), 'alice');
  assert.equal(await fsp.readFile(j('ok-link'), 'utf8'), 'alice');
  writeFileSync(j('ok-link'), 'changed');
  assert.equal(readFileSync(j('work', 'a.txt'), 'utf8'), 'changed');
  assert.ok(lstatSync(j('ok-link')).isSymbolicLink(), '写穿过去，链接本身还在');
  await fsp.writeFile(j('ok-dir', 'b.txt'), 'b');
  assert.equal(readFileSync(j('work', 'b.txt'), 'utf8'), 'b');
  appendFileSync(j('work', 'b.txt'), 'c');
  assert.equal(readFileSync(j('work', 'b.txt'), 'utf8'), 'bc');
  assert.equal(statSync(j('work', 'b.txt')).size, 2);
  assert.equal(realpathSync(j('ok-link')), fs.realpathSync.native(j('work', 'a.txt')));
  assert.ok(existsSync(j('ok-dir')));
  mkdirSync(j('x', 'y', 'z'), { recursive: true });
  assert.ok(statSync(j('x', 'y', 'z')).isDirectory());
  assert.throws(() => mkdirSync(j('x')), (e) => e.code === 'EEXIST' && e.path === j('x'));
  assert.equal(mkdirSync(j('x', 'y'), { recursive: true }), undefined);
  renameSync(j('x', 'y'), j('x', 'q'));
  assert.deepEqual(readdirSync(j('x')), ['q']);
  assert.deepEqual(readdirSync(j('work')).sort(), ['a.txt', 'b.txt', 'deep']);
  const ents = readdirSync(j('work'), { withFileTypes: true });
  assert.equal(ents[0].parentPath, j('work'));
  rmSync(j('x'), { recursive: true });
  assert.equal(existsSync(j('x')), false);
  rmSync(j('nope'), { force: true });
  copyFileSync(j('work', 'a.txt'), j('work', 'copy.txt'));
  assert.equal(readFileSync(j('work', 'copy.txt'), 'utf8'), 'changed');
  const m = mkdtempSync(j('work', 'tmp-'));
  assert.ok(m.startsWith(j('work', 'tmp-')) && existsSync(m));
});

test('流：读写都走护栏，open 事件照常', { skip }, async () => {
  const w = createWriteStream(j('work', 's.txt'));
  await once(w, 'open');
  w.end('stream');
  await once(w, 'close');
  let got = '';
  for await (const c of createReadStream(j('work', 's.txt'), { encoding: 'utf8', start: 1, end: 3 })) got += c;
  assert.equal(got, 'tre');
  const bad = createReadStream(j('leak.json'));
  const [err] = await once(bad, 'error');
  assert.ok(enoent(err));
});

test('指到外面的链接：读不到，也看不出它在', { skip }, async () => {
  for (const p of [j('leak.json'), j('leakdir', 'users.json'), j('.bridge', 'claude', 'projects', 'diary.txt')]) {
    assert.throws(() => readFileSync(p), enoent, p);
    assert.throws(() => statSync(p), enoent, p);
    assert.throws(() => openSync(p, 'r'), enoent, p);
    assert.throws(() => fs.accessSync(p), enoent, p);
    assert.throws(() => realpathSync(p), enoent, p);
    assert.equal(existsSync(p), false, p);
    assert.equal(statSync(p, { throwIfNoEntry: false }), undefined, p);
    await assert.rejects(fsp.readFile(p), enoent, p);
    await assert.rejects(fsp.stat(p), enoent, p);
    await assert.rejects(fsp.open(p), enoent, p);
    await assert.rejects(new Promise((ok, no) => fs.readFile(p, (e, v) => (e ? no(e) : ok(v)))), enoent, p);
    assert.throws(() => copyFileSync(p, j('work', 'stolen')), enoent, p);
  }
  assert.throws(() => readdirSync(j('leakdir')), enoent);
  await assert.rejects(fsp.readdir(j('leakdir')), enoent);
  assert.throws(() => readdirSync(j('.bridge', 'claude', 'projects')), enoent);
  assert.throws(() => fs.opendirSync(j('leakdir')), enoent);
  assert.equal(existsSync(j('work', 'stolen')), false);
  // 报错里不带真实落点
  try { readFileSync(j('leak.json')); } catch (e) { assert.ok(!String(e.message).includes('_system') && !String(e.message).includes('/proc/')); }
});

test('指到外面的链接：写不进、建不出、删不掉、挪不动', { skip }, async () => {
  const same = () => { assert.equal(spawnSync('cat', [secret], { encoding: 'utf8' }).stdout, '{"admin":"SECRET"}'); assert.equal(spawnSync('cat', [bobs], { encoding: 'utf8' }).stdout, 'BOB'); };
  assert.throws(() => writeFileSync(j('leak.json'), 'x'), enoent);
  assert.throws(() => appendFileSync(j('leak.json'), 'x'), enoent);
  assert.throws(() => writeFileSync(j('leakdir', 'users.json'), 'x'), enoent);
  assert.throws(() => writeFileSync(j('leakdir', 'fresh.json'), 'x'), enoent);
  assert.throws(() => writeFileSync(j('dangling'), 'x'), enoent);
  assert.throws(() => openSync(j('dangling'), 'w'), enoent);
  assert.throws(() => fs.truncateSync(j('leak.json')), enoent);
  assert.throws(() => mkdirSync(j('leakdir', 'd')), enoent);
  assert.throws(() => mkdirSync(j('leakdir', 'd', 'e'), { recursive: true }), enoent);
  assert.throws(() => rmSync(j('leakdir', 'users.json')), enoent);
  assert.throws(() => fs.unlinkSync(j('leakdir', 'users.json')), enoent);
  assert.throws(() => renameSync(j('leakdir', 'users.json'), j('work', 'got')), enoent);
  assert.throws(() => renameSync(j('work', 'a.txt'), j('leakdir', 'users.json')), enoent);
  assert.throws(() => fs.linkSync(j('leak.json'), j('work', 'hard')), enoent);
  assert.throws(() => fs.chmodSync(j('leak.json'), 0o777), enoent);
  await assert.rejects(fsp.writeFile(j('leak.json'), 'x'), enoent);
  await assert.rejects(fsp.writeFile(j('dangling'), 'x'), enoent);
  await assert.rejects(fsp.open(j('dangling'), 'a'), enoent);
  await assert.rejects(fsp.rm(j('leakdir', 'users.json')), enoent);
  await assert.rejects(fsp.rename(j('leakdir', 'users.json'), j('work', 'got')), enoent);
  await assert.rejects(new Promise((ok, no) => fs.writeFile(j('leak.json'), 'x', (e) => (e ? no(e) : ok()))), enoent);
  assert.equal(existsSync(path.join(SYS, 'new.json')), false);
  assert.equal(existsSync(path.join(SYS, 'fresh.json')), false);
  same();
  // 删链接本身：只删链接
  symlinkSync(SYS, j('gone'));
  rmSync(j('gone'), { recursive: true, force: true });
  assert.ok(existsSync(secret));
  // 递归删：里面夹着指到外面的链接，外面的不动
  mkdirSync(j('tree', 'in'), { recursive: true });
  symlinkSync(SYS, j('tree', 'in', 'out'));
  writeFileSync(j('tree', 'in', 'f'), '1');
  await fsp.rm(j('tree'), { recursive: true, force: true });
  assert.equal(existsSync(j('tree')), false);
  same();
});

test('复制一棵树：指到外面的链接跳过，里面的照样建', { skip }, async () => {
  mkdirSync(j('src', 'd'), { recursive: true });
  writeFileSync(j('src', 'd', 'f'), 'F');
  symlinkSync(secret, j('src', 'evil'));
  symlinkSync(j('src', 'd', 'f'), j('src', 'fine'));
  const out = path.join(tmp, 'share');
  cpSync(j('src'), out, { recursive: true });
  assert.deepEqual(readdirSync(out).sort(), ['d', 'fine']);
  await fsp.cp(j('src'), j('dst'), { recursive: true });
  assert.deepEqual(readdirSync(j('dst')).sort(), ['d', 'fine']);
  assert.equal(readFileSync(j('dst', 'd', 'f'), 'utf8'), 'F');
});

test('命名管道：打不开，不会把服务卡住', { skip }, async () => {
  assert.equal(spawnSync('mkfifo', [j('work', 'pipe')]).status, 0);
  assert.throws(() => readFileSync(j('work', 'pipe')), (e) => e.code === 'EINVAL');
  assert.throws(() => writeFileSync(j('work', 'pipe'), 'x'), (e) => e.code === 'EINVAL' || e.code === 'ENXIO');
  await assert.rejects(fsp.readFile(j('work', 'pipe')), (e) => e.code === 'EINVAL');
  await assert.rejects(fsp.writeFile(j('work', 'pipe'), 'x'), (e) => e.code === 'EINVAL' || e.code === 'ENXIO');
});

test('递归列目录不进链接；不归成员的路径完全不受影响', { skip }, async () => {
  const all = readdirSync(A, { recursive: true });
  assert.ok(all.includes('work/a.txt'));
  const mine = readdirSync(j('work'), { recursive: true });
  assert.ok(mine.includes('a.txt') && mine.includes('deep'));
  assert.ok(!readdirSync(j('src'), { recursive: true }).some((p) => p.startsWith('evil/')));
  assert.equal(readFileSync(secret, 'utf8'), '{"admin":"SECRET"}');
  const fd = openSync(path.join(tmp, 'plain'), 'w');
  writeFileSync(fd, 'ok');
  closeSync(fd);
  assert.equal(await fsp.readFile(path.join(tmp, 'plain'), 'utf8'), 'ok');
  assert.throws(() => fs.statfsSync(j('work')), (e) => e.code === 'ENOTSUP');
});

test('抢时机换链接：反复把目录换成指向外面的链接，一次都读不到外面、写不到外面', { skip }, async () => {
  mkdirSync(j('race', 'real'), { recursive: true });
  writeFileSync(j('race', 'real', 'users.json'), 'MINE');
  // 另一个进程不停地把 race/d 在「真目录」与「指向 _system 的链接」之间换
  const { spawn } = await import('node:child_process');
  const swap = spawn('/bin/bash', ['-c', `cd '${j('race')}'; while :; do ln -sfn real d.new && mv -T d.new d; ln -sfn '${SYS}' d.new && mv -T d.new d; done`], { stdio: 'ignore' });
  try {
    const until = Date.now() + 4000;
    let mine = 0, denied = 0;
    while (Date.now() < until) {
      try { const t = readFileSync(j('race', 'd', 'users.json'), 'utf8'); assert.equal(t, 'MINE'); mine++; } catch (e) { if (e.code === 'ERR_ASSERTION') throw e; denied++; }
      try { writeFileSync(j('race', 'd', 'users.json.tmp'), 'W'); } catch {}
      try { renameSync(j('race', 'd', 'users.json.tmp'), j('race', 'd', 'w')); } catch {}
      if (mine % 50 === 0) await new Promise((r) => setImmediate(r));
    }
    assert.ok(mine > 50 && denied > 50, `两种情况都要真的碰到：${mine} / ${denied}`);
  } finally { swap.kill('SIGKILL'); }
  assert.deepEqual(readdirSync(SYS), ['users.json']);
  assert.equal(readFileSync(secret, 'utf8'), '{"admin":"SECRET"}');
});

test('建账号、归档、删除：成员的根目录本身由服务端建和挪，里面的链接不会被跟着走', { skip }, async () => {
  const C = path.join(tmp, 'users', 'carol'), cj = (...p) => path.join(C, ...p);
  mkdirSync(cj('.bridge', 'claude'), { recursive: true });
  assert.ok(statSync(cj('.bridge')).isDirectory());
  assert.equal(statSync(C).mode & 0o777, 0o700);
  writeFileSync(cj('.bridge', 'x.json'), '1');
  symlinkSync(SYS, cj('out'));
  const arch = path.join(tmp, 'users', '_archive', 'carol-1');
  mkdirSync(path.dirname(arch), { recursive: true });
  renameSync(C, arch);
  assert.equal(readFileSync(path.join(arch, '.bridge', 'x.json'), 'utf8'), '1');
  assert.equal(existsSync(C), false);
  await fsp.mkdir(cj('a', 'b'), { recursive: true });
  symlinkSync(SYS, cj('a', 'out'));
  await fsp.rm(C, { recursive: true, force: true });
  assert.equal(existsSync(C), false);
  assert.equal(readFileSync(secret, 'utf8'), '{"admin":"SECRET"}');
});
