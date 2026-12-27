// node --test web/src/look/fan.test.js —— 分页扇的几何：没有坏数，收拢与展开的两头都对。
import test from 'node:test';
import assert from 'node:assert/strict';
import { REACH, SWEEP, TOOTH, blade, fill, spread } from './fan.js';

const nums = (d) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => +m[0]), PI = Math.PI;
test('展开：每片一样宽，首尾正好是张角，左右对称；多过一点时只是片与片之间拉开', () => {
  const L = spread(10, SWEEP, 1); assert.equal(L.length, 10); assert.ok(Math.abs(L[9].b - L[0].a - SWEEP) < 1e-9); assert.ok(Math.abs(L[0].a + L[9].b - PI) < 1e-9);
  assert.ok(L.every((x) => Math.abs(x.b - x.a - SWEEP / 10) < 1e-9)); const over = spread(10, SWEEP, 1.05); assert.ok(over.every((x, i) => !i || x.a > over[i - 1].b - 1e-9));
});
test('收拢：只剩最后一片那么宽的一柄，在正中', () => {
  const L = spread(10, SWEEP, 0); assert.ok(L.slice(0, 9).every((x) => x.b - x.a < 1e-9)); assert.ok(Math.abs(L[9].b - L[9].a - SWEEP / 10) < 1e-9); assert.ok(Math.abs(L[9].a + L[9].b - PI) < 1e-9);
});
test('斜切：左角在外缘上，右角低一截；圆弧的两角一样高', () => {
  const far = (d, want) => { const n = nums(d); let best = 9; for (let i = 0; i + 1 < n.length; i += 1) best = Math.min(best, Math.abs(Math.hypot(n[i], n[i + 1]) - want)); return best; };
  const cut = blade(0, 0, 1.4, 1.7, 30, 100, [0, 0], { cut: true }), round = blade(0, 0, 1.4, 1.7, 30, 100, [0, 0]);
  assert.ok(far(cut, 100) < .02 && far(cut, 100 * TOOTH) < .02, cut); assert.ok(far(round, 100 * TOOTH) > 1, round);
});
test('再窄、再短也不出坏数，画不下就不画', () => {
  for (const w of [0, 1e-5, .002, .02, .3]) for (const r2 of [30, 30.2, 40, 187]) for (const g of [[0, 0], [1.8, 4.4], [9, 9]]) for (const cut of [true, false]) assert.ok(!/NaN|Infinity|undefined/.test(blade(196, 226, 1, 1 + w, 30, r2, g, { o: 4, i: 2.4, cut })));
  assert.equal(blade(0, 0, 1, 1, 30, 100, [1, 1]), ''); assert.equal(blade(0, 0, 1, 1.001, 30, 100, [2, 2]), '');
});
test('填充按面积；半宽不超过半径', () => { assert.equal(fill(0, 30, 100), 30); assert.equal(fill(1, 30, 100), 100); const r = fill(.5, 30, 100); assert.ok(Math.abs((r * r - 900) / (10000 - 900) - .5) < 1e-9); assert.ok(REACH > .9 && REACH <= 1); });
