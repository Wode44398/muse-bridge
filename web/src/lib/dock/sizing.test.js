// 侧边工作区宽度规则：四个分页同一套（折叠屏展开 / 桌面 / 分屏窄格）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatMin, dockMin, twoFits, dragBounds, spanNeed, maxSpan, rowLack, defaultWidth, fitWidth, TWO_ROW_MIN } from './sizing.js';

test('给对话留的宽度：medium 300、桌面 360', () => {
  assert.equal(chatMin(true), 300);
  assert.equal(chatMin(false), 360);
});

test('两列门槛按这一行扣掉 aside 算（Codex 线程列表开着要更宽才两列）', () => {
  assert.equal(twoFits(1020), true);
  assert.equal(twoFits(1019), false);
  assert.equal(twoFits(1280, 272), false);
  assert.equal(twoFits(1292, 272), true);
});

test('折叠屏展开 752 宽：一列 300 起，给对话留 300', () => {
  const b = dragBounds({ hostW: 752, mid: true, reserve: chatMin(true) });
  assert.deepEqual(b, { lo: 300, hi: 452 });
  assert.equal(dockMin(false, true), 300);
});

test('桌面两列：下限 560，上限给对话留 360', () => {
  assert.deepEqual(dragBounds({ hostW: 1400, two: true, reserve: 360 }), { lo: 560, hi: 1040 });
});

test('分屏窄格盖在正文上：只给正文露 48', () => {
  assert.deepEqual(dragBounds({ hostW: 600, overlay: true, reserve: 360 }), { lo: 360, hi: 552 });
});

test('放不下时上限不低于下限', () => {
  assert.deepEqual(dragBounds({ hostW: 500, mid: true, reserve: 300 }), { lo: 300, hi: 300 });
});

test('并排几列：两列 1020、三列 1297 起；放不下时说得出差多少', () => {
  assert.equal(TWO_ROW_MIN, 1020);
  assert.deepEqual([1, 2, 3, 4].map((n) => spanNeed(n)), [360, 560, 837, 1114]);
  assert.equal(spanNeed(1, true), 300);
  assert.deepEqual([900, 1019, 1020, 1296, 1297, 1574].map((w) => maxSpan(w)), [1, 1, 2, 2, 3, 4]);
  assert.equal(maxSpan(1292, 272), 2);
  assert.equal(maxSpan(1291, 272), 1);
  assert.equal(rowLack(2, 1015), 5);
  assert.equal(rowLack(2, 1020), 0);
  assert.equal(rowLack(3, 1400, 272), 169);
});

test('工作区该多宽：没拖过用默认，拖过的钳进上下限；三列时不低于三列的下限', () => {
  assert.equal(defaultWidth({ hostW: 1600 }), 704);
  assert.equal(defaultWidth({ hostW: 1600, span: 2 }), 992);
  assert.equal(defaultWidth({ hostW: 800, mid: true }), 416);
  assert.equal(fitWidth({ hostW: 1600, reserve: 360 }), 704);
  assert.equal(fitWidth({ hostW: 1600, span: 2, reserve: 360, want: 2000 }), 1240);
  assert.equal(fitWidth({ hostW: 1400, span: 3, reserve: 360, want: 600 }), 837);
  // 三列没拖过：每列按 320 给，放不下就给到上限（对话留 360）
  assert.equal(defaultWidth({ hostW: 1600, span: 3 }), 992);
  assert.equal(fitWidth({ hostW: 1400, span: 3, reserve: 360 }), 990);
  assert.equal(fitWidth({ hostW: 1320, span: 3, reserve: 360 }), 960);
  assert.equal(fitWidth({ hostW: 600, overlay: true }), 372);
  assert.equal(fitWidth({ hostW: 380, overlay: true }), 332);
  assert.deepEqual(dragBounds({ hostW: 1600, span: 3, reserve: 360 }), { lo: 837, hi: 1240 });
});
