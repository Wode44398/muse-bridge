// 采集器在假窗口里跑：换画面交出旧数据、帧回调归到要它的人、关掉以后一切还原。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollector } from './collect.js';

function fakeWindow({ anims = [] } = {}) {
  const on = new Map(), queue = [], observers = [];
  const listen = (t, f) => on.set(t, [...(on.get(t) || []), f]), drop = (t, f) => on.set(t, (on.get(t) || []).filter((x) => x !== f));
  class PO { static supportedEntryTypes = ['long-animation-frame', 'event', 'resource']; constructor(cb) { this.cb = cb; observers.push(this); } observe(o) { this.type = o.type; } disconnect() { this.off = true; } }
  const win = {
    innerWidth: 400, innerHeight: 800, performance: { now: () => performance.now() }, PerformanceObserver: PO,
    requestAnimationFrame(cb) { queue.push(cb); return queue.length; },
    addEventListener: listen, removeEventListener: drop,
    document: { hidden: false, addEventListener: listen, removeEventListener: drop, getAnimations: () => anims, querySelectorAll: () => [], getElementsByTagName: () => ({ length: 9 }) },
  };
  return { win, on, observers, tick: () => { for (const cb of queue.splice(0)) cb(16); }, emit: (type, e) => observers.filter((o) => o.type === type && !o.off).forEach((o) => o.cb({ getEntries: () => [e] })) };
}
const el = (cls, rect = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }, seen = true) => ({ tagName: 'DIV', classList: [cls], checkVisibility: () => seen, getBoundingClientRect: () => rect });
const anim = (name, target, frames = [{ opacity: 0 }]) => ({ playState: 'running', animationName: name, effect: { target, getKeyframes: () => frames } });

test('换画面：交出上一种画面的数据并清零；没换就不交', () => {
  const f = fakeWindow(), c = createCollector(f.win);
  c.start();
  assert.ok(c.enter('home'));
  f.emit('long-animation-frame', { startTime: 0, duration: 120, styleAndLayoutStart: 100, scripts: [{ invoker: 'DIV.onclick', sourceURL: 'https://h/a.js?token=x', sourceCharPosition: 7, sourceFunctionName: 'go', duration: 80 }] });
  assert.equal(c.enter('home'), null);
  const web = c.enter('claude');
  assert.equal(web.long.n, 1);
  assert.deepEqual(web.long.by[0], ['DIV.onclick|a.js:7|go', 1, 80, 80]);
  assert.equal(JSON.stringify(web).includes('token'), false);
  assert.equal(c.take().long, undefined);
  c.stop();
});

test('帧回调：照样执行、次数数得准、抽查的归到要它的地方', () => {
  const f = fakeWindow(), c = createCollector(f.win);
  c.start();
  let ran = 0;
  for (let i = 0; i < 400; i++) { f.win.requestAnimationFrame(() => { ran++; }); f.tick(); }
  const { raf } = c.take();
  assert.equal(ran, 400);
  assert.equal(raf.n, 400);
  assert.ok(raf.picked >= 8 && raf.picked <= 20, String(raf.picked));
  c.stop();
});

test('回调抛错照常抛，不被监控吞掉', () => {
  const f = fakeWindow(), c = createCollector(f.win);
  c.start();
  let thrown = 0;
  for (let i = 0; i < 60; i++) { f.win.requestAnimationFrame(() => { throw new Error('x'); }); try { f.tick(); } catch { thrown++; } }
  assert.equal(thrown, 60);
  c.stop();
});

test('动画清单：只列看得见的，标出要主线程逐帧算的属性', () => {
  const off = { left: 0, top: 900, right: 10, bottom: 910, width: 10, height: 10 };
  const f = fakeWindow({ anims: [anim('shine', el('tool'), [{ backgroundPosition: '0' }]), anim('spin', el('dot')), anim('spin', el('dot')), anim('far', el('x', off)), anim('gone', el('y', undefined, false)), { ...anim('done', el('z')), playState: 'finished' }] });
  const c = createCollector(f.win);
  c.start(); c.takeSnap();
  const { anim: a } = c.take();
  assert.deepEqual(a.on, [['spin@div.dot', 2, ''], ['shine@div.tool', 1, 'backgroundPosition']]);
  assert.deepEqual([a.total, a.hidden, a.dom], [5, 2, 9]);
  c.stop();
});

test('退到后台：攒着的帧回调次数不带到回来后的那一段', () => {
  const f = fakeWindow(), c = createCollector(f.win);
  c.start();
  for (let i = 0; i < 50; i++) f.win.requestAnimationFrame(() => {});
  f.win.document.hidden = true;
  for (const cb of f.on.get('visibilitychange')) cb();
  assert.equal(c.take().raf.n, 0);
  c.stop();
});

test('关掉：原函数、监听、观察器、挂在窗口上的入口全部还原', () => {
  const f = fakeWindow(), raw = f.win.requestAnimationFrame, c = createCollector(f.win);
  c.start();
  assert.notEqual(f.win.requestAnimationFrame, raw);
  c.stop();
  assert.equal(f.win.requestAnimationFrame, raw);
  assert.equal('__perf' in f.win, false);
  assert.ok(f.observers.every((o) => o.off));
  assert.ok([...f.on.values()].every((l) => l.length === 0));
});
