// 托字的底不能只调在背景滤镜里：手机上滤镜整个不出过一次，卡成了透明的。
// 玻璃的几层不能靠 clip-path / mask 收形，底色层不能自己带圆角：合成器的贴图没就绪时会露出整块方底（原因见 slab.js 顶部）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIGHT, DARK, throughHold } from './material.js';
import { outline, innerBox } from './shape.js';

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}：${a} ≠ ${b}`);

test('底加滤镜合起来，和材质里写的明暗一样', () => {
  const L = LIGHT.lens, T = throughHold(L), [e, c] = L.hold;
  L.milk.forEach((v, i) => near(c + (1 - c) * T.milk[i], v, `中间第 ${i} 档`));
  L.edgeMilk.forEach((v, i) => near(e + (1 - e) * T.edgeMilk[i], v, `靠边第 ${i} 档`));
  const D = DARK.lens, U = throughHold(D);
  near((1 - D.hold[1]) * U.pass, D.pass, '暗色中间');
  near((1 - D.hold[0]) * U.edgePass, D.edgePass, '暗色靠边');
  assert.ok(U.pass <= 0.8, '暗色的滤镜要留出余量，鲜艳的颜色才不会先被截平');
});

test('滤镜不出时，中间的底仍托得住字', () => {
  assert.ok(LIGHT.lens.hold[1] >= 0.85 && LIGHT.cover >= 0.85, '亮色');
  for (const h of [DARK.lens.hold[1], DARK.cover]) assert.ok(1 - (1 - h) * (1 - DARK.ink[2]) >= 0.65, '暗色（墨层拐点处）');
});

// 不画，只看元素怎么搭：够 slab 跑完 fit、look、draw 就行
function fakeDom() {
  const ctx = new Proxy({}, { get: (_, k) => (k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => ({ addColorStop() {} })), set: () => true });
  const el = (tag) => ({ tag, style: {}, kids: [], attrs: {}, append(...n) { this.kids.push(...n); }, replaceChildren(...n) { this.kids = n; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, getContext: () => ctx, toDataURL: () => 'data:,' });
  Object.assign(globalThis, { document: { createElement: el, createElementNS: (_, t) => el(t), documentElement: { classList: { contains: () => false } } }, window: globalThis, innerWidth: 400, innerHeight: 800, devicePixelRatio: 1, CSS: { supports: () => true } });
  return el('div');
}
test('底色是单独一层，不在挂滤镜的那层里', async () => {
  const host = fakeDom(), { slab } = await import('./slab.js');
  const g = slab(host); g.fit(372, 96, 28, 86);
  for (const dark of [false, true]) for (const plain of [false, true]) {
    const h = plain ? fakeDom() : host, one = plain ? slab(h) : g; if (plain) one.fit(372, 96, 28, 86);
    one.look({ dark, native: false, still: null, plain });
    const lit = h.kids.flatMap((e) => e.kids).filter((e) => e.style.background), filtered = h.kids.filter((e) => e.style.backdropFilter && e.style.backdropFilter !== 'none');
    assert.equal(filtered.length, 1); assert.match(filtered[0].style.backdropFilter, plain ? /^blur/ : /^url/);
    assert.equal(lit.length, 1, '底色只有一层'); assert.ok(!filtered[0].kids.includes(lit[0]), '底色不在挂滤镜的那层里');
    const alpha = +lit[0].style.background.match(/([\d.]+)\)$/)[1];
    assert.ok(alpha >= (dark ? (plain ? 0.5 : 0.09) : 0.6), `${dark ? '暗' : '亮'}${plain ? '磨砂' : '透镜'}：${alpha}`);
  }
});

test('玻璃的每一层都不靠贴图收形', async () => {
  const host = fakeDom(), { slab, cropTo } = await import('./slab.js'); globalThis.Path2D = class { rect() {} roundRect() {} addPath() {} };
  const g = slab(host); g.fit(372, 96, 28, 86);
  for (const native of [false, true]) {
    const still = native ? { url: 'x.jpg', img: { naturalWidth: 1, naturalHeight: 1 } } : null;
    g.look({ dark: true, native, still, plain: false });
    const f = g.draw({ sh: { box: [186, 43, 186, 43], bow: [4, -6, 3, -2], touch: [0, 0, 0] }, r: 28, origin: { x: 10, y: 10 } });
    const all = [], walk = (e) => { all.push(e); (e.kids || []).forEach(walk); }; walk(host);
    for (const e of all) for (const k of ['clipPath', 'mask', 'maskImage', 'webkitMaskImage']) assert.ok(!e.style[k], `${e.tag} 挂了 ${k}`);
    const tint = all.find((e) => e.style.background), win = all.find((e) => e.kids?.includes(tint));
    assert.ok(!tint.style.borderRadius, '底色层自己带圆角就要栅格贴图'); assert.equal(win.style.overflow, 'hidden'); assert.equal(win.style.borderRadius, f.r + 'px'); assert.ok(!win.style.background);
    const glass = host.kids.find((e) => 'backdropFilter' in e.style); assert.equal(glass.style.borderRadius, f.r + 'px'); assert.equal(glass.style.width, f.w + 'px');
  }
  const box = { style: {} }, inner = { style: {} }; cropTo(box, inner, { x: 5, y: 6, w: 100, h: 40, r: 20 }, 9, 2);
  assert.ok(!box.style.clipPath && !inner.style.clipPath); assert.equal(inner.style.transform, 'translate3d(4.000px, -4.000px, 0)');
});

test('垫在底下的圆角矩形不超出真形状', () => {
  const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
  for (const [hw, hh, r] of [[25, 25, 25], [90, 38, 38], [186, 43, 28]]) for (const bow of [[0, 0, 0, 0], [6, 6, -4, -4], [-5, 8, 5, -8], [-9, -9, -9, -9], [40, 40, 40, 40]]) {
    const box = { cx: 200, cy: 60, hw, hh }, pts = outline(box, r, bow), b = innerBox([200, 60, hw, hh], r, bow), k = 0.75;      // 折线比曲线略小、再加半个像素的取整
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2, ix = b.w / 2 - b.r, iy = b.h / 2 - b.r, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      const x = cx + Math.sign(Math.cos(a)) * ix + (b.r - k) * Math.cos(a), y = cy + Math.sign(Math.sin(a)) * iy + (b.r - k) * Math.sin(a);
      assert.ok(inside(pts, x, y), `hw ${hw} bow ${bow} 角度 ${i}：(${x.toFixed(1)}, ${y.toFixed(1)})`);
    }
  }
});
