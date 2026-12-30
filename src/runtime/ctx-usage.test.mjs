// 上下文占用存档：近的留全、远的只留分类，再远的才丢。
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyContextUsage, applyEffort, getContextUsage, getEffort } from './ctx-usage.mjs';

const usage = (n) => ({
  model: 'm', total: n, max: 1_000_000, pct: 0, categories: [{ name: 'Messages', tokens: n, kind: 'used' }],
  mcpTools: [{ name: 'mcp__a__b', server: 'a', tokens: 1 }], memoryFiles: [{ path: 'CLAUDE.md', type: 'Project', tokens: 1 }], agents: [], skills: [],
  autocompact: { enabled: true, threshold: 967_000, source: 'default' }, at: n,
});

test('最近 60 个会话留逐项清单，更早的只留分类占比，超过 500 个才丢掉最早的', () => {
  for (let i = 1; i <= 520; i++) applyContextUsage('k', 's' + i, usage(i));
  assert.equal(getContextUsage('k', 's20'), null);
  const old = getContextUsage('k', 's21'), near = getContextUsage('k', 's461');
  assert.deepEqual([old.total, old.categories.length, old.autocompact.threshold], [21, 1, 967_000]);
  assert.deepEqual([old.mcpTools.length, old.memoryFiles.length], [0, 0]);
  assert.equal(getContextUsage('k', 's460').mcpTools.length, 0);
  assert.deepEqual([near.mcpTools.length, near.memoryFiles.length], [1, 1]);
});

test('旧会话又有了新数据：回到最近那一批，清单也是全的', () => {
  applyContextUsage('k', 's100', usage(1000));
  assert.equal(getContextUsage('k', 's100').mcpTools.length, 1);
  assert.equal(getContextUsage('k', 's461').mcpTools.length, 0);
});

test('推理档位单独限 120 个，不随占用存档一起放大', () => {
  for (let i = 1; i <= 121; i++) applyEffort('k', 'e' + i, 'high');
  assert.equal(getEffort('k', 'e1'), null);
  assert.equal(getEffort('k', 'e2').level, 'high');
});
