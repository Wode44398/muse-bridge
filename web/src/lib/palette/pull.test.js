// 下拉面板的几何（pull.js）：两头和胶囊、Dock 严丝合缝，途中不跳，字不露到玻璃外面。
import test from 'node:test';
import assert from 'node:assert/strict';
import { PULL, reachOf, targets, panelAt, barAt, keepApart, dockAim, progressAt, distanceAt, travelOf, lands, gateAt, headAt, leanAt, rowAt, capAt, iconAt, lensAt, hintAt, veilAt, gripAt } from './pull.js';
import { speedometer, watchPullDown } from './pulldown.js';

const PHONE = { vw: 360, vh: 840 };
const pill = { x: 268, y: 54, w: 76, h: 40, r: 20 }, dock = { x: 21, y: 752, w: 318, h: 70, r: 30 };
const make = (o = {}) => { const t = targets({ ...PHONE, top: pill.y, right: pill.x + pill.w, natural: 316, ...o }); return { ...t, pill, dock, L: travelOf(t.panel.h, pill.h) }; };
const panel = (z, p) => panelAt(p, p * z.L, z, z.panel.h), bar = (z, p) => barAt(dockAim(p * z.L), z, z.bar);
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const SIZES = [0, 100, 316, 540, 2000];                    // 里面的东西：空的、一行、常见的一屏、放得下的最多、要滚

test('合着时就是胶囊和 Dock 原来的外框、原来的材质', () => {
  for (const natural of SIZES) {
    const z = make({ natural }), a = panel(z, 0), b = bar(z, 0);
    for (const k of ['x', 'y', 'w', 'h', 'r']) { near(a[k], pill[k]); near(b[k], dock[k]); }
    assert.equal(a.tone, 0); assert.equal(b.tone, 0);
  }
  assert.equal(gateAt(0), 0); assert.equal(veilAt(0), 0); assert.equal(iconAt(0, 0, 5), 1); assert.equal(iconAt(0, 4, 5), 1); assert.equal(lensAt(0), 0);
});

test('不管里面有多少东西，开到底时每一段都走完了', () => {
  for (const natural of SIZES) {
    const z = make({ natural }), u = z.L;
    for (const f of [(v) => gateAt(v, 150), (v) => headAt(v, 150), veilAt, gripAt, dockAim]) assert.equal(f(u), 1, `${f.name} 停在 ${f(u)}（内容高 ${natural}）`);
    for (const f of [lensAt, hintAt]) assert.equal(f(1), 1);
    for (let i = 0; i < 5; i++) assert.equal(iconAt(1, i, 5), 0);
    near(panel(z, 1).x, z.panel.x); near(panel(z, 1).tone, 1); near(bar(z, 1).h, PULL.bar);
  }
});

test('开着时落在各自的位置上，两块不相叠、都在屏幕里', () => {
  for (const [vw, vh] of [[320, 640], [360, 840], [393, 852], [656, 728], [752, 835], [1180, 820]]) for (const natural of [40, 316, 2000]) {
    const z = { ...targets({ vw, vh, top: 54, right: vw - 16, natural }), pill: { ...pill, x: vw - 92 }, dock: { ...dock, y: vh - 88, x: (vw - 318) / 2 } };
    z.L = travelOf(z.panel.h, 40);
    const a = panel(z, 1), b = bar(z, 1);
    near(a.x, z.panel.x); near(a.w, z.panel.w); near(a.h, z.panel.h);
    assert.ok(a.x >= PULL.side - 0.01 && a.x + a.w <= vw - PULL.side + 0.01, `${vw}: ${a.x} ${a.w}`);
    assert.ok(a.y + a.h <= b.y - PULL.gap + 1, `${vw}x${vh} 相叠：${a.y + a.h} / ${b.y}`);
    assert.equal(z.scroll, natural === 2000);
  }
});

test('两块从不相叠：停着时原样，顶上去越走越紧、不会碰到', () => {
  for (const natural of SIZES) for (const [vw, vh] of [[320, 640], [360, 840]]) {
    const t = targets({ vw, vh, top: 54, right: vw - 16, natural }), top = t.bar.bottom - t.bar.h;
    assert.equal(keepApart(t.panel.h, t.panel.y, top), t.panel.h);
  }
  let last = keepApart(99, 54, 500);
  for (let h = 100; h < 700; h++) { const v = keepApart(h, 54, 500); assert.ok(v >= last && v - last < 1.001 && 54 + v <= 500 - 4, `${h} → ${v}`); last = v; }
});

test('面板按里面的东西定高，放不下才滚；键盘出来时让出地方', () => {
  assert.equal(make({ natural: 100 }).panel.h, PULL.head + 100 + PULL.foot);
  assert.equal(make({ natural: 0 }).panel.h, PULL.min);
  const z = make({ natural: 600, vh: 540, kb: true });
  assert.ok(z.scroll); assert.equal(z.bar.bottom, 540 - PULL.keyboard);
  assert.ok(z.panel.y + z.panel.h + PULL.gap <= z.bar.bottom - z.bar.h);
});

test('随手指往下，两块的四条边都连着走、不回头', () => {
  const z = make();
  let a0 = panel(z, 0), b0 = bar(z, 0);
  for (let i = 1; i <= 400; i++) {
    const p = i / 400, a = panel(z, p), b = bar(z, p);
    assert.ok(a.x <= a0.x + 1e-6 && a.w >= a0.w - 1e-6 && a.h >= a0.h - 1e-6, `面板在 p=${p} 回头`);
    assert.ok(Math.abs(a.x - a0.x) < 5 && Math.abs(a.h - a0.h) < 2 && Math.abs(b.y - b0.y) < 1 && Math.abs(b.w - b0.w) < 1, `在 p=${p} 跳了`);
    a0 = a; b0 = b;
  }
});

test('面板里的字不管停在哪儿都在玻璃里面：离左沿有余地，行不露到下沿外面', () => {
  for (const natural of SIZES.slice(1)) for (const wide of [{}, { vw: 752, vh: 835, right: 736 }]) {
    const z = make({ natural, ...wide }), E = reachOf(z.panel);
    if (wide.vw) z.pill = { ...pill, x: 660 };
    for (let i = 0; i <= 300; i++) {
      const p = i / 300, u = p * z.L, a = panel(z, p), text = z.panel.x + 20 + leanAt(a, z.panel);   // 字和图标从左沿往里 20 起
      if (gateAt(u, E) > 0.02 || headAt(u, E) > 0.02) assert.ok(text - a.x >= 10, `p=${p} 离左沿只剩 ${(text - a.x).toFixed(1)}`);
      for (let r = 0; r < 5; r++) { const top = PULL.head + r * 56; if (rowAt(a.h, top, 56) > 0.5) assert.ok(top + 46 <= a.h, `p=${p} 第 ${r} 行露出去`); }
    }
  }
});

test('动作卡从下往上长：每一样都等玻璃的上沿盖过它的字才显出来，长到位时全都显全', () => {
  const act = 48, cap = 60, n = 6, total = 10 + n * act + cap;                                // 底边留白 10；动作 48 高、字在正中 20 高；卡头 60 高、字离顶 12
  for (let e = 0; e <= total; e++) {
    for (let i = 0; i < n; i++) if (e < 10 + i * act + 24) assert.equal(rowAt(e, 10 + i * act, act), 0, `上沿在 ${e} 第 ${i} 项`);
    if (e < total - 12) assert.equal(capAt(e, total), 0);
  }
  for (let i = 0; i < n; i++) assert.equal(rowAt(total, 10 + i * act, act), 1);
  assert.equal(capAt(total - 0.9, total), 1);                                                // 弹簧停在差零点几像素处也算到位
});

test('玻璃的下沿和手指一比一，拉过头越来越紧；和反函数对得上', () => {
  for (const natural of [316, 540]) {
    const z = make({ natural });
    for (const d of [30, 96, 200, 300]) near(panel(z, progressAt(d, z.L)).h, pill.h + d);
  }
  const L = travelOf(378); near(L, 338);
  near(progressAt(0, L), 0); near(progressAt(-30, L), 0); near(progressAt(L, L), 1);
  assert.ok((progressAt(L + 60, L) - 1) * L > 4 && (progressAt(L + 4000, L) - 1) * L < 27);
  assert.ok(progressAt(L + 120, L) - progressAt(L + 60, L) < progressAt(L + 60, L) - progressAt(L, L));
  for (const p of [0, 0.2, 0.7, 1]) near(progressAt(distanceAt(p, L), L), p);
  assert.equal(travelOf(100), PULL.short);
});

test('放手落哪边：甩得快听方向的，慢的看走了多少像素；从开着起手同样要走够；半路接住听手的', () => {
  for (const L of [PULL.short, 500]) {
    assert.equal(lands(0, 20, 600, L), 1); assert.equal(lands(L, -20, -600, L), 0);
    assert.equal(lands(0, 80, 0, L), 0); assert.equal(lands(0, 110, 0, L), 1);
    assert.equal(lands(L, -80, 0, L), 1); assert.equal(lands(L, -110, 0, L), 0);
    assert.equal(lands(L, -60, -350, L), 0); assert.equal(lands(0, 60, 350, L), 1);         // 轻推一下：走得不多，但手还在往那边去
    assert.equal(lands(0, 200, -500, L), 0);                                                // 拉出来又往回甩 = 不要了
    assert.equal(lands(L, 60, 0, L), 1);                                                    // 开着又往下拉伸
    // 正开合到一半时接住：往哪边挪就去哪边；刚起步、快到头时接住，和从那一头起手一样
    assert.equal(lands(L / 2, 16, 0, L), 1); assert.equal(lands(L / 2, -16, 0, L), 0);
    assert.equal(lands(L - 8, -16, 0, L), 1); assert.equal(lands(8, 16, 0, L), 0);
  }
  assert.equal(lands(300, 4, 0, 500), 1); assert.equal(lands(200, -4, 0, 500), 0);          // 几乎没挪：过没过半
});

test('图标从右往左依次沉下去，最左边那枚走完放大镜才整个浮上来', () => {
  const n = 5;
  for (const d of [0.1, 0.2, 0.35, 0.5]) for (let i = 1; i < n; i++) assert.ok(iconAt(d, i, n) <= iconAt(d, i - 1, n) + 1e-9);
  assert.ok(iconAt(0.7, 0, n) < 0.02 && lensAt(0.7) < 0.5);
  assert.equal(iconAt(0.5, 0, 1), 0);
});

test('手上的速度：短促一甩也量得准，停住再放手按 0 算', () => {
  let t = 0; const s = speedometer();
  s.reset(300, t); for (const y of [300, 330, 365]) { t += 16; s.add(y, t); }                 // 只来得及报三次
  near(s.read(t + 8), ((365 - 300) / 48) * 1000, 1);
  assert.equal(s.read(t + 120), 0);
  s.reset(500, t); for (let i = 0; i < 40; i++) { t += 16; s.add(500, t); } for (const y of [470, 430, 390]) { t += 16; s.add(y, t); }   // 先按住不动、再往上甩
  assert.ok(s.read(t) < -900, `${s.read(t)}`);
});

test('手势：按在主页根上连着拉几次都接得住；按着的那个元素中途没了也跟到松手', () => {
  const log = [], root = new EventTarget(), row = new EventTarget();
  const off = watchPullDown(root, { enabled: () => true, arm: () => log.push('arm'), disarm: () => log.push('disarm'), start: () => log.push('start'), move: (d) => log.push(d), end: () => log.push('end') });
  // 元素还在页面里时，事件先到它、再冒到根上（同一个事件对象）；移出去之后只到它自己。target 只在按下时用到
  const fire = (type, y, { on = root, gone = false } = {}) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperties(e, { target: { value: on }, touches: { value: type === 'touchend' ? [] : [{ identifier: 1, clientX: 100, clientY: y }] } });
    if (on !== root) on.dispatchEvent(e);
    if (!gone) root.dispatchEvent(e);
  };
  for (let i = 0; i < 3; i++) {
    log.length = 0;
    fire('touchstart', 300); fire('touchmove', 312); fire('touchmove', 340); fire('touchend');
    assert.deepEqual(log, ['arm', 'start', 0, 28, 'end'], `第 ${i + 1} 次`);
  }
  log.length = 0;
  fire('touchstart', 300, { on: row }); fire('touchmove', 312, { on: row }); fire('touchmove', 340, { on: row });
  fire('touchmove', 380, { on: row, gone: true }); fire('touchend', 0, { on: row, gone: true });
  assert.deepEqual(log, ['arm', 'start', 0, 28, 68, 'end']);
  log.length = 0;
  fire('touchstart', 300); fire('touchmove', 280); fire('touchend');
  assert.deepEqual(log, ['arm', 'disarm']);                                                  // 往上走的不是这个手势
  off(); log.length = 0; fire('touchstart', 300); assert.deepEqual(log, []);
});
