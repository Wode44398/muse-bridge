import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSuggestion, sampleReply } from './prediction.mjs';
import { startHarness } from '../testing/app-server-harness.mjs';
import { mockText } from '../testing/mock-responses.mjs';

const text = JSON.stringify({ suggestion: '  再举一个例子  ' });
test('只接受简短、单行的消息，忽略命令、无建议及格式错误的响应', () => {
  assert.equal(parseSuggestion(text), '再举一个例子');
  for (const x of [null, '无', 'null', '{}', '[]', '{"suggestion":true}']) assert.equal(parseSuggestion(x), '');
  for (const suggestion of ['', 'a\nb', '!ls', '/plan', '<tag>', 'a'.repeat(121), 'a\u202eb']) {
    assert.equal(parseSuggestion(JSON.stringify({ suggestion })), '');
  }
});

test('同一轮跨窗口去重，下一轮独立，过期和失败时静默放弃', async () => {
  const gen = { sessionId: 's', turnId: 'a' };
  let calls = 0;
  const server = {
    loadedThreads: new Set(), turns: new Map(),
    async request(method, params) {
      calls++;
      assert.equal(method, 'thread/sample');
      assert.equal(params.threadId, 's');
      assert.equal(params.disableMcp, true);
      if (params.expectedTurnId === 'c') throw new Error('unsupported');
      return { sourceTurnId: 'a', text };
    },
  };
  assert.equal(await sampleReply(server, gen), '');
  server.loadedThreads.add('s');
  server.turns.set('s', {});
  assert.equal(await sampleReply(server, gen), '');
  assert.equal(calls, 0);
  server.turns.clear();
  assert.deepEqual(await Promise.all([sampleReply(server, gen), sampleReply(server, gen)]), ['再举一个例子', '再举一个例子']);
  assert.equal(calls, 1);
  for (const turnId of ['b', 'c']) {
    const next = { ...gen, turnId };
    assert.equal(await sampleReply(server, next), '');
    assert.equal(await sampleReply(server, next), '');
  }
  assert.equal(calls, 3);
});

test('真 app-server 采样后，原线程的消息与轮数完全不变', {
  skip: process.env.BRIDGE_CODEX_IT !== '1', timeout: 60_000,
}, async () => {
  const h = await startHarness({ script: body => ({
    items: [mockText(JSON.stringify(body.input).includes('只预测一个自然') ? text : '示例一')],
  }) });
  try {
    const { client } = h;
    const result = await client.runTurn({ cwd: h.workDir, sandbox: 'read-only', model: 'mock-model', message: '举例说明' });
    assert.equal(result.status, 'completed', result.errorMsg);
    const threadId = result.threadId;
    const read = async () => (await client.request('thread/read', { threadId, includeTurns: true })).thread.turns;
    const before = await read();
    const gen = { sessionId: threadId, turnId: before.at(-1).id };
    assert.equal(await sampleReply(client, gen), '再举一个例子');
    assert.deepEqual(await read(), before);
    assert.equal(h.mock.posts().length, 2);
  } finally { await h.cleanup(); }
});
