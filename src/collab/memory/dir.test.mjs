// 记忆目录：校验、六档判定、钉住与写回、热路径、骨架。全部在临时目录里，Claude 的找法换成假的（不碰真的 ~/.claude）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setPluginStoreFile, setSpace, setSpaceMemory, readSpaces, _clearSpacesCache } from '../spaces.mjs';
import { checkMemoryDir, chooseMemoryDir, pinSpaceMemory, memoryForSync, memoryFor, memoryStateOf, ensureMemoryDir, dirOutside, verifyMemoryDir, _setClaudeResolver, _resetDir, INDEX_SKELETON } from './dir.mjs';
import { samePath } from '../paths.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-dir-'));
_setPluginStoreFile(path.join(tmp, 'no-plugin', 'store.json'));
test.after(() => { _resetDir(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const mk = (...p) => { const d = path.join(tmp, ...p); mkdirSync(d, { recursive: true }); return d; };
const admin = { kind: 'admin', key: 'admin', dataDir: mk('admin-data'), cwd: tmp, configDir: mk('claude-cfg'), agents: ['claude', 'agy', 'codex', 'dimensio'] };
const memberHome = mk('users', 'bob');
const member = { kind: 'user', key: 'u:bob', sandbox: true, dataDir: path.join(memberHome, '.bridge'), cwd: memberHome, agents: ['claude'] };
let fake = null;   // Claude 的找法
_setClaudeResolver(() => fake);
const tick = () => new Promise((r) => setTimeout(r, 30));

test('checkMemoryDir：路径形状、系统目录、成员边界', () => {
  for (const bad of ['', 'rel/dir', '\\\\srv\\share\\m', '//srv/x', 'C:\\a\u0001b']) assert.throws(() => checkMemoryDir(admin, bad), (e) => e.status === 400, bad);
  if (process.platform === 'win32') assert.throws(() => checkMemoryDir(admin, 'C:\\'), (e) => e.status === 400);
  assert.throws(() => checkMemoryDir(admin, path.join(admin.dataDir, 'm')), (e) => e.status === 403);
  assert.throws(() => checkMemoryDir(admin, path.join(tmp, 'x', '.bridge', 'm')), (e) => e.status === 403);
  assert.equal(checkMemoryDir(admin, path.join(tmp, 'anywhere', 'mem') + path.sep), path.join(tmp, 'anywhere', 'mem'));
  assert.equal(checkMemoryDir(member, path.join(memberHome, 'p', 'memory')), path.join(memberHome, 'p', 'memory'), '成员：自己边界里、目录还不存在也行');
  assert.throws(() => checkMemoryDir(member, path.join(tmp, 'other')), (e) => e.status === 403);
});

test('判定：旧插件的（存在且有 .md 才认）→ Claude 显式设置 → Claude 默认位置有记忆 → <空间>/memory → 冲突', async () => {
  const P = mk('ws1');
  const legacy = mk('legacy-mem');
  writeFileSync(path.join(legacy, 'a.md'), 'x');
  fake = { dir: mk('cc-config'), source: 'local' };
  assert.deepEqual(await chooseMemoryDir(admin, { path: P, memoryDir: legacy, memorySource: '' }), { dir: legacy, source: 'legacy' });
  assert.deepEqual(await chooseMemoryDir(admin, { path: P, memoryDir: path.join(tmp, 'gone'), memorySource: '' }), { dir: fake.dir, source: 'claude-config' }, '导入的目录不存在：不信它');
  const def = mk('cc-default');
  fake = { dir: def, source: 'default' };
  assert.deepEqual(await chooseMemoryDir(admin, { path: P }), { dir: path.join(P, 'memory'), source: 'workspace' }, 'Claude 默认位置是空的 → 工作空间');
  writeFileSync(path.join(def, 'note.md'), 'x');
  assert.deepEqual(await chooseMemoryDir(admin, { path: P }), { dir: def, source: 'claude-memory' });
  fake = null;
  const m = mk('ws1', 'memory');
  writeFileSync(path.join(m, 'a.md'), 'x');
  assert.equal((await chooseMemoryDir(admin, { path: P })).source, 'workspace', '只有 .md');
  writeFileSync(path.join(m, 'index.js'), 'x');
  const c = await chooseMemoryDir(admin, { path: P });
  assert.equal(c.source, 'conflict');
  assert.equal(c.dir, '');
  writeFileSync(path.join(m, 'MEMORY.md'), '#');
  assert.equal((await chooseMemoryDir(admin, { path: P })).source, 'workspace', '有 MEMORY.md 就认');
  const P2 = mk('ws2');
  writeFileSync(path.join(P2, 'memory'), 'file');
  assert.equal((await chooseMemoryDir(admin, { path: P2 })).source, 'conflict');
});

test('成员：Claude 的目录在边界外 → 落到 <空间>/memory', async () => {
  const P = mk('users', 'bob', 'proj');
  fake = { dir: path.join(tmp, 'outside-claude'), source: 'user' };
  assert.deepEqual(await chooseMemoryDir(member, { path: P }), { dir: path.join(P, 'memory'), source: 'workspace' });
  fake = null;
});

test('setSpace 的 memoryDir：钉住 / 清空 / 校验；setSpaceMemory 只动两个字段', () => {
  const P = mk('ws3');
  const on = setSpace(admin, { path: P, on: true, askFirst: true });
  assert.equal(on.space.memoryDir, '');
  assert.equal(on.space.memorySource, '');
  const pin = setSpace(admin, { path: P, on: true, memoryDir: path.join(tmp, 'pinned') });
  assert.equal(pin.space.memorySource, 'pinned');
  assert.equal(pin.space.askFirst, true, '别的字段不变');
  assert.throws(() => setSpace(admin, { path: P, on: true, memoryDir: 'rel' }), (e) => e.status === 400);
  assert.throws(() => setSpace(admin, { path: P, on: true, memoryDir: 5 }), (e) => e.status === 400);
  const same = setSpace(admin, { path: P, on: true, askFirst: true });
  assert.equal(same.changed, false, '不给 memoryDir = 不改');
  const clear = setSpace(admin, { path: P, on: true, memoryDir: '' });
  assert.deepEqual([clear.space.memoryDir, clear.space.memorySource], ['', '']);
  const w = setSpaceMemory(admin, P, { memoryDir: path.join(P, 'memory'), memorySource: 'workspace' });
  assert.equal(w.changed, true);
  assert.equal(setSpaceMemory(admin, P, { memoryDir: path.join(P, 'memory'), memorySource: 'workspace' }).changed, false);
  assert.equal(setSpaceMemory(admin, path.join(tmp, 'nope'), { memoryDir: 'x', memorySource: 'workspace' }).space, null);
  const s = readSpaces(admin).find((x) => samePath(x.path, P));
  assert.deepEqual([s.askFirst, s.memorySource], [true, 'workspace']);
  assert.equal(setSpaceMemory(admin, P, { memoryDir: 'x', memorySource: 'bogus' }).space.memorySource, '', '不认识的来源存成空');
});

test('热路径 memoryForSync：空间外 null；没钉住 null 并在旁路补算；冲突 null；钉住后给出 MemInfo', async () => {
  assert.equal(memoryForSync(admin, path.join(tmp, 'not-a-space')), null, '协作空间外');
  const P = mk('ws4');
  setSpace(admin, { path: P, on: true });
  assert.equal(memoryForSync(admin, path.join(P, 'sub')), null, '还没钉住');
  assert.equal(memoryStateOf(admin, P).reason, 'pending');
  for (let i = 0; i < 50 && memoryStateOf(admin, P).reason === 'pending'; i++) await tick();
  const info = memoryForSync(admin, path.join(P, 'sub', 'deeper'));
  assert.ok(info, '子目录也归这个空间');
  assert.ok(samePath(info.dir, path.join(P, 'memory')));
  assert.equal(info.source, 'workspace');
  assert.ok(samePath(info.space.path, P));
  assert.equal(dirOutside(info, path.join(P, 'sub')), true);
  assert.equal(dirOutside(info, P), false);
  const C = mk('ws5');
  mkdirSync(path.join(C, 'memory'));
  writeFileSync(path.join(C, 'memory', 'x.js'), '');
  setSpace(admin, { path: C, on: true });
  const r = await pinSpaceMemory(admin, readSpaces(admin).find((x) => samePath(x.path, C)));
  assert.equal(r.source, 'conflict');
  assert.equal(memoryForSync(admin, C), null);
  assert.equal(memoryStateOf(admin, C).reason, 'conflict');
});

test('memoryFor：没钉住就等着算；带 exists / inGit', async () => {
  const P = mk('ws6');
  setSpace(admin, { path: P, on: true });
  const info = await memoryFor(admin, P, { waitMs: 2000 });
  assert.ok(info);
  assert.equal(info.exists, false);
  assert.equal(typeof info.inGit, 'boolean');
  assert.equal(await memoryFor(admin, path.join(tmp, 'elsewhere')), null);
});

test('ensureMemoryDir：不存在 → 建目录 + 骨架；空目录 → 骨架；已有文件 → 不动', () => {
  const d1 = path.join(tmp, 'e1', 'memory');
  assert.deepEqual(ensureMemoryDir({ dir: d1 }), { created: true });
  assert.equal(readFileSync(path.join(d1, 'MEMORY.md'), 'utf8'), INDEX_SKELETON);
  assert.deepEqual(ensureMemoryDir({ dir: d1 }), { created: false }, '再调不覆盖');
  const d2 = mk('e2');
  assert.equal(ensureMemoryDir({ dir: d2 }).created, true);
  const d3 = mk('e3');
  writeFileSync(path.join(d3, 'a.md'), 'x');
  assert.equal(ensureMemoryDir({ dir: d3 }).created, false);
  assert.ok(!existsSync(path.join(d3, 'MEMORY.md')));
  assert.deepEqual(ensureMemoryDir(null), { created: false });
  _clearSpacesCache();
});

test('checkMemoryDir（审查）：不许是协作空间本身 / 上级、家目录 / 上级、成员的整个根；.bridge 带尾随点、经联接落进数据目录的也拒', () => {
  const S = mk('ws-check');
  assert.throws(() => checkMemoryDir(admin, S, { spacePath: S }), (e) => e.status === 400, '空间本身');
  assert.throws(() => checkMemoryDir(admin, tmp, { spacePath: S }), (e) => e.status === 400, '空间的上级');
  assert.equal(checkMemoryDir(admin, path.join(S, 'memory'), { spacePath: S }), path.join(S, 'memory'));
  assert.throws(() => checkMemoryDir(admin, os.homedir()), (e) => e.status === 400, '家目录');
  assert.throws(() => checkMemoryDir(member, memberHome), (e) => e.status === 400, '成员的整个根');
  assert.throws(() => checkMemoryDir(admin, path.join(tmp, 'y', '.bridge.', 'm')), (e) => e.status === 403, '尾随点');
  assert.throws(() => checkMemoryDir(admin, path.join(tmp, 'y', '.bridge ', 'm')), (e) => e.status === 403, '尾随空格');
  if (process.platform === 'win32') {
    const lnk = path.join(tmp, 'to-data');
    symlinkSync(admin.dataDir, lnk, 'junction');
    assert.throws(() => checkMemoryDir(admin, path.join(lnk, 'm')), (e) => e.status === 403, '经联接落进数据目录');
  }
});

test('自动判定（审查）：项目级 .claude/settings.json 指到空间外 → 冲突；指到空间里 → 采信；本地 / 用户级照旧', () => {
  const S = mk('ws-proj');
  fake = { dir: path.join(tmp, 'somewhere-else'), source: 'project' };
  const c = chooseMemoryDir(admin, { path: S });
  assert.equal(c.source, 'conflict');
  assert.match(c.reason, /项目里的 \.claude\/settings\.json/);
  fake = { dir: path.join(S, 'notes'), source: 'project' };
  assert.deepEqual(chooseMemoryDir(admin, { path: S }), { dir: path.join(S, 'notes'), source: 'claude-config' });
  fake = { dir: path.join(admin.configDir, 'mem'), source: 'project' };
  assert.equal(chooseMemoryDir(admin, { path: S }).source, 'claude-config', 'Claude 配置目录里的也采信');
  fake = { dir: path.join(tmp, 'user-level'), source: 'user' };
  assert.equal(chooseMemoryDir(admin, { path: S }).source, 'claude-config');
  fake = { dir: S, source: 'local' };
  assert.equal(chooseMemoryDir(admin, { path: S }).source, 'workspace', '指到空间本身：这一档不过，往下判');
  fake = null;
});

test('成员：<空间>/memory 是指到边界外的联接 → 冲突；钉住之后目录被换成联接 → 热路径与 memoryFor 都不再给它', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, async () => {
  const outside = mk('member-outside');
  const S = mk('users', 'bob', 'jproj');
  symlinkSync(outside, path.join(S, 'memory'), 'junction');
  assert.equal(chooseMemoryDir(member, { path: S }).source, 'conflict');
  rmSync(path.join(S, 'memory'), { force: true, recursive: false });
  const S2 = mk('users', 'bob', 'jproj2');
  setSpace(member, { path: S2, on: true });
  pinSpaceMemory(member, readSpaces(member).find((x) => samePath(x.path, S2)));
  assert.ok(memoryForSync(member, S2), '钉住了、目录还不存在');
  _resetDir(); _setClaudeResolver(() => fake);   // 清掉 10 秒的复核缓存
  symlinkSync(outside, path.join(S2, 'memory'), 'junction');
  assert.equal(memoryForSync(member, S2), null, '换成联接之后不给');
  assert.equal(await memoryFor(member, S2), null);
  rmSync(path.join(S2, 'memory'), { force: true, recursive: false });
});

test('复核的缓存按这一轮的边界分开：没有身份根、工作目录在子目录里的那一轮复核不过，不连累同一个成员按身份根判的轮', () => {
  const S3 = mk('users', 'bob', 'ws-cache');
  const mem = mk('users', 'bob', 'ws-cache', 'memory');
  const sub = mk('users', 'bob', 'ws-cache', 'proj');
  const info = { dir: mem, space: { path: S3 }, source: 'workspace' };
  // 定时任务那种：ctx 的工作目录是子目录、没有 homeRoot → 边界只有子目录，记忆目录在它外面
  assert.equal(verifyMemoryDir({ ...member, cwd: sub }, info), false);
  // 紧接着同一个成员的普通会话（带 homeRoot）：不该吃到上面那次的缓存
  assert.equal(verifyMemoryDir({ ...member, cwd: sub, homeRoot: memberHome }, info), true);
  // 工作目录就是身份根的那一轮同理
  assert.equal(verifyMemoryDir(member, info), true);
});

test('默认布局（工作空间在数据根下）：管理员自动判定落到 <空间>/memory、显式钉也通过；数据根下工作空间之外的照旧被拒', async () => {
  const { _setFileRoots } = await import('./dir.mjs');
  const dataRoot = mk('dr-root');
  const vault = mk('dr-root', 'workspace');
  _setFileRoots(() => vault);
  const a2 = { kind: 'admin', key: 'admin-dr', dataDir: dataRoot, cwd: vault, configDir: path.join(dataRoot, 'cfg'), agents: ['claude'] };
  const S = mk('dr-root', 'workspace', 'proj');
  fake = null;
  assert.deepEqual(chooseMemoryDir(a2, { path: S }), { dir: path.join(S, 'memory'), source: 'workspace' });
  setSpace(a2, { path: S, on: true, memoryDir: path.join(S, 'memory') });
  assert.equal(readSpaces(a2).find((x) => samePath(x.path, S)).memorySource, 'pinned');
  assert.throws(() => checkMemoryDir(a2, path.join(dataRoot, 'plugin-data', 'm')), (e) => e.status === 403, '数据根下工作空间之外');
  // 一轮里 cwd 被换成项目目录、身份根留在 homeRoot：照样认
  assert.equal(checkMemoryDir({ ...a2, cwd: S, homeRoot: vault }, path.join(S, 'memory')), path.join(S, 'memory'));
  _setFileRoots(null);
});
