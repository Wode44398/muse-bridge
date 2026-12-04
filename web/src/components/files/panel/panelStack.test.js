import test from 'node:test';
import assert from 'node:assert/strict';
import { chainOf, planNav } from './panelStack.js';

const key = (scope) => (p) => scope + '|' + p;
const paths = (c) => c.map((x) => (x.kind === 'pchome' ? '#home' : x.path));

test('一条路径垫出从位置根到它自己的每一层', () => {
  assert.deepEqual(paths(chainOf('', { key: key('ws') })), ['']);
  assert.deepEqual(paths(chainOf('a/b/c', { key: key('ws') })), ['', 'a', 'a/b', 'a/b/c']);
  assert.deepEqual(paths(chainOf('/a//b/', { key: key('ws') })), ['', 'a', 'a/b']);
  assert.equal(chainOf('a', { key: key('ws') })[1].lk, 'ws|a');
});

test('这台电脑：最底下多垫一页位置主页；只去主页时就那一页', () => {
  assert.deepEqual(paths(chainOf('x', { key: key('dt:1'), pc: true })), ['#home', '', 'x']);
  assert.deepEqual(paths(chainOf('', { key: key('dt:1'), pc: true, home: true })), ['#home']);
  // 不是「这台电脑」时 home 不起作用
  assert.deepEqual(paths(chainOf('', { key: key('ws'), home: true })), ['']);
});

test('进文件夹是推页，返回是退页，同一页是刷新', () => {
  const k = key('ws');
  const root = chainOf('', { key: k }), a = chainOf('a', { key: k }), ab = chainOf('a/b', { key: k });
  assert.deepEqual(planNav(root, a), { how: 'push', keep: 1 });
  assert.deepEqual(planNav(root, ab), { how: 'push', keep: 1 });       // 一下进两层也是推（中间那层只垫着）
  assert.deepEqual(planNav(ab, a), { how: 'pop', keep: 2 });
  assert.deepEqual(planNav(ab, root), { how: 'pop', keep: 1 });         // 一下退到根
  assert.deepEqual(planNav(ab, ab), { how: 'same', keep: 3 });
});

test('换位置、跳到旁支、头一次落位都是换一棵树', () => {
  const ws = key('ws'), d = key('D:');
  assert.equal(planNav([], chainOf('a', { key: ws })).how, 'swap');                         // 头一次落位
  assert.equal(planNav(chainOf('a', { key: ws }), chainOf('a', { key: d })).how, 'swap');   // 同名路径、另一个盘
  assert.deepEqual(planNav(chainOf('a/b', { key: ws }), chainOf('a/c', { key: ws })), { how: 'swap', keep: 2 });   // 旁支：共同的两层留用
});

test('这台电脑：从位置主页进某个位置是推，退回主页是退；换一个位置是换', () => {
  const home = chainOf('', { key: key('dt:1'), pc: true, home: true });
  const loc1 = chainOf('', { key: key('dt:1'), pc: true }), loc2 = chainOf('', { key: key('dt:2'), pc: true });
  assert.deepEqual(planNav(home, loc1), { how: 'push', keep: 1 });
  assert.deepEqual(planNav(loc1, home), { how: 'pop', keep: 1 });
  assert.deepEqual(planNav(loc1, loc2), { how: 'swap', keep: 1 });
});
