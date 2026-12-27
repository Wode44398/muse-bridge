import test from 'node:test';
import assert from 'node:assert/strict';
import { startIndex, FIRST } from './window.js';

const mk = (n, p = 'k') => Array.from({ length: n }, (_, i) => ({ key: p + i }));
const none = { id: '', key: '', count: 0 };

test('打开长线程只画末尾几轮，短线程全画', () => {
  assert.equal(startIndex(mk(30), none, 'a'), 30 - FIRST);
  assert.equal(startIndex(mk(2), none, 'a'), 0);
  assert.equal(startIndex([], none, 'a'), 0);
});
test('往前翻出更早的一页：起点还是原来那一轮，新读进来的先不画', () => {
  const turns = mk(5);
  assert.equal(startIndex([...mk(30, 'old'), ...turns], { id: 'a', key: 'k0', count: 5 }, 'a'), 30);
});
test('末尾长出新的一轮：起点不动', () => {
  assert.equal(startIndex(mk(31), { id: 'a', key: 'k26', count: 4 }, 'a'), 26);
});
test('同一条线程重读历史（key 全换）：画着几轮还画几轮', () => {
  assert.equal(startIndex(mk(30, 'new'), { id: 'a', key: 'k10', count: 20 }, 'a'), 10);
});
test('重读后多出一轮：按轮 id 认回起点，看着的不收走', () => {
  const again = Array.from({ length: 9 }, (_, i) => ({ key: 'n' + i, id: 't' + i }));
  assert.equal(startIndex(again, { id: 'a', key: 'k0', tid: 't0', count: 8 }, 'a'), 0);
});
test('先挂上在跑的一轮，历史后到：补到末尾几轮，不只剩它', () => {
  assert.equal(startIndex([...mk(20, 'h'), { key: 'live' }], { id: 'a', key: 'live', count: 1 }, 'a'), 21 - FIRST);
});
test('换线程：从头按末尾几轮算', () => {
  assert.equal(startIndex(mk(30, 'z'), { id: 'a', key: 'k0', count: 30 }, 'b'), 30 - FIRST);
});
