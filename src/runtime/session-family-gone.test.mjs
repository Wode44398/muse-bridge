// 会话没了之后父子表的收尾（runtime/session-family/gone.mjs）：清哪些、给谁发事件、改挂走的不误报；人工「移出」只摘一条。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-gone-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { busTap } = await import('./bus.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const M = 'dddddddd-0000-4000-8000-0000000000d1';
const C1 = 'cccccccc-0000-4000-8000-0000000000c1';
const X = 'far-sess-0001';   // 没有驱动的那一家（扩展停用了）

let ctx, off, seen;
const mk = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'family-gone-'));
  return { kind: 'admin', key: 'kg' + Math.random().toString(16).slice(2, 8), dataDir: dir, cwd: dir, agents: ['claude'], claudeProjects: path.join(dir, 'claude-projects.json') };
};
const listen = (key) => {
  const got = [];
  return [got, busTap((k, ev) => { if (k === key && ev.type === 'family') got.push(ev); })];
};
const gone = () => seen.filter((e) => e.gone).map(({ sessionId, child, title, agent }) => ({ sessionId, child, title, agent }));
beforeEach(() => {
  off?.();
  F._resetFamily();
  F.setGroupHooks(null);
  ctx = mk();
  [seen, off] = listen(ctx.key);
});

test('inFamily：作为子、作为父都算；agent 对不上、别的身份、没在表里的不算', () => {
  F.addLink(ctx, X, { parent: M, title: 'x', agent: 'far' });
  F.addLink(ctx, C1, { parent: X, title: 'c', parentAgent: 'far' });
  assert.equal(F.inFamily(ctx, X, 'far'), true);
  assert.equal(F.inFamily(ctx, X, 'claude'), false);
  assert.equal(F.inFamily(ctx, M, 'claude'), true, '只作为父出现');
  assert.equal(F.inFamily(ctx, M, 'far'), false);
  assert.equal(F.inFamily(ctx, C1), true, '不写 agent = claude');
  assert.equal(F.inFamily(ctx, A, 'claude'), false);
  assert.equal(F.inFamily(mk(), X, 'far'), false, '别的身份的表');
  assert.equal(F.inFamily({ key: 'none' }, X, 'far'), false);
});

test('sessionGone：作为子、作为父的链接都清，各发一条带 gone 的事件；第二次不再发', () => {
  F.addLink(ctx, M, { parent: A, title: '中间' });
  F.addLink(ctx, X, { parent: M, title: '外家', agent: 'far' });
  F.addLink(ctx, C1, { parent: A, title: '不相干' });
  seen.length = 0;
  assert.equal(F.sessionGone(ctx, M, { agent: 'claude' }).cleared, 2);
  assert.equal(F.familyLink(ctx, M), null);
  assert.equal(F.familyLink(ctx, X), null);
  assert.ok(F.familyLink(ctx, C1), '不相干的不动');
  assert.deepEqual(gone(), [
    { sessionId: A, child: M, title: '中间', agent: 'claude' },
    { sessionId: M, child: X, title: '外家', agent: 'far' },
  ]);
  seen.length = 0;
  assert.equal(F.sessionGone(ctx, M, { agent: 'claude' }).cleared, 0);
  assert.deepEqual(seen, []);
});

test('sessionGone：孩子被工作组钩子改挂走的，不替它报没了', () => {
  F.addLink(ctx, M, { parent: A, title: '中间' });
  F.addLink(ctx, C1, { parent: M, title: '孩子' });
  F.setGroupHooks({ gone: (c, sid) => { F.reparentChildren(c, sid, { agent: 'claude', sid: A, title: 'a' }, { moveInbox: false }); } });
  seen.length = 0;
  F.sessionGone(ctx, M, { agent: 'claude' });
  assert.equal(F.familyLink(ctx, C1).parent, A);
  assert.deepEqual(gone().map((e) => e.child), [M]);
});

test('removeFromTree：那一家没有驱动也能移出；只摘它自己那条，它的孩子与收件箱不动；不在表里的回失败', () => {
  F.addLink(ctx, X, { parent: A, title: '外家', agent: 'far' });
  F.addLink(ctx, C1, { parent: X, title: '孙', parentAgent: 'far' });
  F._inbox(ctx.key, A);
  F.familyTurnEnded(ctx, { sessionId: C1, done: true, events: [{ type: 'done', result: '孙的汇报' }], family: { origin: { kind: 'spawn', from: [X] } } });
  const before = JSON.stringify([F._inbox(ctx.key, X), F._inbox(ctx.key, A)]);
  assert.ok(F._inbox(ctx.key, X).length, '前提：它的收件箱里有东西');
  seen.length = 0;
  assert.deepEqual(F.removeFromTree(ctx, X), { ok: true });
  assert.equal(F.familyLink(ctx, X), null);
  assert.equal(F.familyLink(ctx, C1).parent, X, '孩子仍挂在它下面');
  assert.equal(JSON.stringify([F._inbox(ctx.key, X), F._inbox(ctx.key, A)]), before);
  assert.deepEqual(gone(), [{ sessionId: A, child: X, title: '外家', agent: 'far' }]);
  assert.equal(F.removeFromTree(ctx, X).ok, false, '再移一次：已经不在了');
  assert.equal(F.removeFromTree(mk(), C1).ok, false, '别的身份移不动');
  for (const id of ['constructor', '__proto__', '', undefined]) assert.equal(F.removeFromTree(ctx, id).ok, false);
  assert.ok(F.familyLink(ctx, C1));
});

test('sessionGone 通知自己另存一份父子表的那几家：清掉了才说、说的是哪家的哪个会话；会话所属的那家不回头通知', async () => {
  const told = [];
  F._setDriverForTest('far', { agent: 'far', live: () => [], peerGone: (c, sid, agent) => { told.push([c.key, sid, agent]); } });
  F.addLink(ctx, M, { parent: X, title: '外家开的', parentAgent: 'far' });
  F.sessionGone(ctx, M, { agent: 'claude' });
  assert.deepEqual(told, [[ctx.key, M, 'claude']]);
  F.sessionGone(ctx, M, { agent: 'claude' });
  assert.equal(told.length, 1, '已经清过：不再通知');
  F.addLink(ctx, X, { parent: A, title: '外家', agent: 'far' });
  F.sessionGone(ctx, X, { agent: 'far' });
  assert.equal(told.length, 1, '那一家自己删的，不再告诉它一遍');
});

test('sessionGone：对方那一侧同步抛错、异步失败都不影响这边清表与发事件', async () => {
  const stray = [];
  const onStray = (e) => stray.push(e);
  process.on('unhandledRejection', onStray);
  try {
    F._setDriverForTest('far', { agent: 'far', live: () => [], peerGone: () => { throw new Error('同步'); } });
    F._setDriverForTest('farther', { agent: 'farther', live: () => [], peerGone: async () => { throw new Error('异步'); } });
    F.addLink(ctx, M, { parent: A, title: '中间' });
    seen.length = 0;
    assert.deepEqual(F.sessionGone(ctx, M, { agent: 'claude' }), { cleared: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(gone().map((e) => e.child), [M]);
    assert.deepEqual(stray, []);
  } finally { process.off('unhandledRejection', onStray); }
});
