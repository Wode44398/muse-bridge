// 玻璃的可见范围（clip.js）：裁切框记旧了、或正好等于卡片时，投影会在圆角外面露出一个方块。
import test from 'node:test';
import assert from 'node:assert/strict';
import { surround, safeRect } from './clip.js';

const PLAIN = { display: 'block', visibility: 'visible', opacity: '1', position: 'static', transform: 'none', overflowX: 'visible', overflowY: 'visible' };
const SCROLL = { overflowX: 'auto', overflowY: 'auto' };
const styleOf = (n) => ({ ...PLAIN, ...n.css });
const el = (parentElement, rect, css = {}, className = '') => ({ tagName: 'DIV', className, parentElement, css, getBoundingClientRect: () => ({ left: rect[0], top: rect[1], right: rect[2], bottom: rect[3] }) });

test('折叠屏合上：那一列不再是滚动容器，就不许再拿它裁', () => {
  const home = el(null, [0, 0, 800, 850], { overflowX: 'hidden', overflowY: 'hidden' }, 'home dark');
  const col = el(home, [160, 616, 640, 806], SCROLL), card = el(col, [200, 646, 600, 716], { position: 'relative' });
  assert.deepEqual(surround(card, 800, 850, styleOf).clip, [160, 616, 640, 806]);
  col.css = {}; col.getBoundingClientRect = card.getBoundingClientRect;
  assert.equal(surround(card, 360, 840, styleOf).clip, null);
});

test('贴着屏幕边的不算裁；几层滚动容器取交集；不透明度连乘', () => {
  const ov = el(null, [0, 66, 360, 806], { ...SCROLL, opacity: '.5' }), card = el(ov, [12, 662, 348, 732], { opacity: '.5' });
  const r = surround(card, 360, 840, styleOf);
  assert.deepEqual(r.clip, [-1e5, 66, 1e5, 806]);
  assert.equal(r.a, 0.25);
  assert.deepEqual(surround(el(el(ov, [20, 100, 300, 900], SCROLL), [30, 110, 200, 200]), 360, 840, styleOf).clip, [20, 100, 300, 806]);
  assert.equal(surround(el(el(null, [0, 0, 9, 9], { display: 'none' }), [0, 0, 9, 9]), 360, 840, styleOf).a, 0);
});

test('绝对定位、固定定位的块不受裁不到它的祖先影响', () => {
  const wrap = el(null, [50, 50, 90, 90], SCROLL);
  assert.equal(surround(el(wrap, [60, 60, 200, 200], { position: 'absolute' }), 360, 840, styleOf).clip, null);
  assert.equal(surround(el(wrap, [60, 60, 200, 200], { position: 'fixed' }), 360, 840, styleOf).clip, null);
  wrap.css = { ...SCROLL, position: 'relative' };
  assert.deepEqual(surround(el(wrap, [60, 60, 200, 200], { position: 'absolute' }), 360, 840, styleOf).clip, [50, 50, 90, 90]);
});

test('safe：没有裁切就是整张画布；有就换到画布坐标，算上缩放', () => {
  assert.deepEqual(safeRect(null, [-38, 626, 1, 1], 436, 170), [0, 0, 436, 170]);
  assert.deepEqual(safeRect([12, 662, 348, 732], [-38, 626, 1, 1], 436, 170), [50, 36, 386, 106]);
  assert.deepEqual(safeRect([-1e5, 100, 1e5, 200], [0, 50, 2, 2], 100, 100), [0, 25, 100, 75]);
});
