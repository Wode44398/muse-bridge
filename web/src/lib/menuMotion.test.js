import test from 'node:test';
import assert from 'node:assert/strict';
import { menuOrigin, stepIndex, easeMenuOut, easeMenuIn, MENU_T } from './menuMotion.js';

const R = (left, top, width, height) => ({ left, top, width, height });

test('menuOrigin: menu below the button grows from its top edge, x on the button centre', () => {
  // 按钮 100..140 × 10..40，菜单贴在下面、左缘对齐 80
  const o = menuOrigin(R(100, 10, 40, 30), R(80, 46, 200, 160));
  assert.deepEqual(o, { x: 40, y: 0, up: false });
});

test('menuOrigin: menu above the button grows from its bottom edge', () => {
  const o = menuOrigin(R(300, 500, 32, 32), R(200, 300, 180, 194));
  assert.equal(o.up, true);
  assert.equal(o.y, 194);
  assert.equal(o.x, 116);   // 316 - 200
});

test('menuOrigin: x is clamped 14px inside the panel (never on the rounded corner)', () => {
  assert.equal(menuOrigin(R(0, 0, 10, 10), R(100, 20, 200, 100)).x, 14);       // 按钮在面板左边外
  assert.equal(menuOrigin(R(900, 0, 10, 10), R(100, 20, 200, 100)).x, 186);    // 右边外
  assert.equal(menuOrigin(R(100, 0, 20, 10), R(100, 20, 20, 100)).x, 10);      // 面板比 28 还窄：取正中
});

test('menuOrigin: align start / end pin to the corner; no anchor = top centre', () => {
  const a = R(0, 600, 260, 36), p = R(8, 300, 272, 290);
  assert.deepEqual(menuOrigin(a, p, 'start'), { x: 14, y: 290, up: true });
  assert.deepEqual(menuOrigin(a, p, 'end'), { x: 258, y: 290, up: true });
  assert.deepEqual(menuOrigin(null, p), { x: 136, y: 0, up: false });
});

test('stepIndex: arrows wrap, enter from nowhere, Home / End, other keys ignored', () => {
  assert.equal(stepIndex('ArrowDown', -1, 4), 0);
  assert.equal(stepIndex('ArrowUp', -1, 4), 3);
  assert.equal(stepIndex('ArrowDown', 3, 4), 0);
  assert.equal(stepIndex('ArrowUp', 0, 4), 3);
  assert.equal(stepIndex('ArrowDown', 1, 4), 2);
  assert.equal(stepIndex('Home', 2, 4), 0);
  assert.equal(stepIndex('End', 0, 4), 3);
  assert.equal(stepIndex('Enter', 1, 4), -1);
  assert.equal(stepIndex('ArrowDown', -1, 0), -1);
});

test('menu curves: monotone, pinned ends, out-curve front-loaded, in-curve back-loaded', () => {
  for (const f of [easeMenuOut, easeMenuIn]) {
    assert.equal(f(0), 0); assert.equal(f(1), 1);
    let prev = 0;
    for (let i = 1; i <= 20; i++) { const v = f(i / 20); assert.ok(v >= prev - 1e-9); prev = v; }
  }
  assert.ok(easeMenuOut(0.3) > 0.6);   // 进场：前段就走了大半
  assert.ok(easeMenuIn(0.3) < 0.2);    // 退场：起步慢、后面加速
  assert.ok(MENU_T.out < MENU_T.inMove);   // 走得比来得快
});
