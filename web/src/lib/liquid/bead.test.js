// 画布版按下透镜（bead.js）：底下的颜色被折弯、裸露的地方透得过去、没按下时看不出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { KIT } from './kit.js';
import { beadField, beadPaint } from './bead.js';

const D = 2, LAYERS = KIT.knobPressed('toggle').layers.slice(1), GREEN = [.2, .78, .35, 1];
const paint = (dark, o) => { const F = beadField(LAYERS, dark, D), out = new Uint8ClampedArray(F.W * F.H * 4); beadPaint(F, { q: 1, frame: [58, 38], at: [32, 14, 1, 1], sigma: .5, ...o }, out); return { F, px: (x, y) => { const i = (Math.round((y - F.y) * D) * F.W + Math.round((x - F.x) * D)) * 4; return [...out.subarray(i, i + 4)]; } }; };
const TRACK = { x: 0, y: 0, w: 64, h: 28, r: 14, c: GREEN };      // 开关的轨道；透镜 58×38 比它高，上下各露出 5

test('正中是轨道的颜色，不透明', () => {
  const [r, g, b, a] = paint(true, { shapes: [TRACK] }).px(29, 19);
  assert.equal(a, 255); assert.ok(g > 150 && g > r * 2 && g > b * 1.5);
});
test('折射：贴着透镜上下沿，看到的是被拉过来的轨道色，尽管轨道根本没伸到那儿', () => {
  const { px } = paint(true, { shapes: [TRACK] });
  const edge = px(29, 0), gap = px(29, 2.5);                      // 透镜坐标：轨道占 5..33，这两处都在它外面
  assert.ok(edge[3] > 180 && edge[1] > edge[0] * 1.4, '沿上 ' + edge);
  assert.ok(gap[3] < edge[3] * .6 && gap[1] < gap[0] * 1.1, '往里一点露出的是页面 ' + gap);
});
test('没报底下是什么：正中透得过去，只剩一层很淡的白', () => {
  const [r, g, b, a] = paint(false, { shapes: [] }).px(29, 24);
  assert.ok(a > 0 && a < 60 && r === g && g === b);
});
test('四角在胶囊外面，什么都不画', () => { assert.equal(paint(false, { shapes: [TRACK] }).px(0, 0)[3], 0); });
test('按下进度趋近 0：和没有玻璃一样（轨道原色，不提亮不压暗）', () => {
  const [r, g, b, a] = paint(false, { q: .001, shapes: [TRACK] }).px(29, 19);
  assert.equal(a, 255); [r, g, b].forEach((v, i) => assert.ok(Math.abs(v - GREEN[i] * 255) < 3));
});
test('半透明的轨道仍是半透明：页面底色照样透上来', () => {
  const a = paint(true, { shapes: [{ ...TRACK, c: [.47, .47, .5, .36] }] }).px(29, 19)[3];
  assert.ok(a > 80 && a < 180, String(a));
});
