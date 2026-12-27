import test from 'node:test';
import assert from 'node:assert/strict';
import { chain, newHistory, pop, push, record, travel } from './trail.js';

const pages = { a: { id: 'a' }, 'a/b': { id: 'a/b', parent: 'a' }, 'a/b/c': { id: 'a/b/c', parent: 'a/b' } };
const pageOf = (id) => pages[id];

test('直达补全祖先，看不见的跳过；还不知道的先不放，但要说一声', () => {
  assert.deepEqual(chain({ page: 'a/b/c', arg: '1', row: 'x.y' }, pageOf, () => true), { trail: [{ page: 'a' }, { page: 'a/b' }, { page: 'a/b/c', arg: '1', row: 'x.y' }], wait: false });
  assert.deepEqual(chain({ page: 'a/b/c' }, pageOf, (p) => p.id !== 'a/b'), { trail: [{ page: 'a' }, { page: 'a/b/c' }], wait: false });
  assert.deepEqual(chain({ page: 'a/b/c' }, pageOf, (p) => (p.id === 'a/b' ? undefined : true)), { trail: [{ page: 'a' }, { page: 'a/b/c' }], wait: true });
  assert.deepEqual(chain({ page: 'a/b/c' }, pageOf, () => undefined), { trail: [{ page: 'a/b/c' }], wait: true });
  assert.deepEqual(chain({ page: 'a' }, pageOf, () => true), { trail: [{ page: 'a' }], wait: false });
  // 上级还没搬：新外壳画不出它，返回时跳过
  assert.deepEqual(chain({ page: 'a/b/c' }, (id) => (id === 'a/b' ? { ...pageOf(id), legacy: true } : pageOf(id)), () => true), { trail: [{ page: 'a' }, { page: 'a/b/c' }], wait: false });
});

test('推入：同一页就地换行和标签，不叠两层；同一页不同对象算两层', () => {
  const one = push([], { page: 'a', tab: 't' });
  assert.deepEqual(push(one, { page: 'a', row: 'x.y' }), [{ page: 'a', tab: 't', row: 'x.y' }]);
  assert.deepEqual(push(push(one, { page: 'a', row: 'x.y' }), { page: 'a' }), [{ page: 'a', tab: 't' }], '再点一次不带行的，旧的行不留着');
  assert.equal(push([{ page: 'a', arg: '1' }], { page: 'a', arg: '2' }).length, 2);
  assert.equal(push(push(push([], { page: 'a' }), { page: 'a/b' }), { page: 'a' }).length, 3, '绕一圈回到同一页是新的一层');
});

test('返回：窄屏退到根页再关，宽屏在一级页上关，从应用页直达的一步关', () => {
  const two = [{ page: 'a' }, { page: 'a/b' }];
  assert.deepEqual(pop(two), { trail: [{ page: 'a' }], close: false });
  assert.deepEqual(pop([{ page: 'a' }]), { trail: [], close: false });
  assert.equal(pop([]).close, true);
  assert.equal(pop([{ page: 'a' }], { wide: true }).close, true);
  assert.deepEqual(pop(two, { wide: true }), { trail: [{ page: 'a' }], close: false });
  assert.equal(pop(two, { landing: true }).close, true);
});

test('后退与前进记的是整条轨迹', () => {
  const A = [{ page: 'a' }], B = [{ page: 'a' }, { page: 'a/b' }], C = [{ page: 'a/b/c' }];
  let h = record(record(newHistory(A), B), B);
  assert.equal(h.list.length, 2, '位置没变不记');
  assert.equal(record(h, [{ page: 'a' }, { page: 'a/b', row: 'x.y' }]).list.length, 2, '只换高亮的行不算一步');
  h = travel(h, -1);
  assert.deepEqual(h.list[h.i], A);
  assert.equal(travel(h, -1), null);
  assert.deepEqual(travel(h, 1).list[1], B);
  h = record(h, C);
  assert.deepEqual(h.list, [A, C], '走新路就丢掉原来的前进');
  assert.equal(travel(h, 1), null);
});
