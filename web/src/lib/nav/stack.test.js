import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackStack, PASS } from './stack.js';

test('后开先关：返回的顺序是打开顺序的逆序', () => {
  const s = createBackStack();
  const log = [];
  const offA = s.push(() => { log.push('a'); offA(); });
  const offB = s.push(() => { log.push('b'); offB(); });
  const offC = s.push(() => { log.push('c'); offC(); });
  assert.equal(s.back('home'), true);
  assert.equal(s.back('home'), true);
  assert.equal(s.back('home'), true);
  assert.deepEqual(log, ['c', 'b', 'a']);
  assert.equal(s.back('home'), false, '栈空了：没人管');
});

test('休眠分页里开着的层不吃别的屏的返回', () => {
  const s = createBackStack();
  let closed = 0;
  s.push(() => { closed++; }, { screen: 'claude', name: 'workbench' });
  assert.equal(s.back('home'), false, '人在主页：Claude 页的工作区不算数');
  assert.equal(s.back('agy'), false);
  assert.equal(closed, 0);
  assert.equal(s.top('home'), null);
  assert.equal(s.back('claude'), true, '回到 Claude 页：它还在，照常关');
  assert.equal(closed, 1);
});

test('一个页面挂在两个屏名下：给一组屏名，哪个名字下都算', () => {
  const s = createBackStack();
  let n = 0;
  s.push(() => { n++; }, { screen: ['harness', 'antigravity'] });
  assert.equal(s.back('antigravity'), true);
  assert.equal(s.back('harness'), true);
  assert.equal(s.back('claude'), false);
  assert.equal(n, 2);
  assert.equal(s.trace('claude')[0].screen, 'harness|antigravity');
});

test('全局浮层（不带 screen）在哪一屏都算，并且压在这一屏的层上面时先关它', () => {
  const s = createBackStack();
  const log = [];
  s.push(() => log.push('drawer'), { screen: 'claude', name: 'drawer' });
  s.push(() => log.push('settings'), { name: 'settings' });
  assert.deepEqual(s.top('claude'), { name: 'settings', screen: null });
  s.back('claude');
  assert.deepEqual(log, ['settings']);
  // 屏在设置底下被换掉了（通知跳转）：设置照样关得掉，Claude 的抽屉不算
  assert.deepEqual(s.top('agy'), { name: 'settings', screen: null });
  assert.equal(s.count('agy'), 1);
  assert.equal(s.count('claude'), 2);
});

test('一层可以管好几步：处理函数自己决定退一格还是收掉', () => {
  const s = createBackStack();
  let depth = 3, open = true;
  const off = s.push(() => { if (depth > 1) depth--; else { open = false; off(); } }, { screen: 'files' });
  s.back('files'); s.back('files');
  assert.equal(depth, 1);
  assert.equal(open, true);
  s.back('files');
  assert.equal(open, false);
  assert.equal(s.back('files'), false);
});

test('PASS：这一下不归我管，交给下面那层；别的返回值（含 false / null）都算管过了', () => {
  const s = createBackStack();
  const log = [];
  s.push(() => { log.push('below'); return false; });
  s.push(() => { log.push('pass'); return PASS; });
  assert.equal(s.back('home'), true);
  assert.deepEqual(log, ['pass', 'below']);
  const only = createBackStack();
  only.push(() => PASS);
  assert.equal(only.back('home'), false, '全都不管 = 没人管');
});

test('处理函数抛错也算管过了，不往下掉', () => {
  const s = createBackStack();
  let below = 0;
  s.push(() => { below++; });
  s.push(() => { throw new Error('boom'); });
  assert.equal(s.back('home'), true);
  assert.equal(below, 0);
});

test('处理函数里顺手注销了下面的层：不会再去调它', () => {
  const s = createBackStack();
  let lower = 0;
  const offLower = s.push(() => { lower++; });
  s.push(() => { offLower(); return PASS; });
  assert.equal(s.back('home'), false);
  assert.equal(lower, 0);
});

test('注销可重复调；重新登记的层回到栈顶', () => {
  const s = createBackStack();
  const log = [];
  const offA = s.push(() => log.push('a'), { name: 'a' });
  s.push(() => log.push('b'), { name: 'b' });
  offA(); offA();
  s.push(() => log.push('a2'), { name: 'a' });
  assert.equal(s.top('home').name, 'a');
  s.back('home');
  assert.deepEqual(log, ['a2']);
  assert.deepEqual(s.trace('home').map((x) => x.name), ['a', 'b']);
});

test('容器层：同一拍里先登记的那几层是它里面的东西，容器垫到它们下面', () => {
  let t = 1;
  const s = createBackStack({ tick: () => t });
  const log = [];
  s.push(() => log.push('earlier'), { screen: 'claude', name: 'earlier' });   // 上一拍就开着的：留在容器下面
  t = 2;
  // 重新打开工作区的那一拍：卡里上次留下的转录先登记（子组件的副作用先跑），工作区后登记
  const offInner = s.push(() => { log.push('transcript'); offInner(); }, { screen: 'claude', name: 'transcript' });
  const offBox = s.push(() => { log.push('workbench'); offBox(); }, { screen: 'claude', name: 'workbench', container: true });
  assert.deepEqual(s.trace('claude').map((x) => x.name), ['transcript', 'workbench', 'earlier']);
  s.back('claude'); s.back('claude'); s.back('claude');
  assert.deepEqual(log, ['transcript', 'workbench', 'earlier']);
});

test('容器层只越过同一作用域的同拍层；之后才开的层照常在它上面', () => {
  let t = 1;
  const s = createBackStack({ tick: () => t });
  s.push(() => {}, { name: 'global-same-tick' });                                  // 全局层：不是这个容器里的
  s.push(() => {}, { screen: 'claude', name: 'box', container: true });
  assert.deepEqual(s.trace('claude').map((x) => x.name), ['box', 'global-same-tick']);
  t = 2;
  s.push(() => {}, { screen: 'claude', name: 'later' });
  assert.equal(s.top('claude').name, 'later');
  // 不给 tick：每次登记都是新的一拍，容器不下沉
  const plain = createBackStack();
  plain.push(() => {}, { name: 'a' });
  plain.push(() => {}, { name: 'box', container: true });
  assert.equal(plain.top('home').name, 'box');
});

test('has：按名字问这一屏上有没有这层（别的屏上休眠着的不算）', () => {
  const s = createBackStack();
  s.push(() => {}, { screen: 'claude', name: 'drawer' });
  s.push(() => {}, { name: 'settings' });
  assert.equal(s.has('drawer', 'claude'), true);
  assert.equal(s.has('drawer', 'home'), false, '人在主页：Claude 页的抽屉不算开着');
  assert.equal(s.has('settings', 'home'), true);
  assert.equal(s.has('routines', 'claude'), false);
});
