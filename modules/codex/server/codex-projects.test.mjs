import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { gitBranchOf } from './codex-projects.mjs';

test('gitBranchOf：分支、子目录向上找、worktree 跟 gitdir、游离给短哈希、不是仓库给 null', (tt) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cx-branch-'));
  tt.after(() => rmSync(root, { recursive: true, force: true }));

  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  mkdirSync(path.join(repo, 'pkg', 'sub'), { recursive: true });
  writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/x\n');
  assert.equal(gitBranchOf(repo), 'feat/x');
  assert.equal(gitBranchOf(path.join(repo, 'pkg', 'sub')), 'feat/x');

  const wtMeta = path.join(repo, '.git', 'worktrees', 'wt');
  mkdirSync(wtMeta, { recursive: true });
  writeFileSync(path.join(wtMeta, 'HEAD'), 'ref: refs/heads/wt-branch\n');
  const wt = path.join(root, 'wt');
  mkdirSync(wt);
  writeFileSync(path.join(wt, '.git'), `gitdir: ${wtMeta}\n`);
  assert.equal(gitBranchOf(wt), 'wt-branch');

  const detached = path.join(root, 'detached');
  mkdirSync(path.join(detached, '.git'), { recursive: true });
  writeFileSync(path.join(detached, '.git', 'HEAD'), 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678\n');
  assert.equal(gitBranchOf(detached), 'a1b2c3d');

  const plain = mkdtempSync(path.join(os.tmpdir(), 'cx-plain-'));
  tt.after(() => rmSync(plain, { recursive: true, force: true }));
  // 临时目录本身不在仓库里时才有意义
  if (gitBranchOf(os.tmpdir()) === null) {
    assert.equal(gitBranchOf(plain), null);
    assert.equal(gitBranchOf(path.join(root, 'missing')), null);
  }
});
