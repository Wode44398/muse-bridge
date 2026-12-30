import test from 'node:test';
import assert from 'node:assert/strict';
import { compactBasis } from './ctxUsage.js';

test('压缩点按哪个窗口算：CLI 报的阈值、覆盖过的窗口、只有预留的老数据', () => {
  assert.deepEqual(compactBasis({ max: 1_000_000, autocompact: { enabled: true, threshold: 967_000 } }), { max: 1_000_000, at: 967_000, on: true });
  // 上一轮在 533k 的窗口上跑：阈值 500k 是覆盖值，默认点仍是整窗减预留
  assert.deepEqual(compactBasis({ max: 1_000_000, autocompact: { enabled: true, threshold: 500_000, window: 533_000 } }), { max: 1_000_000, at: 967_000, on: true });
  assert.deepEqual(compactBasis({ max: 200_000, categories: [{ kind: 'buffer', tokens: 33_000 }] }), { max: 200_000, at: 167_000, on: true });
  assert.equal(compactBasis({ max: 200_000, autocompact: { enabled: false, threshold: 167_000 } }).on, false);
});

test('没有明细、只有粗填充的会话照样算得出；窗口都不知道就不给', () => {
  assert.deepEqual(compactBasis(null, { used: 5000, total: 1_000_000 }), { max: 1_000_000, at: 967_000, on: true });
  assert.equal(compactBasis(null, { used: 5000, total: 0 }), null);
  assert.equal(compactBasis(null, null), null);
});
