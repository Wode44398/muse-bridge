import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLanding } from './landing.js';

// 假滚动容器：scrollTop 和浏览器一样夹在 [0, 最大] 里
function rig(opts = {}) {
  let now = 0, cb = null, top = 0;
  const el = {
    clientHeight: 800, scrollHeight: 4800,
    get scrollTop() { return Math.min(top, this.scrollHeight - this.clientHeight); },
    set scrollTop(v) { top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
  };
  const l = createLanding({
    el: () => el, toBottom: () => { el.scrollTop = el.scrollHeight; },
    raf: (f) => { cb = f; return 1; }, caf: () => { cb = null; }, now: () => now, ...opts,
  });
  const run = (ms) => { for (const end = now + ms; now < end;) { now += 16; const f = cb; cb = null; f?.(now); } };
  return { el, l, run, gap: () => el.scrollHeight - el.clientHeight - el.scrollTop };
}

test('占位轮次在补滚两帧之后才展开：仍然落到真正的底', () => {
  const r = rig();
  r.l.start(); r.run(48);
  assert.equal(r.gap(), 0);
  r.el.scrollHeight = 6700;
  assert.equal(r.gap(), 1900);
  r.run(32);
  assert.equal(r.gap(), 0);
});

test('排版先缩后涨把位置夹小，不算人往上滚', () => {
  const r = rig();
  r.l.start(); r.run(48);
  r.el.scrollHeight = 2000; r.el.scrollTop = r.el.scrollTop; r.el.scrollHeight = 6000;
  r.run(32);
  assert.equal(r.gap(), 0);
});

test('动手滚动（stop）之后不再写位置', () => {
  const r = rig();
  r.l.start(); r.run(48); r.l.stop();
  r.el.scrollTop = 1000; r.run(500);
  assert.equal(r.el.scrollTop, 1000);
});

test('自己安定才报结束，被人打断不报', () => {
  let ended = 0;
  const a = rig({ onEnd: () => { ended++; } });
  a.l.start(); a.run(1700);
  assert.equal(ended, 1);
  a.l.start(); a.run(100); a.l.stop(); a.run(2000);
  assert.equal(ended, 1);
});

test('手指按着时不写，松手后接着落底', () => {
  let down = true;
  const r = rig({ paused: () => down });
  r.l.start(); r.run(200);
  assert.equal(r.el.scrollTop, 0);
  down = false; r.run(32);
  assert.equal(r.gap(), 0);
});

test('安定后自己结束；高度一直变也有上限；流式输出不顺延', () => {
  const a = rig(); a.l.start(); a.run(1700);
  assert.equal(a.l.active, false);
  const grow = (r, ms) => { for (let t = 0; t < ms; t += 16) { r.el.scrollHeight += 5; r.run(16); } };
  const b = rig(); b.l.start(); grow(b, 3000);
  assert.equal(b.l.active, true);
  grow(b, 1100);
  assert.equal(b.l.active, false);
  const c = rig({ growing: () => true }); c.l.start(); grow(c, 1700);
  assert.equal(c.l.active, false);
});
