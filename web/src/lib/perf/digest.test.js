import test from 'node:test';
import assert from 'node:assert/strict';
import { callerOf, costlyProps, fileOf, invokerOf, nameOf, splitFrame, tally } from './digest.js';

test('代码位置只留文件名：域名、参数、内联脚本', () => {
  assert.equal(fileOf('https://appassets.androidplatform.net/app/assets/app-main-Ab12.js?token=secret'), 'app-main-Ab12.js');
  assert.equal(fileOf('https://appassets.androidplatform.net/app/'), 'index.html');
  assert.equal(fileOf('blob:https://x/123'), 'blob');
  assert.equal(fileOf(''), '');
});

test('触发者里的图片地址不进记录', () => {
  assert.equal(invokerOf('IMG[src=https://h/api/file?token=secret&p=a.png].onload'), 'IMG[src].onload');
  // 浏览器会截断过长的地址，右括号可能没了
  assert.equal(invokerOf('IMG[src=https://h/api/file?token=sec'), 'IMG[src]');
  assert.equal(invokerOf('https://h/assets/a.js?token=secret'), 'a.js');
  assert.equal(invokerOf('BUTTON.onclick'), 'BUTTON.onclick');
  assert.equal(invokerOf('IMG[src=https://h/a[1].png?token=secret].onload'), 'IMG[src].onload', '地址里自己带方括号');
  assert.equal(invokerOf('IMG#sess-42ab.onload'), 'IMG.onload', '元素 id 不留');
});

test('元素名：标签加前两个类，去掉 svelte 的散列类', () => {
  assert.equal(nameOf({ tagName: 'DIV', classList: ['svelte-1ab', 'd-dot', 'work', 'x'] }), 'div.d-dot.work');
  assert.equal(nameOf({ tagName: 'SPAN', classList: [] }), 'span');
  assert.equal(nameOf(null), '');
});

test('调用者：跳过监控自己的两层，取到位置', () => {
  const stack = 'Error\n    at window.requestAnimationFrame (https://h/a/perf-x.js:1:10)\n    at loop (https://h/a/app-main-Q.js:1:23456)\n    at https://h/a/b.js:2:3';
  assert.equal(callerOf(stack), 'app-main-Q.js:1:23456');
  assert.equal(callerOf('Error\n    at wrap (https://h/p.js:1:1)\n    at <anonymous>\n    at https://h/a/b.js:2:3'), 'b.js:2:3');
  assert.equal(callerOf(''), '?');
});

test('要主线程逐帧算的属性', () => {
  assert.deepEqual(costlyProps([{ offset: 0, transform: 'none', opacity: '0', easing: 'linear' }]), []);
  assert.deepEqual(costlyProps([{ backgroundPosition: '0' }, { backgroundPosition: '1', opacity: '1' }]), ['backgroundPosition']);
});

test('累加取前几名', () => {
  const t = tally();
  t.add('a', 5); t.add('b', 20); t.add('a', 9);
  assert.deepEqual(t.top(2), [['b', 1, 20, 20], ['a', 2, 14, 9]]);
  assert.deepEqual(t.top(1, 'n'), [['a', 2, 14, 9]]);
  t.clear();
  assert.deepEqual(t.top(2), []);
});

test('长帧拆分：脚本里被迫算的布局归到布局，不重复计', () => {
  const s = splitFrame({ startTime: 100, duration: 100, styleAndLayoutStart: 180, scripts: [{ duration: 50, forcedStyleAndLayoutDuration: 30 }] });
  assert.deepEqual(s, { js: 20, layout: 50, rest: 30 });
  assert.deepEqual(splitFrame({ startTime: 0, duration: 60, styleAndLayoutStart: 0, scripts: [] }), { js: 0, layout: 0, rest: 60 });
});
