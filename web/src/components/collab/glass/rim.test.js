// node --test web/src/components/collab/glass/rim.test.js
// 边光（rim.js）的画法：不起浏览器，拿一个只记账的 2D 上下文看它画了什么。
import test from 'node:test';
import assert from 'node:assert/strict';
import { rimAt, drawRim } from './rim.js';
import { INK_DARK, CLEAR_LIGHT, materialOf } from './materials.js';

const E = INK_DARK.edge;
const H = Math.PI / 2;

// 只记账的上下文：填的方块、描的路径（带当时的线宽、透明度、颜色 / 渐变）
function fakeCtx() {
  const log = { rects: [], strokes: [], grads: [] };
  const g = {
    lineWidth: 1, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineJoin: '', lineCap: '',
    createConicGradient(from, cx, cy) { const gr = { from, cx, cy, stops: [], addColorStop(t, c) { this.stops.push([t, c]); } }; log.grads.push(gr); return gr; },
    fillRect(x, y, w, h) { log.rects.push({ x, y, w, h, a: g.globalAlpha, c: g.fillStyle }); },
    stroke(p) { log.strokes.push({ d: p.d, lw: g.lineWidth, a: g.globalAlpha, s: g.strokeStyle }); },
  };
  return { g, log };
}
globalThis.Path2D = class { constructor(d) { this.d = d; } };

test('暗色墨玻璃：着色器那圈高光关掉，边光单独一层；明亮主页不打边光', () => {
  assert.equal(INK_DARK.light, 0);
  assert.ok(E && E.peak > E.base && E.base > 0 && E.back > 0);
  assert.equal(CLEAR_LIGHT.edge, null);
  assert.equal(materialOf(true).edge, E);
  assert.equal(materialOf(false).edge, null);
});

test('亮度跟着边的朝向走：迎光最亮、背光有一道弱一些的回光、一整圈都有底', () => {
  const to = (E.from * Math.PI) / 180;
  const peak = rimAt(E, to), back = rimAt(E, to + Math.PI), side = rimAt(E, to + H);
  assert.ok(Math.abs(peak - E.peak) < 1e-9);
  assert.ok(Math.abs(back - (E.base + E.back)) < 1e-9);
  assert.ok(Math.abs(side - E.base) < 1e-9, '和光向垂直的那段只剩底');
  assert.ok(peak > back && back > side && side > 0);
  // 主光从上偏左来：上边最亮，下边是回光，左边比右边亮
  const top = rimAt(E, -H), bottom = rimAt(E, H), left = rimAt(E, Math.PI), right = rimAt(E, 0);
  assert.ok(top > bottom && bottom > left && left > right && right >= E.base, `${top} ${bottom} ${left} ${right}`);
  // 沿一圈走是连续的（相邻 1° 差不到 0.02）
  for (let d = 0; d < 360; d++) assert.ok(Math.abs(rimAt(E, (d * Math.PI) / 180) - rimAt(E, ((d + 1) * Math.PI) / 180)) < 0.02);
  // 变形时：偏转 = 换个光向；增益整体乘上去、不超过 1
  assert.ok(Math.abs(rimAt(E, to + 0.2, 0.2) - E.peak) < 1e-9);
  assert.ok(Math.abs(rimAt(E, -H, 0, 1.3) - rimAt(E, -H) * 1.3) < 1e-9);
  assert.equal(rimAt(E, to, 0, 9), 1);
});

for (const [name, o] of [
  ['通知块（桌面 150%）', { x: 0.25, y: 0.4, w: 400, h: 99, r: 22, smooth: 0.6, px: 1.5 }],
  ['详情卡变形中（小数宽高，手机 3 倍）', { x: 0.11, y: 0.2, w: 333.52, h: 423.98, r: 27.3, smooth: 0.6, px: 3 }],
  ['「收起」键（药丸形）', { x: 0, y: 0, w: 66, h: 28, r: 14, smooth: 0.6, px: 1 }],
  ['玻璃没画上（普通圆角）', { x: 0, y: 0, w: 336, h: 99, r: 22, smooth: 0, px: 2.625 }],
]) {
  test(`一圈八段正好接上、不重叠：${name}`, () => {
    const { g, log } = fakeCtx();
    drawRim(g, { ...o, edge: E });
    const lines = [...new Set(log.strokes.map((s) => s.lw))];
    assert.ok(lines.length >= 3, '一条细线 + 至少两条柔光');
    assert.ok(Math.abs(lines[0] - Math.max(0.5, E.core / o.px)) < 1e-9, '细线约 1.25 个设备像素，不细于半个 CSS 像素');
    assert.equal(log.strokes.length, lines.length * 4, '每条线描四个角');
    assert.equal(log.grads.length, 4);
    const onGrid = (v) => Math.abs(v * o.px - Math.round(v * o.px)) < 1e-6;
    for (const lw of lines) {
      const rs = log.rects.filter((r) => Math.abs(Math.min(r.w, r.h) - lw) < 1e-9 || r.w === lw || r.h === lw);
      const top = log.rects.find((r) => r.h === lw && Math.abs(r.y - o.y) < 1e-9);
      const st = log.strokes.filter((s) => s.lw === lw);
      const num = (d) => d.match(/-?\d+(\.\d+)?/g).map(Number);
      // 右上角那一段从上边方块的右端起（同一个 x），收在右边方块的上端（同一个 y）；分界都在整画布像素上
      const tr = num(st[0].d);
      if (top) {
        assert.ok(Math.abs(tr[0] - (top.x + top.w)) < 2e-3, `角从直边的端点起：${tr[0]} vs ${top.x + top.w}`);
        assert.ok(onGrid(top.x) && onGrid(top.x + top.w), '上边的两端在整画布像素上');
        assert.ok(Math.abs(top.x - o.x) > 1 && Math.abs(top.x + top.w - o.x - o.w) > 1, '直边不伸进角里');
      }
      const right = log.rects.find((r) => r.w === lw && Math.abs(r.x + r.w - o.x - o.w) < 1e-9 && r.a === st[0].a);
      if (right) assert.ok(Math.abs(tr[tr.length - 1] - right.y) < 2e-3 && onGrid(right.y) && onGrid(right.y + right.h));
      assert.ok(rs.length <= 4);
      // 线整条在形状里面：中心线往里收半个线宽
      assert.ok(Math.abs(tr[1] - (o.y + lw / 2)) < 2e-3);
    }
    // 角上的渐变两头和相邻两条边同色（右上：朝上 → 朝右）
    const gTR = log.grads[0], topC = log.rects.find((r) => Math.abs(r.y - o.y) < 1e-9 && r.w > r.h)?.c, rightC = log.rects.find((r) => Math.abs(r.x + r.w - o.x - o.w) < 1e-9 && r.h > r.w)?.c;
    if (topC) assert.equal(gTR.stops[0][1], topC);
    if (rightC) assert.equal(gTR.stops[8][1], rightC);
    assert.ok(Math.abs(gTR.stops[8][0] - 0.25) < 1e-9, '一个角的渐变占四分之一圈');
    // 柔光的各条线加起来是材质给的强度
    const aSum = [...new Map(log.strokes.map((s) => [s.lw, s.a])).values()].slice(1).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(aSum - E.glow[1]) < 1e-9);
    assert.equal(g.globalAlpha, 1);
  });
}

test('没有材质、尺寸太小：什么都不画', () => {
  const { g, log } = fakeCtx();
  drawRim(g, { w: 300, h: 100, r: 22, edge: null });
  drawRim(g, { w: 1, h: 1, r: 0, edge: E });
  assert.equal(log.rects.length + log.strokes.length, 0);
});
