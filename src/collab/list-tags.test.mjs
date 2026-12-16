// 会话列表里的工作组标记（list-tags.mjs，维护者 12-15：协作空间里的会话不许先显示成父子会话树）：
// 在组里的会话带 collab（组号、角色、组摘要只挂第一条）；归档组的会话标成藏；这一家不参与的空间不标；没有协作空间时一条都不标。
// 真的父子表（session-family addLink）+ 调用台账 + 协作空间登记，在临时数据目录里推（同 groups/derive.test.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-list-tags-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../runtime/session-family.mjs');
const C = await import('./calls.mjs');
const S = await import('./spaces.mjs');
const { registerCollabDriver } = await import('./drivers.mjs');
const { _setTitleResolver } = await import('./claude-driver.mjs');
const G = await import('./groups.mjs');
const store = await import('./groups/store.mjs');
const { listTags, tagSessions, slimGroup } = await import('./list-tags.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async (ctx, sid) => 'T' + sid.slice(0, 4));
const space = path.join(tmp, 'work', 'space');
const other = path.join(tmp, 'work', 'other');
for (const d of [space, other]) mkdirSync(d, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude', 'agy'], configDir: path.join(tmp, 'cfg') };

const agyState = new Map();
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', live: () => [], projects: () => [], available: () => true,
  caps: { steer: true, stop: true, idRe: /^agy-sess-[0-9]{4}$/ },
  state: (c, sid) => agyState.get(sid) || 'idle', title: () => '', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
});

const P = 'aaaaaaaa-0000-4000-8000-000000000001';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const A1 = 'agy-sess-0001';
const Q = 'bbbbbbbb-0000-4000-8000-000000000001';
const Q1 = 'bbbbbbbb-0000-4000-8000-000000000002';
const X = 'dddddddd-0000-4000-8000-000000000001';

function spawnLink(parent, child, { agent = 'claude', parentAgent = 'claude', title = '', ws = space } = {}) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: parentAgent, sid: parent }, to: { agent, sid: child, title }, brief: { title, text: 't' }, ws, state: 'running' });
  F.addLink(ctx, child, { parent, title, kind: 'fresh', agent, parentAgent, call: c.id });
  G.invalidateGroups(ctx);
  return c;
}

test('一个协作空间都没有：一条都不标，列表原样', () => {
  spawnLink(P, C1, { title: '审接口契约' });
  assert.equal(listTags(ctx, 'claude', [P, C1]), null);
  const list = [{ id: P }, { id: C1 }];
  assert.equal(tagSessions(ctx, 'claude', list), list);
});

test('在组里的会话带组号与角色；组摘要只挂在这份响应里这个组的第一条上；不在组里的不标；列表里的对象不被就地改', () => {
  S.setSpace(ctx, { path: space, on: true });
  spawnLink(P, A1, { agent: 'agy', title: '录演示' });
  const gid = store.groupIdFor('claude', P);
  agyState.set(A1, 'working');
  const list = [{ id: X, title: '普通' }, { id: C1, title: '组员' }, { id: P, title: '规划者' }];
  const out = tagSessions(ctx, 'claude', list);
  assert.notEqual(out, list);
  assert.equal(out[0], list[0], '不在组里的那条原样（同一个对象）');
  assert.equal(list[1].collab, undefined, '原来的对象没被改');
  assert.deepEqual([out[1].collab.gid, out[1].collab.role, !!out[1].collab.group], [gid, 'member', true], '组摘要挂在第一条上（组员先出现）');
  assert.deepEqual(out[2].collab, { gid, role: 'planner' }, '同一个组后面的只带组号与角色');
  const g = out[1].collab.group;
  assert.equal(g.id, gid);
  assert.equal(g.spaceName, 'space');
  assert.equal(g.spaceAgents, null, '参与名单没定 = 全部参与');
  assert.equal(g.counts.working, 0, '「此刻在干活」抹掉');
  assert.equal(g.members.find((m) => m.agent === 'agy').live, undefined, '在干活的成员不带 live');
  assert.equal(g.planner.wake, undefined);
  // 别家那一页：agy 会话按 sessionId 认
  const agy = tagSessions(ctx, 'agy', [{ sessionId: A1 }], (s) => s.sessionId);
  assert.deepEqual([agy[0].collab.gid, agy[0].collab.role], [gid, 'member']);
  agyState.delete(A1);
});

test('归档的组：会话标成藏（不带摘要）；此刻在跑的归档组照常带摘要', () => {
  const gid = store.groupIdFor('claude', P);
  store.upsertRecord(ctx, gid, (r) => { r.archived = true; r.archivedAt = Date.now(); }, { space, planner: { agent: 'claude', sid: P } });
  G.invalidateGroups(ctx);
  assert.deepEqual(listTags(ctx, 'claude', [P, C1]).get(P), { gid, shelved: true });
  agyState.set(A1, 'working');
  G.invalidateGroups(ctx);
  const t = listTags(ctx, 'claude', [P]).get(P);
  assert.deepEqual([t.gid, t.role, t.group.archived, t.group.active], [gid, 'planner', true, true]);
  agyState.delete(A1);
  store.upsertRecord(ctx, gid, (r) => { r.archived = false; });
  G.invalidateGroups(ctx);
});

test('这一家不参与那个协作空间：不标（这一页上那个文件夹与没开协作完全相同）；快照访客不标', () => {
  S.setSpace(ctx, { path: space, on: true, agents: ['claude'] });
  G.invalidateGroups(ctx);
  assert.equal(listTags(ctx, 'agy', [A1]), null);
  assert.ok(listTags(ctx, 'claude', [P]).get(P).group.spaceAgents.includes('claude'));
  assert.equal(listTags({ ...ctx, snap: true }, 'claude', [P]), null);
  S.setSpace(ctx, { path: space, on: true, agents: null });
  G.invalidateGroups(ctx);
});

test('slimGroup：调用结局的原文去掉、状态与时刻留着', () => {
  const v = { id: 'grp_00000001', space: 'E:\\w\\media', counts: { sent: 1, reported: 1, working: 2 }, planner: { ref: 'claude:x', wake: true, waiting: 3 },
    members: [{ ref: 'agy:a', live: 'working', call: { state: 'running', endedAt: 0, result: 'x' } }, { ref: 'agy:b', live: 'gone', call: { state: 'done', endedAt: 5, result: '很长的结论' } }] };
  const s = slimGroup(v, { agents: ['claude', 'agy'] });
  assert.deepEqual([s.counts.working, s.planner.wake, s.planner.waiting, s.spaceName, s.spaceAgents], [0, undefined, 0, 'media', ['claude', 'agy']]);
  assert.deepEqual(s.members, [{ ref: 'agy:a', call: { state: 'running', endedAt: 0, result: '' } }, { ref: 'agy:b', live: 'gone', call: { state: 'done', endedAt: 5, result: '' } }]);
  assert.equal(slimGroup(null), null);
});
