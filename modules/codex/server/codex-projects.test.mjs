import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { gitBranchOf, listProjects, getProject, createProject, renameProject, deleteProject, setProjectOrder, projectOrder } from './codex-projects.mjs';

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

// 侧栏项目菜单与拖放排序：都只动项目表这一个文件
function seedStore(tt, projects, extra = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cx-proj-'));
  tt.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'codex-projects.json');
  writeFileSync(file, JSON.stringify({ projects, ...extra }));
  return file;
}
const P = (id, dir, at) => ({ id, name: 'legacy-' + id, path: path.join(os.tmpdir(), dir), created: at, updated: at });

test('listProjects：没排过照最近添加的在前；排过的照用户的顺序，之后新添加的在最上面', (tt) => {
  const file = seedStore(tt, [P('a', 'alpha', 100), P('b', 'beta', 300), P('c', 'gamma', 200)]);
  assert.deepEqual(listProjects(file).map((p) => p.id), ['b', 'c', 'a']);
  assert.deepEqual(setProjectOrder(file, ['a', 'zz', 'c', 'a', 'b']), ['a', 'c', 'b'], '不认得的、重复的丢掉');
  assert.deepEqual(projectOrder(file), ['a', 'c', 'b']);
  assert.deepEqual(listProjects(file).map((p) => p.id), ['a', 'c', 'b']);
  // 排过之后只列了两个：没列进来的那个（新添加的）在最上面
  setProjectOrder(file, ['c', 'a']);
  assert.deepEqual(listProjects(file).map((p) => p.id), ['b', 'c', 'a']);
  assert.throws(() => setProjectOrder(file, 'nope'), /数组/);
});

test('renameProject：只改显示名（label），留空或改回文件夹名 = 恢复；遗留的 name 字段不参与显示', (tt) => {
  const file = seedStore(tt, [P('a', 'alpha', 100)]);
  assert.equal(listProjects(file)[0].name, 'alpha');
  assert.equal(renameProject(file, 'a', '  我的项目  ').name, '我的项目');
  assert.equal(listProjects(file)[0].name, '我的项目');
  assert.equal(listProjects(file)[0].path, path.join(os.tmpdir(), 'alpha'), '目录不动');
  assert.equal(renameProject(file, 'a', '').name, 'alpha');
  assert.equal(listProjects(file)[0].label, undefined);
  renameProject(file, 'a', 'x');
  assert.equal(renameProject(file, 'a', 'alpha').label, undefined, '改回文件夹名也去掉 label');
  assert.throws(() => renameProject(file, 'nope', 'x'), (e) => e.status === 404);
});

test('deleteProject：不再列出、从顺序里拿掉，但按 id 仍找得到（它名下的线程照样能续聊）；不在侧栏里回 null', (tt) => {
  const file = seedStore(tt, [P('a', 'alpha', 100), P('b', 'beta', 300)], { order: ['a', 'b'] });
  assert.equal(deleteProject(file, 'a').id, 'a');
  assert.deepEqual(listProjects(file).map((p) => p.id), ['b']);
  assert.deepEqual(projectOrder(file), ['b']);
  assert.equal(deleteProject(file, 'a'), null);
  const gone = getProject(file, 'a');
  assert.equal(gone.path, path.join(os.tmpdir(), 'alpha'), '线程的项目目录还认得出来');
  assert.equal(gone.removed, true);
  assert.throws(() => renameProject(file, 'a', 'x'), (e) => e.status === 404, '移除了的不能改名');
  assert.deepEqual(setProjectOrder(file, ['a', 'b']), ['b'], '移除了的排不进顺序');
  assert.equal(getProject(file, 'nope'), null);
});

test('createProject：重新添加以前移除过的文件夹 = 接回原来的 id，回到侧栏最上面', (tt) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cx-readd-'));
  tt.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = seedStore(tt, [{ id: 'a', name: 'x', path: dir, created: 100, updated: 100 }, P('b', 'beta', 300)], { order: ['b', 'a'] });
  const ctx = { kind: 'admin', cwd: os.tmpdir(), key: 'admin' };
  deleteProject(file, 'a');
  assert.deepEqual(listProjects(file).map((p) => p.id), ['b']);
  const back = createProject(file, ctx, { path: dir });
  assert.equal(back.id, 'a', 'id 不变');
  assert.equal(back.removed, undefined);
  assert.deepEqual(listProjects(file).map((p) => p.id), ['a', 'b'], '不在顺序里的（刚接回来）排最上面');
});
