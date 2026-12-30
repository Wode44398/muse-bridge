// node --test web/src/lib/palette/approve.test.js
// 命令面板里原地批准：行上写的是哪张卡，批的就得是哪张；只能用户本人答的卡在面板里只给「打开」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { needOf, canApprove, pickApproval, answerId } from './approve.js';

const row = (need) => ({ st: 'need', need });
const cards = [{ id: 'q1', kind: 'approval' }, { id: 'q2', kind: 'approval' }];

test('needOf：标签种类照旧；卡号与「仅限本人」有才带', () => {
  assert.deepEqual(needOf({ kind: 'permission', text: 'git push', mono: true }), { kind: 'approve', what: 'git push', mono: true });
  assert.deepEqual(needOf({ kind: 'question', text: '用哪个？' }), { kind: 'question', what: '用哪个？', mono: false });
  assert.deepEqual(needOf(null), { kind: 'other', what: '', mono: false });
  assert.deepEqual(needOf({ kind: 'permission', text: 'x', id: 'q2' }), { kind: 'approve', what: 'x', mono: false, id: 'q2' });
  assert.deepEqual(needOf({ kind: 'permission', text: 'x', userOnly: true }), { kind: 'approve', what: 'x', mono: false, userOnly: true });
});

test('canApprove：普通审批卡给「批准 / 拒绝」；仅限本人的、提问、不在等的不给', () => {
  assert.equal(canApprove(row({ kind: 'approve', what: 'x' })), true);
  assert.equal(canApprove(row({ kind: 'approve', what: 'x', id: 'q1' })), true);
  assert.equal(canApprove(row({ kind: 'approve', what: 'x', userOnly: true })), false);
  assert.equal(canApprove(row({ kind: 'question', what: 'x' })), false);
  assert.equal(canApprove({ st: 'run', need: null }), false);
});

test('pickApproval：有卡号只认那一张，那张已经不在就不碰别的；没有卡号（旧服务端）取第一张', () => {
  assert.equal(pickApproval(cards, { id: 'q2' }).id, 'q2');
  assert.equal(pickApproval(cards, { id: 'q9' }), null);
  assert.equal(pickApproval([{ id: 'p', kind: 'plan' }, ...cards], {}).id, 'q1');
  assert.equal(pickApproval(cards, { userOnly: true }), null, '行上是仅限本人的卡：不拿别的卡顶替');
  assert.equal(pickApproval([], {}), null);
  assert.equal(pickApproval(null, null), null);
});

test('answerId：Antigravity 的编号各进程各数各的，带上会话；别家原样', () => {
  assert.equal(answerId({ agent: 'agy', id: 'S1' }, { id: '3' }), 'S1:3');
  assert.equal(answerId({ agent: 'claude', id: 'S1' }, { id: 'q1' }), 'q1');
});
