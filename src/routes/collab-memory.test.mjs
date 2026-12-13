// 共用记忆的接口与用户回执（协作第 5 期 M1）：
//   · /api/collab/memory、/memory/log、/memory/audit：快照访客 403、没登录 401、按账号隔离（ws 过路径授权，成员看不到别人的）；
//   · POST /api/collab/space 的 memoryDir：越界 403、相对路径 400、钉住后返回的 space 是定完之后的样子、'' 重新判定；
//   · 文件路由的回执三种来源：真人 → user（save）；进程内请求带 x-bridge-actor → 那个会话（op）；进程内不带头 → 认不出是谁（by:null、op、不确定）；
//     网络请求自带 x-bridge-actor 不认（照样算真人）；协作空间外的路径不收、保存行为不变；
//   · 老接口 /api/claude/memory?ws=：空间外逐字不变、空间里改道协作目录；插件接口 claudeMemoryDir 同样；
//   · 总览 workspaces[].collab.memory。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-memory-route-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_MODULES_SKIP = 'all';
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
for (const k of ['CLAUDE_CONFIG_DIR', 'USERPROFILE', 'HOME']) process.env[k] = path.join(tmp, 'home');
for (const d of ['vault', 'home', 'users/alice/proj', 'users/alice/plain', 'users/bob/proj', 'outside']) mkdirSync(path.join(tmp, d), { recursive: true });

const { registerCollabRoutes } = await import('./collab.mjs');
const { registerClaudeMemoryRoutes } = await import('./claude-memory.mjs');
const FC = await import('./file-core.mjs');
const { contextFor, INTERNAL_IDENTITY } = await import('../runtime/identity.mjs');
const { _setPluginStoreFile, readSpaces } = await import('../collab/spaces.mjs');
const { setCollabSpace, collabOverview } = await import('../collab/service.mjs');
const M = await import('../collab/memory/index.mjs');
const { claudeMemoryDir, claudeMemoryInfo } = await import('../plugins/claude-memory.mjs');

_setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
let clock = Date.parse('2026-12-06T08:00:00Z');
M._setMemoryDeps({ claudeResolve: () => null, now: () => clock, watch: false, liveRuns: () => [], sessionState: () => 'idle', sessionCwd: () => '' });
test.after(async () => {
  // 先让内存里的活跑完、停掉监听，再拆临时目录（Windows 下被监听的目录一删，fs.watch 会连发事件把进程卡住）
  try { await M._tickJournal(); M.flushLedgersNow(); } catch {}
  await M._resetMemory();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});

const WHO = {
  alice: { kind: 'user', user: 'alice', name: 'alice', tier: 'pro', agents: ['claude'] },
  bob: { kind: 'user', user: 'bob', name: 'bob', tier: 'pro', agents: ['claude'] },
  snap: { kind: 'snap', token: 'tok', dir: path.join(tmp, 'vault') },
};
const identify = (req) => WHO[req.who] || { kind: 'none' };
const handlers = new Map();
const router = { on: (m, p, fn) => handlers.set(`${m} ${p}`, fn) };
registerCollabRoutes(router, { identify });
registerClaudeMemoryRoutes(router, { identify });

function reqOf(who, body, { headers = {}, internal = false } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { who, headers: { 'content-type': 'application/json', ...headers } });
  if (internal) req[INTERNAL_IDENTITY] = WHO[who];
  return req;
}
function resOf() {
  let status = 0, out = '';
  let done;
  const p = new Promise((r) => { done = r; });
  const res = { writeHead(s) { status = s; return this; }, setHeader() {}, end(c) { out = c || ''; done(); } };
  return { res, result: async () => { await p; let json = null; try { json = JSON.parse(out); } catch {} return { status, json, text: out }; } };
}
async function call(method, p, who, body) {
  const req = reqOf(who, body);
  Object.assign(req, { method, url: p });
  const { res, result } = resOf();
  Promise.resolve(handlers.get(`${method} ${p.split('?')[0]}`)(req, res, new URL('http://x' + p))).catch(() => {});
  return result();
}
const get = (p, who) => call('GET', p, who);
const q = (p) => encodeURIComponent(p);

const ctxA = contextFor(WHO.alice);
const ctxB = contextFor(WHO.bob);
const projA = path.join(tmp, 'users', 'alice', 'proj');
const plainA = path.join(tmp, 'users', 'alice', 'plain');
const projB = path.join(tmp, 'users', 'bob', 'proj');
const memA = path.join(projA, 'memory');
const later = async () => { clock += 5000; await M._tickJournal(); };

test('开空间 → 钉住 <空间>/memory；POST /api/collab/space 回的 space 是定完目录之后的样子；memoryDir 校验的状态码', async () => {
  const r = await call('POST', '/api/collab/space', 'alice', { path: projA, on: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.space.memorySource, 'workspace', '返回的就是定完之后的');
  assert.equal(path.resolve(r.json.space.memoryDir), path.resolve(memA));
  // 越界（成员只能选自己空间里的）403；相对路径 400
  assert.equal((await call('POST', '/api/collab/space', 'alice', { path: projA, on: true, memoryDir: path.join(tmp, 'outside') })).status, 403);
  assert.equal((await call('POST', '/api/collab/space', 'alice', { path: projA, on: true, memoryDir: 'memory' })).status, 400);
  assert.equal((await call('POST', '/api/collab/space', 'alice', { path: projA, on: true, memoryDir: 5 })).status, 400);
  // 钉到别处、再清空重新判定
  const other = path.join(projA, 'notes');
  const pin = await call('POST', '/api/collab/space', 'alice', { path: projA, on: true, memoryDir: other });
  assert.deepEqual([pin.status, pin.json.space.memorySource, path.resolve(pin.json.space.memoryDir)], [200, 'pinned', path.resolve(other)]);
  const back = await call('POST', '/api/collab/space', 'alice', { path: projA, on: true, memoryDir: '' });
  assert.deepEqual([back.json.space.memorySource, path.resolve(back.json.space.memoryDir)], ['workspace', path.resolve(memA)]);
  const sp = readSpaces(ctxA).find((s) => path.resolve(s.path) === path.resolve(projA));
  assert.equal(sp.memorySource, 'workspace');
  M.ensureMemoryDir(M.memoryForSync(ctxA, projA), ctxA);
  await later();
});

test('记忆接口：快照访客 403、没登录 401、成员看不到别人的（ws 越界 403）；空间外 on:false', async () => {
  const v = await get('/api/collab/memory?ws=' + q(projA), 'alice');
  assert.equal(v.status, 200);
  assert.equal(v.json.on, true);
  assert.equal(path.resolve(v.json.dir), path.resolve(memA));
  assert.ok(v.json.graph);
  for (const p of ['/api/collab/memory', '/api/collab/memory/log', '/api/collab/memory/audit']) {
    assert.equal((await get(p + '?ws=' + q(projA), 'snap')).status, 403, p);
    assert.equal((await get(p + '?ws=' + q(projA), 'nobody')).status, 401, p);
    assert.equal((await get(p + '?ws=' + q(projA), 'bob')).status, 403, '乙看不到甲的：' + p);
  }
  assert.deepEqual((await get('/api/collab/memory?ws=' + q(projB), 'bob')).json, { on: false, reason: 'none' });
  assert.deepEqual((await get('/api/collab/memory?ws=' + q(plainA), 'alice')).json, { on: false, reason: 'none' });
  assert.equal((await get('/api/collab/memory?ws=' + q(path.join(tmp, 'nope')), 'alice')).status, 404);
  const a = await get('/api/collab/memory/audit?ws=' + q(projA) + '&fresh=1', 'alice');
  assert.equal(a.status, 200);
  assert.equal(a.json.on, true);
  assert.equal(typeof a.json.errors, 'number');
});

test('文件路由的回执：真人 → user；进程内带 x-bridge-actor → 那个会话；进程内不带 → 认不出是谁（by:null、op、不确定）；外面自带头不认；空间外不收、保存照旧', async () => {
  const save = async (who, rel, content, opts = {}) => {
    const { res, result } = resOf();
    await FC.handleSaveFile(reqOf(who, { ws: projA, path: rel, content }, opts), res, identify);
    return result();
  };
  const newFile = async (who, name, content, opts = {}) => {
    const { res, result } = resOf();
    await FC.handleNewFile(reqOf(who, { ws: projA, path: 'memory', name, content }, opts), res, identify);
    return result();
  };
  const SID = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  // ① 真人新建
  assert.deepEqual((await newFile('alice', 'human.md', '# 人写的\n')).json, { ok: true, name: 'human.md' });
  // ② 进程内（bridge 操作 files.write）带调用方头 → Claude 那个会话
  assert.equal((await newFile('alice', 'byop.md', '# 会话写的\n', { internal: true, headers: { 'x-bridge-actor': 'claude:' + SID } })).status, 200);
  // ③ 进程内不带头（插件 / 外部 HTTP 调用的操作）
  assert.equal((await newFile('alice', 'plugin.md', '# 插件写的\n', { internal: true })).status, 200);
  // ④ 网络请求自带头：不认，照样算真人
  assert.equal((await newFile('alice', 'forged.md', '# 冒充\n', { headers: { 'x-bridge-actor': 'codex:' + SID } })).status, 200);
  await later();
  const log = M.memoryLog(ctxA, projA, { limit: 50 });
  const by = Object.fromEntries((await log).entries.map((e) => [e.file, [e.by, e.session || null, e.via]]));
  assert.deepEqual(by['human.md'], ['user', null, 'save']);
  assert.deepEqual(by['byop.md'], ['claude', 'claude:' + SID, 'op']);
  assert.deepEqual(by['plugin.md'], [null, null, 'op'], '认不出是谁：不记成用户');
  const plugin = (await log).entries.find((e) => e.file === 'plugin.md');
  assert.deepEqual([plugin.sure, plugin.stamped], [false, undefined], '不确定、不盖章');
  assert.deepEqual(by['forged.md'], ['user', null, 'save'], '外面带进来的 x-bridge-actor 不认');
  // 保存（改）：照旧回 { ok:true }、冲突检测不变
  const s = await save('alice', 'memory/human.md', '# 人改过\n');
  assert.deepEqual([s.status, s.json], [200, { ok: true }]);
  const c = await save('alice', 'memory/human.md', 'x', {});
  assert.equal(c.status, 200);
  const conflict = await (async () => { const { res, result } = resOf(); await FC.handleSaveFile(reqOf('alice', { ws: projA, path: 'memory/human.md', content: 'y', baseHash: 'nope:1' }), res, identify); return result(); })();
  assert.equal(conflict.status, 409, '冲突检测照旧');
  await later();
  assert.equal((await M.memoryLog(ctxA, projA, { file: 'human.md' })).entries[0].op, 'modify');
  // 空间外的文件：回执不收，路由行为不变
  mkdirSync(path.join(plainA, 'memory'), { recursive: true });
  const { res, result } = resOf();
  await FC.handleNewFile(reqOf('alice', { ws: plainA, path: 'memory', name: 'x.md', content: 'x' }), res, identify);
  assert.deepEqual((await result()).json, { ok: true, name: 'x.md' });
  assert.equal(M.noteUserWrite(ctxA, [path.join(plainA, 'memory', 'x.md')]), 0);
  // 回执本身绝不抛（参数乱给）
  assert.doesNotThrow(() => FC.memoryReceipt(null, null, null));
  assert.doesNotThrow(() => FC.memoryReceipt({ [INTERNAL_IDENTITY]: {}, headers: { 'x-bridge-actor': 'bad header' } }, ctxA, [path.join(memA, 'y.md')]));
});

test('成员在记忆卡里保存（ws=<记忆目录>）：记成用户（回执用换 cwd 之前的身份，不被当成整个工作空间拒掉）', async () => {
  writeFileSync(path.join(memA, 'card.md'), '# 卡\n');
  await later();
  const { res, result } = resOf();
  await FC.handleSaveFile(reqOf('alice', { ws: memA, path: 'card.md', content: '# 卡里改过\n' }), res, identify);
  assert.equal((await result()).status, 200);
  await later();
  const [e] = (await M.memoryLog(ctxA, projA, { file: 'card.md', limit: 5 })).entries;
  assert.deepEqual([e.by, e.via, e.sure], ['user', 'save', true]);
});

test('老接口 /api/claude/memory?ws=：空间外逐字照旧；空间里改道协作目录（source:collab、collab.path、files[rel].edit）；?dir= 不变', async () => {
  const outB = await get('/api/claude/memory?ws=' + q(projB), 'bob');
  assert.equal(outB.status, 200);
  assert.ok(!('collab' in outB.json) && outB.json.source !== 'collab', '空间外没有协作字段');
  const { resolveMemoryDir } = await import('../runtime/memory-graph.mjs');
  const found = await resolveMemoryDir(ctxB, projB);
  assert.deepEqual(outB.json, { ...found, exists: false, graph: null }, '空间外与改前的写法逐字相同');
  const inA = await get('/api/claude/memory?ws=' + q(projA), 'alice');
  assert.equal(inA.status, 200);
  assert.equal(inA.json.source, 'collab');
  assert.equal(path.resolve(inA.json.dir), path.resolve(memA));
  assert.equal(path.resolve(inA.json.collab.path), path.resolve(projA));
  assert.equal(inA.json.exists, true);
  assert.deepEqual(inA.json.graph.files['byop.md'].edit.by, 'claude', '每篇带最后是谁改的');
  const byDir = await get('/api/claude/memory?dir=' + q(memA), 'alice');
  assert.equal(byDir.json.source, 'pick', '?dir= 不改道');
  // 插件接口：空间里回协作目录，空间外照旧
  assert.equal(path.resolve(await claudeMemoryDir(projA, { who: ctxA })), path.resolve(memA));
  assert.equal(await claudeMemoryDir(projB, { who: ctxB }), (await resolveMemoryDir(ctxB, projB)).dir);
  const info = await claudeMemoryInfo(projA, { who: ctxA });
  assert.equal(info.exists, true);
  assert.ok(info.files >= 3);
});

test('总览：开了协作的工作空间 collab.memory = { dir, source, latest, errors }；没开协作的不带', async () => {
  const o = await collabOverview(ctxA);
  const w = o.workspaces.find((x) => x.collab);
  assert.ok(w, '有一条开了协作的');
  assert.deepEqual(Object.keys(w.collab.memory).sort(), ['dir', 'errors', 'latest', 'source']);
  assert.equal(w.collab.memory.source, 'workspace');
  assert.ok(w.collab.memory.latest && w.collab.memory.latest.file);
  for (const x of o.workspaces) if (!x.collab) assert.equal('memory' in x, false);
  const ob = await collabOverview(ctxB);
  assert.ok(ob.workspaces.every((x) => !x.collab), '乙没有协作空间：照旧');
});
