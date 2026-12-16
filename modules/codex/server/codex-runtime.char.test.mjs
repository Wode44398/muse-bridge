// codex app-server 运行时的特征基准：通知 → 回调映射、工具事件映射、中断状态机、进程退出时在跑轮的收尾、
// JSON-RPC 收发路由。只打桩 request / 直接喂通知，不起真进程；拆分 codex.mjs 前后都必须原样通过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CodexAppServer, runTurn as moduleRunTurn } from './codex.mjs';

// 打桩的 App Server：记下每个请求；turn/start 返回固定 turn id，通知由测试手动喂。
function stubServer({ threadId = 'thread-a', turnId = 'turn-a', onRequest } = {}) {
  const server = new CodexAppServer();
  const calls = [];
  server.ensureStarted = async () => {};
  server.request = async (method, params) => {
    calls.push({ method, params });
    if (onRequest) {
      const out = await onRequest(method, params);
      if (out !== undefined) return out;
    }
    if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: params.threadId || threadId } };
    if (method === 'turn/start') return { turn: { id: turnId } };
    if (method === 'thread/delete') return {};
    throw new Error('unexpected ' + method);
  };
  const raw = [];
  server._requestRaw = async (method, params) => { raw.push({ method, params }); return {}; };
  const emit = (method, params = {}) => server._handleNotification(method, { threadId, turnId, ...params });
  const started = () => new Promise((resolve) => {
    const poll = () => (calls.some((c) => c.method === 'turn/start') ? setImmediate(resolve) : setImmediate(poll));
    poll();
  });
  return { server, calls, raw, emit, started };
}

function recorder() {
  const seen = [];
  return {
    seen,
    callbacks: {
      onText: (d, meta) => seen.push(['text', d, meta]),
      onCommentary: (d, meta) => seen.push(['commentary', d, meta]),
      onThinking: (d, meta) => seen.push(['thinking', d, meta]),
      onTool: (t) => seen.push(['tool', t]),
      onSession: (id) => seen.push(['session', id]),
      onUsage: (u) => seen.push(['usage', u.usedPercent]),
    },
  };
}

test('通知 → 回调：正文、过程说明、推理分段、补全尾巴、用量与最终结果', async () => {
  const { server, emit, started } = stubServer();
  const rec = recorder();
  try {
    const pending = server.runTurn({ message: 'hi', ...rec.callbacks });
    await started();
    emit('item/started', { item: { id: 'm-c', type: 'agentMessage', phase: 'commentary' } });
    emit('item/agentMessage/delta', { itemId: 'm-c', delta: '看一下' });
    emit('item/agentMessage/delta', { itemId: 'm-f', delta: '答' });
    emit('item/agentMessage/delta', { itemId: 'm-f', delta: '' });
    emit('item/agentMessage/delta', { itemId: 'm-f', delta: '案', turnId: 'other-turn' });
    emit('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 2, delta: '想' });
    emit('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: '零' });
    emit('item/completed', { item: { id: 'r1', type: 'reasoning', summary: ['零号', '', '想法'] } });
    emit('item/completed', { item: { id: 'm-f', type: 'agentMessage', phase: 'final_answer', text: '答案完整' } });
    emit('item/completed', { item: { id: 'm-x', type: 'agentMessage', text: '另一段' } });
    emit('item/completed', { item: { id: 'm-y', type: 'agentMessage', text: '不相干' } });
    emit('thread/tokenUsage/updated', { tokenUsage: { modelContextWindow: 1000, last: { totalTokens: 250, inputTokens: 200, cachedInputTokens: 10, outputTokens: 50, reasoningOutputTokens: 5 } } });
    emit('error', { willRetry: true, error: { message: '会重试' } });
    emit('turn/completed', { turn: { status: 'completed' } });
    const r = await pending;
    assert.deepEqual(rec.seen, [
      ['session', 'thread-a'],
      ['commentary', '看一下', { itemId: 'm-c', phase: 'commentary' }],
      ['text', '答', { itemId: 'm-f', phase: 'final_answer' }],
      ['thinking', '想', { itemId: 'r1', summaryIndex: 2 }],
      ['thinking', '零', { itemId: 'r1', summaryIndex: 0 }],
      ['thinking', '号', { itemId: 'r1', summaryIndex: 0 }],
      ['thinking', '法', { itemId: 'r1', summaryIndex: 2 }],
      ['text', '案完整', { itemId: 'm-f', phase: 'final_answer' }],
      ['text', '另一段', { itemId: 'm-x', phase: 'final_answer' }],
      ['text', '不相干', { itemId: 'm-y', phase: 'final_answer' }],
      ['usage', 25],
    ]);
    assert.equal(r.text, '答案完整另一段不相干');
    assert.equal(r.threadId, 'thread-a');
    assert.equal(r.status, 'completed');
    assert.equal(r.isError, false);
    assert.equal(r.errorMsg, '');
    assert.deepEqual(r.usage, { input_tokens: 200, cached_input_tokens: 10, output_tokens: 50, reasoning_output_tokens: 5, total_tokens: 250 });
    assert.equal(r.contextUsage.usedPercent, 25);
    assert.equal(server.turns.size, 0);
  } finally { server.shutdown(); }
});

test('工具事件映射：各种 item 的 started / completed 形状，未知类型不发', async () => {
  const { server, emit, started } = stubServer();
  const rec = recorder();
  try {
    const pending = server.runTurn({ message: 'tools', onTool: rec.callbacks.onTool });
    await started();
    const items = [
      { type: 'commandExecution', id: 'c1', status: 'inProgress', command: 'ls', aggregatedOutput: null, exitCode: null, cwd: 'x' },
      { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: 'hi' }] },
      { type: 'dynamicToolCall', id: 'd1', status: 'completed', tool: 'echo', namespace: null, success: true, contentItems: [{ type: 'inputText', text: 'x' }] },
      { type: 'dynamicToolCall', id: 'd2', status: 'failed', tool: 'echo', namespace: 'ns', success: false },
      { type: 'mcpToolCall', id: 'p1', status: 'completed', server: 's', tool: 't', arguments: { a: 1 }, result: { ok: 1 }, error: null },
      { type: 'webSearch', id: 'w1', query: 'q', action: { type: 'search' } },
      { type: 'plan', id: 'pl1', text: '1. 做' },
      { type: 'userMessage', id: 'u1' },
      { type: 'agentMessage', id: 'a1', text: '' },
    ];
    emit('item/started', { item: items[0] });
    for (const item of items) emit('item/completed', { item });
    emit('item/completed', {});
    emit('turn/completed', { turn: { status: 'completed' } });
    await pending;
    assert.deepEqual(rec.seen.map(([, t]) => t), [
      { kind: 'command', id: 'c1', status: 'inProgress', command: 'ls', output: null, exitCode: null, commandActions: [], durationMs: null, cwd: 'x' },
      { kind: 'command', id: 'c1', status: 'inProgress', command: 'ls', output: null, exitCode: null, commandActions: [], durationMs: null, cwd: 'x' },
      { kind: 'file_change', id: 'f1', status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: 'hi' }] },
      { kind: 'dynamic_tool', id: 'd1', status: 'completed', tool: 'echo', namespace: null, success: true, contentItems: [{ type: 'inputText', text: 'x' }] },
      { kind: 'dynamic_tool', id: 'd2', status: 'failed', tool: 'echo', namespace: 'ns', success: false, contentItems: [] },
      { kind: 'mcp', id: 'p1', status: 'completed', server: 's', tool: 't', arguments: { a: 1 }, result: { ok: 1 }, error: null },
      { kind: 'web_search', id: 'w1', query: 'q', action: { type: 'search' } },
      { kind: 'todo', id: 'pl1', text: '1. 做' },
    ]);
  } finally { server.shutdown(); }
});

test('thread/start 与 turn/start 参数：沙箱、审批、模型、effort 白名单、Fast、图片只收存在的文件', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bridge-codex-char-'));
  const img = path.join(dir, 'a.png');
  writeFileSync(img, 'x');
  const { server, calls, emit, started } = stubServer();
  try {
    const pending = server.runTurn({
      message: 42, model: 'gpt-x', effort: 'bogus', cwd: dir, sandbox: 'read-only', ephemeral: true,
      images: [img, path.join(dir, 'missing.png'), 7],
    });
    await started();
    emit('turn/completed', { turn: { status: 'completed' } });
    const r = await pending;
    assert.equal(r.errorMsg, 'Codex 无输出');
    assert.equal(r.isError, false);
    assert.deepEqual(calls[0], { method: 'thread/start', params: { cwd: dir, sandbox: 'read-only', approvalPolicy: 'never', model: 'gpt-x', ephemeral: true } });
    assert.deepEqual(calls[1], { method: 'turn/start', params: {
      threadId: 'thread-a', input: [{ type: 'text', text: '42' }, { type: 'localImage', path: img }],
      cwd: dir, approvalPolicy: 'never', model: 'gpt-x', serviceTierForTurn: 'default',
    } });
    assert.ok(server.loadedThreads.has('thread-a'));

    // 已加载的 thread 不再 resume；cwd 不存在退回家目录
    calls.length = 0;
    const again = server.runTurn({ message: 'b', threadId: 'thread-a', cwd: path.join(dir, 'nope'), effort: 'high', serviceTier: 'priority' });
    await started();
    emit('item/agentMessage/delta', { itemId: 'm', delta: 'ok' });
    emit('turn/completed', { turn: { status: 'completed' } });
    await again;
    assert.deepEqual(calls.map((c) => c.method), ['turn/start']);
    assert.equal(calls[0].params.cwd, os.homedir());
    assert.equal(calls[0].params.effort, 'high');
    assert.equal(calls[0].params.serviceTierForTurn, 'priority');
    // 已加载的线程换了沙箱档：turn/start 上覆盖（没配沙箱的 Windows 上 workspace-write 照 Codex 建线程时的做法给只读）
    assert.deepEqual(calls[0].params.sandboxPolicy, process.platform === 'win32' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite' });
    // 档没变就不带
    calls.length = 0;
    const third = server.runTurn({ message: 'c', threadId: 'thread-a', cwd: dir });
    await started();
    emit('item/agentMessage/delta', { itemId: 'm2', delta: 'ok' });
    emit('turn/completed', { turn: { status: 'completed' } });
    await third;
    assert.equal(Object.hasOwn(calls[0].params, 'sandboxPolicy'), false);
  } finally { server.shutdown(); rmSync(dir, { recursive: true, force: true }); }
});

test('未加载的旧 thread 走 thread/resume；返回没有 id 时报错', async () => {
  const { server, calls, emit, started } = stubServer({ threadId: 'old-thread' });
  try {
    const pending = server.runTurn({ message: 'x', threadId: 'old-thread' });
    await started();
    emit('turn/completed', { turn: { status: 'completed' } });
    await pending;
    assert.equal(calls[0].method, 'thread/resume');
    assert.equal(calls[0].params.threadId, 'old-thread');
  } finally { server.shutdown(); }

  const bad = stubServer({ onRequest: (method) => (method === 'thread/start' ? {} : undefined) });
  try {
    await assert.rejects(bad.server.runTurn({ message: 'x' }), /未返回 thread id/);
  } finally { bad.server.shutdown(); }
});

test('turn/start 失败、未返回 turn id、同一 thread 并发：失败收尾', async () => {
  const failing = stubServer({ onRequest: (method) => { if (method === 'turn/start') throw new Error('拒绝开轮'); } });
  try {
    const r = await failing.server.runTurn({ message: 'x' });
    assert.deepEqual({ status: r.status, isError: r.isError, errorMsg: r.errorMsg }, { status: 'failed', isError: true, errorMsg: '拒绝开轮' });
    assert.equal(failing.server.turns.size, 0);
  } finally { failing.server.shutdown(); }

  const noId = stubServer({ onRequest: (method) => (method === 'turn/start' ? { turn: {} } : undefined) });
  try {
    const r = await noId.server.runTurn({ message: 'x' });
    assert.equal(r.status, 'failed');
    assert.equal(r.errorMsg, 'Codex App Server 未返回 turn id');
  } finally { noId.server.shutdown(); }

  const busy = stubServer();
  try {
    const first = busy.server.runTurn({ message: 'a' });
    await busy.started();
    await assert.rejects(busy.server.runTurn({ message: 'b', threadId: 'thread-a' }), /已有任务正在执行/);
    busy.emit('turn/completed', { turn: { status: 'failed', error: { message: '上游 500' } } });
    const r = await first;
    assert.deepEqual({ status: r.status, isError: r.isError, errorMsg: r.errorMsg }, { status: 'failed', isError: true, errorMsg: '上游 500' });
  } finally { busy.server.shutdown(); }
});

test('失败轮：error 通知（不重试）作为错误说明；没有说明时给兜底文案', async () => {
  const a = stubServer();
  try {
    const pending = a.server.runTurn({ message: 'x' });
    await a.started();
    a.emit('error', { willRetry: false, error: { message: '额度用完' } });
    a.emit('turn/completed', { turn: { status: 'failed' } });
    const r = await pending;
    assert.equal(r.errorMsg, 'Codex turn failed');
  } finally { a.server.shutdown(); }

  const b = stubServer();
  try {
    const pending = b.server.runTurn({ message: 'x' });
    await b.started();
    b.emit('error', { willRetry: false, error: '字符串错误' });
    b.emit('turn/completed', { turn: { status: 'weird' } });
    const r = await pending;
    assert.deepEqual({ status: r.status, isError: r.isError, errorMsg: r.errorMsg }, { status: 'completed', isError: false, errorMsg: '字符串错误' });
  } finally { b.server.shutdown(); }
});

test('中断状态机：开轮前已中止、拿到 turn id 后中止、开轮途中中止、服务端自行中断', async () => {
  // 调用前就中止：不发任何请求
  const pre = stubServer();
  try {
    const ac = new AbortController(); ac.abort();
    const r = await pre.server.runTurn({ message: 'x', threadId: 't0', signal: ac.signal });
    assert.deepEqual(r, { text: '', threadId: 't0', status: 'interrupted', isError: false, errorMsg: '', usage: null });
    assert.equal(pre.calls.length, 0);
  } finally { pre.server.shutdown(); }

  // 拿到 turn id 后中止：发 turn/interrupt，等服务端的 interrupted 收尾
  const mid = stubServer();
  try {
    const ac = new AbortController();
    const pending = mid.server.runTurn({ message: 'x', signal: ac.signal });
    await mid.started();
    mid.emit('item/agentMessage/delta', { itemId: 'm', delta: '半截' });
    ac.abort();
    assert.deepEqual(mid.raw, [{ method: 'turn/interrupt', params: { threadId: 'thread-a', turnId: 'turn-a' } }]);
    assert.equal(mid.server.turns.size, 1);
    mid.emit('turn/completed', { turn: { status: 'interrupted' } });
    const r = await pending;
    assert.deepEqual({ status: r.status, isError: r.isError, errorMsg: r.errorMsg, text: r.text }, { status: 'interrupted', isError: false, errorMsg: '', text: '半截' });
  } finally { mid.server.shutdown(); }

  // turn/start 还没返回时中止：返回后补发 turn/interrupt
  let release;
  const early = stubServer({ onRequest: (method) => (method === 'turn/start' ? new Promise((r) => { release = r; }) : undefined) });
  try {
    const ac = new AbortController();
    const pending = early.server.runTurn({ message: 'x', signal: ac.signal });
    await early.started();
    ac.abort();
    assert.deepEqual(early.raw, []);
    release({ turn: { id: 'turn-late' } });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(early.raw, [{ method: 'turn/interrupt', params: { threadId: 'thread-a', turnId: 'turn-late' } }]);
    early.server._handleNotification('turn/completed', { threadId: 'thread-a', turnId: 'turn-late', turn: { status: 'interrupted' } });
    assert.equal((await pending).status, 'interrupted');
  } finally { early.server.shutdown(); }

  // 没人中止、服务端报 interrupted：带「已中断」说明
  const self = stubServer();
  try {
    const pending = self.server.runTurn({ message: 'x' });
    await self.started();
    self.emit('turn/completed', { turn: { status: 'interrupted' } });
    const r = await pending;
    assert.deepEqual({ status: r.status, errorMsg: r.errorMsg }, { status: 'interrupted', errorMsg: 'Codex 已中断' });
  } finally { self.server.shutdown(); }
});

test('中断后服务端一直不回：15 秒宽限后以 interrupted 收尾', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = stubServer();
  try {
    const ac = new AbortController();
    const pending = s.server.runTurn({ message: 'x', signal: ac.signal });
    await s.started();
    ac.abort();
    t.mock.timers.tick(14_999);
    assert.equal(s.server.turns.size, 1);
    t.mock.timers.tick(1);
    const r = await pending;
    assert.equal(r.status, 'interrupted');
    assert.equal(s.server.turns.size, 0);
  } finally { s.server.shutdown(); }
});

test('看门狗：timeoutMs 到点发 turn/interrupt 并以 timed_out 收尾', async () => {
  const s = stubServer();
  try {
    const pending = s.server.runTurn({ message: 'x', timeoutMs: 30 });
    const r = await pending;
    assert.equal(r.status, 'timed_out');
    assert.equal(r.isError, true);
    assert.match(r.errorMsg, /Codex 超时（0 秒）/);
    assert.deepEqual(s.raw, [{ method: 'turn/interrupt', params: { threadId: 'thread-a', turnId: 'turn-a' } }]);
  } finally { s.server.shutdown(); }
});

test('进程退出：在跑的轮以 failed 收尾、挂起请求被拒、已加载表清空；不是当前进程的退出不理', async () => {
  const s = stubServer();
  const writes = [];
  const fakeProc = { stdin: { writable: true, write: (line) => writes.push(JSON.parse(line)), end() {} }, kill() {} };
  try {
    const pending = s.server.runTurn({ message: 'x' });
    await s.started();
    s.emit('item/agentMessage/delta', { itemId: 'm', delta: '写了一半' });
    s.server.proc = fakeProc;
    s.server.ready = true;
    delete s.server._requestRaw; // 用真的 _requestRaw，看挂起请求怎么被拒
    const raw = s.server._requestRaw('thread/read', { threadId: 'thread-a' }, 60_000);
    assert.deepEqual(writes, [{ method: 'thread/read', id: 1, params: { threadId: 'thread-a' } }]);
    s.server._handleExit({}, '别的进程');
    assert.equal(s.server.turns.size, 1);
    s.server._handleExit(fakeProc, 'Codex App Server 已退出（1）：boom');
    await assert.rejects(raw, /已退出（1）：boom/);
    const r = await pending;
    assert.deepEqual({ status: r.status, isError: r.isError, errorMsg: r.errorMsg, text: r.text },
      { status: 'failed', isError: true, errorMsg: 'Codex App Server 已退出（1）：boom', text: '写了一半' });
    assert.equal(s.server.proc, null);
    assert.equal(s.server.ready, false);
    assert.equal(s.server.loadedThreads.size, 0);
    assert.equal(s.server.turns.size, 0);
    assert.equal(s.server.pending.size, 0);
  } finally { s.server.shutdown(); }
});

test('JSON-RPC 收发：结果与错误按 id 路由，坏行与无主回复忽略', async () => {
  const server = new CodexAppServer();
  const writes = [];
  server.proc = { stdin: { writable: true, write: (line) => writes.push(JSON.parse(line)), end() {} }, kill() {} };
  try {
    const ok = server._requestRaw('a/b', { x: 1 });
    const bad = server._requestRaw('c/d', {});
    server._handleLine('not json');
    server._handleLine('');
    server._handleLine(JSON.stringify({ id: 99, result: {} }));
    server._handleLine(JSON.stringify({ id: 1, result: { fine: true } }));
    server._handleLine(JSON.stringify({ id: 2, error: { code: -32600, message: '参数不对' } }));
    assert.deepEqual(await ok, { fine: true });
    await assert.rejects(bad, /参数不对/);
    assert.deepEqual(writes.map((w) => [w.id, w.method]), [[1, 'a/b'], [2, 'c/d']]);
    server.proc = null;
    await assert.rejects(server._requestRaw('e/f', {}), /未运行/);
  } finally { server.shutdown(); }
});

test('服务端请求：没有处理器时按类型回安全默认，不让 Codex 挂住', () => {
  const server = new CodexAppServer();
  const writes = [];
  server.proc = { stdin: { writable: true, write: (line) => writes.push(JSON.parse(line)), end() {} }, kill() {} };
  try {
    server._handleLine(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 't' } }));
    assert.deepEqual(writes, [{ id: 0, result: { decision: 'decline' } }]);
  } finally { server.proc = null; server.shutdown(); }
});

test('deleteThread：在跑时拒绝；删完从已加载表移除', async () => {
  const s = stubServer();
  try {
    const pending = s.server.runTurn({ message: 'x' });
    await s.started();
    await assert.rejects(s.server.deleteThread('thread-a'), /仍在执行/);
    s.emit('turn/completed', { turn: { status: 'completed' } });
    await pending;
    assert.equal(await s.server.deleteThread(''), false);
    assert.equal(await s.server.deleteThread('thread-a'), true);
    assert.equal(s.calls.at(-1).method, 'thread/delete');
    assert.equal(s.server.loadedThreads.has('thread-a'), false);
  } finally { s.server.shutdown(); }
});

test('模块级 runTurn：已中止的信号直接返回 interrupted，不拉起进程', async () => {
  const ac = new AbortController(); ac.abort();
  const r = await moduleRunTurn({ message: 'x', threadId: 'keep', signal: ac.signal });
  assert.equal(r.status, 'interrupted');
  assert.equal(r.threadId, 'keep');
});
