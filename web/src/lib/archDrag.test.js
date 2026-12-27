// 桥拱手势：什么时候算抓住、什么时候让给「往下拉呼出面板」、松手停在哪。
// 跑法（web 目录）：node --test src/lib/archDrag.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchArchDrag } from './archDrag.js';
import { archOn } from './moondustArch.js';

const W = 390, H = 844, P = archOn(W, H).pts;
const LEFT = P[6], TOP = P[32], RIGHT = P[58];

function stage(t, o = {}) {
  const doc = {}; globalThis.document = { hidden: false, addEventListener: (k, f) => { doc[k] = f; }, removeEventListener: (k) => { delete doc[k]; } };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0; const q = new Map(); let id = 0;
  t.mock.method(performance, 'now', () => now);
  globalThis.requestAnimationFrame = (f) => { q.set(++id, f); return id; };
  globalThis.cancelAnimationFrame = (i) => q.delete(i);
  const L = {}, log = { start: 0, moves: [], end: [] };
  const blank = { closest: () => null, nodeType: 0 };
  const root = { style: { cursor: '' }, getBoundingClientRect: () => ({ width: W, height: H }), setPointerCapture() {},
    addEventListener: (k, f) => { L[k] = f; }, removeEventListener: (k) => { delete L[k]; } };
  const off = watchArchDrag(root, { enabled: () => o.enabled ?? true, start: () => { log.start++; return o.from ?? 0; }, move: (v) => log.moves.push(v), end: (v) => log.end.push(v) });
  const ev = (type) => (k, [x, y], more = {}) => L[k]({ pointerId: 1, isPrimary: true, pointerType: type, button: 0, buttons: 1, clientX: x, clientY: y, target: blank, ...more });
  const frames = (n) => { for (let i = 0; i < n; i++) { now += 16; const fs = [...q.values()]; q.clear(); fs.forEach((f) => f(now)); } };
  // 呼出面板那边还看不看得见这根手指在动
  const muted = () => { let hit = false; L.touchmove({ stopImmediatePropagation() { hit = true; }, preventDefault() {}, cancelable: true }); return hit; };
  const hide = () => { document.hidden = true; doc.visibilitychange(); };
  return { root, log, off, hide, o, frames, muted, q, mouse: ev('mouse'), touch: ev('touch'), hold: (ms) => t.mock.timers.tick(ms) };
}

test('鼠标从左拖到右：天色连续走到 1，松手只收尾一次，之后不空转', (t) => {
  const s = stage(t);
  s.mouse('pointerdown', LEFT);
  for (let i = 7; i <= 64; i++) { s.mouse('pointermove', P[i]); s.frames(1); }
  assert.equal(s.root.style.cursor, 'grabbing');
  s.mouse('pointerup', P[64]); s.frames(120);
  assert.equal(s.log.start, 1); assert.deepEqual(s.log.end, [1]); assert.equal(s.q.size, 0);
  const m = s.log.moves;
  for (let i = 1; i < m.length; i++) assert.ok(m[i] >= m[i - 1] - 1e-9 && m[i] - m[i - 1] < 0.08, '一帧跳得太远');
});

test('抓在离当前天色很远的一处：滑过去，不跳', (t) => {
  const s = stage(t, { from: 0 });
  s.mouse('pointerdown', RIGHT); s.mouse('pointermove', P[54]); s.frames(1);
  assert.ok(s.log.moves[0] < 0.1); s.frames(120);
  assert.ok(s.log.moves.at(-1) > 0.8);
});

test('只点一下、点在拱外、按右键：什么都不发生', (t) => {
  const s = stage(t);
  s.mouse('pointerdown', TOP); s.mouse('pointerup', TOP);
  s.mouse('pointerdown', [W / 2, H / 2 - 20]); s.mouse('pointermove', [W / 2 + 80, H / 2]); s.mouse('pointerup', [0, 0]);
  s.mouse('pointerdown', TOP, { button: 2 }); s.mouse('pointermove', RIGHT);
  s.frames(5);
  assert.equal(s.log.start, 0);
});

test('此刻不接手势（有别的层盖着）：什么都不发生', (t) => {
  const s = stage(t, { enabled: false });
  s.mouse('pointerdown', LEFT); s.mouse('pointermove', TOP); s.frames(5);
  assert.equal(s.log.start, 0); assert.equal(s.root.style.cursor, '');
});

test('手指在拱腿上直接往下拉：让给呼出面板', (t) => {
  const s = stage(t);
  s.touch('pointerdown', RIGHT); s.touch('pointermove', [RIGHT[0] + 2, RIGHT[1] + 20]); s.touch('pointermove', [RIGHT[0] + 2, RIGHT[1] + 90]);
  s.frames(5);
  assert.equal(s.log.start, 0); assert.equal(s.muted(), false);
});

test('手指先按住再往下拖：归桥拱，呼出面板看不见它', (t) => {
  const s = stage(t, { from: 0.5 });
  s.touch('pointerdown', RIGHT); s.hold(200);
  assert.equal(s.muted(), true);
  s.touch('pointermove', P[63]); s.frames(120); s.touch('pointerup', P[63]); s.frames(5);
  assert.equal(s.log.start, 1); assert.equal(s.log.end.length, 1); assert.ok(s.log.end[0] > 0.95);
  assert.equal(s.muted(), false);
});

test('手指在拱顶顺着拱横着走：不用按住，当场开始', (t) => {
  const s = stage(t, { from: 0.5 });
  s.touch('pointerdown', TOP); s.touch('pointermove', P[37]); s.frames(3);
  assert.equal(s.log.start, 1);
});

test('拖到一半主页走了：停在手指最后指的地方并收尾', (t) => {
  const s = stage(t);
  s.mouse('pointerdown', LEFT); s.mouse('pointermove', TOP); s.frames(1);
  s.off();
  assert.ok(Math.abs(s.log.end[0] - 0.5) < 0.02); assert.equal(s.q.size, 0);
});

test('按着时呼出了别的层、松手落在它上面：回来后光标经过不会接着拖', (t) => {
  const s = stage(t);
  s.mouse('pointerdown', LEFT); s.mouse('pointermove', TOP, { buttons: 0 }); s.mouse('pointermove', RIGHT, { buttons: 0 }); s.frames(5);
  assert.equal(s.log.start, 0);
  s.mouse('pointerdown', LEFT); s.o.enabled = false; s.mouse('pointermove', TOP); s.frames(5);
  assert.equal(s.log.start, 0);
});

test('松手后还在滑就退到后台：当场落到手指指的地方', (t) => {
  const s = stage(t);
  s.mouse('pointerdown', LEFT); s.mouse('pointermove', TOP); s.mouse('pointerup', TOP); s.frames(2);
  assert.equal(s.log.end.length, 0);
  s.hide();
  assert.ok(Math.abs(s.log.end[0] - 0.5) < 0.02); assert.equal(s.q.size, 0);
});
