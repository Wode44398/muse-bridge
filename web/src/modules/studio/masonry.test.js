import test from 'node:test';
import assert from 'node:assert/strict';
import { wallCols, wallGap, clampRatio, ratioOf, ratioFromParams, masonry, RATIO_GUESS } from './masonry.js';

test('列数只看窗口宽：手机 2 列，≥1000 四列，其余三列', () => {
  assert.equal(wallCols(1600, true), 2);
  assert.equal(wallCols(393, true), 2);
  assert.equal(wallCols(600, false), 3);
  assert.equal(wallCols(820, false), 3);
  assert.equal(wallCols(999, false), 3);
  assert.equal(wallCols(1000, false), 4);
  assert.equal(wallCols(1440, false), 4);
  assert.equal(wallGap(true), 6);
  assert.equal(wallGap(false), 10);
});

test('比例夹在 0.56–1.78，认不出按 4:3', () => {
  assert.equal(clampRatio(0.2), 0.56);
  assert.equal(clampRatio(3), 1.78);
  assert.equal(clampRatio(1), 1);
  assert.equal(clampRatio(NaN), RATIO_GUESS);
  assert.equal(clampRatio(0), RATIO_GUESS);
  assert.equal(clampRatio(undefined), RATIO_GUESS);
  assert.equal(ratioOf(1600, 900), 900 / 1600);
  assert.equal(ratioOf(0, 900), null);
});

test('发出时的比例参数 → 高 / 宽', () => {
  assert.equal(ratioFromParams({ aspectRatio: '16:9', imageSize: '2K' }), 9 / 16);
  assert.equal(ratioFromParams({ size: '1024x1536', quality: 'high' }), 1.5);
  assert.equal(ratioFromParams({ size: { width: 1280, height: 720 } }), 0.5625);
  // 比例值优先于尺寸
  assert.equal(ratioFromParams({ size: '1024x1024', ratio: '3:4' }), 4 / 3);
  assert.equal(ratioFromParams({ aspectRatio: '自动' }), null);
  assert.equal(ratioFromParams(null), null);
  assert.equal(ratioFromParams({ duration: 8, resolution: '1080p' }), null);
});

test('瀑布格：往最矮的一列放，等高取靠左', () => {
  const { boxes, height, colW } = masonry([1, 0.5, 1, 1], { width: 210, cols: 2, gap: 10 });
  assert.equal(colW, 100);
  assert.deepEqual(boxes.map((b) => [b.x, b.y, b.w, b.h, b.col]), [
    [0, 0, 100, 100, 0],
    [110, 0, 100, 56, 1],      // 0.5 被夹成 0.56
    [110, 66, 100, 100, 1],    // 右列更矮
    [0, 110, 100, 100, 0],
  ]);
  assert.equal(height, 210);
});

test('瀑布格：空列表高 0；一列铺满宽', () => {
  assert.equal(masonry([], { width: 300, cols: 3, gap: 6 }).height, 0);
  const one = masonry([0.75], { width: 300, cols: 1, gap: 6 });
  assert.deepEqual(one.boxes[0], { x: 0, y: 0, w: 300, h: 225, col: 0 });
});

test('瀑布格：按参考列宽挑列，墙宽连续变化时每一格始终在同一列、同列先后不变', () => {
  const ratios = [];
  for (let i = 0; i < 60; i++) ratios.push(0.56 + ((i * 37) % 23) / 18);
  const at = (width) => masonry(ratios, { width, cols: 4, gap: 10, refColW: 240 }).boxes;
  const base = at(941).map((b) => b.col);
  for (let w = 700; w <= 960; w += 3) {
    const boxes = at(w);
    assert.deepEqual(boxes.map((b) => b.col), base, '宽 ' + w + ' 时有格子换了列');
    // 同一列里上下次序不变（不会互相穿过）
    for (let c = 0; c < 4; c++) {
      const ys = boxes.filter((b) => b.col === c).map((b) => b.y);
      for (let i = 1; i < ys.length; i++) assert.ok(ys[i] > ys[i - 1]);
    }
  }
  // 不给参考宽时照旧按真高挑列
  assert.deepEqual(masonry([1, 0.5, 1, 1], { width: 210, cols: 2, gap: 10 }).boxes.map((b) => b.col), [0, 1, 1, 0]);
});

test('瀑布格：差不到半像素算一样高（新的一件不左右乱跳）', () => {
  const { boxes } = masonry([1, 1.003, 1], { width: 1000, cols: 2, gap: 0 });
  assert.equal(boxes[2].col, 0);
});
