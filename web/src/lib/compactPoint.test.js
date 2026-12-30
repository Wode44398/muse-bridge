import test from 'node:test';
import assert from 'node:assert/strict';
import { compactHint, knobView, lowestAt } from './compactPoint.js';

const claude = { max: 1_000_000, at: 967_000, on: true };

test('滑块：没存过停在默认点；存了按比例；拖着跟手；低于最小值夹住', () => {
  assert.deepEqual([knobView(claude, null).cur, knobView(claude, null).at, knobView(claude, null).isDefault], [0.967, 967_000, true]);
  assert.deepEqual([knobView(claude, 0.5).at, knobView(claude, 0.5).isDefault], [500_000, false]);
  assert.equal(knobView(claude, 0.5, 0.7).at, 700_000);
  assert.equal(knobView(claude, 0.02).cur, 0.1);
  assert.equal(knobView(claude, 0.99).isDefault, true);
});

test('默认点就在最右端的（Antigravity）：不存值时手柄停在 100%', () => {
  const v = knobView({ max: 512_000, at: 512_000, on: true }, null, null, lowestAt(512_000));
  assert.deepEqual([v.on, v.cur, v.at], [true, 1, 512_000]);
});

test('小窗口：最低压到六成；关了自动压缩、窗口不明时没有滑块', () => {
  assert.equal(lowestAt(80_000), 48_000);
  assert.equal(lowestAt(1_000_000), 100_000);
  assert.equal(knobView({ max: 80_000, at: 80_000, on: true }, null, null, lowestAt(80_000)).min, 0.6);
  assert.equal(knobView({ ...claude, on: false }, null).on, false);
  assert.equal(knobView(null, null).on, false);
});

test('文字：没发消息时说压缩点在哪，聊起来以后说还剩多少', () => {
  const v = knobView(claude, null), half = knobView(claude, 0.5);
  assert.equal(compactHint(claude, v, { used: 58_000, fresh: true }), '默认在 967k 时自动压缩');
  assert.equal(compactHint(claude, half, { used: 58_000, fresh: true }), '达到 500k 时自动压缩');
  assert.equal(compactHint(claude, v, { used: 58_000 }), '距自动压缩还有 900k');
  assert.equal(compactHint(claude, half, { used: 480_000 }), '即将自动压缩');
  assert.equal(compactHint(claude, half, { used: 600_000 }), '下一条消息前自动压缩');
  assert.equal(compactHint({ ...claude, on: false }, v, {}), '');
});
