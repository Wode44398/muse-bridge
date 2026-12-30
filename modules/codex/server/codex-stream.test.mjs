import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { CodexAppServer } from './codex.mjs';
import { pathsFromText, pathsFromTool } from './agents/codex.mjs';
import { genEmit } from '@bridge/core/runtime/gen.mjs';
import { toolEvent } from './runtime/turn.mjs';

test('Astra model/Ultra and Fast reach App Server; disabling Fast overrides an inherited tier', async () => {
  const server = new CodexAppServer();
  const starts = [];
  server.ensureStarted = async () => {};
  server.request = async (method, params) => {
    if (method === 'thread/start') return { thread: { id: 'astra-thread' } };
    assert.equal(method, 'turn/start');
    starts.push(params);
    const id = `turn-${starts.length}`;
    setImmediate(() => server._handleNotification('turn/completed', {
      threadId: params.threadId, turnId: id, turn: { status: 'completed' },
    }));
    return { turn: { id } };
  };
  try {
    const first = await server.runTurn({ message: 'first', model: 'gpt-6-astra', effort: 'ultra', serviceTier: 'priority' });
    const second = await server.runTurn({ message: 'second', threadId: first.threadId, model: 'gpt-6-astra', effort: 'medium' });
    assert.equal(second.status, 'completed');
    assert.deepEqual(starts.map(({ threadId, model, effort, serviceTierForTurn }) => ({ threadId, model, effort, serviceTierForTurn })), [
      { threadId: 'astra-thread', model: 'gpt-6-astra', effort: 'ultra', serviceTierForTurn: 'priority' },
      { threadId: 'astra-thread', model: 'gpt-6-astra', effort: 'medium', serviceTierForTurn: 'default' },
    ]);
  } finally { server.shutdown(); }
});

test('Codex message phases and reasoning parts stay separated', () => {
  const server = new CodexAppServer();
  const seen = [];
  const turn = {
    turnId: 'turn-1',
    aborted: false,
    errorMsg: '',
    registerMessage: (id, phase) => seen.push(['register', id, phase]),
    emitMessage: (id, delta) => seen.push(['message', id, delta]),
    emitCompletedMessage: (id, text, phase) => seen.push(['completed-message', id, text, phase]),
    emitReasoning: (id, index, delta) => seen.push(['reasoning', id, index, delta]),
    emitCompletedReasoning: (id, index, text) => seen.push(['completed-reasoning', id, index, text]),
    finish: (status, error) => seen.push(['finish', status, error]),
  };
  server.turns.set('thread-1', turn);

  server._handleNotification('item/started', {
    threadId: 'thread-1', turnId: 'turn-1',
    item: { id: 'msg-progress', type: 'agentMessage', phase: 'commentary' },
  });
  server._handleNotification('item/agentMessage/delta', {
    threadId: 'thread-1', turnId: 'turn-1', itemId: 'msg-progress', delta: '正在检查',
  });
  server._handleNotification('item/reasoning/summaryTextDelta', {
    threadId: 'thread-1', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 1, delta: '定位原因',
  });
  server._handleNotification('item/completed', {
    threadId: 'thread-1', turnId: 'turn-1',
    item: { id: 'msg-final', type: 'agentMessage', phase: 'final_answer', text: '修复完成' },
  });
  server._handleNotification('turn/completed', {
    threadId: 'thread-1', turnId: 'turn-1', turn: { status: 'completed' },
  });

  assert.deepEqual(seen, [
    ['register', 'msg-progress', 'commentary'],
    ['message', 'msg-progress', '正在检查'],
    ['reasoning', 'reason-1', 1, '定位原因'],
    ['register', 'msg-final', 'final_answer'],
    ['completed-message', 'msg-final', '修复完成', 'final_answer'],
    ['finish', 'completed', ''],
  ]);
});

test('interrupted is a terminal status instead of a successful partial answer', () => {
  const server = new CodexAppServer();
  const terminal = [];
  server.turns.set('thread-2', {
    turnId: 'turn-2', aborted: true, errorMsg: '',
    finish: (status, error) => terminal.push({ status, error }),
  });
  server._handleNotification('turn/completed', {
    threadId: 'thread-2', turnId: 'turn-2', turn: { status: 'interrupted' },
  });
  assert.deepEqual(terminal, [{ status: 'interrupted', error: '' }]);
});

test('artifact discovery ignores command output and bare status-report paths', () => {
  const cwd = path.resolve('fixture-workspace');
  assert.deepEqual(pathsFromTool({
    kind: 'command', status: 'completed', output: 'README.md\nLICENSE.md\nC:\\repo\\report.pdf',
  }, cwd), []);
  assert.deepEqual(pathsFromTool({
    kind: 'file_change', status: 'completed', changes: [{ path: 'README.md' }],
  }, cwd), []);
  assert.deepEqual(pathsFromText('已修改 C:\\repo\\README.md，并检查了 LICENSE.md。', cwd, 'assistant_link'), []);

  assert.deepEqual(pathsFromText('交付物：[报告](out/report.pdf)', cwd, 'assistant_link'), [
    { path: path.resolve(cwd, 'out/report.pdf'), source: 'assistant_link' },
  ]);
});

test('buffer merging never combines distinct process items', () => {
  const gen = { events: [], subscribers: new Set() };
  genEmit(gen, { type: 'reasoning', itemId: 'r1', summaryIndex: 0, text: 'a' });
  genEmit(gen, { type: 'reasoning', itemId: 'r1', summaryIndex: 0, text: 'b' });
  genEmit(gen, { type: 'reasoning', itemId: 'r1', summaryIndex: 1, text: 'c' });
  genEmit(gen, { type: 'commentary', itemId: 'm1', text: 'd' });
  genEmit(gen, { type: 'commentary', itemId: 'm2', text: 'e' });

  assert.deepEqual(gen.events, [
    { type: 'reasoning', itemId: 'r1', summaryIndex: 0, text: 'ab' },
    { type: 'reasoning', itemId: 'r1', summaryIndex: 1, text: 'c' },
    { type: 'commentary', itemId: 'm1', text: 'd' },
    { type: 'commentary', itemId: 'm2', text: 'e' },
  ]);
});

test('toolEvent：命令带解析动作、耗时与目录；子 agent、看图、生图、审查、压缩各有形状', () => {
  const actions = [{ type: 'read', command: 'cat a.txt', name: 'a.txt', path: 'a.txt' }];
  assert.deepEqual(toolEvent({
    type: 'commandExecution', id: 'c1', status: 'completed', command: 'cat a.txt', cwd: 'C:\repo',
    aggregatedOutput: 'hi', exitCode: 0, durationMs: 42, commandActions: actions,
  }), { kind: 'command', id: 'c1', status: 'completed', command: 'cat a.txt', output: 'hi', exitCode: 0, commandActions: actions, durationMs: 42, cwd: 'C:\repo' });
  assert.deepEqual(toolEvent({
    type: 'collabAgentToolCall', id: 'k1', tool: 'spawnAgent', status: 'inProgress', senderThreadId: 's',
    receiverThreadIds: ['r1'], prompt: '去查', model: null, reasoningEffort: null, agentsStates: {},
  }), { kind: 'collab_agent', id: 'k1', status: 'inProgress', tool: 'spawnAgent', prompt: '去查', receiverThreadIds: ['r1'] });
  assert.deepEqual(toolEvent({ type: 'collabAgentToolCall', id: 'k2', tool: 'wait', status: 'completed' }).receiverThreadIds, []);
  assert.deepEqual(toolEvent({ type: 'subAgentActivity', id: 'sa', kind: 'started', agentThreadId: 'th', agentPath: '/root/a', model: null, reasoningEffort: null }),
    { kind: 'subagent', id: 'sa', agentThreadId: 'th', agentPath: '/root/a', activity: 'started' });
  assert.deepEqual(toolEvent({ type: 'imageView', id: 'iv', path: 'C:\a.png' }), { kind: 'image_view', id: 'iv', path: 'C:\a.png' });
  const gen = toolEvent({ type: 'imageGeneration', id: 'ig', status: 'completed', revisedPrompt: null, failure: null, generationId: null, result: 'A'.repeat(100), savedPath: 'C:\g.png' });
  assert.deepEqual(gen, { kind: 'image_generation', id: 'ig', status: 'completed', path: 'C:\g.png' }, '不带 base64 结果');
  assert.equal(toolEvent({ type: 'imageGeneration', id: 'ig2', status: 'generating', revisedPrompt: null, failure: null, generationId: null, fileId: 'f' }).path, null);
  const limit = { type: 'usageLimitExceeded', limitId: 'x', resetsAt: null };
  assert.deepEqual(toolEvent({ type: 'imageGeneration', id: 'ig3', status: 'failed', revisedPrompt: null, failure: limit, generationId: null, result: '' }).failure, limit, '没生成出来时带上原因');
  assert.deepEqual(toolEvent({ type: 'enteredReviewMode', id: 'r1', review: '当前改动' }), { kind: 'review', id: 'r1', phase: 'enter', review: '当前改动' });
  assert.deepEqual(toolEvent({ type: 'exitedReviewMode', id: 'r2', review: '没问题' }), { kind: 'review', id: 'r2', phase: 'exit', review: '没问题' });
  assert.deepEqual(toolEvent({ type: 'contextCompaction', id: 'cc' }), { kind: 'compaction', id: 'cc' });
  assert.equal(toolEvent({ type: 'sleep', id: 'z' }), null);
});

test('异步提问（delivery:async / questions）与 partial_answer 走 onMidMessage，不污染最终答复；中途插话 userMessage 去重同步', async () => {
  const server = new CodexAppServer();
  const events = [];
  server.ensureStarted = async () => {};
  let emitTurnId = null;
  server.request = async (method, params) => {
    if (method === 'thread/start') return { thread: { id: 'th-multi' } };
    assert.equal(method, 'turn/start');
    emitTurnId = 'turn-multi';
    return { turn: { id: emitTurnId } };
  };
  try {
    const p = server.runTurn({
      message: '做配音',
      onText: (d, m) => events.push(['text', m.itemId, d]),
      onCommentary: (d, m) => events.push(['commentary', m.itemId, d]),
      onMidMessage: (d, m) => events.push(['mid', m.itemId, d, m.delivery || null, m.phase || null, (m.questions || []).length, !!m.replace]),
      onSteer: (s) => events.push(['steer', s.id, s.text]),
      onTool: (t) => events.push(['tool', t.id, t.kind]),
    });
    await new Promise((r) => setImmediate(r));
    const notify = (method, params) => server._handleNotification(method, { threadId: 'th-multi', turnId: emitTurnId, ...params });
    // 首条 userMessage（开轮首句）不发 steer
    notify('item/completed', { item: { id: 'u0', type: 'userMessage', content: [{ type: 'text', text: '做配音' }] } });
    // 1. 异步提问（request_user_input_async）：带 phase:final_answer + delivery:async + questions
    notify('item/completed', {
      item: {
        id: 'call_async1', type: 'agentMessage', phase: 'final_answer', delivery: 'async',
        text: '你喜欢哪把声音？\n- Puck\n- Achird',
        questions: [{ title: '你喜欢哪把声音？', options: ['Puck', 'Achird'] }],
      },
    });
    // 2. 阶段答复（partial_answer）
    notify('item/started', { item: { id: 'm_part', type: 'agentMessage', phase: 'partial_answer' } });
    notify('item/agentMessage/delta', { itemId: 'm_part', delta: '已完成第一段' });
    // 3. 已由 ops.steer 广播过的 clientId：后续 App Server 推 userMessage 不重复发
    server.noteSteer('th-multi', 'st-known');
    notify('item/completed', { item: { id: 'u1', clientId: 'st-known', type: 'userMessage', content: [{ type: 'text', text: 'puck' }] } });
    // 4. 外部直接插话（没记过 clientId）：兜底发一次 onSteer，且 started + completed 不重复
    notify('item/started', { item: { id: 'u2', clientId: 'ext-1', type: 'userMessage', content: [{ type: 'text', text: '慢一点读' }] } });
    notify('item/completed', { item: { id: 'u2', clientId: 'ext-1', type: 'userMessage', content: [{ type: 'text', text: '慢一点读' }] } });
    // 5. 先出一条普通 final_answer，随后又跑了工具，再出真正最终答复：r.text 只保留最后一条最终答复
    notify('item/completed', { item: { id: 'm_early', type: 'agentMessage', phase: 'final_answer', text: '早期结论' } });
    notify('item/completed', { item: { id: 'cmd_1', type: 'commandExecution', status: 'completed', command: 'echo ok', exitCode: 0 } });
    notify('item/completed', { item: { id: 'm_last', type: 'agentMessage', phase: 'final_answer', text: '全片配音完成' } });
    notify('turn/completed', { turn: { status: 'completed' } });

    const r = await p;
    assert.equal(r.text, '全片配音完成', '中途异步提问、partial_answer 和被工具打断的旧回答都不污染最终答复');
    assert.deepEqual(events, [
      ['mid', 'call_async1', '你喜欢哪把声音？\n- Puck\n- Achird', 'async', 'final_answer', 1, false],
      ['mid', 'm_part', '已完成第一段', null, 'partial_answer', 0, false],
      ['steer', 'ext-1', '慢一点读'],
      ['text', 'm_early', '早期结论'],
      ['tool', 'cmd_1', 'command'],
      ['text', 'm_last', '全片配音完成'],
    ]);
  } finally { server.shutdown(); }
});

test('只有中途异步消息没有 final_answer 时，轮末用它兜底不误报「Codex 无输出」；genEmit 按 itemId 分开 text 与 mid-message', async () => {
  const server = new CodexAppServer();
  server.ensureStarted = async () => {};
  server.request = async (method) => (method === 'thread/start' ? { thread: { id: 'th-fb' } } : { turn: { id: 'turn-fb' } });
  try {
    const p = server.runTurn({ message: 'hi', onMidMessage: () => {} });
    await new Promise((r) => setImmediate(r));
    server._handleNotification('item/completed', {
      threadId: 'th-fb', turnId: 'turn-fb',
      item: { id: 'm1', type: 'agentMessage', phase: 'partial_answer', text: '仅阶段答复' },
    });
    server._handleNotification('turn/completed', { threadId: 'th-fb', turnId: 'turn-fb', turn: { status: 'completed' } });
    const r = await p;
    assert.equal(r.text, '仅阶段答复');
    assert.equal(r.errorMsg, '');
  } finally { server.shutdown(); }

  const gen = { events: [], subscribers: new Set() };
  genEmit(gen, { type: 'text', itemId: 'a1', text: '甲' });
  genEmit(gen, { type: 'text', itemId: 'a1', text: '乙' });
  genEmit(gen, { type: 'text', itemId: 'a2', text: '丙' });
  genEmit(gen, { type: 'mid-message', itemId: 'm1', text: '问', delivery: 'async' });
  genEmit(gen, { type: 'mid-message', itemId: 'm1', text: '题', delivery: 'async', questions: [{ title: '问题', options: ['A'] }] });
  assert.deepEqual(gen.events, [
    { type: 'text', itemId: 'a1', text: '甲乙' },
    { type: 'text', itemId: 'a2', text: '丙' },
    { type: 'mid-message', itemId: 'm1', text: '问', delivery: 'async' },
    { type: 'mid-message', itemId: 'm1', text: '题', delivery: 'async', questions: [{ title: '问题', options: ['A'] }] },
  ]);
});

test('压缩条目自己不带状态：按开始、完成两次通知标出来', () => {
  const server = new CodexAppServer(), seen = [];
  server.turns.set('t', { turnId: 'u', onTool: (e) => seen.push([e.kind, e.status]) });
  for (const m of ['item/started', 'item/completed']) server._handleNotification(m, { threadId: 't', turnId: 'u', item: { type: 'contextCompaction', id: 'c' } });
  assert.deepEqual(seen, [['compaction', 'inProgress'], ['compaction', 'completed']]);
});
