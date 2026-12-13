// 「Claude 发起新会话」那一段怎么分（lib/sessionFamily/startCards.js）：
//   提议态四种情形（单张 offer、多张提议、部分已开始、全部已开始）各进哪张卡、组头怎么说；
//   没卡的调用对得上开出来的会话就进派出卡，对不上是工具行；带 proposal_id 的那次不重复；先后；派出卡的行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardOf, splitStart, headKind, outRowsOf } from './startCards.js';

const tool = (id, input = {}) => ({ id, input });
const own = (id, status = 'pending', o = {}) => ({ id, kind: 'own', status, title: id, ...o });
const offer = (id, status = 'pending', o = {}) => ({ id, kind: 'offer', status, title: id, qid: 'q', ...o });
const E = (id, p = null, link = null, input = {}) => ({ tool: tool(id, input), p, link });
const ids = (list) => list.map((e) => e.tool.id);

test('单张 offer：待选时只有提议卡，组头问「要不要单独开」；留在这里做 / 没作答 / 被停下 / 忽略的退回工具行', () => {
  const s = splitStart([E('t1', offer('task_00000001'))]);
  assert.deepEqual(s.cards.map((p) => p.id), ['task_00000001']);
  assert.deepEqual([s.outs.length, s.before.length, s.after.length], [0, 0, 0]);
  assert.equal(headKind(s.cards), 'ask');
  for (const st of ['kept_here', 'unanswered', 'superseded', 'dismissed']) {
    const r = splitStart([E('t1', offer('task_00000001', st))]);
    assert.deepEqual([r.cards.length, r.outs.length, ids(r.before)], [0, 0, ['t1']], st);
    assert.equal(cardOf(offer('x', st)), false);
  }
  // 选了新会话、等补说明：仍在提议卡里（进行中），组头是「新会话」
  assert.equal(headKind(splitStart([E('t1', offer('task_00000001', 'accepted'))]).cards), 'one');
  // 补说明的那次（带 proposal_id）开成了：卡进派出卡，那次调用不再是工具行
  const done = splitStart([E('t1', offer('task_00000001', 'started', { child: 'c1' })), E('t2', null, null, { proposal_id: 'task_00000001' })]);
  assert.deepEqual([done.cards.length, ids(done.outs), done.before.length, done.after.length], [0, ['t1'], 0, 0]);
});

test('多张提议：都在提议卡里，组头数张数；部分已开始：已开始的进派出卡，提议卡只剩没开始的、组头按剩下的算', () => {
  const all = splitStart([E('t1', own('task_00000001')), E('t2', own('task_00000002')), E('t3', own('task_00000003'))]);
  assert.equal(all.cards.length, 3);
  assert.equal(all.outs.length, 0);
  assert.equal(headKind(all.cards), 'count');
  const part = splitStart([E('t1', own('task_00000001', 'started', { child: 'c1' })), E('t2', own('task_00000002')), E('t3', own('task_00000003', 'started', { child: 'c3' }))]);
  assert.deepEqual(ids(part.outs), ['t1', 't3']);
  assert.deepEqual(part.cards.map((p) => p.id), ['task_00000002']);
  assert.equal(headKind(part.cards), 'one', '剩一张：组头是「新会话」');
  // 剩两张还是数张数；结束了的（已忽略 / 已过期 / 没能开始）留在提议卡里
  const part2 = splitStart([E('t1', own('task_00000001', 'started', { child: 'c1' })), E('t2', own('task_00000002', 'dismissed')), E('t3', own('task_00000003', 'expired'))]);
  assert.deepEqual(part2.cards.map((p) => p.status), ['dismissed', 'expired']);
  assert.equal(headKind(part2.cards), 'count');
});

test('全部已开始：只剩派出卡，提议卡没有了；「直接开始」档自动开的别家会话（peer 卡）也进派出卡', () => {
  const s = splitStart([E('t1', own('task_00000001', 'started', { child: 'c1' })), E('t2', { id: 'peer:t2', kind: 'peer', status: 'started', child: 'a2', agent: 'agy', title: '录演示' })]);
  assert.deepEqual([s.cards.length, ids(s.outs)], [0, ['t1', 't2']]);
  // 还在开（没拿到 id）的 peer 卡：留在提议卡里画「正在开始…」
  const starting = splitStart([E('t2', { id: 'peer:t2', kind: 'peer', status: 'starting', child: '', agent: 'agy' })]);
  assert.deepEqual([starting.cards.length, starting.outs.length], [1, 0]);
  assert.equal(headKind([]), 'one');
});

test('没卡的调用：对得上开出来的会话进派出卡，对不上是工具行；工具行按卡组的位置分前后', () => {
  const s = splitStart([
    E('t0'),                                            // 没卡、没链接：卡组之前的工具行
    E('t1', null, { agent: 'claude', child: 'c1', title: '写测试' }),   // 用户明说开的、对上了：派出
    E('t2', own('task_00000002')),                      // 提议卡
    E('t3'),                                            // 卡组之后的工具行
    E('t4', null, { agent: 'codex', child: '', title: '审接口' }),   // 链接还没拿到会话 id：工具行
  ]);
  assert.deepEqual([ids(s.before), ids(s.outs), s.cards.map((p) => p.id), ids(s.after)], [['t0'], ['t1'], ['task_00000002'], ['t3', 't4']]);
  // 一张卡都没有、也没有派出：全是卡组之前的工具行
  const rows = splitStart([E('t0'), E('t1')]);
  assert.deepEqual([ids(rows.before), rows.after.length], [['t0', 't1'], 0]);
  assert.deepEqual(splitStart(null).cards, []);
});

test('派出卡的行：Claude 自己的子会话 / 别家的会话 / 对上的链接，标题用侧栏名字优先，状态提示取页面给的', () => {
  const outs = [
    E('t1', own('task_00000001', 'started', { child: 'c1', title: '卡上的标题' })),
    E('t2', { id: 'peer:t2', kind: 'peer', status: 'started', child: 'a2', agent: 'agy', title: '录演示' }),
    E('t3', null, { agent: 'codex', child: 'x3', title: '审接口' }),
    E('t4', null, { child: 'c4', title: '没写是哪一家' }),
  ];
  const rows = outRowsOf(outs, {
    titleOf: (id, fb) => (id === 'c1' ? '侧栏里改过的名字' : fb),
    busyOf: (agent, id) => id === 'a2' || id === 'c1',
    pendingOf: (agent, id) => agent === 'claude' && id === 'c1',
  });
  assert.deepEqual(rows, [
    { agent: 'claude', sessionId: 'c1', title: '侧栏里改过的名字', hint: { busy: true, pending: true } },
    { agent: 'agy', sessionId: 'a2', title: '录演示', hint: { busy: true, pending: false } },
    { agent: 'codex', sessionId: 'x3', title: '审接口', hint: { busy: false, pending: false } },
    { agent: 'claude', sessionId: 'c4', title: '没写是哪一家', hint: { busy: false, pending: false } },
  ]);
  assert.deepEqual(outRowsOf(null), []);
});
