// 工作组的推导：用真的父子表（session-family addLink）+ 调用台账 + 协作空间登记，在临时数据目录里推。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-derive-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../../runtime/session-family.mjs');
const C = await import('../calls.mjs');
const S = await import('../spaces.mjs');
const { registerCollabDriver } = await import('../drivers.mjs');
const { _setTitleResolver } = await import('../claude-driver.mjs');
const G = await import('../groups.mjs');
const store = await import('./store.mjs');
const { markBackgroundSession, clearBackgroundSession } = await import('../../runtime/gen.mjs');
const { pathKey, wsKey, _resetGitCache } = await import('../paths.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async (ctx, sid) => 'T' + sid.slice(0, 4));
const space = path.join(tmp, 'work', 'space');
const outside = path.join(tmp, 'work', 'outside');
for (const d of [space, outside]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude', 'agy'], configDir: path.join(tmp, 'cfg') };

const agyState = new Map();
const agyNeed = new Map();   // sid → 停在等用户的卡片
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', live: () => [...agyNeed].map(([sessionId, need]) => ({ sessionId, need })), projects: () => [], available: () => true,
  caps: { steer: true, stop: true, idRe: /^agy-sess-[0-9]{4}$/ },
  state: (c, sid) => agyState.get(sid) || 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
});

const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const GC = 'eeeeeeee-0000-4000-8000-000000000001';
const A1 = 'agy-sess-0001';
const X = 'agy-sess-0002';
const Q = 'bbbbbbbb-0000-4000-8000-000000000001';
const Q1 = 'bbbbbbbb-0000-4000-8000-000000000002';

function spawnLink(parent, child, { agent = 'claude', parentAgent = 'claude', title = '', ws = space } = {}) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: parentAgent, sid: parent }, to: { agent, sid: child, title }, brief: { title, text: 't' }, ws, state: 'running' });
  F.addLink(ctx, child, { parent, title, kind: 'fresh', agent, parentAgent, call: c.id });
  G.invalidateGroups(ctx);
  return c;
}

test('一个协作空间都没有：没有组、谁都不在组里', () => {
  spawnLink(P, C1, { title: '审接口契约' });
  assert.deepEqual(G.listGroups(ctx), []);
  assert.equal(G.groupOfSession(ctx, 'claude', P), null);
});

test('协作空间里的顶层会话派了活 → 成组；成员带父、层数；协作空间外的不成组', () => {
  S.setSpace(ctx, { path: space, on: true });
  spawnLink(P, A1, { agent: 'agy', title: '录演示' });
  spawnLink(C1, GC, { title: '核对英文词条' });
  spawnLink(Q, Q1, { ws: outside, title: '空间外的活' });
  const list = G.listGroups(ctx);
  assert.equal(list.length, 1);
  const g = list[0];
  assert.equal(g.id, store.groupIdFor('claude', P));
  assert.equal(g.kind, 'goal');
  assert.equal(g.planner.ref, 'claude:' + P);
  assert.equal(g.planner.agent, 'claude');
  assert.deepEqual(g.members.map((m) => [m.ref, m.parent, m.depth, m.via]), [
    ['claude:' + C1, 'claude:' + P, 2, 'spawn'],
    ['agy:' + A1, 'claude:' + P, 2, 'spawn'],
    ['claude:' + GC, 'claude:' + C1, 3, 'spawn'],
  ]);
  assert.equal(g.members[0].title, '审接口契约');
  assert.deepEqual(g.counts, { sent: 2, reported: 0, all: 3, working: 0, failed: 0 });
  assert.equal(g.strict, false);
  assert.equal(g.strictEnforced, true);
  assert.equal(g.archived, false);
  assert.ok(g.cwd && g.space);
  assert.deepEqual(G.groupOfSession(ctx, 'claude', P), { id: g.id, role: 'planner', depth: 1 });
  assert.deepEqual(G.groupOfSession(ctx, 'claude', GC), { id: g.id, role: 'member', depth: 3 });
  assert.equal(G.groupOfSession(ctx, 'claude', Q), null, '空间外');
  assert.equal(G.plannerRefOf(ctx, g.id), 'claude:' + P);
});

test('分工表：回报、出错、在跑、等组员（waiting）', () => {
  const id = store.groupIdFor('claude', P);
  const callA = C.callsOf(ctx, { sid: A1 }).find((c) => c.to.sid === A1);
  C.updateCall(ctx, callA.id, { state: 'done', result: '演示 38 秒', endedAt: Date.now() });
  const callG = C.callsOf(ctx, { sid: GC }).find((c) => c.to.sid === GC);
  C.updateCall(ctx, callG.id, { state: 'failed', result: '模型服务连不上', endedAt: Date.now() });
  G.invalidateGroups(ctx);
  let g = G.groupById(ctx, id);
  const byRef = Object.fromEntries(g.members.map((m) => [m.ref, m]));
  assert.equal(byRef['agy:' + A1].reported, true);
  assert.equal(byRef['agy:' + A1].call.result, '演示 38 秒');
  assert.equal(byRef['claude:' + GC].reported, false);
  assert.deepEqual(g.counts, { sent: 2, reported: 1, all: 3, working: 0, failed: 1 });
  agyState.set(A1, 'background');
  g = G.groupById(ctx, id);
  assert.equal(g.members.find((m) => m.sessionId === A1).live, 'background');
  assert.equal(g.members.find((m) => m.sessionId === A1).reported, false, '后台还在跑就不算交了');
  assert.equal(g.planner.waiting, 1);
  agyState.delete(A1);
});

test('组员停在等用户的卡片上：带上那张卡在等什么；卡片处理掉就没有了；仍算在干活、不算交了', () => {
  const id = store.groupIdFor('claude', P);
  const row = () => G.groupById(ctx, id).members.find((m) => m.sessionId === A1);
  agyState.set(A1, 'working');
  agyNeed.set(A1, { kind: 'permission', text: '允许运行命令？', tool: 'Shell', obj: 'npm test' });
  assert.equal(row().live, 'working');
  assert.equal(row().need.obj, 'npm test');
  assert.equal(row().reported, false);
  agyNeed.delete(A1);
  assert.equal(row().need ?? null, null);
  agyState.delete(A1);
});

test('规划者的 wake：内核说马上要唤醒它时带 wake:true；否则不带这个字段；settled 钩子登记了、调它不抛', () => {
  const id = store.groupIdFor('claude', P);
  assert.equal('wake' in G.groupById(ctx, id).planner, false, '平时没有这个字段（组表的签名不变）');
  G._setKernelForTest({ wakeDue: (c, sid) => sid === P });
  try {
    assert.equal(G.groupById(ctx, id).planner.wake, true);
    G._setKernelForTest({ wakeDue: () => { throw new Error('boom'); } });
    assert.equal('wake' in G.groupById(ctx, id).planner, false, '内核口出错按否处理');
  } finally { G._setKernelForTest(null); }
  assert.equal('wake' in G.groupById(ctx, id).planner, false);
  assert.equal(typeof G.groupHooks.settled, 'function');
  assert.doesNotThrow(() => G.groupHooks.settled(ctx, P));
  assert.doesNotThrow(() => G.groupHooks.settled(null, P));
});

test('规划者是后台会话：组带 quiet（侧栏不替它顶到最前）；不是就不带这个字段', () => {
  const id = store.groupIdFor('claude', P);
  assert.equal('quiet' in G.groupById(ctx, id), false);
  markBackgroundSession(P);
  try { assert.equal(G.groupById(ctx, id).quiet, true); } finally { clearBackgroundSession(P); }
  assert.equal('quiet' in G.groupById(ctx, id), false);
});

test('从组里的会话 open 出去的会话算组员（via open），它自己不自成一组', () => {
  C.newCall(ctx, { kind: 'open', from: { agent: 'claude', sid: P }, to: { agent: 'agy', sid: X, title: '另开的' }, brief: { title: '另开的', text: 'x' }, ws: space, state: 'running' });
  const XC = 'ffffffff-0000-4000-8000-000000000009';
  spawnLink(X, XC, { parentAgent: 'agy', title: 'X 的子会话' });
  const list = G.listGroups(ctx);
  assert.equal(list.length, 1);
  const m = list[0].members.find((x) => x.sessionId === X);
  assert.equal(m.via, 'open');
  assert.equal(m.parent, 'claude:' + P);
  assert.equal(list[0].members.find((x) => x.sessionId === XC).depth, 3);
});

test('组记录：规划者空缺（vacant）的组照样列出、成员是记下的锚点；协作空间关了就不成组', () => {
  const id = 'grp_0000beef';
  store.upsertRecord(ctx, id, null, { space, planner: null, roots: [{ agent: 'claude', sid: Q1 }], goal: '接手的目标', goalBy: 'user' });
  const g = G.groupById(ctx, id);
  assert.ok(g);
  assert.equal(g.planner.vacant, true);
  assert.equal(g.goal, '接手的目标');
  assert.equal(g.goalBy, 'user');
  assert.deepEqual(g.members.map((m) => [m.sessionId, m.depth]), [[Q1, 2]]);
  assert.equal(G.groupOfSession(ctx, 'claude', Q1).id, id);
  S.setSpace(ctx, { path: space, on: false });
  G.invalidateGroups(ctx);
  assert.deepEqual(G.listGroups(ctx), [], '协作空间关了：组记录留着，但不成组');
  S.setSpace(ctx, { path: space, on: true });
  G.invalidateGroups(ctx);
});

test('归档：记录 archived 的默认不列，archived:true 才列', () => {
  const id = store.groupIdFor('claude', P);
  store.upsertRecord(ctx, id, (r) => { r.archived = true; r.archivedAt = Date.now(); }, { space, planner: { agent: 'claude', sid: P } });
  assert.ok(!G.listGroups(ctx).some((g) => g.id === id));
  assert.equal(G.listGroups(ctx, { archived: true }).find((g) => g.id === id).archived, true);
  store.upsertRecord(ctx, id, (r) => { r.archived = false; });
  assert.ok(G.listGroups(ctx).some((g) => g.id === id));
  assert.equal(G.listGroups(ctx, { path: outside }).length, 0);
  assert.ok(G.listGroups(ctx, { path: space }).length >= 1);
});

test('markActive / overviewGroups：规划者或组员在在跑表里、或有没看过的结局才 active', () => {
  const id = store.groupIdFor('claude', P);
  let ov = G.overviewGroups(ctx, { runs: [], recent: [] });
  assert.ok(!ov.some((g) => g.id === id));
  ov = G.overviewGroups(ctx, { runs: [{ ref: 'claude:' + GC }], recent: [] });
  assert.ok(ov.find((g) => g.id === id).active);
  ov = G.overviewGroups(ctx, { runs: [], recent: [{ ref: 'claude:' + P, unread: false }] });
  assert.ok(!ov.some((g) => g.id === id), '看过的不算');
  ov = G.overviewGroups(ctx, { runs: [], recent: [{ ref: 'claude:' + P, unread: true }], workspaces: [{ key: 'ws-space', path: space, name: 'space' }] });
  assert.equal(ov.find((g) => g.id === id).ws, 'ws-space', 'ws 按工作空间表补');
});

test('前端第二批 S1：组视图带 spaceKey（协作空间的工作空间键）；总览 / 总线那份的 ws 被换成别的工作空间时它不变；all 给了就用那一份', () => {
  const id = store.groupIdFor('claude', P);
  const g = G.groupById(ctx, id);
  assert.equal(g.spaceKey, wsKey(space));
  assert.equal(g.ws, g.spaceKey, '接口那份（没经工作空间表改写）的 ws 就是空间键');
  const all = G.listGroups(ctx);
  assert.ok(all.every((v) => v.spaceKey === wsKey(space)));
  const ov = G.overviewGroups(ctx, { runs: [{ ref: 'claude:' + P }], recent: [], workspaces: [{ key: 'ws-sub', path: space, name: 'sub' }], all });
  const v = ov.find((x) => x.id === id);
  assert.equal(v.ws, 'ws-sub');
  assert.equal(v.spaceKey, wsKey(space), 'ws 被改写，spaceKey 不变');
  assert.ok(all.includes(v), '用的就是传进来的那一份（就地补 active / ws），没有另取一遍');
});

test('前端第二批 S1：成员（沙箱身份）的 spaceKey 按他的路径边界算——程序目录是 worktree 时也不换算到他够不着的主仓库', () => {
  // 主机的程序目录 host 是 main 的一个 worktree；成员的根在 host/users/bob 下
  const main = path.join(tmp, 'main'), host = path.join(tmp, 'host');
  const bob = path.join(host, 'users', 'bob'), proj = path.join(bob, 'proj');
  mkdirSync(path.join(main, '.git', 'worktrees', 'h'), { recursive: true });
  mkdirSync(proj, { recursive: true });
  writeFileSync(path.join(host, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'h')}\n`);
  _resetGitCache();
  const bctx = { kind: 'user', key: 'u:bob', sandbox: true, cwd: bob, dataDir: path.join(bob, '.bridge'), agents: ['claude'] };
  S.setSpace(bctx, { path: proj, on: true });
  const BP = 'dddddddd-0000-4000-8000-000000000001', BC = 'dddddddd-0000-4000-8000-000000000002';
  const c = C.newCall(bctx, { kind: 'spawn', from: { agent: 'claude', sid: BP }, to: { agent: 'claude', sid: BC, title: '成员的活' }, brief: { title: '成员的活', text: 't' }, ws: proj, state: 'running' });
  F.addLink(bctx, BC, { parent: BP, title: '成员的活', kind: 'fresh', call: c.id });
  G.invalidateGroups(bctx);
  const list = G.listGroups(bctx);
  assert.equal(list.length, 1);
  assert.equal(list[0].spaceKey, pathKey(proj), '就是他自己那个文件夹的键（同他的工作空间表、协作空间表里的 key）');
  assert.notEqual(wsKey(proj), pathKey(proj), '对照：不设边界会被换算到主仓库里的同一处');
});

test('topLevelSpace：协作空间里的顶层会话回那个空间；有父链接、空间外回 null', () => {
  const lone = '99999999-0000-4000-8000-000000000001';
  assert.ok(G.topLevelSpace(ctx, 'claude', lone, space));
  assert.equal(G.topLevelSpace(ctx, 'claude', lone, outside), null);
  assert.equal(G.topLevelSpace(ctx, 'claude', C1, space), null);
});

test('内核口出错：按没有工作组处理，不抛', () => {
  G._setKernelForTest({ snapshot: () => { throw new Error('boom'); } });
  try {
    assert.deepEqual(G.listGroups(ctx), []);
    assert.equal(G.groupOfSession(ctx, 'claude', P), null);
  } finally { G._setKernelForTest(null); }
  assert.ok(G.listGroups(ctx).length >= 1);
});
