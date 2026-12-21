// 在系统临时目录里起一个假仓库和假的「主目录 node_modules」，测 new / done / audit。
// 最要紧的断言：done 之后联接指向的真目录还在、内容一个文件不少。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { auditWorktrees } from './audit.mjs';
import { StopError, doneWorktree } from './done.mjs';
import { findLinks, removeLink } from './links.mjs';
import { newWorktree } from './new.mjs';

let root, repo, commonDir;

function g(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// 目录下每个文件的相对路径 + 内容哈希，用来比对「一个文件不少、一个字节没变」。
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const branchExists = (b) => {
  try { g(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${b}`); return true; } catch { return false; }
};

let mainNm, mainWebNm, outside;

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-tool-test-')));
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'test');
  g(repo, 'config', 'user.email', 'test@example.com');
  g(repo, 'config', 'commit.gpgsign', 'false');
  g(repo, 'config', 'core.hooksPath', path.join(root, 'no-hooks'));
  write(path.join(repo, '.gitignore'), 'node_modules/\n');
  write(path.join(repo, 'web', 'index.js'), 'export {};\n');
  write(path.join(repo, 'modules', 'x', 'a.txt'), 'x\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  commonDir = path.join(repo, '.git');

  // 假的主目录依赖：多层目录、多个文件，拆联接时只要碰掉一个就会被 snapshot 比出来。
  mainNm = path.join(repo, 'node_modules');
  write(path.join(mainNm, 'pkg-a', 'index.js'), 'module.exports = 1;\n');
  write(path.join(mainNm, 'pkg-a', 'lib', 'deep', 'x.js'), 'deep\n');
  write(path.join(mainNm, '.bin', 'tool.cmd'), '@echo off\n');
  mainWebNm = path.join(repo, 'web', 'node_modules');
  write(path.join(mainWebNm, 'vite', 'package.json'), '{"name":"vite"}\n');
  // 树外的一个目录，模拟有人在树的深处手工挂的联接。
  outside = path.join(root, 'outside-cache');
  write(path.join(outside, 'keep.txt'), 'keep me\n');
});

after(() => {
  // 先把残留的联接拆掉再递归删，测试自己也不能顺着联接删东西。
  for (const l of findLinks(root)) { try { removeLink(l.path); } catch { /* 已不在 */ } }
  fs.rmSync(root, { recursive: true, force: true });
});

const quiet = () => {};

describe('new', () => {
  test('建树、按主目录现状挂联接、拒绝重名', async () => {
    const r = await newWorktree({ repo, name: 'alpha', dir: root, log: quiet });
    assert.equal(r.path, path.join(root, 'cb-alpha'));
    assert.equal(r.branch, 'feat/alpha');
    const linked = r.links.filter((l) => l.status === 'linked').map((l) => l.rel).sort();
    assert.deepEqual(linked, ['node_modules', 'web/node_modules']);
    assert.ok(fs.lstatSync(path.join(r.path, 'node_modules')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(r.path, 'node_modules', 'pkg-a', 'index.js')));
    // harness 在主目录里没有，必须跳过而不是报错
    assert.ok(r.links.some((l) => l.rel === 'harness/node_modules' && l.status === 'skipped'));
    await assert.rejects(newWorktree({ repo, name: 'alpha', dir: root, log: quiet }), /已存在/);
    await assert.rejects(newWorktree({ repo, name: 'bad name', dir: root, log: quiet }), /名字只能/);
  });

  test('--detach 不建分支，--link 追加联接', async () => {
    const r = await newWorktree({ repo, name: 'det', dir: root, detach: true, links: ['node_modules/.bin'], log: quiet });
    assert.equal(r.branch, null);
    assert.equal(g(r.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    // node_modules/.bin 的上级是联接，等于已经能访问到，createLinks 会报「已有同名项」跳过
    assert.ok(r.links.some((l) => l.rel === 'node_modules/.bin' && l.status === 'skipped'));
  });
});

describe('done', () => {
  test('干净且已并入：拆联接、删目录、删分支，主目录依赖一个文件不少', async () => {
    const before1 = snapshot(mainNm);
    const before2 = snapshot(mainWebNm);
    const beforeOut = snapshot(outside);
    const wt = path.join(root, 'cb-alpha');
    // 深处手工挂的联接也要被找出来拆掉（挂在被忽略的路径下，和真实树里一样不算未提交改动）
    fs.symlinkSync(outside, path.join(wt, 'modules', 'x', 'node_modules'), 'junction');

    const r = await doneWorktree({ repo, target: 'alpha', skipProcessCheck: true, log: quiet });
    assert.equal(r.removed, true);
    assert.equal(r.branchDeleted, true);
    assert.ok(!fs.existsSync(wt));
    assert.ok(!branchExists('feat/alpha'));
    assert.deepEqual(snapshot(mainNm), before1);
    assert.deepEqual(snapshot(mainWebNm), before2);
    assert.deepEqual(snapshot(outside), beforeOut);
  });

  test('有未提交改动：拒绝，树和联接原样留着', async () => {
    const r = await newWorktree({ repo, name: 'dirty', dir: root, log: quiet });
    write(path.join(r.path, 'web', 'index.js'), 'changed\n');
    write(path.join(r.path, 'new-file.txt'), 'untracked\n');
    await assert.rejects(doneWorktree({ repo, target: r.path, skipProcessCheck: true, log: quiet }), (e) => {
      assert.ok(e instanceof StopError);
      assert.equal(e.step, '检查未提交改动');
      assert.match(e.message, /2 处未提交改动/);
      assert.deepEqual(e.done, []);
      return true;
    });
    assert.ok(fs.lstatSync(path.join(r.path, 'node_modules')).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(r.path, 'new-file.txt'), 'utf8'), 'untracked\n');
  });

  test('分支有未并入未推送的提交：只删目录、保留分支', async () => {
    const r = await newWorktree({ repo, name: 'work', dir: root, log: quiet });
    write(path.join(r.path, 'feature.txt'), 'wip\n');
    g(r.path, 'add', 'feature.txt');
    g(r.path, 'commit', '-q', '-m', 'wip');
    const res = await doneWorktree({ repo, target: 'cb-work', skipProcessCheck: true, log: quiet });
    assert.equal(res.removed, true);
    assert.equal(res.branchDeleted, false);
    assert.ok(!fs.existsSync(r.path));
    assert.ok(branchExists('feat/work'));
    assert.ok(fs.existsSync(path.join(mainNm, 'pkg-a', 'lib', 'deep', 'x.js')));
  });

  test('--delete-branch 才连未并入的分支一起删', async () => {
    const r = await newWorktree({ repo, name: 'drop', dir: root, log: quiet });
    write(path.join(r.path, 'drop.txt'), 'x\n');
    g(r.path, 'add', 'drop.txt');
    g(r.path, 'commit', '-q', '-m', 'drop');
    const res = await doneWorktree({ repo, target: 'feat/drop', deleteBranch: true, skipProcessCheck: true, log: quiet });
    assert.equal(res.branchDeleted, true);
    assert.ok(!branchExists('feat/drop'));
  });

  test('游离 HEAD 上有独有提交：拒绝', async () => {
    const wt = path.join(root, 'cb-det');
    write(path.join(wt, 'only-here.txt'), 'x\n');
    g(wt, 'add', 'only-here.txt');
    g(wt, 'commit', '-q', '-m', 'orphan');
    await assert.rejects(doneWorktree({ repo, target: 'det', skipProcessCheck: true, log: quiet }),
      (e) => e instanceof StopError && e.step === '检查只在这棵树上的提交');
    assert.ok(fs.existsSync(wt));
  });

  test('分支上有 stash：拒绝，--allow-stash 放行', async () => {
    const r = await newWorktree({ repo, name: 'stashy', dir: root, log: quiet });
    write(path.join(r.path, 'web', 'index.js'), 'stash me\n');
    g(r.path, 'stash', 'push', '-q', '-m', 'half done');
    await assert.rejects(doneWorktree({ repo, target: 'stashy', skipProcessCheck: true, log: quiet }),
      (e) => e instanceof StopError && e.step === '检查 stash');
    const res = await doneWorktree({ repo, target: 'stashy', allowStash: true, skipProcessCheck: true, log: quiet });
    assert.equal(res.removed, true);
    assert.match(g(repo, 'stash', 'list'), /half done/);
  });

  test('主目录不能收', async () => {
    await assert.rejects(doneWorktree({ repo, target: repo, skipProcessCheck: true, log: quiet }), /主目录/);
  });

  test('进程检查能跑通（测试进程自己不算占用）', async () => {
    const r = await newWorktree({ repo, name: 'proc', dir: root, log: quiet });
    const res = await doneWorktree({ repo, target: 'proc', log: quiet });
    assert.equal(res.removed, true);
  });
});

describe('removeLink', () => {
  test('真目录拒绝删除', () => {
    const real = path.join(root, 'real-dir');
    write(path.join(real, 'f.txt'), 'x\n');
    assert.throws(() => removeLink(real), /不是联接/);
    assert.ok(fs.existsSync(path.join(real, 'f.txt')));
  });
});

describe('audit', () => {
  test('分类：已并入可直接收、有改动需先提交、只在分支上的保留分支、游离独有需建分支', async () => {
    const ready = await newWorktree({ repo, name: 'ready', dir: root, log: quiet });
    const before = snapshot(repo);
    const r = await auditWorktrees({ repo, commonDir, withProcesses: false });
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    assert.equal(by.repo.kind, 'keep');
    assert.equal(by['cb-dirty'].kind, 'commit');
    assert.equal(by['cb-det'].kind, 'branch');
    assert.equal(by[path.basename(ready.path)].merged, '已并入');
    // 刚建的树 logs/HEAD 是新的，会被认成「正在使用」，这正是该有的保守
    assert.equal(by['cb-ready'].usage.state, '有');
    assert.equal(r.summary.total, r.rows.length);
    // audit 不能往真实仓库写任何东西（merge-tree 的对象改道到临时目录）
    assert.deepEqual(snapshot(repo), before);
  });

  test('内容已在 main（cherry-pick 过去）被认出来', async () => {
    const r = await newWorktree({ repo, name: 'picked', dir: root, log: quiet });
    write(path.join(r.path, 'picked.txt'), 'p\n');
    g(r.path, 'add', 'picked.txt');
    g(r.path, 'commit', '-q', '-m', 'picked');
    const sha = g(r.path, 'rev-parse', 'HEAD');
    // main 先往前走一步，免得 cherry-pick 出来的提交和原提交哈希相同、变成真祖先
    write(path.join(repo, 'other.txt'), 'o\n');
    g(repo, 'add', 'other.txt');
    g(repo, 'commit', '-q', '-m', 'other');
    g(repo, 'cherry-pick', sha);
    const a = await auditWorktrees({ repo, commonDir, withProcesses: false, now: Date.now() });
    const row = a.rows.find((x) => x.name === 'cb-picked');
    assert.equal(row.merged, '内容已在 main');
  });
});
