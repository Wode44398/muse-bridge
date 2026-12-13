// 工作空间表：四家项目表按路径并成一张（worktree 归主仓库、临时桶标 temp、协作空间挂上），在跑记录归到最具体的那条。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeWorkspaces, pickWorkspace, assignWorkspaces, gatherProjects, refreshWorkspaces, cachedWorkspaces, pathRoots, _resetWorkspaceCache } from './workspaces.mjs';
import { pathKey, samePath, _resetGitCache } from './paths.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-ws-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const repo = path.join(tmp, 'Repo');
const wt = path.join(tmp, 'wt-a');
const plain = path.join(tmp, 'Plain');
const quick = path.join(tmp, 'quick', 'b1');
mkdirSync(path.join(repo, '.git', 'worktrees', 'a'), { recursive: true });
mkdirSync(path.join(repo, 'web', 'src'), { recursive: true });
mkdirSync(path.join(repo, 'docs'), { recursive: true });
mkdirSync(path.join(wt, 'web'), { recursive: true });
writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'a')}\n`);
mkdirSync(path.join(plain, 'x'), { recursive: true });
mkdirSync(quick, { recursive: true });

test('并表：同一文件夹的各家项目并成一条；worktree 项目归主仓库；临时桶 temp；协作空间挂上、没项目的自成一条', () => {
  _resetGitCache();
  const list = mergeWorkspaces({
    claude: [{ id: 'c1', name: 'Repo', path: repo }, { id: 'q1', name: '临时对话', path: quick, temp: true }],
    agy: [{ id: 'a1', name: 'repo-agy', path: repo + path.sep }, { id: 'a2', name: 'wt', path: wt }],
    codex: [{ id: 'x1', name: 'web', path: path.join(repo, 'web') }, { bad: true }],
  }, [{ path: repo, since: 5, askFirst: true, agents: ['claude', 'agy'], memoryDir: 'm' }, { path: plain, since: 6, askFirst: false, agents: null }]);
  const byKey = new Map(list.map((w) => [w.key, w]));
  const r = byKey.get(pathKey(repo));
  assert.ok(r, '主仓库一条');
  assert.deepEqual(Object.keys(r.projects).sort(), ['agy', 'claude']);
  assert.equal(r.projects.claude.id, 'c1');
  assert.equal(r.projects.agy.id, 'a1', '同一家同一处只留第一个（worktree 那个也归到这里，不覆盖）');
  assert.deepEqual(r.collab, { since: 5, askFirst: true, debug: false, agents: ['claude', 'agy'] });
  assert.equal(r.temp, false);
  assert.equal(r.name, 'Repo');
  assert.ok(byKey.get(pathKey(path.join(repo, 'web'))).projects.codex, '子目录项目自成一条');
  assert.equal(byKey.get(pathKey(quick)).temp, true);
  const p = byKey.get(pathKey(plain));
  assert.deepEqual(p.projects, {});
  assert.equal(p.collab.askFirst, false);
  assert.equal(list.length, 4);
});

test('前端第二批 S4：projects[家] 多带 ids——同键的全部项目 id（含 id 本身，按登记先后、去重、空 id 不收）；id / name 仍是第一个', () => {
  _resetGitCache();
  const list = mergeWorkspaces({
    // 主仓库项目与它的 worktree 项目同键：两个 id 都在，id 仍是先登记的那个
    agy: [{ id: 'a1', name: 'repo-agy', path: repo }, { id: 'a2', name: 'wt', path: wt }],
    // 只有一个项目：ids 一个
    claude: [{ id: 'c1', name: 'Repo', path: repo }],
    // 重复登记同一个 id 不重复收；数字 id 转成字符串；子目录项目是另一个键、不混进来
    codex: [{ id: 7, name: 'x', path: wt }, { id: '7', name: 'x 又一遍', path: repo }, { id: 'x9', name: 'again', path: repo + path.sep }, { id: 'sub', name: 'web', path: path.join(repo, 'web') }],
    // 空 id 不收（id 本身照旧是第一个项目的，哪怕它是空的）
    dimensio: [{ name: '没有 id', path: repo }, { id: '', name: '空 id', path: wt }, { id: 'd3', name: '有 id', path: repo }],
  }, []);
  const byKey = new Map(list.map((w) => [w.key, w]));
  const r = byKey.get(pathKey(repo));
  assert.deepEqual(r.projects.agy, { id: 'a1', name: 'repo-agy', ids: ['a1', 'a2'] });
  assert.deepEqual(r.projects.claude, { id: 'c1', name: 'Repo', ids: ['c1'] });
  assert.deepEqual(r.projects.codex, { id: '7', name: 'x', ids: ['7', 'x9'] });
  assert.deepEqual(r.projects.dimensio, { id: '', name: '没有 id', ids: ['d3'] });
  assert.deepEqual(byKey.get(pathKey(path.join(repo, 'web'))).projects, { codex: { id: 'sub', name: 'web', ids: ['sub'] } });
  // 老字段的读法不受影响：按 id 归属、现造工作空间照旧
  assert.ok(samePath(pickWorkspace(path.join(wt, 'docs'), list).path, repo));
});

test('归属：同目录 > 子目录 > 同 git 主仓库；同档取最长；都对不上按 cwd（git 里取主仓库根）现造', () => {
  _resetGitCache();
  const list = mergeWorkspaces({ claude: [{ id: 'r', name: 'Repo', path: repo }, { id: 'w', name: 'web', path: path.join(repo, 'web') }] }, []);
  assert.ok(samePath(pickWorkspace(path.join(repo, 'web'), list).path, path.join(repo, 'web')), '同目录');
  assert.ok(samePath(pickWorkspace(path.join(repo, 'web', 'src'), list).path, path.join(repo, 'web')), '子目录取最具体的');
  assert.ok(samePath(pickWorkspace(path.join(wt, 'web'), list).path, path.join(repo, 'web')), 'worktree 里的同一处');
  assert.ok(samePath(pickWorkspace(path.join(repo, 'docs'), list).path, repo));
  assert.equal(pickWorkspace(plain, list), null);

  const runs = [
    { ref: 'a', cwd: path.join(repo, 'web', 'src') },
    { ref: 'b', cwd: path.join(plain, 'x') },
    { ref: 'c', cwd: path.join(plain, 'x') },
    { ref: 'd', cwd: '' },
  ];
  assignWorkspaces(runs, list);
  assert.equal(runs[0].ws, pathKey(path.join(repo, 'web')));
  assert.equal(runs[1].ws, pathKey(path.join(plain, 'x')), '不在 git 里：按 cwd 本身现造');
  assert.equal(runs[2].ws, runs[1].ws);
  assert.equal(runs[3].ws, '');
  assert.equal(list.filter((w) => w.key === runs[1].ws).length, 1, '同一处只现造一条');
});

test('收集项目表：同步 / 异步 / 抛错 / 超时都不拖垮（出错的给空表）', async () => {
  const drivers = [
    { agent: 'claude', projects: () => [{ id: '1', name: 'a', path: repo }] },
    { agent: 'agy', projects: async () => [{ id: '2', name: 'b', path: plain }] },
    { agent: 'codex', projects: () => { throw new Error('boom'); } },
    { agent: 'dimensio' },
  ];
  const out = await gatherProjects({ key: 'admin' }, drivers);
  assert.equal(out.claude.length, 1);
  assert.equal(out.agy.length, 1);
  assert.deepEqual(out.codex, []);
  assert.deepEqual(out.dimensio, []);
});

test('按账号缓存：刷新后同步可取；不同账号互不相见', async () => {
  _resetWorkspaceCache();
  const d = [{ agent: 'claude', projects: () => [{ id: '1', name: 'a', path: repo }] }];
  assert.deepEqual(cachedWorkspaces('admin'), []);
  await refreshWorkspaces({ key: 'admin' }, d, []);
  assert.equal(cachedWorkspaces('admin').length, 1);
  assert.deepEqual(cachedWorkspaces('u:x'), []);
  let called = 0;
  cachedWorkspaces('u:y', async () => { called++; return []; });
  cachedWorkspaces('u:y', async () => { called++; return []; });
  assert.equal(called <= 1, true, '旁路刷新同时只排一次');
});

test('沙箱身份：pathRoots 取他的根；归属与现造都不出他的根（管理员照旧按同仓库归）', () => {
  _resetGitCache();
  const host = path.join(tmp, 'Host');
  const bob = path.join(host, 'users', 'bob');
  mkdirSync(path.join(host, '.git'), { recursive: true });
  mkdirSync(path.join(bob, 'p1'), { recursive: true });
  mkdirSync(path.join(bob, 'p2'), { recursive: true });
  assert.equal(pathRoots({ kind: 'admin', sandbox: false, cwd: 'E:/v' }), null);
  assert.deepEqual(pathRoots({ kind: 'user', sandbox: true, cwd: bob }), [bob]);
  const roots = pathRoots({ kind: 'user', sandbox: true, cwd: bob });
  const list = mergeWorkspaces({ claude: [{ id: 'p2', name: 'p2', path: path.join(bob, 'p2') }] }, [], roots);
  const runs = [{ ref: 'a', cwd: path.join(bob, 'p1') }];
  assignWorkspaces(runs, list, roots);
  assert.equal(runs[0].ws, pathKey(path.join(bob, 'p1')), '兄弟文件夹不归到 p2，也不归到主机仓库根');
  assert.ok(!list.some((w) => samePath(w.path, host)), '主机仓库根没被现造出来');
  const adminList = mergeWorkspaces({ claude: [{ id: 'p2', name: 'p2', path: path.join(bob, 'p2') }] }, []);
  const adminRuns = [{ ref: 'a', cwd: path.join(bob, 'p1') }];
  assignWorkspaces(adminRuns, adminList);
  assert.equal(adminRuns[0].ws, pathKey(path.join(bob, 'p2')), '管理员行为不变：同仓库归到 p2');
});

test('旁路刷新完：表有变化才调 onChange，没变不调；缓存新鲜时不刷新', async () => {
  _resetWorkspaceCache();
  let calls = 0;
  let list = [{ claude: [{ id: '1', name: 'a', path: repo }] }];
  const loader = () => refreshWorkspaces({ key: 'u:ch' }, [{ agent: 'claude', projects: () => list[0].claude }], []);
  assert.deepEqual(cachedWorkspaces('u:ch', loader, () => calls++), [], '第一次是空表');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 1, '空表 → 有内容：调一次');
  assert.equal(cachedWorkspaces('u:ch', loader, () => calls++).length, 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 1, '缓存新鲜：不刷新、不调');
  // 过期后再刷，内容一样：不调
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    cachedWorkspaces('u:ch', loader, () => calls++);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls, 1, '内容没变：不调');
  } finally { Date.now = realNow; }
});
