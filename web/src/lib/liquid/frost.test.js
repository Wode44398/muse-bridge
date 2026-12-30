// 磨砂版液滴（frost.js）：颜色换算和 kit 原数据对得上；轮廓描得准、该连的连该断的断。
import test from 'node:test';
import assert from 'node:assert/strict';
import { KIT } from './kit.js';
import { sdfOf, fuseSdf } from './glass.js';
import { MEDIUM_FLAT, contour } from './frost.js';

const clamp = (v) => Math.min(1, Math.max(0, v)), lum = (c) => .3 * c[0] + .59 * c[1] + .11 * c[2];
// W3C 的 LUMINOSITY：取背景的颜色、换上给定的明暗，出界的往灰里收
function setLum(c, l) {
  let o = c.map((v) => v + l - lum(c));
  const n = Math.min(...o), x = Math.max(...o), L = lum(o);
  if (n < 0) o = o.map((v) => L + (v - L) * L / (L - n));
  if (x > 1) o = o.map((v) => L + (v - L) * (1 - L) / (x - L));
  return o;
}
const BLEND = { LIGHTEN: (b, s) => b.map((v, i) => Math.max(v, s[i])), DARKEN: (b, s) => b.map((v, i) => Math.min(v, s[i])), LUMINOSITY: (b, s) => setLum(b, lum(s)) };
const kit = (dark, b) => KIT.medium(dark, 238, 300)[0].fills.reduce((c, f) => { const o = BLEND[f.blend](c, f.color); return c.map((v, i) => v + (o[i] - v) * f.opacity); }, b);
// CSS 滤镜函数，顺序照写的走
function flat(dark, b) {
  const M = MEDIUM_FLAT[dark ? 'dark' : 'light'];
  let c = b;
  for (const [, name, v] of M.filter.matchAll(/(\w+)\(([\d.]+)\)/g)) {
    const k = +v, l = .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
    c = c.map((x) => clamp(name === 'brightness' ? x * k : l + (x - l) * k));
  }
  return c.map((x, i) => x + (M.tint[i] / 255 - x) * M.tint[3]);
}
const off = (dark, set) => set.reduce((s, b) => { const a = kit(dark, b), f = flat(dark, b); return s + a.reduce((t, v, i) => t + Math.abs(v - f[i]), 0) / 3; }, 0) / set.length * 255;
const GRAY = [0, .07, .12, .17, .25, .5, .85, 1].map((v) => [v, v, v]);
const HUES = ['d9694a', '4a86d9', '3fa36b', 'c9a13b', 'd94a7a', '45a9b5'].map((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255));

test('明：和 kit 的填充层是同一个颜色', () => {
  assert.ok(off(false, GRAY.slice(3)) < .6 && off(false, HUES) < .6);
});
test('暗：灰阶几乎一样，鲜艳的颜色也接近', () => {
  assert.ok(off(true, GRAY) < 1.5, '灰阶 ' + off(true, GRAY));
  assert.ok(off(true, HUES) < 5, '彩色 ' + off(true, HUES));
});

const worst = (loops, sdf) => Math.max(...loops.flat().map(([x, y]) => Math.abs(sdf(x, y))));
test('轮廓：贴着形状的边走，一块就是一圈', () => {
  const f = sdfOf({ x: 13.3, y: 9.7, w: 180, h: 120, r: 34 }), L = contour(f, 0, 0, 220, 150);
  assert.equal(L.length, 1);
  assert.ok(worst(L, f) < .25, '最大偏差 ' + worst(L, f));
});
test('轮廓：两块离得远是两圈，融上了是一圈', () => {
  const a = sdfOf({ x: 10, y: 10, w: 44, h: 44, r: 22 }), b = sdfOf({ x: 62, y: 10, w: 44, h: 44, r: 22 });
  assert.equal(contour((x, y) => Math.min(a(x, y), b(x, y)), 0, 0, 120, 64).length, 2);
  assert.equal(contour(fuseSdf(a, b, 28), 0, 0, 120, 64).length, 1);
});
test('轮廓：形状伸出框外时在框边收口，每一圈照样闭合', () => {
  const L = contour(sdfOf({ x: 20, y: 20, w: 120, h: 400, r: 30 }), 0, 0, 160, 200), step = 4;
  assert.equal(L.length, 1);
  L[0].forEach(([x, y], i) => { const [a, b] = L[0][(i + 1) % L[0].length]; assert.ok(Math.hypot(a - x, b - y) < step * 1.5, `第 ${i} 点到下一点断开了`); });
  assert.ok(Math.max(...L[0].map((p) => p[1])) > 195);
});
test('轮廓：形状不在框里就什么都不画', () => { assert.deepEqual(contour(() => 1, 0, 0, 80, 80), []); });
