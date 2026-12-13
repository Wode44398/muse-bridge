// 协作空间登记：按账号落盘、首次读导入旧插件数据（只导给管理员、不动原件）、开关改、路径授权。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSpaces, setSpace, spacesFile, _setPluginStoreFile, SPACES_FILE } from './spaces.mjs';
import { samePath } from './paths.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-spaces-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const work = path.join(tmp, 'work');
const folderA = path.join(work, 'A');
const folderB = path.join(work, 'B');
const memberHome = path.join(tmp, 'users', 'bob');
const memberDir = path.join(memberHome, 'proj');
for (const d of [folderA, folderB, memberDir]) mkdirSync(d, { recursive: true });

const pluginStore = path.join(tmp, 'plugin-data', 'claude-collab', 'store.json');
mkdirSync(path.dirname(pluginStore), { recursive: true });
const pluginRaw = JSON.stringify({
  folders: [
    { path: folderA, memoryDir: path.join(tmp, 'mem'), askFirst: true, at: 1700000000000, claudeProject: { id: 'x', name: 'A' } },
    { path: folderA + path.sep, memoryDir: '', askFirst: false, at: 1 },   // 同一个文件夹重复登记：只导一次
    { path: 'relative/bad' },
  ],
  origins: {},
});
writeFileSync(pluginStore, pluginRaw);
_setPluginStoreFile(pluginStore);

const adminCtx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'admin-data'), cwd: work, agents: ['claude', 'agy', 'codex', 'dimensio'] };
const memberCtx = { kind: 'user', key: 'u:bob', dataDir: path.join(memberHome, '.bridge'), cwd: memberHome, agents: ['claude', 'dimensio'] };

test('管理员第一次读：导入旧插件的 folders（去重、丢掉坏路径），落成 collab-spaces.json；插件原件不动', () => {
  const list = readSpaces(adminCtx);
  assert.equal(list.length, 1);
  assert.ok(samePath(list[0].path, folderA));
  assert.equal(list[0].since, 1700000000000);
  assert.equal(list[0].askFirst, true);
  assert.equal(list[0].agents, null);
  assert.equal(list[0].memoryDir, path.join(tmp, 'mem'));
  const file = spacesFile(adminCtx);
  assert.equal(path.basename(file), SPACES_FILE);
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(disk.v, 1);
  assert.equal(disk.spaces.length, 1);
  assert.equal(readFileSync(pluginStore, 'utf8'), pluginRaw, '插件存储一个字节都不改');
});

test('成员与管理员分开：成员不导插件数据（插件是主机那一份），各自一个文件', () => {
  assert.deepEqual(readSpaces(memberCtx), []);
  assert.ok(!existsSync(spacesFile(memberCtx)), '成员没开过就不建文件');
  const r = setSpace(memberCtx, { path: memberDir, on: true });
  assert.equal(r.changed, true);
  assert.ok(existsSync(spacesFile(memberCtx)));
  assert.notEqual(spacesFile(memberCtx), spacesFile(adminCtx));
  assert.equal(readSpaces(memberCtx).length, 1);
  assert.equal(readSpaces(adminCtx).some((s) => samePath(s.path, memberDir)), false, '管理员的表里看不到成员开的');
});

test('成员只能开自己空间里的文件夹：越界 403', () => {
  assert.throws(() => setSpace(memberCtx, { path: folderB, on: true }), (e) => e.status === 403);
  assert.throws(() => setSpace(memberCtx, { path: path.join(tmp, 'nope'), on: true }), (e) => e.status === 404);
});

test('开 / 改 / 关：agents 只留这个人能用的，askFirst 单独改，重复开不算变化', () => {
  const on = setSpace(adminCtx, { path: folderB, on: true, agents: ['claude', 'agy', 'studio', 'claude'] });
  assert.equal(on.changed, true);
  assert.deepEqual(on.space.agents, ['claude', 'agy'], '去重、去掉不能用 / 不认识的');
  assert.equal(on.space.askFirst, false);
  assert.ok(on.space.since > 0);
  const same = setSpace(adminCtx, { path: folderB, on: true });
  assert.equal(same.changed, false, '不带字段 = 不改');
  const ask = setSpace(adminCtx, { path: folderB + path.sep, on: true, askFirst: true });
  assert.equal(ask.changed, true);
  assert.equal(ask.space.askFirst, true);
  assert.deepEqual(ask.space.agents, ['claude', 'agy'], '没给 agents 就保留原来的');
  assert.equal(ask.space.since, on.space.since, 'since 不变');
  const off = setSpace(adminCtx, { path: folderB, on: false });
  assert.equal(off.changed, true);
  assert.equal(off.space, null);
  assert.equal(readSpaces(adminCtx).some((s) => samePath(s.path, folderB)), false);
  assert.equal(setSpace(adminCtx, { path: folderB, on: false }).changed, false, '关一个没开的不算变化');
});

test('目录已经没了：照样能关；参数不对 400', () => {
  const gone = path.join(work, 'gone');
  mkdirSync(gone);
  setSpace(adminCtx, { path: gone, on: true });
  rmSync(gone, { recursive: true, force: true });
  assert.equal(setSpace(adminCtx, { path: gone, on: false }).changed, true);
  assert.throws(() => setSpace(adminCtx, { path: gone, on: true }), (e) => e.status === 404);
  assert.throws(() => setSpace(adminCtx, { path: folderA }), (e) => e.status === 400);
  assert.throws(() => setSpace(adminCtx, { path: 'relative', on: true }), (e) => e.status === 400);
});

test('文件已存在就不再导入（导入只在第一次）', () => {
  writeFileSync(pluginStore, JSON.stringify({ folders: [{ path: folderB, at: 2 }] }));
  assert.equal(readSpaces(adminCtx).some((s) => samePath(s.path, folderB)), false);
});

test('写盘失败要报出来：setSpace 抛 500（不照样回成功）；导入旧插件数据写不下时不每次读都重导', () => {
  // 数据目录被一个普通文件占着：建目录 / 写文件都会失败（磁盘满、没权限同一类）
  const blocked = path.join(tmp, 'blocked');
  writeFileSync(blocked, 'not a dir');
  const badAdmin = { ...adminCtx, dataDir: path.join(blocked, 'data') };
  writeFileSync(pluginStore, JSON.stringify({ folders: [{ path: folderA, at: 3 }] }));
  const warns = [];
  const realWarn = console.warn, realErr = console.error;
  console.warn = (...a) => { warns.push(a.join(' ')); };
  console.error = () => {};
  try {
    const first = readSpaces(badAdmin);
    assert.equal(first.length, 1, '这次运行先用导入的结果');
    assert.equal(warns.length, 1);
    writeFileSync(pluginStore, JSON.stringify({ folders: [{ path: folderB, at: 4 }] }));
    const again = readSpaces(badAdmin);
    assert.ok(samePath(again[0].path, folderA), '不再重导（插件存储后来变了也不重读）');
    assert.equal(warns.length, 1, '不再刷日志');
    assert.throws(() => setSpace(badAdmin, { path: folderB, on: true }), (e) => e.status === 500 && /没能保存/.test(e.message));
    assert.throws(() => setSpace(badAdmin, { path: folderA, on: false }), (e) => e.status === 500, '关也一样');
    assert.ok(!existsSync(path.join(blocked, 'data')));
  } finally { console.warn = realWarn; console.error = realErr; writeFileSync(pluginStore, pluginRaw); }
});

// —— 第 3 期：limits、spaceFor、collabPolicy、mtime 缓存 ——
import { spaceFor, collabPolicy, limitsOf, DEFAULT_LIMITS, LIMIT_RANGE, globalLimits, globalCaps, readGlobalLimits, setGlobalLimits, globalLimitsFile, caps, okLimit } from './spaces.mjs';

test('limits：默认 null（读出来也是 null）；只改给了的项；越界 / 不是整数 / 不认识的键 400；{} 与 null 回默认值', () => {
  const dir = path.join(work, 'lim');
  mkdirSync(dir, { recursive: true });
  const on = setSpace(adminCtx, { path: dir, on: true });
  assert.equal(on.space.limits, null);
  assert.deepEqual(limitsOf(on.space), DEFAULT_LIMITS);
  const set = setSpace(adminCtx, { path: dir, on: true, limits: { maxLive: 3, maxDepth: 5 } });
  assert.equal(set.changed, true);
  assert.deepEqual(set.space.limits, { maxLive: 3, maxDepth: 5 });
  assert.deepEqual(limitsOf(set.space), { ...DEFAULT_LIMITS, maxLive: 3, maxDepth: 5 });
  assert.equal(setSpace(adminCtx, { path: dir, on: true, askFirst: true }).space.limits.maxLive, 3, '不给 limits = 不改');
  for (const bad of [{ maxLive: 25 }, { maxLive: -1 }, { maxChildren: 21 }, { maxStreak: 2.5 }, { maxDepth: 6 }, { maxDepth: '3' }, { nope: 1 }, [1], 'x']) {
    assert.throws(() => setSpace(adminCtx, { path: dir, on: true, limits: bad }), (e) => e.status === 400, JSON.stringify(bad));
  }
  assert.deepEqual(LIMIT_RANGE.maxDepth, [1, 5]);
  assert.equal(DEFAULT_LIMITS.maxDepth, 0, "12-13 起内置默认不限");
  assert.equal(setSpace(adminCtx, { path: dir, on: true, limits: {} }).space.limits, null);
  setSpace(adminCtx, { path: dir, on: true, limits: { maxStreak: 20 } });
  assert.equal(setSpace(adminCtx, { path: dir, on: true, limits: null }).space.limits, null);
  // 文件被手改成越界的值：读出来只留合法的项
  const file = spacesFile(adminCtx);
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  disk.spaces.find((s) => samePath(s.path, dir)).limits = { maxLive: 99, maxChildren: 4 };
  writeFileSync(file, JSON.stringify(disk) + '   ');   // 大小也变：缓存必失效
  assert.deepEqual(readSpaces(adminCtx).find((s) => samePath(s.path, dir)).limits, { maxChildren: 4 });
  setSpace(adminCtx, { path: dir, on: false });
});

test('spaceFor：同目录 > 子目录（取最贴近的那个）；只是同属一个 git 仓库不算；不在空间里 null', () => {
  const repo = path.join(work, 'repo');
  const pkg = path.join(repo, 'pkg');
  const deep = path.join(pkg, 'src');
  const sib = path.join(repo, 'other');
  for (const d of [deep, sib]) mkdirSync(d, { recursive: true });
  mkdirSync(path.join(repo, '.git'), { recursive: true });   // repo 是个 git 仓库
  setSpace(adminCtx, { path: repo, on: true });
  setSpace(adminCtx, { path: pkg, on: true, askFirst: true });
  setSpace(adminCtx, { path: sib, on: true });
  assert.ok(samePath(spaceFor(adminCtx, repo).path, repo), '同目录');
  assert.ok(samePath(spaceFor(adminCtx, deep).path, pkg), '子目录取最贴近的');
  assert.ok(samePath(spaceFor(adminCtx, pkg + path.sep).path, pkg));
  setSpace(adminCtx, { path: repo, on: false });
  // repo 本身不再是协作空间：repo 下另一个目录与 pkg / other 只是同仓库，不算
  const loose = path.join(repo, 'loose');
  mkdirSync(loose, { recursive: true });
  assert.equal(spaceFor(adminCtx, loose), null, '同 git 主仓库那一档不认');
  assert.equal(spaceFor(adminCtx, folderB), null);
  assert.equal(spaceFor(adminCtx, ''), null);
  assert.equal(spaceFor(adminCtx, 'relative/x'), null);
  assert.equal(spaceFor({ kind: 'admin', key: 'admin' }, pkg), null, '没有数据目录：不在空间里');
  for (const d of [pkg, sib]) setSpace(adminCtx, { path: d, on: false });
});

test('collabPolicy：空间外 askFirst 保持老口径（agy 问、其余不问）、上限 = 默认值；空间内按空间；这一家不参与按空间外', () => {
  const dir = path.join(work, 'pol');
  mkdirSync(dir, { recursive: true });
  for (const a of ['claude', 'codex', 'dimensio']) assert.equal(collabPolicy(adminCtx, dir, a).askFirst, false, a);
  assert.equal(collabPolicy(adminCtx, dir, 'agy').askFirst, true);
  assert.deepEqual(collabPolicy(adminCtx, dir, 'claude'), { on: false, space: null, askFirst: false, debug: false, limits: DEFAULT_LIMITS });
  setSpace(adminCtx, { path: dir, on: true, limits: { maxChildren: 2 } });
  const p = collabPolicy(adminCtx, path.join(dir, 'sub'), 'agy');
  assert.equal(p.on, true);
  assert.equal(p.askFirst, false, '空间里 agy 也按空间的设置（这里没开）');
  assert.equal(p.limits.maxChildren, 2);
  assert.equal(p.limits.maxLive, DEFAULT_LIMITS.maxLive);
  setSpace(adminCtx, { path: dir, on: true, debug: true });
  assert.equal(collabPolicy(adminCtx, dir, 'claude').debug, true, '协作调试按空间的设置');
  assert.equal(setSpace(adminCtx, { path: dir, on: true, askFirst: true }).space.debug, true, '不给 debug = 不改');
  setSpace(adminCtx, { path: dir, on: true, debug: false });
  setSpace(adminCtx, { path: dir, on: true, askFirst: true, agents: ['claude'] });
  assert.equal(collabPolicy(adminCtx, dir, 'claude').askFirst, true);
  const out = collabPolicy(adminCtx, dir, 'codex');
  assert.equal(out.on, false, 'codex 不在这个空间的名单里');
  assert.equal(out.askFirst, false);
  assert.deepEqual(out.limits, DEFAULT_LIMITS);
  assert.ok(out.space && samePath(out.space.path, dir));
  assert.equal(collabPolicy(adminCtx, dir).on, true, '不给 agent 只看在不在空间里');
  setSpace(adminCtx, { path: dir, on: false });
});

test('readSpaces 缓存：同一份文件不重复解析；返回的是副本，改了不污染缓存；外面改了文件就重读', () => {
  const dir = path.join(work, 'cache');
  mkdirSync(dir, { recursive: true });
  setSpace(adminCtx, { path: dir, on: true });
  const a = readSpaces(adminCtx);
  const hit = a.find((s) => samePath(s.path, dir));
  hit.askFirst = true;
  a.length = 0;
  const b = readSpaces(adminCtx);
  assert.equal(b.find((s) => samePath(s.path, dir)).askFirst, false, '副本改了不影响下一次读');
  const file = spacesFile(adminCtx);
  const disk = JSON.parse(readFileSync(file, 'utf8'));
  disk.spaces.find((s) => samePath(s.path, dir)).askFirst = true;
  writeFileSync(file, JSON.stringify(disk, null, 3));
  assert.equal(readSpaces(adminCtx).find((s) => samePath(s.path, dir)).askFirst, true, '文件变了就重读');
  setSpace(adminCtx, { path: dir, on: false });
});

test('12-13 不限与全局上限：内置默认四项都是 0（不限）；0 能存进空间；全局整份替换、按 mtime 缓存；生效顺序 空间 ← 全局 ← 内置', () => {
  assert.deepEqual(DEFAULT_LIMITS, { maxLive: 0, maxChildren: 0, maxStreak: 0, maxDepth: 0 });
  assert.equal(okLimit('maxLive', 0), true);
  assert.equal(okLimit('maxLive', 24), true);
  assert.equal(okLimit('maxLive', 25), false);
  assert.equal(okLimit('maxDepth', 1.5), false);
  assert.deepEqual(caps({ maxLive: 0, maxChildren: 3, maxStreak: 0, maxDepth: 2 }), { maxLive: Infinity, maxChildren: 3, maxStreak: Infinity, maxDepth: 2 });
  // 没设全局：全是内置默认（不限）
  assert.equal(readGlobalLimits(adminCtx), null);
  assert.deepEqual(globalCaps(adminCtx), { maxLive: Infinity, maxChildren: Infinity, maxStreak: Infinity, maxDepth: Infinity });
  // 空间里存 0 = 这一项不限
  const dir = path.join(work, 'unl');
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(setSpace(adminCtx, { path: dir, on: true, limits: { maxLive: 0, maxChildren: 5 } }).space.limits, { maxLive: 0, maxChildren: 5 });
  // 全局：整份替换；越界 400；不给 400
  assert.deepEqual(setGlobalLimits(adminCtx, { maxLive: 10, maxStreak: 4, maxDepth: 0 }), { changed: true, limits: { maxLive: 10, maxStreak: 4, maxDepth: 0 } });
  assert.equal(setGlobalLimits(adminCtx, { maxLive: 10, maxStreak: 4, maxDepth: 0 }).changed, false);
  assert.throws(() => setGlobalLimits(adminCtx, { maxStreak: 21 }), (e) => e.status === 400);
  assert.throws(() => setGlobalLimits(adminCtx, undefined), (e) => e.status === 400);
  assert.deepEqual(globalLimits(adminCtx), { maxLive: 10, maxChildren: 0, maxStreak: 4, maxDepth: 0 });
  // 生效顺序：空间设了的项用空间的，没设的跟随全局；空间外就是全局
  assert.deepEqual(collabPolicy(adminCtx, dir, 'claude').limits, { maxLive: 0, maxChildren: 5, maxStreak: 4, maxDepth: 0 });
  assert.deepEqual(collabPolicy(adminCtx, path.join(work, 'nowhere'), 'claude').limits, { maxLive: 10, maxChildren: 0, maxStreak: 4, maxDepth: 0 });
  assert.deepEqual(limitsOf(null), DEFAULT_LIMITS, '不给 ctx = 内置默认');
  // 文件被手改：越界项丢掉；mtime / 大小变了就重读
  const file = globalLimitsFile(adminCtx);
  writeFileSync(file, JSON.stringify({ v: 1, limits: { maxLive: 99, maxChildren: 7 } }) + '    ');
  assert.deepEqual(readGlobalLimits(adminCtx), { maxChildren: 7 });
  // null / {} 回内置默认（删文件）
  assert.deepEqual(setGlobalLimits(adminCtx, {}), { changed: true, limits: null });
  assert.equal(existsSync(file), false);
  assert.equal(setGlobalLimits(adminCtx, null).changed, false);
  setSpace(adminCtx, { path: dir, on: false });
});
