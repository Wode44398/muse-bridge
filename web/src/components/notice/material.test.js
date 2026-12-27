// 托字的底不能只调在背景滤镜里：手机上滤镜整个不出过一次，卡成了透明的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIGHT, DARK, throughHold } from './material.js';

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

// 不画，只看元素怎么搭：够 slab 跑完 fit、look 就行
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
    const lit = h.kids.filter((e) => e.style.background), filtered = h.kids.filter((e) => e.style.backdropFilter && e.style.backdropFilter !== 'none');
    assert.equal(filtered.length, 1); assert.match(filtered[0].style.backdropFilter, plain ? /^blur/ : /^url/);
    assert.equal(lit.length, 1, '底色直接挂在 host 下'); assert.notEqual(lit[0], filtered[0]);
    const alpha = +lit[0].style.background.match(/([\d.]+)\)$/)[1];
    assert.ok(alpha >= (dark ? (plain ? 0.5 : 0.09) : 0.6), `${dark ? '暗' : '亮'}${plain ? '磨砂' : '透镜'}：${alpha}`);
  }
});
