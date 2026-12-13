import test from 'node:test';
import assert from 'node:assert/strict';
import { brushPx, simplify, pathD, strokeOk, strokeBox, paintStrokes, maskThumb, scaleStrokes, BRUSH_LEVELS } from './mask.js';

// 记下调用的假 2D 上下文（node 里没有画布）
function fakeCtx() {
  const log = [];
  const ctx = new Proxy({}, {
    get(o, k) { if (k in o) return o[k]; return (...a) => log.push([k, ...a]); },
    set(o, k, v) { log.push(['set:' + String(k), v]); o[k] = v; return true; },
  });
  return { ctx, log };
}

test('笔刷四档按原图短边算，夹在 2 像素以上', () => {
  assert.equal(BRUSH_LEVELS.length, 4);
  assert.equal(brushPx(1, 1080, 1350), Math.round(0.063 * 1080));
  assert.equal(brushPx(9, 1080, 1350), Math.round(0.167 * 1080), '越界取最粗一档');
  assert.equal(brushPx(0, 10, 10), 2);
});

test('点太密就删，终点总留着；单点也画得成一个圆点', () => {
  const s = simplify([[0, 0], [0.5, 0], [1, 0], [2, 0], [2.2, 0]], 1.5);
  assert.deepEqual(s, [[0, 0], [2, 0], [2.2, 0]]);
  assert.equal(pathD([[1, 2]]), 'M1.0 2.0 L1.0 2.0');
  assert.equal(pathD([[0, 0], [10, 0], [10, 10]], true), 'M0.0 0.0 L10.0 0.0 L10.0 10.0 Z');
  assert.equal(strokeOk({ mode: 'lasso', pts: [[0, 0], [1, 1]] }), false, '画圈两点围不成面');
  assert.equal(strokeOk({ mode: 'brush', pts: [[0, 0]] }), true);
});

test('范围含笔刷半径；没有有效笔画回 null', () => {
  assert.deepEqual(strokeBox([{ mode: 'brush', w: 10, pts: [[20, 20], [40, 20]] }]), { x: 15, y: 15, w: 30, h: 10 });
  assert.equal(strokeBox([{ mode: 'lasso', pts: [[0, 0]] }]), null);
});

test('蒙版：先铺黑底，涂抹是白色圆头粗线，画圈是白色闭合面', () => {
  const { ctx, log } = fakeCtx();
  paintStrokes(ctx, [{ mode: 'brush', w: 30, pts: [[1, 1], [5, 5]] }, { mode: 'lasso', pts: [[0, 0], [9, 0], [9, 9]] }], 100, 80);
  const names = log.map((x) => x[0]);
  assert.deepEqual(log.slice(0, 2), [['set:fillStyle', '#000'], ['fillRect', 0, 0, 100, 80]]);
  assert.ok(log.some((x) => x[0] === 'set:fillStyle' && x[1] === '#fff'));
  assert.ok(log.some((x) => x[0] === 'set:lineCap' && x[1] === 'round'));
  assert.ok(log.some((x) => x[0] === 'set:lineWidth' && x[1] === 30));
  assert.ok(names.indexOf('stroke') > -1 && names.indexOf('closePath') > names.indexOf('stroke') && names.indexOf('fill') > names.indexOf('closePath'));
  // 选区层：不铺底（透明）
  const b = fakeCtx();
  paintStrokes(b.ctx, [{ mode: 'brush', w: 4, pts: [[1, 1]] }], 10, 10, { bg: null });
  assert.ok(!b.log.some((x) => x[0] === 'fillRect'));
});

test('缩略图按笔画范围取景；换尺寸时笔画跟着缩放', () => {
  const svg = maskThumb([{ mode: 'lasso', pts: [[10, 10], [90, 10], [90, 90]] }], 100, 100);
  assert.match(svg, /^<svg viewBox="[-\d. ]+"/);
  assert.match(svg, /fill="currentColor"/);
  assert.equal(maskThumb([], 10, 10), '');
  const s = scaleStrokes([{ mode: 'brush', w: 10, pts: [[10, 20]] }], { w: 100, h: 100 }, { w: 200, h: 200 });
  assert.deepEqual(s[0].pts, [[20, 40]]);
  assert.equal(s[0].w, 20);
});
