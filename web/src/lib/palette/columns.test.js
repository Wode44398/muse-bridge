import test from 'node:test';
import assert from 'node:assert/strict';
import { columns } from './columns.js';
const g = (id, n) => ({ id, label: id, rows: Array.from({ length: n }, (_, i) => ({ i, it: { key: id + i } })) });
const ids = (c) => c.map((x) => x.map((y) => y.id));
test('宽屏分两列：会话在左、其余在右；一边是空的按高度分；只有一组拆两半；太少不分', () => {
  assert.deepEqual(ids(columns([g('todo', 1), g('run', 1), g('next', 1), g('recent', 5)])), [['todo', 'run', 'next'], ['recent']]);
  assert.deepEqual(ids(columns([g('top', 1), g('ses', 3), g('set', 2), g('ask', 1)])), [['top', 'ses'], ['set', 'ask']]);
  assert.deepEqual(ids(columns([g('cmd:a', 5), g('cmd:b', 2), g('cmd:c', 3)])), [['cmd:a'], ['cmd:b', 'cmd:c']]);
  const [a, b] = columns([g('page', 7)]);
  assert.equal(a[0].rows.length, 4); assert.equal(b[0].rows.length, 3); assert.notEqual(a[0].id, b[0].id); assert.equal(b[0].rows[0].i, 4);
  assert.equal(columns([g('run', 1), g('recent', 2)]).length, 1); assert.equal(columns([]).length, 1);
});
test('每一条都还在、不重复', () => {
  for (const set of [[g('page', 9)], [g('ses', 12)], [g('cmd:a', 1), g('cmd:b', 9)], [g('todo', 2), g('recent', 7)]]) {
    const all = columns(set).flat().flatMap((x) => x.rows.map((r) => r.it.key));
    assert.equal(all.length, set.reduce((s, x) => s + x.rows.length, 0)); assert.equal(new Set(all).size, all.length);
  }
});
