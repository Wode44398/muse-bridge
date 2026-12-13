import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-npx-'));
const cacheDir = path.join(tmp, 'npm-cache');
process.env.npm_config_cache = cacheDir;

const m = await import('./npx-direct.mjs');

after(() => rmSync(tmp, { recursive: true, force: true }));

function fakeNpxInstall(hash, spec, pkgJson, files = {}) {
  const dir = path.join(cacheDir, '_npx', hash);
  const name = m.packageNameOf(spec);
  const pkgDir = path.join(dir, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [name]: '^1.0.0' }, _npx: { packages: [spec] } }));
  writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...pkgJson }));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(pkgDir, rel)), { recursive: true });
    writeFileSync(path.join(pkgDir, rel), body);
  }
}

test('npx 写法识别：只认安全开关 + 仓库包名，-p、本地路径、git 地址一律不认', () => {
  assert.deepEqual(m.parseNpxLaunch('cmd', ['/c', 'npx', '-y', '@upstash/context7-mcp']), { spec: '@upstash/context7-mcp', rest: [] });
  assert.deepEqual(m.parseNpxLaunch('npx.cmd', ['--yes', 'mcp-x@latest', '--port', '1']), { spec: 'mcp-x@latest', rest: ['--port', '1'] });
  assert.deepEqual(m.parseNpxLaunch('C:\\nodejs\\npx', ['-y', 'a']), { spec: 'a', rest: [] });
  assert.equal(m.parseNpxLaunch('npx', ['-p', 'a', 'b']), null);
  assert.equal(m.parseNpxLaunch('npx', ['-y', './local']), null);
  assert.equal(m.parseNpxLaunch('npx', ['-y', 'github:x/y']), null);
  assert.equal(m.parseNpxLaunch('node', ['x.js']), null);
  assert.equal(m.parseNpxLaunch('cmd', ['/c', 'node', 'x.js']), null);
  assert.equal(m.packageNameOf('@a/b@1.2.3'), '@a/b');
  assert.equal(m.packageNameOf('c@latest'), 'c');
});

test('npx 缓存里已装好的才换成 node 直跑；写法不同的那份、入口不是 JS、没装的原样交还', () => {
  m._resetNpxDirectForTest();
  fakeNpxInstall('aaaa', '@upstash/context7-mcp', { bin: { 'context7-mcp': 'dist/index.js' } }, { 'dist/index.js': 'console.log(1)' });
  // 同一个包、写法带版本：npx 记成另一组，不能拿来顶
  fakeNpxInstall('bbbb', 'other-mcp@2', { bin: 'cli.js' }, { 'cli.js': '' });
  fakeNpxInstall('cccc', 'native-mcp', { bin: 'run.exe' }, { 'run.exe': 'MZ' });
  fakeNpxInstall('dddd', 'shebang-mcp', { bin: { a: 'bin/a', 'shebang-mcp': 'bin/s' } }, { 'bin/a': '', 'bin/s': '#!/usr/bin/env node\nx' });

  const server = { name: 'context7', command: 'cmd', args: ['/c', 'npx', '-y', '@upstash/context7-mcp', '--flag'], env: [{ name: 'K', value: 'v' }] };
  const out = m.directNpxServer(server, { refresh: false });
  assert.equal(out.command, process.execPath);
  assert.equal(out.args[0], path.join(cacheDir, '_npx', 'aaaa', 'node_modules', '@upstash', 'context7-mcp', 'dist', 'index.js'));
  assert.deepEqual(out.args.slice(1), ['--flag']);
  assert.deepEqual(out.env, server.env, '凭据环境变量原样带上');
  assert.equal(out.name, 'context7');

  const other = { name: 'o', command: 'npx', args: ['-y', 'other-mcp'] };
  assert.equal(m.directNpxServer(other, { refresh: false }), other);
  const native = { name: 'n', command: 'npx', args: ['-y', 'native-mcp'] };
  assert.equal(m.directNpxServer(native, { refresh: false }), native);
  const shebang = m.directNpxServer({ name: 's', command: 'npx', args: ['-y', 'shebang-mcp'] }, { refresh: false });
  assert.match(shebang.args[0], /bin[\\/]s$/, '多个入口时取和包名同名的那个');
  const missing = { name: 'x', command: 'npx', args: ['-y', 'not-installed'] };
  assert.equal(m.directNpxServer(missing, { refresh: false }), missing);
});
