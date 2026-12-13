import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agyContextPct,
  quotaGroupOfModel,
  quotaBuckets,
  tightestQuota,
  gaugeQuota,
  fmtTokens,
} from './usage.js';

const MIXED_QUOTA = {
  buckets: [
    { id: 'gemini-5h', group: 'Gemini', window: '5h', usedPct: 14, resetAt: 1_800_000_000_000 },
    { id: 'gemini-weekly', group: 'Gemini', window: 'weekly', usedPct: 24, resetAt: 1_800_500_000_000 },
    { id: '3p-5h', group: 'Claude / GPT', window: '5h', usedPct: 100, resetAt: 1_800_000_000_000 },
    { id: '3p-weekly', group: 'Claude / GPT', window: 'weekly', usedPct: 53, resetAt: 1_800_400_000_000 },
  ],
};

test('quotaGroupOfModel：区分 Gemini、Claude / GPT 与外接模型', () => {
  assert.equal(quotaGroupOfModel(''), 'Gemini');
  assert.equal(quotaGroupOfModel('gemini-4-carbon'), 'Gemini');
  assert.equal(quotaGroupOfModel('gemini-pro-orchestrator-neon'), 'Gemini');
  assert.equal(quotaGroupOfModel('antigravity-orchestrator'), 'Gemini');
  assert.equal(quotaGroupOfModel('claude-opus-5-5'), 'Claude / GPT');
  assert.equal(quotaGroupOfModel('claude-sonnet-5-5'), 'Claude / GPT');
  assert.equal(quotaGroupOfModel('gpt-oss-120b-medium'), 'Claude / GPT');
  assert.equal(quotaGroupOfModel('byok-claude-opus-5-5-a1b2c3'), null);
  assert.equal(quotaGroupOfModel('byok-qwen4-35b-a3b-ceb9e7'), null);
});

test('quotaBuckets & gaugeQuota：选 Gemini 不显示 Claude 限额，反之同理，外接模型不显示', () => {
  // 选 Gemini 时，即使 Claude 5h 已 100%，用量环与弹层也只展示 Gemini
  const gemBuckets = quotaBuckets(MIXED_QUOTA, 'gemini-4-carbon');
  assert.deepEqual(gemBuckets.map((b) => b.id), ['gemini-5h', 'gemini-weekly']);
  const gemGauge = gaugeQuota(MIXED_QUOTA, 'gemini-4-carbon');
  assert.equal(gemGauge?.group, 'Gemini');
  assert.equal(gemGauge?.fiveH?.usedPct, 14);
  assert.equal(gemGauge?.weekly?.usedPct, 24);

  // 选 Claude / GPT 时，只展示 Claude / GPT 限额，不展示 Gemini
  const claudeBuckets = quotaBuckets(MIXED_QUOTA, 'claude-opus-5-5');
  assert.deepEqual(claudeBuckets.map((b) => b.id), ['3p-5h', '3p-weekly']);
  const claudeGauge = gaugeQuota(MIXED_QUOTA, 'claude-opus-5-5');
  assert.equal(claudeGauge?.group, 'Claude / GPT');
  assert.equal(claudeGauge?.fiveH?.usedPct, 100);
  assert.equal(claudeGauge?.weekly?.usedPct, 53);

  // 外接模型不消耗 Antigravity 额度
  assert.deepEqual(quotaBuckets(MIXED_QUOTA, 'byok-claude-sonnet-5-5-12ab34'), []);
  assert.equal(gaugeQuota(MIXED_QUOTA, 'byok-claude-sonnet-5-5-12ab34'), null);

  // 未传 modelId 时兼容全分组紧俏度回退
  assert.equal(quotaBuckets(MIXED_QUOTA).length, 4);
  assert.equal(tightestQuota(MIXED_QUOTA)?.id, '3p-5h');
  assert.equal(gaugeQuota(MIXED_QUOTA)?.group, 'Claude / GPT');
});

test('agyContextPct & fmtTokens：Claude 5.5 313k / 840k 正确显示为 37%', () => {
  assert.equal(agyContextPct({ used: 313516, size: 840000 }), 37);
  assert.equal(fmtTokens(313516), '314k');
  assert.equal(fmtTokens(840000), '840k');
});
