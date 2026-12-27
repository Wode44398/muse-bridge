// node --test web/src/settings/shell/number.test.js —— 哪些数值用步进、哪些直接填，填得对不对。
import test from 'node:test';
import assert from 'node:assert/strict';
import { numberCheck, readNumber, steppable } from './number.js';

test('几十档以内、没有「空着」这个值的才用步进', () => {
  assert.equal(steppable({ min: 1, max: 20 }), true); assert.equal(steppable({ min: 1, max: 500 }), false); assert.equal(steppable({ min: 0, max: 200, step: 10 }), true);
  assert.equal(steppable({ min: 1, max: 20, empty: '不限' }), false); assert.equal(steppable({ min: 1 }), false);
});
test('空着：允许就是 null，不允许要说', () => {
  assert.equal(numberCheck({ empty: '不限' }, ' '), ''); assert.equal(readNumber(' '), null); assert.notEqual(numberCheck({}, ''), ''); assert.equal(readNumber(' 12 '), 12);
});
test('不合格的说清要什么', () => {
  const r = { min: 1, max: 500 };
  assert.equal(numberCheck(r, '12'), ''); assert.equal(numberCheck(r, '0'), '需在 1 到 500 之间'); assert.equal(numberCheck(r, '1.5'), '需为整数'); assert.equal(numberCheck(r, '十'), '需为整数'); assert.equal(numberCheck(r, '1e3'), '需为整数');
  assert.equal(numberCheck({ min: 0, step: 0.5 }, '2.5'), ''); assert.equal(numberCheck({ min: 0, step: 0.5 }, '-1'), '不能小于 0'); assert.equal(numberCheck({ max: 9 }, '10'), '不能大于 9');
});
