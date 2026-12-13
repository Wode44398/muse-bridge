// 协作内核的路径判定：前 11 项从旧协作插件（claude-collab/lib/lib.test.mjs）搬来，后面是工作空间键与贴合度。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathKey, samePath, within, belongsTo, gitInfo, canonicalDir, wsKey, matchRank, fallbackRoot, _resetGitCache } from './paths.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-paths-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

// 一个主仓库 + 它的一个 worktree（只造 .git 结构，不跑 git）+ 一个不相干的目录
const repo = path.join(tmp, 'Repo');
const wt = path.join(tmp, 'wt-feature');
const other = path.join(tmp, 'Other');
mkdirSync(path.join(repo, '.git', 'worktrees', 'feature'), { recursive: true });
mkdirSync(path.join(repo, 'sub', 'deep'), { recursive: true });
mkdirSync(path.join(repo, 'sibling'), { recursive: true });
mkdirSync(path.join(wt, 'sub'), { recursive: true });
mkdirSync(path.join(wt, 'sibling'), { recursive: true });
writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'feature')}\n`);
mkdirSync(other, { recursive: true });

// ── 搬来的 11 项 ──
test('1 路径键：非绝对路径给空', () => { assert.equal(pathKey('relative/x'), ''); });
test('2 路径键：尾斜杠不算差别；Windows 不分大小写、斜杠方向不算差别', () => {
  assert.ok(samePath(repo, repo + path.sep));
  if (process.platform === 'win32') assert.ok(samePath(repo.toUpperCase(), repo.replace(/\\/g, '/')));
});
test('3 within：子目录算', () => { assert.ok(within(path.join(repo, 'sub'), repo)); });
test('4 within：前缀相同的兄弟目录不算', () => { assert.ok(!within(repo + 'x', repo)); });
test('5 gitInfo：worktree 里的目录认得出主仓库与工作树根', () => {
  _resetGitCache();
  assert.equal(samePath(gitInfo(path.join(wt, 'sub')).main, repo), true);
  assert.equal(samePath(gitInfo(path.join(wt, 'sub')).top, wt), true);
});
test('6 归属：本身', () => { assert.ok(belongsTo(repo, repo)); });
test('7 归属：下面', () => { assert.ok(belongsTo(path.join(repo, 'sub', 'deep'), repo)); });
test('8 归属：worktree 根 ↔ 主仓库根', () => { assert.ok(belongsTo(wt, repo)); });
test('9 归属：worktree 里的子目录 ↔ 主仓库的同一子目录', () => { assert.ok(belongsTo(path.join(wt, 'sub'), path.join(repo, 'sub'))); });
test('10 归属：同仓库但不在协作子目录里不算（worktree 与主仓库各一）', () => {
  assert.ok(!belongsTo(path.join(wt, 'sibling'), path.join(repo, 'sub')));
  assert.ok(!belongsTo(path.join(repo, 'sibling'), path.join(repo, 'sub')));
});
test('11 归属：不相干的、空路径不算', () => {
  assert.ok(!belongsTo(other, repo));
  assert.ok(!belongsTo('', repo));
});

// ── 工作空间键与贴合度 ──
test('canonicalDir / wsKey：worktree 归主仓库（同一相对位置），普通目录原样', () => {
  _resetGitCache();
  assert.ok(samePath(canonicalDir(wt), repo));
  assert.ok(samePath(canonicalDir(path.join(wt, 'sub')), path.join(repo, 'sub')));
  assert.equal(wsKey(path.join(wt, 'sub')), pathKey(path.join(repo, 'sub')));
  assert.equal(wsKey(other), pathKey(other));
  assert.equal(wsKey('relative'), '');
});

test('matchRank：同目录 3 > 子目录 2 > 同 git 主仓库 1 > 不相干 0', () => {
  _resetGitCache();
  assert.equal(matchRank(repo, repo), 3);
  assert.equal(matchRank(wt, repo), 3, 'worktree 根与主仓库根算同一处');
  assert.equal(matchRank(path.join(repo, 'sub', 'deep'), path.join(repo, 'sub')), 2);
  assert.equal(matchRank(path.join(wt, 'sub', 'x'), path.join(repo, 'sub')), 2);
  assert.equal(matchRank(path.join(repo, 'sibling'), path.join(repo, 'sub')), 1);
  assert.equal(matchRank(other, repo), 0);
  assert.equal(matchRank('', repo), 0);
});

test('fallbackRoot：在 git 里取主仓库根（worktree 也归它），否则就是自己', () => {
  _resetGitCache();
  assert.ok(samePath(fallbackRoot(path.join(wt, 'sub')), repo));
  assert.ok(samePath(fallbackRoot(path.join(repo, 'sub', 'deep')), repo));
  assert.ok(samePath(fallbackRoot(other), other));
  assert.equal(fallbackRoot(''), '');
});

// ── 沙箱身份的路径边界（roots）：往上找 .git 不出他的根 ──
// 主机的程序目录是个 git 克隆、成员目录在它的 users/ 下：不设边界时成员的文件夹全归到主机仓库根
const host = path.join(tmp, 'Host');
const bob = path.join(host, 'users', 'bob');
const own = path.join(bob, 'own');
const bobWt = path.join(bob, 'wt');
mkdirSync(path.join(host, '.git', 'worktrees', 'leak'), { recursive: true });
for (const d of [path.join(bob, 'p1'), path.join(bob, 'p2'), path.join(own, '.git'), path.join(own, 'sub'), bobWt]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(bobWt, '.git'), `gitdir: ${path.join(host, '.git', 'worktrees', 'leak')}\n`);

test('边界：成员的文件夹不越过他的根找 .git；不给边界（管理员）照旧', () => {
  _resetGitCache();
  assert.ok(samePath(gitInfo(path.join(bob, 'p1')).main, host), '不设边界：归到主机仓库根（管理员的老行为）');
  assert.equal(gitInfo(path.join(bob, 'p1'), [bob]), null, '设了边界：他的根之上的 .git 不算');
  assert.equal(gitInfo(other, [bob]), null, '不在任何根里：当它不在 git 里');
  assert.equal(gitInfo(path.join(bob, 'p1'), []), null, '空边界（没有 cwd 的沙箱身份）：一律不在 git 里');
  assert.ok(samePath(gitInfo(path.join(own, 'sub'), [bob]).main, own), '他自己的仓库照常认');
  const w = gitInfo(bobWt, [bob]);
  assert.ok(samePath(w.main, bobWt), 'worktree 指向根外的主仓库：当它自成一库，主机仓库路径不外露');
});

test('边界：成员的兄弟文件夹不按「同仓库」归在一起；对不上时按 cwd 本身现造、不取仓库根', () => {
  _resetGitCache();
  assert.equal(matchRank(path.join(bob, 'p1'), path.join(bob, 'p2')), 1, '不设边界：主机仓库里的兄弟算同仓库');
  assert.equal(matchRank(path.join(bob, 'p1'), path.join(bob, 'p2'), [bob]), 0, '设了边界：不相干');
  assert.equal(matchRank(path.join(own, 'sub'), own, [bob]), 2);
  assert.ok(samePath(fallbackRoot(path.join(bob, 'p1')), host));
  assert.ok(samePath(fallbackRoot(path.join(bob, 'p1'), [bob]), path.join(bob, 'p1')));
  assert.ok(samePath(fallbackRoot(path.join(own, 'sub'), [bob]), path.join(own, 'sub')), '沙箱身份不用同仓库这一档现造');
  assert.ok(samePath(canonicalDir(bobWt, [bob]), bobWt));
  assert.equal(wsKey(path.join(bob, 'p1'), [bob]), pathKey(path.join(bob, 'p1')));
});
