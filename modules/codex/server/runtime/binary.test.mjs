import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appServerCommand, bundledCodex, cmpVersion, forgetResolvedCodex, locateCodex, npmCodex, npmPackageOf, pickNewestVersion, resolveCodex, setExtraCandidate, newestOf, storePackageNames, storeRootOf } from './binary.mjs';

test('商店版：从注册表包仓库里认出 Codex 桌面应用本体，运行时依赖包不算；取包目录', () => {
  const listing = [
    '',
    'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\Microsoft.WindowsTerminal_1.23.0.0_x64__8wekyb3d8bbwe',
    'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.CodexPrimaryRuntime.v26-1130-87-0_26.1130.87.0_x64__3k8sg7r9htsxt',
    'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0',
    '',
  ].join('\r\n');
  assert.deepEqual(storePackageNames(listing), ['OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0']);
  assert.deepEqual(storePackageNames(''), []);
  const value = '\r\nHKEY_CURRENT_USER\\...\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\r\n    PackageRootFolder    REG_SZ    C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\r\n\r\n';
  assert.equal(storeRootOf(value), 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0');
  assert.equal(storeRootOf('错误: 系统找不到指定的注册表项或值。'), '');
});

test('几处候选取修改时间最新的那份，不存在的跳过', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-bin-test-'));
  try {
    const old = path.join(dir, 'old.exe'), fresh = path.join(dir, 'fresh.exe');
    writeFileSync(old, ''); writeFileSync(fresh, '');
    utimesSync(old, new Date('2026-11-06'), new Date('2026-11-06'));
    utimesSync(fresh, new Date('2026-11-25'), new Date('2026-11-25'));
    assert.equal(newestOf([old, null, path.join(dir, 'gone.exe'), fresh]), fresh);
    assert.equal(newestOf([fresh, old]), fresh, '与先后顺序无关');
    assert.equal(newestOf([null, path.join(dir, 'gone.exe')]), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function withCodexBin(value, fn) {
  const saved = process.env.CODEX_BIN;
  if (value == null) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = value;
  try { return fn(); } finally {
    if (saved == null) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = saved;
    forgetResolvedCodex();
  }
}

test('CODEX_BIN 只在文件存在时用', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-bin-test-'));
  try {
    const real = path.join(dir, 'codex.exe');
    writeFileSync(real, '');
    withCodexBin(real, () => assert.deepEqual(locateCodex(), { file: real, viaShell: false }));
    const cmd = path.join(dir, 'codex.cmd');
    writeFileSync(cmd, '');
    withCodexBin(cmd, () => assert.deepEqual(locateCodex(), { file: cmd, viaShell: true }));
    const gone = path.join(dir, 'deleted-hash', 'codex.exe');
    withCodexBin(gone, () => assert.notEqual(locateCodex().file, gone));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('下载器候选：排在 CODEX_BIN 之后；和本机桌面版按版本号比，新的那份胜出；返回不存在的路径或抛错就跳过', { skip: bundledCodex() ? '扩展包自带了 codex，会参与比较' : false }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-bin-test-'));
  try {
    const downloaded = path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
    writeFileSync(downloaded, '');
    withCodexBin(null, () => {
      setExtraCandidate(() => ({ file: downloaded, version: '999.0.0' }));
      assert.deepEqual(locateCodex(), { file: downloaded, viaShell: false, appServerArgs: ['app-server'], version: '999.0.0' });
      assert.equal(resolveCodex().file, downloaded);
      // 下载版的独立 app-server 不认 app-server 子命令：带自己的启动参数
      setExtraCandidate(() => ({ file: downloaded, args: [], version: '999.0.0' }));
      assert.deepEqual(locateCodex().appServerArgs, []);
      setExtraCandidate(() => ({ path: downloaded, version: '999.0.0' }));
      assert.equal(locateCodex().file, downloaded, '也接受 { path } 形状');
      // 比本机桌面版旧（或问不出版本）：桌面版在就用桌面版，不在就用它
      setExtraCandidate(null);
      const local = locateCodex();   // 没有下载版时本机找到的（桌面版，或 PATH 上的裸名）
      setExtraCandidate(() => ({ file: downloaded, version: '0.0.1' }));
      const hasDesktop = process.platform === 'win32' && path.isAbsolute(local.file) && !local.viaShell && !bundledCodex();
      assert.equal(locateCodex().file, hasDesktop ? local.file : downloaded);
      setExtraCandidate(() => path.join(dir, 'missing'));
      assert.notEqual(locateCodex().file, path.join(dir, 'missing'));
      setExtraCandidate(() => { throw new Error('x'); });
      assert.ok(locateCodex().file);
    });
    const explicit = path.join(dir, 'explicit.exe');
    writeFileSync(explicit, '');
    withCodexBin(explicit, () => {
      setExtraCandidate(() => ({ file: downloaded, version: '999.0.0' }));
      assert.equal(locateCodex().file, explicit, 'CODEX_BIN 优先');
    });
  } finally {
    setExtraCandidate(null);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('按版本挑程序：新版胜出、同版本按候选顺序、问不出版本的当最旧、只有一份不问版本', () => {
  const asked = [];
  const ver = (v) => (f) => { asked.push(f); return v[f] ?? null; };
  const a = { file: 'a' }, b = { file: 'b' }, c = { file: 'c', version: '0.177.4' };
  assert.equal(pickNewestVersion([a, b], ver({ a: '0.174.0', b: '0.177.4' })).file, 'b');
  assert.equal(pickNewestVersion([a, b], ver({ a: '0.177.4', b: '0.177.4' })).file, 'a');
  assert.equal(pickNewestVersion([a, b], ver({ b: '0.1.0' })).file, 'b');
  assert.equal(pickNewestVersion([a, c], ver({ a: '0.174.0' })).file, 'c');
  asked.length = 0;
  assert.equal(pickNewestVersion([a], ver({})).file, 'a');
  assert.deepEqual(asked, []);
  assert.equal(pickNewestVersion([]), null);
  assert.ok(cmpVersion('0.177.0', '0.174.9') > 0);
  assert.ok(cmpVersion('0.10.0', '0.9.0') > 0);
  assert.ok(cmpVersion(null, '0.1.0') < 0);
});

// —— 用户自己装的（公开库 #41）——
const EXE = process.platform === 'win32' ? 'codex.exe' : 'codex';
const TARGET = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-${{ win32: 'pc-windows-msvc', darwin: 'apple-darwin' }[process.platform] || 'unknown-linux-musl'}`;
const PLAT = `codex-${process.platform}-${process.arch}`;
const put = (file, body = '') => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, body); return file; };
/** 在 dir 里摆一份 npm 全局安装（平台包嵌在主包里），返回主包目录与原生程序。 */
function npmInstall(dir, version, { native = true } = {}) {
  const pkg = path.join(dir, 'node_modules', '@openai', 'codex');
  put(path.join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version }));
  put(path.join(pkg, 'bin', 'codex.js'));
  const exe = path.join(pkg, 'node_modules', '@openai', PLAT, 'vendor', TARGET, 'bin', EXE);
  if (native) put(exe);
  // npm 在全局目录里放的启动脚本（Windows 上 sh 与 cmd 各一份）
  put(path.join(dir, 'codex'), '#!/bin/sh\nbasedir=$(dirname "$0")\nif [ -x "$basedir/node" ]; then\n  exec "$basedir/node"  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"\nfi\n');
  put(path.join(dir, 'codex.cmd'), '@ECHO off\r\nSET dp0=%~dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  return { pkg, exe };
}
function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  forgetResolvedCodex();
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v == null) delete process.env[k]; else process.env[k] = v;
    forgetResolvedCodex();
  }
}

test('npm 包里的原生程序：嵌套、同层、旧版三种摆法都认；版本读 package.json；平台包没装上回空', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-npm-test-')));
  try {
    const a = npmInstall(path.join(dir, 'a'), '0.180.0');
    assert.deepEqual(npmCodex(a.pkg), { file: a.exe, viaShell: false, version: '0.180.0', npm: true });
    const b = npmInstall(path.join(dir, 'b'), '0.181.0-alpha.2', { native: false });
    assert.equal(npmCodex(b.pkg), null, '主包在、平台包没装上');
    const side = put(path.join(b.pkg, '..', PLAT, 'vendor', TARGET, 'bin', EXE));
    assert.deepEqual(npmCodex(b.pkg), { file: side, viaShell: false, version: '0.181.0', npm: true });
    const c = npmInstall(path.join(dir, 'c'), '0.90.0', { native: false });
    const old = put(path.join(c.pkg, 'vendor', TARGET, 'codex', EXE));
    assert.equal(npmCodex(c.pkg).file, old);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('从启动脚本找到主包：npm 的 sh 与 cmd、pnpm 的脚本；原生程序和不相干的脚本不算', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-npm-test-')));
  try {
    const { pkg } = npmInstall(dir, '0.180.0');
    assert.equal(npmPackageOf(path.join(dir, 'codex')), pkg);
    assert.equal(npmPackageOf(path.join(dir, 'codex.cmd')), pkg);
    assert.equal(npmPackageOf(path.join(pkg, 'bin', 'codex.js')), pkg, 'Linux 上 PATH 里的就是指到它的链接');
    const home = path.join(dir, 'pnpm');
    const deep = path.join(home, 'global', '5', 'node_modules', '@openai', 'codex');
    put(path.join(deep, 'bin', 'codex.js'));
    put(path.join(home, 'codex.cmd'), '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n)\r\n');
    assert.equal(npmPackageOf(path.join(home, 'codex.cmd')), deep);
    assert.equal(npmPackageOf(put(path.join(dir, 'other.cmd'), '@echo off\r\nwsl codex %*\r\n')), '');
    assert.equal(npmPackageOf(put(path.join(dir, 'native'), Buffer.alloc(70_000))), '');
    assert.equal(npmPackageOf(path.join(dir, 'missing')), '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('自己装的 Codex 和下载的一起按版本比：新的胜出，同版本用下载的；原生程序不在时不选它', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-npm-test-')));
  try {
    const downloaded = put(path.join(dir, 'dl', EXE));
    const { exe } = npmInstall(path.join(dir, 'npm'), '900.0.0');
    // PATH 只留这一处；APPDATA / LOCALAPPDATA 指到空目录，免得测到本机真装的
    const env = { PATH: path.join(dir, 'npm'), APPDATA: path.join(dir, 'none'), LOCALAPPDATA: path.join(dir, 'none'), BRIDGE_CODEX_NO_STORE: '1' };
    withCodexBin(null, () => withEnv(env, () => {
      setExtraCandidate(() => ({ file: downloaded, version: '800.0.0' }));
      const hit = locateCodex();
      assert.deepEqual([hit.file, hit.version, hit.npm, hit.viaShell], [exe, '900.0.0', true, false]);
      setExtraCandidate(() => ({ file: downloaded, version: '900.0.0' }));
      assert.equal(locateCodex().file, downloaded);
      setExtraCandidate(null);
      if (!bundledCodex()) assert.equal(locateCodex().file, exe, '只有它时也直接起原生程序');
      // 卸载或升级途中文件先没了：当场换别的，不等缓存过期
      rmSync(exe);
      setExtraCandidate(() => ({ file: downloaded, version: '850.0.0' }));
      if (!bundledCodex()) assert.equal(locateCodex().file, downloaded, '装坏了的 npm 包不能顶掉能用的');
    }));
    if (process.platform === 'win32') {
      npmInstall(path.join(dir, 'roaming', 'npm'), '900.0.0');
      withCodexBin(null, () => withEnv({ ...env, PATH: path.join(dir, 'none'), APPDATA: path.join(dir, 'roaming') }, () => {
        setExtraCandidate(() => ({ file: downloaded, version: '800.0.0' }));
        assert.equal(locateCodex().npm, true, 'PATH 里没有 npm 的全局目录也找得到');
      }));
    }
  } finally {
    setExtraCandidate(null);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('给成员沙箱的是真程序的位置：PATH 上只是一条链接时，沙箱挂的目录里才有它', { skip: process.platform === 'win32' ? 'Windows 上建链接要权限，也没有成员沙箱' : false }, () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-link-test-')));
  try {
    const real = put(path.join(dir, 'packages', 'current', 'bin', EXE));
    mkdirSync(path.join(dir, 'bin'));
    symlinkSync(real, path.join(dir, 'bin', EXE));
    withCodexBin(path.join(dir, 'bin', EXE), () => { forgetResolvedCodex(); assert.equal(appServerCommand().file, real); });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
