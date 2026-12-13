// agy 的 chat.send（协作第 3 期 S0-c）：whenBusy=steer 插不进去、路由改成排队时，回 queued 并说明原因（审查记录「缺的测试」第一条）。
// 只测 agent-ops 这一层：路由用打桩的 internalRequest 顶替，gen 表里放一个在跑的轮。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-ops-send-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = tmp;

const { agyAgentOps } = await import('./agent-ops.mjs');
const { agyGenKey } = await import('./presence.mjs');
const { tryStartGen, clearCurrentGenIfMatches } = await import('@bridge/core/runtime/gen.mjs');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

class OpError extends Error { constructor(code, message) { super(message); this.code = code; } }
const SID = '0a1b2c3d-0000-4000-8000-0000000000aa';

test('在跑时 whenBusy=steer：请求体带 steer；路由插进去回 steered，插不进去改成排队回 queued（并说明原因）', async () => {
  const ctx = { key: 'admin', kind: 'admin', agyDir: path.join(tmp, 'agy') };
  const g = { sessionId: SID, done: false, events: [], abort: new AbortController() };
  assert.ok(tryStartGen(agyGenKey('admin'), g).ok);
  try {
    const bodies = [];
    let reply = { status: 200, json: { queued: true } };
    const kit = { OpError, routeError: () => 'x', internalRequest: async (identity, method, url, body) => { bodies.push(body); return reply; } };
    const q = await agyAgentOps.send(ctx, { sessionId: SID, message: '插一句', whenBusy: 'steer' }, { identity: { kind: 'admin' } }, kit);
    assert.equal(bodies[0].steer, true);
    assert.equal(bodies[0].queue, undefined);
    assert.equal(q.status, 'queued');
    assert.match(q.note, /插不进去，已改成排队/);
    reply = { status: 200, json: { steered: true } };
    const s = await agyAgentOps.send(ctx, { sessionId: SID, message: '再插一句', whenBusy: 'steer' }, { identity: { kind: 'admin' } }, kit);
    assert.equal(s.status, 'steered');
    // 默认（queue）：带 queue、不带 steer，说明里没有「插不进去」
    reply = { status: 200, json: { queued: true } };
    const d = await agyAgentOps.send(ctx, { sessionId: SID, message: '排队' }, { identity: { kind: 'admin' } }, kit);
    assert.deepEqual([bodies[2].queue, bodies[2].steer], [true, undefined]);
    assert.doesNotMatch(d.note, /插不进去/);
  } finally { clearCurrentGenIfMatches(agyGenKey('admin'), g); }
});
