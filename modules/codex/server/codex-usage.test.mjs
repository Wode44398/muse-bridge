import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeRateLimits, normalizeContextUsage } from './codex-usage.mjs';
import { CodexAppServer } from './codex.mjs';
import { appendTurn, loadConversation } from './codex-history.mjs';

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
