// 自检里「通往他自己目录的空壳不算越界」这条判断：只放过空壳，多一样东西都要报（用普通目录搭出沙箱里看到的样子来试）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'box-probe-')));
process.env.BRIDGE_DATA_ROOT = tmp;
const { OWN_WAY, homeThings, ownPaths, wayTo } = await import('./probe.mjs');
const { _setTreeForTest, boxPrograms, programMounts } = await import('./mounts.mjs');
const { _setUsersRootsForTest } = await import('./member-path.mjs');
after(() => rmSync(tmp, { recursive: true, force: true }));

test('wayTo：从根到成员目录，每层一行目录、一行底下该有的那一项', () => {
  assert.equal(wayTo('/var/lib/b x/users/a'), '/\nvar\n/var\nlib\n/var/lib\nb x\n/var/lib/b x\nusers\n/var/lib/b x/users\na');
});

test('wayTo：几处共用的那几层只列一遍，分岔的那一层各有各的一项', () => {
  assert.equal(wayTo('/home/u/.local/share/bridge/users/a', '/home/u/.nvm/versions/node/v24'), [
    '/', 'home', '/home', 'u', '/home/u', '.local', '/home/u/.local', 'share', '/home/u/.local/share', 'bridge', '/home/u/.local/share/bridge', 'users', '/home/u/.local/share/bridge/users', 'a',
    '/home/u', '.nvm', '/home/u/.nvm', 'versions', '/home/u/.nvm/versions', 'node', '/home/u/.nvm/versions/node', 'v24'].join('\n'));
});

test('用户根经过符号链接：配置里写的那个路径、真实路径都算他自己的', () => {
  _setUsersRootsForTest(['/home/bridge/users', '/data/users']);
  try { assert.deepEqual(ownPaths('a').slice(0, 2), ['/home/bridge/users/a', '/data/users/a']); } finally { _setUsersRootsForTest(null); }
});

// 一棵假的目录树：路径 → 'd' 目录 | 'f' 文件 | '>去哪' 链接；没写的目录当作不存在也不碍事，只问写了的
const tree = (t) => _setTreeForTest({
  lstat: (p) => { const v = t[p]; if (!v) throw new Error('ENOENT'); return { isSymbolicLink: () => v[0] === '>', isDirectory: () => v === 'd' }; },
  readlink: (p) => t[p].slice(1),
});
const dests = (list) => list.map((m) => m[2]);
test('程序怎么挂：家目录外的整个目录挂；家目录里的从不整个挂，只挂程序自己，node 另带上 npm', () => {
  try {
    tree({ '/opt/node/bin/node': 'f', '/usr/local/bin/node': '>/opt/node/bin/node', '/usr/local/bin/npm': '>/opt/node/bin/npm', '/opt/node/bin/npm': '>../lib/node_modules/npm/bin/npm-cli.js', '/opt/node/lib/node_modules/npm/bin/npm-cli.js': 'f' });
    assert.deepEqual(boxPrograms([], '/opt/node/bin/node').mounts, [['--ro-bind', '/opt/node', '/opt/node']]);
    // n 装在 ~/.local：旁边的 share 里是别的程序的登录
    const local = { '/home/user/.local/bin/node': 'f', '/home/user/.local/lib/node_modules/npm': 'd', '/home/user/.local/share': 'd' };
    tree(local);
    const want = ['/home/user/.local/bin/node', '/home/user/.local/lib/node_modules/npm', '/home/user/.local/bin/npm', '/home/user/.local/bin/npx'];
    assert.deepEqual(dests(boxPrograms([], '/home/user/.local/bin/node').mounts), want);
    // /usr/local/bin 里的几条链接指过来：同一个落点不挂两次（bwrap 会起不来），链接写成绝对路径的也一样
    tree({ ...local, '/usr/local/bin/node': '>/home/user/.local/bin/node', '/usr/local/bin/npm': '>/home/user/.local/bin/npm', '/home/user/.local/bin/npm': '>/home/user/.local/lib/node_modules/npm/bin/npm-cli.js', '/home/user/.local/lib/node_modules/npm/bin/npm-cli.js': 'f' });
    assert.deepEqual(dests(boxPrograms([], '/home/user/.local/bin/node').mounts), want);
    // 别的程序：只挂它这一个文件；不在 bin 里的、只有一层的照旧
    tree({ '/root/ff/bin/ffmpeg': 'f', '/srv/tools/x': 'f', '/opt/bin/y': 'f' });
    assert.deepEqual(['/root/ff/bin/ffmpeg', '/srv/tools/x', '/opt/bin/y'].map((f) => dests(programMounts(f))), [['/root/ff/bin/ffmpeg'], ['/srv/tools/x'], ['/opt/bin/y']]);
  } finally { _setTreeForTest(null); }
});

test('家目录里真有的东西：只放过通往成员目录与程序的那几层；挂多了的，这一份照样报得出来', () => {
  const home = path.join(tmp, 'svc').replaceAll('\\', '/');
  for (const d of ['.ssh', '.local/bin', '.local/state', '.local/share/keyrings', '.local/share/bridge/data/users/a', '.config/gh', '.nvm/versions/node/v24/bin']) mkdirSync(path.join(home, d), { recursive: true });
  const rel = (list) => list.map((p) => p.slice(home.length + 1)).sort(), user = home + '/.local/share/bridge/data/users/a';
  assert.deepEqual(rel(homeThings([user, home + '/.nvm/versions/node/v24/bin/node'], home)), ['.config', '.config/gh', '.local/bin', '.local/share/keyrings', '.local/state', '.ssh']);
  // 整个 ~/.local 都挂了进去：底下每一样都在单子上
  assert.deepEqual(rel(homeThings([user, home + '/.local'], home)).filter((p) => p.startsWith('.local')), ['.local/bin', '.local/share/keyrings', '.local/state']);
  assert.deepEqual([homeThings([user], '/'), homeThings([user], home + '/none')], [[], []]);
});

const skip = process.platform === 'win32' ? '要 POSIX 路径与 bash' : false;
test('own_way：只有空壳时放过；多一样（隐藏文件也算）、读不出来、不在路上的都不放过', { skip }, () => {
  const lib = path.join(tmp, 'var', 'lib'), root = path.join(lib, 'my bridge', 'users', 'a');
  mkdirSync(root, { recursive: true }); mkdirSync(path.join(tmp, 'log')); writeFileSync(path.join(root, 'mine.txt'), '');
  const ask = (dir) => spawnSync('/bin/bash', ['-c', OWN_WAY + 'own_way "$1" && echo own || echo bad', 'x', dir], { env: { PATH: process.env.PATH, WAY: wayTo(root) }, encoding: 'utf8' }).stdout.trim();
  assert.equal(ask(lib), 'own');
  assert.equal(ask(path.join(tmp, 'log')), 'bad');
  assert.equal(ask(lib + 'x'), 'bad');
  for (const extra of [path.join(lib, 'dpkg'), path.join(lib, 'my bridge', 'config.json'), path.join(lib, 'my bridge', 'users', '.b')]) {
    writeFileSync(extra, ''); assert.equal(ask(lib), 'bad', extra); rmSync(extra);
  }
  assert.equal(ask(lib), 'own');
  // 家目录里还装着 node：我们挂进去的那一条路放过，旁边多一样照样报
  const nvm = path.join(lib, 'nvm', 'node', 'v24'), both = (dir) => spawnSync('/bin/bash', ['-c', OWN_WAY + 'own_way "$1" && echo own || echo bad', 'x', dir], { env: { PATH: process.env.PATH, WAY: wayTo(root, nvm) }, encoding: 'utf8' }).stdout.trim();
  mkdirSync(path.join(nvm, 'bin'), { recursive: true }); writeFileSync(path.join(nvm, 'bin', 'node'), '');
  assert.deepEqual([ask(lib), both(lib)], ['bad', 'own']);
  for (const extra of [path.join(lib, '.ssh'), path.join(lib, 'nvm', 'alias'), path.join(lib, 'nvm', 'node', 'v22')]) { mkdirSync(extra); assert.equal(both(lib), 'bad', extra); rmSync(extra, { recursive: true }); }
  rmSync(path.join(lib, 'nvm'), { recursive: true });
  assert.equal(both(lib), 'own', '没挂上的那一条路不在，也不算越界');
  if (process.getuid() !== 0) { chmodSync(lib, 0o311); assert.equal(ask(lib), 'bad', '读不出来'); chmodSync(lib, 0o755); }
});
