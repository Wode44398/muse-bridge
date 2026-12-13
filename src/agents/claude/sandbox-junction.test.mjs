// 沙箱围栏的 withinDir（agents/claude/sandbox.mjs，第 5 期审查）：目标还不存在时，原来回落成字面判定放行——
// 成员在自己空间里放一个指到外面的目录联接，经它 Write 一个还不存在的新文件就能写出去。现在对「最近的已存在的上级目录」
// 取真实路径再判。钉住：经联接新建被拒、经联接读写已存在的文件照旧被拒、普通新建（含多层还不存在的目录）照旧放行、
// 一路都不存在时回落到字面判定、POSIX 写法在 Windows 上照旧按字面判。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync, rmdirSync, rmSync, lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sandbox-junction-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const { withinDir, sandboxFence, makeSandboxPreToolUse } = await import('./sandbox.mjs');

const me = path.join(tmp, 'users', 'dora');
const outside = path.join(tmp, 'outside');
const link = path.join(me, 'escape');
mkdirSync(path.join(me, 'proj'), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(path.join(outside, 'secret.txt'), 'x');
writeFileSync(path.join(me, 'proj', 'a.txt'), 'a');
let linked = false;
try { symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); linked = true; } catch {}
test.after(() => {
  // 先单独拆掉联接本身（别让递归删除顺着它进到外面的目录），再删临时目录
  try { if (lstatSync(link).isSymbolicLink()) { try { unlinkSync(link); } catch { rmdirSync(link); } } } catch {}
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('经指到外面的联接：新建文件被拒（原来放行）、已存在的文件照旧被拒', { skip: !linked && '建不了联接' }, () => {
  assert.equal(withinDir(me, path.join(link, 'new.txt')), false, '经联接新建');
  assert.equal(withinDir(me, path.join(link, 'deep', 'er', 'new.txt')), false, '经联接、中间目录也还不存在');
  assert.equal(withinDir(me, path.join(link, 'secret.txt')), false, '经联接读写已存在的');
  const ctx = { kind: 'user', key: 'u:dora', user: 'dora', sandbox: true, shell: true, cwd: me, dataDir: path.join(me, '.bridge') };
  assert.ok(sandboxFence(ctx, 'Write', { file_path: path.join(link, 'new.txt') }));
  assert.ok(sandboxFence(ctx, 'Write', { file_path: 'escape/new.txt' }), '相对路径同样');
});

test('普通新建照旧放行：上级都是真目录、多层还不存在、一路都不存在时回落字面判定；区外照旧拒', async () => {
  assert.equal(withinDir(me, path.join(me, 'proj', 'new.txt')), true);
  assert.equal(withinDir(me, path.join(me, 'proj', 'x', 'y', 'z.txt')), true, '中间多层还不存在');
  assert.equal(withinDir(me, path.join(me, 'proj', 'a.txt')), true, '已存在的照旧');
  assert.equal(withinDir(me, 'proj/new.txt'), true, '相对路径');
  const ghost = path.join(tmp, 'no', 'such', 'root');
  assert.equal(withinDir(ghost, path.join(ghost, 'f.txt')), true, '根一路都不存在：回落到字面判定（同原来）');
  assert.equal(withinDir(me, path.join(outside, 'new.txt')), false, '区外照旧拒');
  // 判的不是本机平台的写法：照旧只按字面判（不拿本机的真实路径去比）
  const other = process.platform === 'win32' ? 'linux' : 'win32';
  if (other === 'linux') assert.equal(withinDir('/srv/users/dora', '/srv/users/dora/new.txt', 'linux'), true);
  else assert.equal(withinDir('D:\\members\\dora', 'D:\\members\\dora\\new.txt', 'win32'), true);
  // PreToolUse 主闸：普通新建放行
  const ctx = { kind: 'user', key: 'u:dora', user: 'dora', sandbox: true, shell: true, cwd: me, dataDir: path.join(me, '.bridge') };
  const hook = makeSandboxPreToolUse(ctx);
  assert.deepEqual(await hook({ tool_name: 'Write', tool_input: { file_path: path.join(me, 'proj', 'n.txt'), content: 'x' } }), { continue: true });
  if (linked) assert.equal((await hook({ tool_name: 'Write', tool_input: { file_path: path.join(link, 'n.txt'), content: 'x' } })).hookSpecificOutput.permissionDecision, 'deny');
});

test('Windows：根写成小写盘符时，新建文件不因真实路径的盘符是大写而误拒', { skip: process.platform !== 'win32' && '只在 Windows 上' }, () => {
  const lower = me.replace(/^[A-Z]:/, (d) => d.toLowerCase());
  assert.equal(withinDir(lower, path.join(lower, 'proj', 'brand-new.txt')), true);
});

// —— 第 5 期复核：只读资料目录（ctx.readRoots）的隐藏项与密钥名按段名判，Windows 的 8.3 短名字面上对不上 ——
test('只读资料目录：隐藏项、密钥文件写成短名照样拒；正常文件照旧放行', { skip: process.platform !== 'win32' && '只在 Windows 上' }, async () => {
  const { readRootDecision } = await import('./sandbox.mjs');
  const { realpathSync } = await import('node:fs');
  const lib = path.join(tmp, 'readlib');
  mkdirSync(path.join(lib, 'hidden-notes'), { recursive: true });
  mkdirSync(path.join(lib, 'public'), { recursive: true });
  writeFileSync(path.join(lib, 'hidden-notes', 'a.md'), 'x');
  writeFileSync(path.join(lib, '.env.production'), 'K=V');
  writeFileSync(path.join(lib, 'public', 'b.md'), 'y');
  const ctx = { kind: 'plugin', sandbox: true, readRoots: [{ root: lib, hide: ['hidden-notes'] }] };
  const alias = (full, guess) => { try { const c = path.join(path.dirname(full), guess); return realpathSync.native(c).toLowerCase() === realpathSync.native(full).toLowerCase() ? c : null; } catch { return null; } };
  const hid = alias(path.join(lib, 'hidden-notes'), 'HIDDEN~1');
  const env = alias(path.join(lib, '.env.production'), 'ENV~1.PRO') || alias(path.join(lib, '.env.production'), 'ENVPRO~1.PRO');
  assert.ok(readRootDecision(ctx, 'Read', { file_path: path.join(lib, 'hidden-notes', 'a.md') }), '长名照拒');
  if (hid) {
    assert.ok(readRootDecision(ctx, 'Read', { file_path: path.join(hid, 'a.md') }), '隐藏目录写成短名');
    assert.ok(readRootDecision(ctx, 'Grep', { pattern: 'x', path: hid }), '搜隐藏目录的短名');
  }
  if (env) assert.ok(readRootDecision(ctx, 'Read', { file_path: env }), '密钥文件写成短名');
  // 数据流写法：围栏的 withinDir 已经拒带冒号的段（第 4 期复核），只读资料目录这条规则不再认它（null = 交给后面的围栏，照样拒）
  assert.notEqual(readRootDecision(ctx, 'Read', { file_path: path.join(lib, 'hidden-notes::$INDEX_ALLOCATION', 'a.md') }), '', '数据流写法不放行');
  assert.equal(readRootDecision(ctx, 'Read', { file_path: path.join(lib, 'public', 'b.md') }), '', '正常文件放行');
  assert.equal(readRootDecision(ctx, 'Read', { file_path: path.join(lib, 'public', 'new.md') }), '', '还不存在的正常文件放行');
  console.log(`[短名实跑] 隐藏目录 → ${hid ? path.basename(hid) : '无'}，密钥文件 → ${env ? path.basename(env) : '无'}`);
});

// —— 第 4 期复核：withinDir 的三处回落 ——
// 1) 往上找层数用尽回落成放行；2) 悬空的链接被跳过；3) Windows 段名尾部的点与空格（经 Win32 接口写的程序会去掉它们）
const extraLinks = [];
test.after(() => { for (const l of extraLinks) { try { unlinkSync(l); } catch { try { rmdirSync(l); } catch {} } } });

test('联接后面挂几百层不存在的目录：照样拒（原来 256 层用尽回落成放行）；根里同样深的新建照旧放行', { skip: !linked && '建不了联接' }, () => {
  const deep = (from, n) => path.join(from, ...Array(n).fill('a'), 'f.txt');
  assert.equal(withinDir(me, deep(link, 260)), false, '260 层');
  assert.equal(withinDir(me, deep(link, 600)), false, '600 层');
  assert.equal(withinDir(me, deep(path.join(me, 'proj'), 260)), true, '根里 260 层不存在的目录：不误拒');
  assert.equal(withinDir(me, deep(path.join(me, 'proj'), 5)), true);
});

test('悬空的联接（指到外面一个还不存在的目录）：经它新建、经它再往下多层新建都拒（真跑）', { skip: !linked && '建不了联接' }, () => {
  const dj = path.join(me, 'dangling');
  try { symlinkSync(path.join(outside, 'not-yet'), dj, process.platform === 'win32' ? 'junction' : 'dir'); extraLinks.push(dj); } catch { return; }
  assert.equal(withinDir(me, path.join(dj, 'new.txt')), false);
  assert.equal(withinDir(me, path.join(dj, 'x', 'y', 'new.txt')), false);
  assert.equal(withinDir(me, dj), false, '悬空链接本身');
  assert.equal(withinDir(me, path.join(me, 'proj', 'still-fine.txt')), true, '旁边的正常新建不受影响');
});

test('悬空的文件符号链接（指到外面还不存在的文件）：写它被拒——能建文件符号链接就真跑，建不出（EPERM）就注入 lstat / realpath 模拟', async () => {
  const { _setSandboxFsForTest } = await import('./sandbox.mjs');
  const evil = path.join(me, 'proj', 'evil.txt');
  let real = false;
  try { symlinkSync(path.join(outside, 'planted.txt'), evil, 'file'); extraLinks.push(evil); real = true; } catch {}
  if (!real) {
    // 模拟：evil.txt 自己存在（lstat 得到、是个链接），真实路径取不到（指向的文件还不存在）
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    _setSandboxFsForTest({
      realpath: (p) => { if (path.resolve(p) === evil) throw enoent(); return realpathSync(p); },
      lstat: (p) => (path.resolve(p) === evil ? { isSymbolicLink: () => true } : lstatSync(p)),
    });
  }
  try {
    assert.equal(withinDir(me, evil), false, real ? '真跑' : '模拟');
    const ctx = { kind: 'user', key: 'u:dora', user: 'dora', sandbox: true, shell: true, cwd: me, dataDir: path.join(me, '.bridge') };
    assert.ok(sandboxFence(ctx, 'Write', { file_path: evil }));
    assert.equal(withinDir(me, path.join(me, 'proj', 'new-ok.txt')), true, '正常新建不误拒');
  } finally { _setSandboxFsForTest(null); }
  console.log(`[悬空文件符号链接] ${real ? '真跑' : '本机建不出文件符号链接（EPERM），注入模拟'}`);
});

test('Windows：根以下任何一段以点或空格结尾、或带冒号就拒（Win32 会去掉尾部的点与空格，link. 就是 link）；正常名字照旧', () => {
  const J = (...a) => path.win32.join(...a);
  const W = J('D:/', 'users', 'dora');
  const bad = [J(W, 'escape.', 'new.txt'), J(W, 'escape ', 'new.txt'), J(W, 'proj', 'a.txt.'), J(W, 'proj', 'a.txt '),
    J(W, 'proj..', 'x'), J(W, 'proj', 'a.txt::$DATA'), J(W, 'proj::$INDEX_ALLOCATION', 'x'), J('escape.', 'new.txt')];
  for (const p of bad) assert.equal(withinDir(W, p, 'win32'), false, p);
  const good = [J(W, 'proj', 'a.b.txt'), J(W, '.git', 'x'), J(W, 'v1.0', 'x'), W + path.win32.sep + ['proj', '.', 'a.txt'].join(path.win32.sep),
    W + path.win32.sep + ['proj', 'x', '..', 'a.txt'].join(path.win32.sep), J('proj', 'a b', 'c.txt')];
  for (const p of good) assert.equal(withinDir(W, p, 'win32'), true, p);
  // POSIX 上尾部的点就是名字的一部分：不受影响
  assert.equal(withinDir('/srv/users/dora', '/srv/users/dora/a.', 'linux'), true);
  if (linked && process.platform === 'win32') {
    assert.equal(withinDir(me, path.join(me, 'escape.', 'new.txt')), false, '本机：经联接的尾点写法');
    assert.equal(withinDir(me, path.join(me, 'escape ', 'new.txt')), false, '本机：经联接的尾空格写法');
    assert.equal(withinDir(me, path.join(me, 'PROJ', 'Brand-New', 'x', 'y.txt')), true, '大小写不同的多级新建不误拒');
  }
});

// —— 第 4 期复核二：Windows 保留设备名（lstat 回 ENOENT、原来当成新文件放行，经 Win32 接口写会落到设备上）——
test('Windows：根以下任何一段是保留设备名就拒（不分大小写、带扩展名也算）；相近的正常名字照旧', () => {
  const J = (...a) => path.win32.join(...a);
  const W = J('D:/', 'users', 'dora');
  for (const n of ['NUL', 'nul', 'CON', 'con.txt', 'PRN', 'AUX', 'aux.md', 'COM1', 'com9.log', 'LPT1', 'lpt9', 'NUL.txt', 'nul .txt', 'CONIN$', 'conout$', 'COM¹']) {
    assert.equal(withinDir(W, J(W, 'sub', n), 'win32'), false, n);
    assert.equal(withinDir(W, J(W, n, 'x.txt'), 'win32'), false, n + ' 当目录');
  }
  for (const n of ['console.md', 'null.md', 'com10.txt', 'lpt10', 'auxiliary', 'CONFIG', 'nul_x', 'connect', 'prn2', 'COM0', 'xNUL']) {
    assert.equal(withinDir(W, J(W, 'sub', n), 'win32'), true, n);
  }
  assert.equal(withinDir('/srv/users/dora', '/srv/users/dora/sub/NUL', 'linux'), true, 'POSIX 上就是普通名字');
  if (process.platform === 'win32') {
    assert.equal(withinDir(me, path.join(me, 'proj', 'NUL')), false, '本机');
    assert.equal(withinDir(me, path.join(me, 'proj', 'console.md')), true, '本机：正常名字');
  }
});
