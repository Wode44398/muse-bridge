import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeRateLimits, normalizeContextUsage, turnUsageMeter } from './codex-usage.mjs';
import { streamCallbacks } from './agents/codex/stream.mjs';
import { CodexAppServer } from './codex.mjs';
import { appendTurn, loadConversation } from './codex-history.mjs';

test('本轮统计从最近一次调用起算，跳过重复通知，计数器重置时续算', () => {
  const measure = turnUsageMeter(1000);
  const u = { total: { totalTokens: 90100, outputTokens: 9020 }, last: { totalTokens: 100, outputTokens: 20 } };
  assert.deepEqual(measure(u, 2000), { totalTokens: 100, outputTokens: 20, elapsedMs: 1000 });
  assert.equal(measure(u, 4000).elapsedMs, 1000);
  const next = { total: { totalTokens: 90500, outputTokens: 9100 }, last: { totalTokens: 60, outputTokens: 5 } };
  assert.deepEqual(measure(next, 6000), { totalTokens: 500, outputTokens: 100, elapsedMs: 5000 });
  assert.deepEqual(measure({ total: next.last, last: next.last }, 7000), { totalTokens: 560, outputTokens: 105, elapsedMs: 6000 });
  assert.deepEqual(turnUsageMeter(1000)({ last: { totalTokens: 12 } }, 1100), { totalTokens: 12, outputTokens: null, elapsedMs: 100 });
});

test('用量事件自带独立快照，旧线程和错误轮次不计入，窗口仍显示最近一次调用', () => {
  const server = new CodexAppServer(), events = [];
  const { callbacks } = streamCallbacks({ send: ev => events.push(ev), gen: { sessionId: 'a', startedAt: Date.now() - 1000 } });
  server.turns.set('a', { ...callbacks, turnId: 't' });
  const report = (turnId, n) => server._handleNotification('thread/tokenUsage/updated', {
    threadId: 'a', turnId, tokenUsage: { total: { totalTokens: 9000 + n * 100, outputTokens: 500 + n * 10 },
      last: { totalTokens: 100, outputTokens: 10 }, modelContextWindow: 1000 },
  });
  try {
    report('previous', 0); report('t', 1); report('t', 2); report('t', 2);
    assert.deepEqual(events.map(e => [e.type, e.contextUsage.usedTokens, e.turnUsage.totalTokens, e.turnUsage.outputTokens]),
      [100, 200, 200].map(n => ['context-usage', 100, n, n / 10]));
  } finally { server.shutdown(); }
});

test('account snapshots prefer multi-bucket data, preserve unknowns and exclude private fields', () => {
  const result = normalizeRateLimits({ accountId: 'private', rateLimitResetCredits: { credits: [{ id: 'secret' }] },
    rateLimits: { primary: { usedPercent: 99 } }, rateLimitsByLimitId: {
      codex: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 42 }, secondary: { usedPercent: null }, credits: { balance: '999' } },
      reserve: { primary: { usedPercent: 150 } },
    } }, 123);
  assert.equal(result.buckets[0].windows[0].remainingPercent, 99); // 1 is 1%, never 100%.
  assert.equal(result.buckets[0].windows[1].remainingPercent, null);
  assert.equal(result.buckets[1].windows[0].remainingPercent, 0);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|credits|999/);
  assert.equal(normalizeRateLimits({}).available, false);
  assert.equal(normalizeRateLimits({ rateLimits: { primary: { usedPercent: 0 } } }).buckets[0].windows[0].remainingPercent, 100);
});

test('live context uses the latest invocation, survives history reload, and falls after compaction', () => {
  const server = new CodexAppServer();
  const updates = [];
  const turn = { turnId: 't1', onUsage: (usage) => updates.push(usage) };
  server.turns.set('thread1', turn);
  const report = (tokens, turnId = 't1') => server._handleNotification('thread/tokenUsage/updated', {
    threadId: 'thread1', turnId, tokenUsage: { modelContextWindow: 100000,
      total: { totalTokens: 9000000 }, last: { totalTokens: tokens, inputTokens: tokens - 10, outputTokens: 10 } },
  });
  report(80000); report(1000, 'wrong-turn'); report(20000);
  assert.deepEqual(updates.map((x) => x.usedPercent), [80, 20]);
  assert.equal(turn.usage.total_tokens, 20000);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bridge-codex-usage-'));
  try {
    const id = '01a06fce-d818-77c2-a80f-2147a574bc6d';
    appendTurn(id, 'question', 'answer', dir, { contextUsage: turn.contextUsage });
    assert.deepEqual(loadConversation(id, dir).contextUsage, turn.contextUsage);
  } finally { rmSync(dir, { recursive: true, force: true }); server.shutdown(); }
});

test('missing context window is unavailable, never a fabricated capacity or zero percent', () => {
  assert.equal(normalizeContextUsage(null), null);
  assert.equal(normalizeContextUsage({ last: { totalTokens: 42 } }).usedPercent, null);
  assert.equal(normalizeContextUsage({ last: { totalTokens: 42 }, modelContextWindow: 0 }).windowTokens, null);
});
