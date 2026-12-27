import test from 'node:test';
import assert from 'node:assert/strict';
import { landingTop, landing } from './landing.js';

test('landingTop：目标对到滚动区顶边下方 inset 处，不会滚到负数', () => {
  assert.equal(landingTop({ scrollTop: 0, boxTop: 60, nodeTop: 860, inset: 12 }), 788);
  assert.equal(landingTop({ scrollTop: 788, boxTop: 60, nodeTop: 72, inset: 12 }), 788, '已经对齐：不动');
  assert.equal(landingTop({ scrollTop: 0, boxTop: 60, nodeTop: 64, inset: 12 }), 0);
});

/** 最小的 DOM：scroller > parent > node，上方内容高度 above 可变。 */
function rig() {
  const s = { above: 100, observers: [], off: 0, handlers: new Map() };
  const scroller = { scrollTop: 0, parentElement: null, css: 'auto', getBoundingClientRect: () => ({ top: 50 }) };
  const parent = { parentElement: scroller, css: 'visible' };
  const node = { parentElement: parent, css: 'visible', getBoundingClientRect: () => ({ top: 50 + s.above - scroller.scrollTop }) };
  globalThis.getComputedStyle = (el) => ({ overflowY: el.css, paddingTop: '2px' });
  globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; s.observers.push(this); } observe() { this.cb(); } disconnect() { this.dead = true; } };
  globalThis.window = { addEventListener: (ev, fn) => s.handlers.set(ev, fn), removeEventListener: (ev) => s.handlers.delete(ev) };
  s.grow = (h) => { s.above = h; for (const o of s.observers) if (!o.dead) o.cb(); };
  return { s, scroller, node };
}

test('上方内容晚到把目标推下去：重新对齐；用户动手之后不再抢', () => {
  const { s, scroller, node } = rig();
  const a = landing(node, true);
  assert.equal(scroller.scrollTop, 90);
  s.grow(700);
  assert.equal(scroller.scrollTop, 690);
  s.handlers.get('wheel')();
  scroller.scrollTop = 0;
  s.grow(900);
  assert.equal(scroller.scrollTop, 0);
  assert.equal(s.handlers.size, 0);
  a.destroy();
});

test('没有指定落点时什么都不做', () => {
  const { s, scroller, node } = rig();
  assert.equal(landing(node, false), undefined);
  assert.equal(scroller.scrollTop, 0);
  assert.equal(s.observers.length, 0);
});
