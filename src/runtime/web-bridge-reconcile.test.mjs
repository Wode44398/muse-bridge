// Web Bridge 对账：哪些会话算「已结束」、刚用过的先不收、设备不认新参数时什么都不发。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(tmpdir(), 'wb-rec-'));
process.env.BRIDGE_DATA_ROOT = tmp;
after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const { reconcileDevice, sessionEnded, _setDriverLookup, _resetReconcile } = await import('./web-bridge-reconcile.mjs');
const { setArchived, _resetArchiveCache } = await import('./session-archive.mjs');

const ctx = { key: 'admin', kind: 'admin', dataDir: tmp };
const ARCH = '11111111-2222-4333-8444-555555555555';
const LIVE = new Set(['alive', ARCH, 'fresh-gone-not']);
_setDriverLookup(async (by) => {
  if (by === 'claude' || by === 'codex') return { exists: (_c, sid) => LIVE.has(sid) };
  if (by === 'dimensio') return { exists: async () => undefined };   // 实例没起：没结论
  if (by === 'boom') return { exists: () => { throw new Error('x'); } };
  return null;
});
after(() => { _resetReconcile(); _resetArchiveCache(); });

const HOUR = 3_600_000;
const row = (by, session, extra = {}) => ({ key: `${by}:${session}`, by, session, title: '', tabs: 1, adopted: 0, idleMs: HOUR, busy: false, ...extra });

test('会话算不算结束：删了算、归档的 Claude 会话算；查不到结论、没有驱动、没有会话 id 都不算', async () => {
  setArchived(ctx, [ARCH], true);
  assert.equal(await sessionEnded(ctx, 'claude', 'alive'), false);
  assert.equal(await sessionEnded(ctx, 'claude', 'deleted'), true);
  assert.equal(await sessionEnded(ctx, 'claude', ARCH), true);
  assert.equal(await sessionEnded(ctx, 'codex', ARCH), false, '归档记录只属于 Claude 分页');
  assert.equal(await sessionEnded(ctx, 'dimensio', 'whatever'), false);
  assert.equal(await sessionEnded(ctx, 'boom', 'whatever'), false);
  assert.equal(await sessionEnded(ctx, 'legacy', '123'), false);
  assert.equal(await sessionEnded(ctx, 'claude', '-'), false);
  assert.equal(await sessionEnded(ctx, 'claude', ''), false);
});

test('对账：只收已结束、没在用、且不是刚用过的会话', async () => {
  const sent = [];
  const send = async (op, args) => {
    sent.push({ op, args });
    if (args.owners) return { browsers: [
      { id: 'b1', owners: [row('claude', 'alive'), row('claude', 'deleted'), row('claude', ARCH), row('codex', 'gone-busy', { busy: true }), row('codex', 'gone-fresh', { idleMs: 60_000 })] },
      { id: 'b2', owners: [row('claude', 'deleted'), row('dimensio', 'x'), row('legacy', '77'), row('agent', '-')] },
    ] };
    return { released: 1 };
  };
  const r = await reconcileDevice(ctx, send);
  assert.deepEqual(r.released.sort(), [`claude:${ARCH}`, 'claude:deleted']);
  assert.equal(r.fresh, 1, '刚用过的那个留到下一次');
  assert.deepEqual(sent.map((x) => Object.keys(x.args)[0]), ['owners', 'release']);
  assert.deepEqual(sent[1].args.release.sort(), [`claude:${ARCH}`, 'claude:deleted']);
});

test('老客户端（browsers 结果里没有 owners）/ 没有要收的：不发 release', async () => {
  for (const reply of [{ browsers: [{ id: 'b1', label: 'Edge' }] }, { browsers: [{ id: 'b1', owners: [row('claude', 'alive')] }] }, {}]) {
    const sent = [];
    const r = await reconcileDevice(ctx, async (op, args) => { sent.push(args); return reply; });
    assert.deepEqual(r, { released: [], fresh: 0 });
    assert.equal(sent.length, 1);
  }
});
