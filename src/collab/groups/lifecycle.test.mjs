// 生命周期：建组（以用户身份 chat.send 开规划者）、改组（严格模式只给 Claude 规划者）、接任（内核改挂 + 告诉接任者）、删会话。
// 内核的 reparentChildren / sessionDirOf（G2）用假件注入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-life-'));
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

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async () => '规划者标题');
const space = path.join(tmp, 'work', 'space');
const other = path.join(tmp, 'work', 'other');
for (const d of [space, other]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude', 'agy', 'dimensio'], configDir: path.join(tmp, 'cfg') };
S.setSpace(ctx, { path: space, on: true });
S.setSpace(ctx, { path: other, on: true });

const agyExists = new Map();
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', live: () => [], projects: () => [{ id: 'agy-proj', name: 'space', path: space }], available: () => true,
  caps: { steer: true, stop: true, idRe: /^agy-sess-[0-9]{4}$/ },
  state: () => 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
  exists: (c, sid) => agyExists.get(sid),
});
registerCollabDriver({
  agent: 'dimensio', label: 'dimensio', live: () => [], projects: () => [], available: () => true,
  state: () => 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
});

const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const C2 = 'cccccccc-0000-4000-8000-000000000002';
const GC = 'eeeeeeee-0000-4000-8000-000000000001';
const NEWP = 'dddddddd-0000-4000-8000-000000000001';
function spawnLink(parent, child, title) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid: child, title }, brief: { title, text: 't' }, ws: space, state: 'running' });
  F.addLink(ctx, child, { parent, title, kind: 'fresh', call: c.id });
  G.invalidateGroups(ctx);
}
const status = async (p) => { try { await p; } catch (e) { return e.status; } return 200; };

// 内核假件：目录按表认；reparentChildren 记下参数
const dirs = new Map();
const reparents = [];
G._setKernelForTest({
  dirOf: (c, agent, sid) => dirs.get(sid) || '',
  reparentChildren: (...a) => { reparents.push(a); return { moved: ['x'] }; },
  hasReparent: () => true,
});

test('建组：以用户身份 chat.send 开规划者（首条 = 目标 + 说明），拿到 id 写记录；Claude 项目按路径认', async () => {
  const sent = [];
  const callOp = async (c, name, args, env) => { sent.push({ name, args, env }); return { sessionId: NEWP, status: 'running' }; };
  const r = await G.createGroup(ctx, { path: space, goal: '给主页加协作通览' }, { callOp, env: { via: 'http' }, projectFor: async (c, agent, dir) => `proj:${agent}:${path.basename(dir)}` });
  assert.equal(r.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, 'chat.send');
  assert.equal(sent[0].args.agent, 'claude');
  assert.equal(sent[0].args.project, 'proj:claude:space');
  assert.match(sent[0].args.message, /^给主页加协作通览\n\n（bridge：上面是用户在主页开的一个工作目标/);
  assert.doesNotMatch(sent[0].args.message, /【工作目标】/, '首条不带前缀（占位标题取首条开头）');
  assert.match(sent[0].args.message, new RegExp(r.group.id));
  assert.deepEqual(r.planner, { agent: 'claude', sessionId: NEWP, status: 'running' });
  assert.equal(r.group.goal, '给主页加协作通览');
  assert.equal(r.group.goalBy, 'user');
  assert.equal(r.group.planner.ref, 'claude:' + NEWP);
  assert.equal(G.groupOfSession(ctx, 'claude', NEWP).role, 'planner');
  assert.equal(r.group.members.length, 0);
});

test('建组：缺省项目口——agy 认它项目表里路径相同的那个', async () => {
  const sent = [];
  await G.createGroup(ctx, { path: space, goal: 'g', agent: 'agy' }, { callOp: async (c, n, a) => { sent.push(a); return { sessionId: 'agy-sess-0009' }; }, env: {} });
  assert.equal(sent[0].project, 'agy-proj');
});

test('建组（前端落地方案 S9）：chat.send 没回会话 id → 502，不写记录、不建规划者空缺的组；chat.send 抛错原样抛', async () => {
  const before = store.records(ctx).length;
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: '没有 id' }, { callOp: async () => ({ status: 'running' }), env: {}, projectFor: async () => 'p' })), 502);
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: '没有 id' }, { callOp: async () => null, env: {}, projectFor: async () => 'p' })), 409, '同一个目标还在等认领：不再开一个');
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: '也没有 id' }, { callOp: async () => null, env: {}, projectFor: async () => 'p' })), 502);
  assert.equal(store.records(ctx).length, before, '没写记录');
  const boom = Object.assign(new Error('等了 90 秒还没开始'), { status: 504 });
  await assert.rejects(G.createGroup(ctx, { path: space, goal: 'x' }, { callOp: async () => { throw boom; }, env: {}, projectFor: async () => 'p' }), (e) => e === boom);
  assert.equal(store.records(ctx).length, before);
});

test('建组：不在协作空间 400、agent 没开 403、空间不让那一家参与 403、严格模式只有 Claude 409、目标空 400', async () => {
  const callOp = async () => ({ sessionId: NEWP });
  const deps = { callOp, env: {}, projectFor: async () => 'p' };
  assert.equal(await status(G.createGroup(ctx, { path: path.join(tmp, 'nowhere'), goal: 'g' }, deps)), 400);
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: 'g', agent: 'codex' }, deps)), 403);
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: 'g', agent: 'agy', strict: true }, deps)), 409);
  assert.equal(await status(G.createGroup(ctx, { path: space, goal: '' }, deps)), 400);
  S.setSpace(ctx, { path: other, on: true, agents: ['claude'] });
  assert.equal(await status(G.createGroup(ctx, { path: other, goal: 'g', agent: 'agy' }, deps)), 403);
});

test('改组：严格模式只给 Claude 规划者；目标改成用户定的；归档', () => {
  spawnLink(P, C1, '审契约');
  spawnLink(P, C2, '补词条');
  spawnLink(C1, GC, '核对英文');
  const id = store.groupIdFor('claude', P);
  const v = G.updateGroup(ctx, id, { strict: true, goal: '主页通览' });
  assert.equal(v.strict, true);
  assert.equal(v.goal, '主页通览');
  assert.equal(v.goalBy, 'user');
  assert.deepEqual(G.strictFor(ctx, 'claude', P), { strict: true, group: id });
  assert.equal(G.strictFor(ctx, 'claude', C1).strict, false, '只约束规划者');
  assert.equal(G.updateGroup(ctx, id, { archived: true }).archived, true);
  assert.equal(G.strictFor(ctx, 'claude', P).strict, false, '归档的组不再约束它的规划者');
  assert.equal(G.updateGroup(ctx, id, { archived: false }).archived, false);
  assert.deepEqual(G.strictFor(ctx, 'claude', P), { strict: true, group: id }, '取消归档后恢复');
  assert.throws(() => G.updateGroup(ctx, id, {}), (e) => e.status === 400);
  assert.throws(() => G.updateGroup(ctx, 'grp_ffffffff', { strict: true }), (e) => e.status === 404);
  const agyGroup = (G.listGroups(ctx).find((g) => g.planner.agent === 'agy') || {}).id;
  assert.ok(agyGroup);
  assert.throws(() => G.updateGroup(ctx, agyGroup, { strict: true }), (e) => e.status === 409);
});

test('接任：严格的组交给别家 409、dimensio 400、别的空间 400、会话不在 404、已经是规划者 400', async () => {
  const id = store.groupIdFor('claude', P);
  const deps = { callOp: async () => ({}), env: {} };
  dirs.set('agy-sess-0001', space);
  assert.equal(await status(G.handover(ctx, id, 'agy:agy-sess-0001', deps)), 409, '严格模式开着');
  assert.equal(await status(G.handover(ctx, id, 'dimensio:dim-session-01', deps)), 400);
  assert.equal(await status(G.handover(ctx, id, 'claude:' + P, deps)), 400);
  const LONE = 'abcdef01-0000-4000-8000-000000000001';   // 不在任何组里的会话
  dirs.set(LONE, other);
  assert.equal(await status(G.handover(ctx, id, 'claude:' + LONE, deps)), 400, '别的协作空间');
  G.updateGroup(ctx, id, { strict: false });
  agyExists.set('agy-sess-0001', false);
  assert.equal(await status(G.handover(ctx, id, 'agy:agy-sess-0001', deps)), 404);
  assert.equal(await status(G.handover(ctx, id, 'nope', deps)), 400);
});

test('接任：改挂交给内核（except 接任者）、记录换规划者、以用户身份告诉接任者（带整块看板摘要）', async () => {
  const id = store.groupIdFor('claude', P);
  dirs.set(C1, space);
  const sent = [];
  reparents.length = 0;
  const r = await G.handover(ctx, id, 'claude:' + C1, { callOp: async (c, n, a) => { sent.push({ n, a }); return {}; }, env: {}, exists: () => true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.moved, ['x']);
  assert.equal(r.notified, true);
  assert.equal(reparents.length, 1);
  const [, from, to, opts] = reparents[0];
  assert.equal(from, P);
  assert.equal(to.agent, 'claude');
  assert.equal(to.sid, C1);
  assert.deepEqual(opts.except, [C1]);
  assert.equal(opts.moveInbox, true);
  const rec = store.recordById(ctx, id);
  assert.deepEqual(rec.planner, { agent: 'claude', sid: C1 });
  assert.deepEqual(rec.roots, [{ agent: 'claude', sid: C1 }]);
  assert.equal(rec.formerPlanners.at(-1).sid, P);
  assert.equal(rec.history.at(-1).field, 'planner');
  assert.equal(sent[0].n, 'chat.send');
  assert.equal(sent[0].a.sessionId, C1);
  assert.match(sent[0].a.message, /^【接任】你接任了工作组/);
  // 内核还没改挂（假件不动链接）：C1 仍有父链接，所以它在锚点里、子树照算；P 不再是规划者
  assert.notEqual(G.groupOfSession(ctx, 'claude', P)?.id, id, 'P 不再是这个组的规划者（还挂着的 C2 让它另成一组，id 取备选、不写进老记录）');
  assert.deepEqual(G.groupOfSession(ctx, 'claude', C1), { id, role: 'planner', depth: 1 });
  assert.equal(G.groupOfSession(ctx, 'claude', GC).id, id, 'C1 的子树跟着它');
});

test('接任：内核还没有 reparentChildren → 501', async () => {
  G._setKernelForTest({ dirOf: (c, a, sid) => dirs.get(sid) || '', hasReparent: () => false });
  try {
    const id = store.groupIdFor('claude', P);
    const LONE2 = 'abcdef01-0000-4000-8000-000000000002';
    dirs.set(LONE2, space);
    assert.equal(await status(G.handover(ctx, id, 'claude:' + LONE2, { callOp: async () => ({}), env: {}, exists: () => true })), 501);
  } finally {
    G._setKernelForTest({ dirOf: (c, agent, sid) => dirs.get(sid) || '', reparentChildren: (...a) => { reparents.push(a); return { moved: [] }; }, hasReparent: () => true });
  }
});

test('删会话：不在任何组里的什么都不做、不写盘（协作空间外）', () => {
  const lone = { kind: 'admin', key: 'lone', dataDir: path.join(tmp, 'lone'), cwd: tmp, agents: ['claude'] };
  G.sessionGone(lone, P, 'claude', [{ id: C1 }]);
  assert.ok(!existsSync(path.join(lone.dataDir, store.GROUPS_FILE)));
  const Q = 'bbbbbbbb-0000-4000-8000-000000000001';
  const before = store.records(ctx).length;
  G.sessionGone(ctx, Q, 'claude', []);
  assert.equal(store.records(ctx).length, before);
});

test('删会话：规划者被删 → 组空着（vacant），直属组员记进 orphans 并成为锚点', () => {
  const id = store.groupIdFor('claude', P);
  // 现在的规划者是 C1（上一条接任），删掉它
  const kids = F.childrenOf(ctx, C1);
  G.sessionGone(ctx, C1, 'claude', kids);
  const rec = store.recordById(ctx, id);
  assert.equal(rec.planner, null);
  assert.deepEqual(rec.orphans.map((o) => o.sid), [GC]);
  assert.ok(rec.roots.some((x) => x.sid === GC));
  assert.equal(rec.formerPlanners.at(-1).sid, C1);
  const v = G.groupById(ctx, id);
  assert.equal(v.planner.vacant, true);
  assert.ok(v.members.some((m) => m.sessionId === GC));
});

test('删会话：中间层组员被删 → 它的子会话改挂到它的父会话下（内核口）', () => {
  const Pm = 'aaaaaaaa-0000-4000-8000-000000000009';
  const M = 'cccccccc-0000-4000-8000-000000000009';
  const Mk = 'eeeeeeee-0000-4000-8000-000000000009';
  spawnLink(Pm, M, '中间层');
  spawnLink(M, Mk, '孙');
  reparents.length = 0;
  G._setKernelForTest({ dirOf: () => '', familyLink: (c, sid) => F.familyLink(c, sid), reparentChildren: (...a) => { reparents.push(a); return { moved: [Mk] }; }, hasReparent: () => true });
  G.sessionGone(ctx, M, 'claude', F.childrenOf(ctx, M));
  assert.equal(reparents.length, 1);
  assert.equal(reparents[0][1], M);
  assert.deepEqual({ agent: reparents[0][2].agent, sid: reparents[0][2].sid }, { agent: 'claude', sid: Pm });
  assert.equal(store.recordById(ctx, store.groupIdFor('claude', Pm)), null, '改挂成了就不用写记录');
});

test('长目标保留段落，规划者首条和看板一致，超长不开会话', async () => {
  const goal = '甲'.repeat(31995) + '\n  乙末';
  const sent = [];
  const deps = { callOp: async (_, name, args) => { sent.push(args.message); return { sessionId: 'agy-sess-0032' }; }, env: {} };
  const input = { path: space, goal, agent: 'agy' };
  assert.equal(await status(G.createGroup(ctx, { ...input, goal: goal + '超' }, deps)), 400);
  const r = await G.createGroup(ctx, input, deps);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].startsWith(goal + '\n\n'));
  assert.equal(G.boardOf(ctx, r.group.id).board.goal, goal);
});
