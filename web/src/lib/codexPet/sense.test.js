import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reversals, circleStep, crossedFast } from './sense.js';

test('来回蹭：数换向次数，抖动和太早的不算', () => {
  const xs = [0, 10, 20, 12, 4, 14, 24, 15, 16];
  const s = xs.map((x, i) => ({ x, t: 1000 + i * 50 }));
  assert.equal(reversals(s, 1400, 900), 3);
  assert.equal(reversals(s, 3000, 900), 0);
  assert.equal(reversals([{ x: 0, t: 0 }, { x: 2, t: 10 }, { x: 0, t: 20 }], 20, 900), 0);
});

test('绕圈：角度累加跨过 ±π 不跳，停太久从零算', () => {
  let st = null;
  const N = 40;
  for (let i = 0; i <= N; i++) { const a = (i / N) * 4 * Math.PI; st = circleStep(st, Math.atan2(Math.sin(a), Math.cos(a)), i * 20); }
  assert.ok(Math.abs(st.sum - 4 * Math.PI) < 1e-6);
  st = circleStep(st, 0, 40 * 20 + 1000);
  assert.equal(st.sum, 0);
});

test('侧面快速划过', () => {
  const a = { x: 100, y: 50, t: 0 }, b = { x: 160, y: 52, t: 30 };
  assert.equal(crossedFast(a, b, 130, 50, 30), 1);
  assert.equal(crossedFast({ x: 160, y: 50, t: 0 }, { x: 100, y: 50, t: 30 }, 130, 50, 30), -1);
  assert.equal(crossedFast(a, { x: 160, y: 52, t: 300 }, 130, 50, 30), 0);   // 太慢
  assert.equal(crossedFast(a, { x: 160, y: 120, t: 30 }, 130, 50, 30), 0);   // 离得太远
  assert.equal(crossedFast(a, { x: 120, y: 50, t: 5 }, 130, 50, 30), 0);     // 没越过他
});
