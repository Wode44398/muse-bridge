import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTouched, sortByMtime, insertByMtime, provisionalTitle, flagLog } from './sessionsOrder.js';

const mk = (id, mtime) => ({ id, mtime, title: id });
const ids = (l) => l.map((s) => s.id);

test('placeTouched: a touch whose mtime did not grow leaves the list untouched (same reference)', () => {
  const list = [mk('a', 300), mk('b', 200), mk('c', 100)];
  assert.equal(placeTouched(list, 'c', 100), list);   // same mtime
  assert.equal(placeTouched(list, 'c', 50), list);    // older mtime (stale / replayed event)
  assert.equal(placeTouched(list, 'b', 200), list);
});

test('placeTouched: a real write moves the row to its mtime position, not blindly to the top', () => {
  const list = [mk('a', 300), mk('b', 200), mk('c', 100)];
  assert.deepEqual(ids(placeTouched(list, 'c', 250)), ['a', 'c', 'b']);   // between a and b
  assert.deepEqual(ids(placeTouched(list, 'c', 400)), ['c', 'a', 'b']);   // newest → top
  assert.deepEqual(ids(placeTouched(list, 'a', 350)), ['a', 'b', 'c']);   // already top, stays
  assert.equal(placeTouched(list, 'c', 400)[0].mtime, 400);
});

test('placeTouched: the 09-13 scramble — old sessions touched with old mtimes stay put', () => {
  // server order (agent trading group): 2a9a(11:29) > 5270(04:23) > c51f(03:06) > 5a98 > b322
  const list = [mk('2a9a', 5), mk('5270', 4), mk('c51f', 3), mk('5a98', 2), mk('b322', 1)];
  let l = placeTouched(list, 'c51f', 3);   // spurious touch, same mtime
  l = placeTouched(l, '2a9a', 5);
  l = placeTouched(l, 'b322', 1);
  assert.deepEqual(ids(l), ['2a9a', '5270', 'c51f', '5a98', 'b322']);
});

test('placeTouched: unknown id → null (caller does a full refresh)', () => {
  assert.equal(placeTouched([mk('a', 1)], 'zzz', 9), null);
});

test('placeTouched: missing mtimes are treated as 0 and never crash', () => {
  const list = [{ id: 'a' }, mk('b', 10)];
  assert.deepEqual(ids(placeTouched(list, 'a', 20)), ['a', 'b']);
  assert.deepEqual(ids(placeTouched(list, 'a', 5)), ['b', 'a']);
});

test('sortByMtime: stable descending; sorted input returns the same reference', () => {
  const sorted = [mk('a', 3), mk('b', 2), mk('c', 1)];
  assert.equal(sortByMtime(sorted), sorted);
  const messy = [mk('c', 1), mk('a', 3), mk('b2', 2), mk('b1', 2)];
  assert.deepEqual(ids(sortByMtime(messy)), ['a', 'b2', 'b1', 'c']);   // equal mtimes keep input order
});

test('insertByMtime: a new row lands at its mtime position; a known id is a no-op (same reference)', () => {
  const list = [mk('a', 300), mk('b', 200), mk('c', 100)];
  assert.deepEqual(ids(insertByMtime(list, mk('n', 400))), ['n', 'a', 'b', 'c']);
  assert.deepEqual(ids(insertByMtime(list, mk('n', 250))), ['a', 'n', 'b', 'c']);
  assert.deepEqual(ids(insertByMtime(list, mk('n', 1))), ['a', 'b', 'c', 'n']);
  assert.equal(insertByMtime(list, mk('b', 999)), list);
  assert.equal(insertByMtime(list, null), list);
  assert.deepEqual(ids(insertByMtime([], mk('n', 1))), ['n']);
});

test('provisionalTitle: first non-empty line, capped', () => {
  assert.equal(provisionalTitle('\n  hello world \nsecond'), 'hello world');
  assert.equal(provisionalTitle(''), '');
  assert.equal(provisionalTitle('x'.repeat(200)).length, 81);
});

test('flagLog：请求发出之后总线说过的状态不被旧响应盖掉；请求之前的以响应为准', () => {
  const f = flagLog();
  f.note('a', { thinking: false, unread: 90 }, 100);
  f.note('b', { unread: 0 }, 40);
  const stale = [{ id: 'a', thinking: true }, { id: 'b', unread: 30 }, { id: 'c' }];
  assert.deepEqual(f.apply(stale, 50), [{ id: 'a', thinking: false, unread: 90 }, { id: 'b', unread: 30 }, { id: 'c' }]);
  assert.deepEqual(f.apply(stale, 200), stale);
  assert.equal(f.apply(stale, 50)[0].unread, 90, '后发的先回来，不影响还在路上的那次');
  f.note('a', { pending: true }, 120);
  assert.deepEqual(f.apply([{ id: 'a' }], 110), [{ id: 'a', pending: true }], '只盖请求之后说过的那几项');
  f.note('d', { thinking: true }, 100);
  f.note('d', { unread: 0 }, 300);
  assert.deepEqual(f.apply([{ id: 'd', thinking: false, unread: 250 }], 280), [{ id: 'd', thinking: false, unread: 0 }], '早先的「在跑」不随新的已读复活');
});
