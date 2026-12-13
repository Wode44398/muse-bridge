// 整分支审查第二批（内核）：层数协议（G-修）、S5 晚到的会话（发起方收件箱在内核这边时照旧补登）、L（父标题按发起方那一家问）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from '../collab/spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-g2-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const C1 = 'cccccccc-0000-4000-8000-0000000000c1';
const C2 = 'cccccccc-0000-4000-8000-0000000000c2';
const E = 'eeeeeeee-0000-4000-8000-00000000000e';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let dir, ctx, n = 0, reqs;
const dimFake = () => ({
  agent: 'dimensio', label: 'dimensio', live: () => [], caps: { ownInbox: true, steer: true, idRe: /^[A-Za-z0-9_-]{8,100}$/ }, available: () => true,
  state: () => 'idle', title: () => 'dim 那边的标题', deliver: async () => ({ ok: true, how: 'woke' }), note: async () => ({ ok: true }), childState: async () => {},
  spawn: async (c, req) => { reqs.push(req); return { ok: true, id: 'dddddddd-0000-4000-8000-0000000000d9' }; },
});
const agyFake = (spawn) => ({
  agent: 'agy', label: 'Antigravity', live: () => [], caps: { steer: true, idRe: /^agy-[0-9]+$/ }, available: () => true,
  state: () => 'idle', title: () => '', deliver: async () => ({ ok: true, how: 'woke' }), spawn,
});

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-g2-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'g2-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'agy', 'dimensio'], allowDimensio: true };
  reqs = [];
  setQueueReplayer(async (rq) => {
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('层数协议：harness 报发起会话在第 2 层开 Claude 会话 → 这个会话算第 3 层（记在链接上）；maxDepth 3 时它再往下开被拒', async () => {
  F._setDriverForTest('dimensio', dimFake());
  F._setDriverForTest('agy', agyFake(async () => ({ ok: true, id: 'agy-1' })));
  const r = await F.spawnFromForeign(ctx, { kind: 'admin', user: null }, { parent: E, parentTitle: 'dim 父', title: 'Claude 干活', prompt: 'p', depth: 2 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(F.familyLink(ctx, r.id).depth, 3, '对方报的层数比这边算的大：记下新会话的层数');
  const deep = await F.openSessionFor(ctx, null, { agent: 'claude', sid: r.id, cwd: dir }, { agent: 'agy', title: '再派一层', prompt: 'p' });
  assert.deepEqual([deep.ok, deep.code], [false, 'depth']);
  assert.match(deep.reason, /最多 3 层，你已经在第 3 层/);
  // 不报层数（或报的不比这边大）：不记
  const r2 = await F.spawnFromForeign(ctx, { kind: 'admin', user: null }, { parent: E, title: 'Claude 2', prompt: 'p' });
  assert.equal(F.familyLink(ctx, r2.id).depth, undefined);
});

test('层数协议：bridge 里 C1→C2 再开 dimensio → 驱动收到 req.depth === 3；沿链往上带 depth 的链接给候选', async () => {
  F._setDriverForTest('dimensio', dimFake());
  F.addLink(ctx, C2, { parent: C1, title: 'c2' });
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: C2, cwd: dir }, { agent: 'dimensio', title: '给 dim', prompt: 'p' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(reqs[0].depth, 3);
  // C2 的父链上有一条记着 depth 5 的：C2 自己算第 6 层
  F._resetFamily(); F._setDriverForTest('dimensio', dimFake()); reqs = [];
  F.addLink(ctx, C1, { parent: E, title: 'c1', parentAgent: 'dimensio', depth: 5 });
  F.addLink(ctx, C2, { parent: C1, title: 'c2' });
  const r3 = await F.openSessionFor(ctx, null, { agent: 'claude', sid: C2, cwd: dir }, { agent: 'dimensio', title: '给 dim', prompt: 'p' });
  assert.deepEqual([r3.ok, r3.code], [false, 'depth'], '第 6 层（> 3）');
});

test('S5：发起方收件箱在内核这边（Claude）——老口等超时之后晚到的会话照旧补登（停也不停）', async () => {
  let req = null;
  const stopped = [];
  F._setDriverForTest('agy', { ...agyFake(async (c, q) => { req = q; return { ok: true, id: null, pending: true }; }), stop: async (c, s) => { stopped.push(s); return { ok: true }; } });
  F._setOpenForeignTimes({ waitFinal: 30 });
  const r = await F.spawnChild(ctx, C1, { title: '慢的', prompt: 'p', background: 'b', agent: 'agy' });
  assert.equal(r.ok, false);
  req.onSession('agy-7');
  assert.equal(F.familyLink(ctx, 'agy-7')?.parent, C1);
  assert.deepEqual(stopped, []);
});

test('L：开别家会话时父会话的标题按发起方那一家问（从没往来过的 dimensio 会话不再被当成 Claude）', async () => {
  F._setDriverForTest('dimensio', dimFake());
  let seen = null;
  F._setDriverForTest('agy', agyFake(async (c, q) => { seen = q; return { ok: true, id: 'agy-2' }; }));
  const r = await F.openSessionFor(ctx, null, { agent: 'dimensio', sid: E, cwd: dir }, { agent: 'agy', title: 't', prompt: 'p' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(seen.parent.title, 'dim 那边的标题');
  await wait(1);
});
