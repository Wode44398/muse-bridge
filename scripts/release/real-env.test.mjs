import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { porcelainPaths, codeOf, classifyFf, parseRestartOutput, copyWebTree, createRealEnv } from './real-env.mjs';
import { createStore } from './store.mjs';

test('git status 输出被 trim 掉第一行的前导空格也能取对路径', () => {
  assert.deepEqual(porcelainPaths('M src/config/versions.mjs\n M src/config/changelog.json\nM  web/src/i18n/en/server.js'),
    ['src/config/versions.mjs', 'src/config/changelog.json', 'web/src/i18n/en/server.js']);
  assert.deepEqual(porcelainPaths(''), []);
});

test('从 versions.mjs 读号（CRLF 也行）', () => {
  assert.equal(codeOf('// x\r\nexport const APP_VERSION_CODE = 989;\r\n'), 989);
  assert.equal(codeOf('nothing'), 0);
});

test('排重启输出的解析：排上、搭车、失败', () => {
  assert.deepEqual(parseRestartOutput(0, 'scheduled BridgeRestart990 (server pid 123); log: x'), { ok: true, scheduled: 'BridgeRestart990', waiting: '', out: 'scheduled BridgeRestart990 (server pid 123); log: x' });
  assert.equal(parseRestartOutput(0, 'already waiting: BridgeRestart989').waiting, 'BridgeRestart989');
  assert.equal(parseRestartOutput(1, 'scheduled BridgeRestart990').ok, false);
  assert.equal(parseRestartOutput(0, '拒绝访问').ok, false);
});

// 真 git 仓库：main 上有 versions.mjs / changelog.json / en/server.js 和一个普通文件
function makeRepo() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-realenv-'));
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, 'src/config'), { recursive: true });
  mkdirSync(path.join(repo, 'web/src/i18n/en'), { recursive: true });
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  writeFileSync(path.join(repo, 'src/config/versions.mjs'), "export const APP_VERSION_CODE = 10;\nexport const APP_VERSION_NAME = '1.10';\n");
  writeFileSync(path.join(repo, 'src/config/changelog.json'), '[]\n');
  writeFileSync(path.join(repo, 'web/src/i18n/en/server.js'), 'export default {};\n');
  writeFileSync(path.join(repo, 'other.txt'), 'base\n');
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.email', 'test@example.invalid');
  g(repo, 'config', 'user.name', 'test');
  g(repo, 'config', 'core.autocrlf', 'false');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'init');
  const store = createStore(path.join(root, 'state'));
  const cfg = { repo, worktree: path.join(root, 'cb-release'), production: false, liveUrl: '' };
  return { root, repo, store, cfg, g, env: createRealEnv(cfg, { store }) };
}

test('提交升号只提交升号的那几个文件；出包工作树里多了别的改动就拒绝', () => {
  const { root, repo, cfg, g, env } = makeRepo();
  try {
    env.prepareWorktree(env.mainTip());
    const wt = cfg.worktree;
    writeFileSync(path.join(wt, 'src/config/versions.mjs'), "export const APP_VERSION_CODE = 11;\nexport const APP_VERSION_NAME = '1.11';\n");
    writeFileSync(path.join(wt, 'src/config/changelog.json'), '[{"code":11}]\n');
    const c = env.commitBump({ message: 'v1.11 / 11：测试\n', batchId: 'b1' });
    assert.equal(c.ok, true, c.out);
    assert.deepEqual(c.files.sort(), ['src/config/changelog.json', 'src/config/versions.mjs']);
    assert.deepEqual(g(wt, 'show', '--name-only', '--format=', 'HEAD').split(/\r?\n/).sort(), ['src/config/changelog.json', 'src/config/versions.mjs']);
    assert.equal(g(wt, 'log', '-1', '--format=%s'), 'v1.11 / 11：测试');
    writeFileSync(path.join(wt, 'src/config/versions.mjs'), "export const APP_VERSION_CODE = 12;\n");
    writeFileSync(path.join(wt, 'other.txt'), 'changed\n');
    const bad = env.commitBump({ message: 'x\n', batchId: 'b2' });
    assert.equal(bad.ok, false);
    assert.match(bad.out, /other\.txt/);
    void repo;
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('快进 main：成功；被主目录没提交的同名文件挡住（报出文件）；main 分叉了；主目录别的未提交改动都保留', () => {
  const { root, repo, cfg, g, env } = makeRepo();
  try {
    const tip = env.mainTip();
    env.prepareWorktree(tip);
    const wt = cfg.worktree;
    writeFileSync(path.join(wt, 'web/src/i18n/en/server.js'), 'export default { a: 1 };\n');
    g(wt, 'commit', '-qam', 'bump');
    const x = g(wt, 'rev-parse', 'HEAD');
    // 主目录：别人正改着 en/server.js（没提交），另有一个已暂存的无关改动
    writeFileSync(path.join(repo, 'web/src/i18n/en/server.js'), 'export default { wip: 1 };\n');
    writeFileSync(path.join(repo, 'other.txt'), 'staged\n');
    g(repo, 'add', 'other.txt');
    const blocked = env.ffMain(x);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'dirty');
    assert.deepEqual(blocked.files, ['web/src/i18n/en/server.js']);
    assert.equal(env.mainTip(), tip);
    // 别人提交了自己的改动之后，就能快进（已暂存的无关改动原样留着）
    g(repo, 'checkout', '--', 'web/src/i18n/en/server.js');
    assert.equal(env.ffMain(x).ok, true);
    assert.equal(env.mainTip(), x);
    assert.equal(readFileSync(path.join(repo, 'web/src/i18n/en/server.js'), 'utf8'), 'export default { a: 1 };\n');
    assert.match(g(repo, 'status', '--porcelain'), /^M {2}other\.txt$/m);
    // main 分叉：工作树里基于旧 main 的提交快进不了
    g(wt, 'checkout', '-q', '--detach', tip);
    writeFileSync(path.join(wt, 'src/config/changelog.json'), '[1]\n');
    g(wt, 'commit', '-qam', 'side');
    const side = g(wt, 'rev-parse', 'HEAD');
    const nf = env.ffMain(side);
    assert.equal(nf.reason, 'not-ff');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('快进失败原因的分类（git 英文输出）', () => {
  assert.deepEqual(classifyFf('error: Your local changes to the following files would be overwritten by merge:\n\tsrc/config/changelog.json\n\tweb/src/i18n/en/server.js\nPlease commit'), { reason: 'dirty', files: ['src/config/changelog.json', 'web/src/i18n/en/server.js'] });
  assert.equal(classifyFf("fatal: Unable to create 'x/.git/index.lock': File exists.").reason, 'locked');
  assert.equal(classifyFf('fatal: Not possible to fast-forward, aborting.').reason, 'not-ff');
  assert.equal(classifyFf('fatal: bad object').reason, 'other');
});

function webTree(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}
const setTime = (f, ms) => { const d = new Date(ms); utimesSync(f, d, d); };

test('网页端拷贝：不删旧文件、子目录里的 index.html 照拷、入口页也拷到；更新的同名文件不被旧的盖', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-web-'));
  try {
    const src = path.join(root, 'src'), dst = path.join(root, 'dst');
    const now = Date.now();
    webTree(src, { 'index.html': 'new-index', 'quick.html': 'new-quick', 'assets/a-NEW.js': 'n', 'chatgpt/index.html': 'cg', 'bridge-modules.json': 'old-src' });
    webTree(dst, { 'index.html': 'old-index', 'assets/a-OLD.js': 'o', 'bridge-modules.json': 'newer-dst' });
    setTime(path.join(dst, 'index.html'), now - 3600e3);
    setTime(path.join(src, 'bridge-modules.json'), now - 7200e3);
    setTime(path.join(dst, 'bridge-modules.json'), now - 60e3);
    const r = copyWebTree(src, dst);
    assert.equal(r.ok, true, r.out);
    assert.equal(r.skipped, undefined);
    assert.equal(readFileSync(path.join(dst, 'index.html'), 'utf8'), 'new-index');
    assert.equal(readFileSync(path.join(dst, 'quick.html'), 'utf8'), 'new-quick');
    assert.equal(readFileSync(path.join(dst, 'chatgpt/index.html'), 'utf8'), 'cg');
    assert.ok(existsSync(path.join(dst, 'assets/a-NEW.js')));
    assert.ok(existsSync(path.join(dst, 'assets/a-OLD.js')), '旧 hash 资源不删');
    assert.equal(readFileSync(path.join(dst, 'bridge-modules.json'), 'utf8'), 'newer-dst', '更新的同名文件不被旧的盖');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('网页端拷贝：主目录的入口页比这次构建的新（别人刚部署过），整份不拷', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-web-'));
  try {
    const src = path.join(root, 'src'), dst = path.join(root, 'dst');
    webTree(src, { 'index.html': 'ours', 'assets/b-OURS.js': 'x' });
    webTree(dst, { 'index.html': 'theirs-newer' });
    setTime(path.join(src, 'index.html'), Date.now() - 600e3);
    const r = copyWebTree(src, dst);
    assert.equal(r.ok, true);
    assert.match(r.skipped, /比这次构建的新/);
    assert.equal(readFileSync(path.join(dst, 'index.html'), 'utf8'), 'theirs-newer');
    assert.equal(existsSync(path.join(dst, 'assets/b-OURS.js')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('网页端拷贝：入口页最后单独拷（第一遍排除根目录的 .html）', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-web-'));
  try {
    const src = path.join(root, 'src'), dst = path.join(root, 'dst');
    webTree(src, { 'index.html': 'i', 'solo.html': 's', 'assets/c.js': 'c' });
    const calls = [];
    const r = copyWebTree(src, dst, { run: (cmd, args) => { calls.push(args); return { code: 1, out: '' }; } });
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes('/E') && calls[0].includes('/XF') && calls[0].includes(path.join(src, 'index.html')) && calls[0].includes(path.join(src, 'solo.html')));
    assert.ok(!calls[1].includes('/E') && calls[1].includes('index.html') && calls[1].includes('solo.html'));
    // 第一遍失败就不拷入口页
    const calls2 = [];
    const bad = copyWebTree(src, dst, { run: (cmd, args) => { calls2.push(args); return { code: 8, out: 'ERROR' }; } });
    assert.equal(bad.ok, false);
    assert.equal(calls2.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('非正式主目录：不排重启、重启日志 note 写进状态目录、出包记录的临时目录改到状态目录', () => {
  const { root, store, env } = makeRepo();
  try {
    const r = env.scheduleRestart(11);
    assert.equal(r.ok, true);
    assert.match(r.skipped, /彩排/);
    env.noteRestart(11, '测试一行');
    assert.match(readFileSync(path.join(store.dir, 'restart-notes.txt'), 'utf8'), /\[note-11\] 测试一行/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('正式主目录：排重启调主目录的 idle-restart.ps1 并显式带 -Root', { timeout: 60000 }, () => {
  const { root, repo, store } = makeRepo();
  try {
    // 假的 idle-restart.ps1：只回显收到的参数，不建任何计划任务
    writeFileSync(path.join(repo, 'scripts/idle-restart.ps1'), "param([string]$Tag='', [switch]$Schedule, [string]$Root='')\nWrite-Output (\"scheduled BridgeRestart{0} root={1} schedule={2}\" -f $Tag, $Root, [bool]$Schedule)\n");
    const env = createRealEnv({ repo, worktree: path.join(root, 'cb-release'), production: true, liveUrl: '' }, { store });
    const r = env.scheduleRestart(12);
    assert.equal(r.ok, true, r.out);
    assert.equal(r.scheduled, 'BridgeRestart12');
    assert.match(r.out, new RegExp(`root=${repo.replace(/\\/g, '\\\\')} schedule=True`));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('收 Gradle 守护进程：按 PID + 创建时间核对后结束，别的工作树的不碰', async () => {
  const { root, store } = makeRepo();
  try {
    const wt = path.join(root, 'cb-release');
    const kills = [];
    const proc = {
      listProcesses: () => [
        { pid: 7, created: new Date().toISOString(), path: path.join(wt, 'android/.toolchain/jdk17/bin/java.exe'), commandLine: 'java GradleDaemon' },
        { pid: 8, created: new Date().toISOString(), path: 'C:\\Users\\x\\cb-apk618\\android\\.toolchain\\jdk17\\bin\\java.exe', commandLine: 'java GradleDaemon' },
      ],
      killTreeVerified: async (pid, created) => { kills.push([pid, !!created]); return { result: 'killed' }; },
    };
    const env = createRealEnv({ repo: path.join(root, 'repo'), worktree: wt, production: false }, { store, proc });
    const r = await env.reapGradle(new Date(Date.now() - 60000).toISOString());
    assert.deepEqual(kills, [[7, true]]);
    assert.deepEqual(r, ['7（killed）']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
