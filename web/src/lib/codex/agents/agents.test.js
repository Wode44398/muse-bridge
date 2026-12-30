import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTurn, applyEvent, turnFromHistory, turnSummary } from '../turns.js';
import { activityGroups, activitySummary, activeStep } from '../thread/activity.js';
import { agentLine, agentName, summaryLine } from '../thread/words.js';
import { agentPulse, agentState, agentsOfTurn, agentTree, stepText } from './view.js';
import { applyFeed, applySnapshot } from './feed.js';

const act = (id, activity, name, thread = name) => ({ type: 'tool', tool: { kind: 'subagent', id, activity, agentThreadId: 't-' + thread, agentPath: '/root/' + name } });
const item = (id, kind, name) => ({ type: 'subAgentActivity', id, kind, agentThreadId: 't-' + name, agentPath: '/root/' + name });

/* ---------------- 主对话里的活动 ---------------- */

test('启动、发消息、完成都有行；开始与结束各来一次只算一条，连着的消息合成一行', () => {
  const turn = newTurn({ live: true });
  for (const ev of [act('a', 'started', 'geo'), act('a', 'started', 'geo'), act('b', 'started', 'rig'),
    act('m1', 'interacted', 'geo'), act('m2', 'interacted', 'rig'), act('m2', 'interacted', 'rig'), act('m3', 'interacted', 'geo'),
    act('d', 'completed', 'geo'), act('x', 'interrupted', 'rig')]) applyEvent(turn, ev);
  assert.deepEqual(turn.rows.map((r) => [r.act, r.ids.length]), [['started', 1], ['started', 1], ['interacted', 3], ['completed', 1], ['interrupted', 1]]);
  assert.deepEqual(agentLine(turn.rows[0]), { verb: '已启动子智能体', obj: 'geo' });
  assert.deepEqual(agentLine(turn.rows[2]), { verb: '已向子智能体发送消息', obj: 'geo、rig' });
  assert.deepEqual(agentsOfTurn(turn), [{ id: 't-geo', path: '/root/geo' }, { id: 't-rig', path: '/root/rig' }]);
  assert.equal(agentPulse([turn, newTurn()]), 7);
  assert.equal(turnSummary(turn).agents, 2);
  assert.equal(summaryLine('done', turnSummary(turn)).text, '2 个子智能体');
});

test('子智能体在后台做完时，正在写的回答不被截断；主智能体自己又派活时照常归档', () => {
  const turn = newTurn({ live: true });
  applyEvent(turn, { type: 'text', itemId: 'm', text: '前半句' });
  applyEvent(turn, act('d', 'completed', 'geo'));
  applyEvent(turn, { type: 'text', itemId: 'm', text: '后半句' });
  assert.equal(turn.answer, '前半句后半句');
  assert.equal(turn.status, 'write');
  applyEvent(turn, act('a', 'started', 'rig'));
  assert.equal(turn.answer, '');
  assert.equal(turn.rows.find((r) => r.kind === 'mid').text, '前半句后半句');
});

test('历史与实时得到同样的行；做完的活动排在回答后面也不把回答挤进中途消息', () => {
  const turn = turnFromHistory({ id: 't', status: 'completed', items: [
    item('a', 'started', 'geo'), item('m1', 'interacted', 'geo'), item('m2', 'interacted', 'geo'),
    { type: 'agentMessage', id: 'f', phase: 'final_answer', text: '结论' }, item('d', 'completed', 'geo'),
  ] });
  assert.deepEqual(turn.rows.map((r) => r.act), ['started', 'interacted', 'completed']);
  assert.equal(turn.answer, '结论');
});

test('简略模式下活动与等待并进步骤组；老版协作工具仍各占一行', () => {
  const turn = newTurn({ live: true });
  applyEvent(turn, { type: 'tool', tool: { kind: 'command', id: 'c', command: 'ls', status: 'completed' } });
  applyEvent(turn, act('a', 'started', 'geo'));
  applyEvent(turn, { type: 'tool', tool: { kind: 'collab_agent', id: 'w', tool: 'wait', status: 'inProgress', receiverThreadIds: [] } });
  const [group, ...rest] = activityGroups(turn.rows, true);
  assert.equal(rest.length, 0);
  assert.equal(activitySummary(group.steps), '1 条命令 · 2 次子智能体协作');
  assert.deepEqual(activeStep(group.steps.at(-1)), ['等待子智能体', '']);
  applyEvent(turn, { type: 'tool', tool: { kind: 'collab_agent', id: 's', tool: 'spawnAgent', status: 'completed', prompt: '去查', receiverThreadIds: ['r'] } });
  assert.equal(activityGroups(turn.rows, true).length, 2);
});

/* ---------------- 名册 ---------------- */

test('名字、状态、正在做的那一步', () => {
  assert.equal(agentName({ path: '/root/geo/deep' }), 'deep');
  assert.equal(agentName({ nick: 'Hume' }), 'Hume');
  assert.equal(agentName({ path: '/root' }), '主智能体');
  assert.deepEqual(['running', 'waiting', 'error', 'stopped', 'done'].map((status) => agentState({ status })), ['run', 'wait', 'err', 'stop', 'ok']);
  assert.equal(agentState({ path: '/root/geo' }), '', '名册里没有它：不猜它在跑还是做完');
  assert.deepEqual(stepText({ type: 'commandExecution', id: 'c', command: 'npm test' }), ['正在运行', 'npm test']);
  assert.deepEqual(stepText({ type: 'fileChange', id: 'f', changes: [{ path: 'src/a.js', kind: 'update' }] }), ['正在编辑', 'a.js']);
  assert.deepEqual(stepText({ type: 'agentMessage', id: 'm' }), ['正在回答', '']);
  assert.deepEqual(stepText({ type: 'contextCompaction', id: 'x' }), ['正在压缩上下文', '']);
  assert.deepEqual(stepText(null), ['正在思考', '']);
});

test('名册按谁派的谁排；同级、上级收到的消息不算这一份派出的', () => {
  const list = [{ id: 'a', parentId: 'main' }, { id: 'b', parentId: 'main' }, { id: 'a1', parentId: 'a' }];
  assert.deepEqual(agentTree(list).map((x) => [x.id, x.depth]), [['a', 0], ['a1', 1], ['b', 0]]);
  const turn = newTurn();
  for (const [id, path] of [['x', '/root'], ['y', '/root/rig'], ['z', '/root/geo/deep']]) applyEvent(turn, { type: 'tool', tool: { kind: 'subagent', id, activity: 'interacted', agentThreadId: 't' + id, agentPath: path } });
  assert.deepEqual(agentsOfTurn(turn, '/root/geo'), [{ id: 'tz', path: '/root/geo/deep' }]);
});

/* ---------------- 转录 ---------------- */

const cmd = (id, more = {}) => ({ type: 'commandExecution', id, command: 'run ' + id, status: 'completed', exitCode: 0, commandActions: [], aggregatedOutput: 'out ' + id, ...more });
const snapshot = (turns, more = {}) => ({ type: 'snapshot', turns, nextCursor: null, running: false, ...more });

test('接到在跑的一轮：快照 + 进行中的条目 + 增量，和跑完后的历史一致', () => {
  const turns = applySnapshot([], snapshot([{ id: 't2', status: 'inProgress', items: [cmd('a')] }, { id: 't1', status: 'completed', items: [{ type: 'agentMessage', id: 'old', text: '上一轮' }] }], { running: true, turnId: 't2', startedAt: 5000 }));
  assert.deepEqual(turns.map((x) => [x.id, x.live]), [['t1', false], ['t2', true]]);
  assert.equal(turns[1].startedAt, 5000);
  for (const ev of [
    { type: 'item', turnId: 't2', done: false, item: cmd('b', { status: 'inProgress', exitCode: null, aggregatedOutput: '第一行\n' }) },
    { type: 'delta', itemId: 'b', field: 'output', delta: '第二行' },
    { type: 'item', turnId: 't2', done: false, item: { type: 'reasoning', id: 'r', summary: [] } },
    { type: 'delta', itemId: 'r', field: 'summary', part: 0, delta: '**想' },
    { type: 'delta', itemId: 'r', field: 'summary', part: 0, delta: '一想**' },
  ]) applyFeed(turns, ev);
  const live = turns[1];
  assert.equal(live.rows.find((r) => r.id === 'b').out, '第一行\n第二行');
  assert.equal(live.rows.find((r) => r.kind === 'think').text, '**想一想**');
  for (const ev of [
    { type: 'item', turnId: 't2', done: true, item: cmd('b', { aggregatedOutput: '第一行\n第二行' }) },
    { type: 'item', turnId: 't2', done: true, item: { type: 'reasoning', id: 'r', summary: ['**想一想**'] } },
    { type: 'item', turnId: 't2', done: false, item: { type: 'agentMessage', id: 'm', text: '' } },
    { type: 'delta', itemId: 'm', field: 'text', delta: '结' },
    { type: 'delta', itemId: 'm', field: 'text', delta: '论' },
  ]) applyFeed(turns, ev);
  assert.deepEqual([live.status, live.answer], ['write', '结论']);
  applyFeed(turns, { type: 'item', turnId: 't2', done: true, item: { type: 'agentMessage', id: 'm', text: '结论' } });
  applyFeed(turns, { type: 'turn-end', turnId: 't2', status: 'completed', completedAt: 9000 });
  assert.deepEqual([live.live, live.status, live.answer, live.endedAt], [false, 'done', '结论', 9000]);
  const past = turnFromHistory({ id: 't2', status: 'completed', items: [cmd('a'), cmd('b', { aggregatedOutput: '第一行\n第二行' }), { type: 'reasoning', id: 'r', summary: ['**想一想**'] }, { type: 'agentMessage', id: 'm', text: '结论' }] });
  assert.deepEqual(live.rows.map((r) => [r.kind, r.id, r.out || r.text]), past.rows.map((r) => [r.kind, r.id, r.out || r.text]));
});

test('重连再来一份快照：不重复，界面的 key 不变，翻出来的更早的轮留着', () => {
  let turns = applySnapshot([], snapshot([{ id: 't1', status: 'completed', items: [cmd('z')] }]));
  turns = [...applySnapshot([], snapshot([{ id: 't0', status: 'completed', items: [] }])), ...turns];
  const keys = turns.map((x) => x.key);
  const next = applySnapshot(turns, snapshot([{ id: 't1', status: 'inProgress', items: [cmd('z'), cmd('y')] }], { running: true, turnId: 't1' }));
  assert.deepEqual(next.map((x) => x.key), keys);
  assert.deepEqual(next[1].rows.map((r) => r.id), ['z', 'y']);
});

test('刚结束的那一轮补发的条目不另开一轮；又派了新任务才另起', () => {
  const turns = applySnapshot([], snapshot([{ id: 't1', status: 'completed', items: [cmd('a')] }]));
  applyFeed(turns, { type: 'item', turnId: 't1', done: true, item: cmd('a') });
  applyFeed(turns, { type: 'item', turnId: '', done: true, item: cmd('a') });
  assert.deepEqual([turns.length, turns[0].rows.length, turns[0].live], [1, 1, false]);
  applyFeed(turns, { type: 'turn', turnId: 't2', startedAt: 1 });
  applyFeed(turns, { type: 'turn-end', turnId: 't2', status: 'failed', error: '断了', completedAt: 2 });
  assert.deepEqual([turns.length, turns[1].status, turns[1].error.message], [2, 'error', '断了']);
});

test('回答归进记录之后的新文字照样当场显示，不等整轮结束', () => {
  const turns = [];
  const msg = (id, text, done) => ({ type: 'item', turnId: 't', done, item: { type: 'agentMessage', id, text } });
  for (const ev of [{ type: 'turn', turnId: 't', startedAt: 1 }, msg('a', '先说一段', true), { type: 'item', turnId: 't', done: false, item: cmd('b', { status: 'inProgress' }) }, msg('c', '', false), { type: 'delta', itemId: 'c', field: 'text', delta: '结论' }]) applyFeed(turns, ev);
  assert.equal(turns[0].answer, '结论');
  assert.equal(turns[0].shown, -1);
});

test('读历史的那一会儿里来的事件补发一遍：不重复、不串轮、不丢结束状态', () => {
  const say = (id, text) => ({ type: 'agentMessage', id, text });
  const done = (turnId, item) => ({ type: 'item', turnId, done: true, item });
  // 历史里已经有「一段话 A、命令 B」，又各补发一次
  let turns = applySnapshot([], snapshot([{ id: 't1', status: 'inProgress', items: [say('a', '话'), cmd('b')] }], { running: true, turnId: 't1' }));
  for (const it of [say('a', '话'), cmd('b')]) applyFeed(turns, done('t1', it));
  assert.deepEqual([turns[0].rows.map((r) => r.id), turns[0].answer], [['mid:a', 'b'], '']);
  // 补发的是上一轮的回答，当前已经是下一轮；再早的、这一页里没有的轮不要
  turns = applySnapshot([], snapshot([{ id: 't2', status: 'inProgress', items: [] }, { id: 't1', status: 'completed', items: [say('x', '前'), say('y', '后')] }], { running: true, turnId: 't2' }));
  applyFeed(turns, done('t1', say('y', '后')));
  applyFeed(turns, done('t0', say('z', '更早')));
  assert.deepEqual(turns.map((x) => x.answer), ['前\n\n后', '']);
  // 读历史时还在跑，读完已经结束
  turns = applySnapshot([], snapshot([{ id: 't3', status: 'inProgress', items: [cmd('b')] }]));
  applyFeed(turns, { type: 'turn-end', turnId: 't3', status: 'failed', error: '断了', completedAt: 7 });
  assert.deepEqual([turns[0].status, turns[0].error.message, turns[0].endedAt], ['error', '断了', 7]);
});

test('开头没标阶段、写到一半才知道是进度说明的，不留在回答里', () => {
  const turns = [];
  applyFeed(turns, { type: 'turn', turnId: 't', startedAt: 1 });
  applyFeed(turns, { type: 'item', turnId: 't', done: false, item: { type: 'agentMessage', id: 'm', text: '先看看' } });
  applyFeed(turns, { type: 'item', turnId: 't', done: true, item: { type: 'agentMessage', id: 'm', text: '先看看', phase: 'commentary' } });
  assert.equal(turns[0].answer, '');
  assert.deepEqual(turns[0].rows.map((r) => [r.kind, r.text]), [['say', '先看看']]);
});

test('子智能体压缩上下文：完成那条事件到了才算压完', () => {
  const turns = applySnapshot([], snapshot([{ id: 't', status: 'inProgress', items: [] }], { running: true, turnId: 't' }));
  const states = [false, true].map((done) => { applyFeed(turns, { type: 'item', turnId: 't', done, item: { type: 'contextCompaction', id: 'c' } }); return turns[0].rows.map((r) => r.status).join(); });
  assert.deepEqual(states, ['run', 'ok']);
});
