import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUnsaved, hold, leave, setAsker } from './guard.js';

const draft = (o = {}) => { const g = { on: true, log: [], dirty: () => g.on, save: () => { g.log.push('save'); g.on = false; return true; }, discard: () => { g.log.push('discard'); g.on = false; }, ...o }; return g; };

test('没有改动、没有登记都直接放行', async () => {
  assert.equal(await leave(), true);
  const g = draft(); g.on = false;
  const off = hold(g);
  assert.equal(hasUnsaved(), false);
  assert.equal(await leave('close'), true);
  off();
});

test('保存、放弃、继续编辑', async () => {
  for (const [answer, ok, log] of [['save', true, ['save']], ['discard', true, ['discard']], ['stay', false, []]]) {
    const g = draft(), off = hold(g), un = setAsker(async () => answer);
    assert.equal(hasUnsaved(), true);
    assert.equal(await leave(), ok, answer);
    assert.deepEqual(g.log, log);
    off(); un();
  }
});

test('没存成、保存时抛错都留在原处', async () => {
  const un = setAsker(async () => 'save');
  for (const save of [() => false, () => Promise.reject(new Error('x'))]) {
    const off = hold(draft({ save }));
    assert.equal(await leave(), false);
    off();
  }
  un();
});

test('草稿活到关设置的，换页不问，关闭才问', async () => {
  let asked = 0;
  const un = setAsker(async () => { asked++; return 'discard'; }), off = hold(draft({ until: 'close' }));
  assert.equal(hasUnsaved(), false);
  assert.equal(await leave('page'), true);
  assert.equal(asked, 0);
  assert.equal(await leave('close'), true);
  assert.equal(asked, 1);
  off(); un();
});

test('正问着时又来一次：后一次不放行', async () => {
  let answer;
  const un = setAsker(() => new Promise((r) => { answer = r; })), off = hold(draft());
  const first = leave();
  assert.equal(await leave('close'), false);
  answer('discard');
  assert.equal(await first, true);
  off(); un();
});

test('只问要退掉的那几层：底下还在的不问；没写在哪一层的离开时都问；关设置全问', async () => {
  const asked = [];
  const un = setAsker(async (g) => { asked.push(g.layer ?? '没写'); return 'discard'; });
  const make = (layer) => { const g = draft({ layer }); return [g, hold(g)]; };
  const [below, off1] = make(1), [, off2] = make(2);
  assert.deepEqual([hasUnsaved('page', [2]), hasUnsaved('page', [3])], [true, false]);
  assert.equal(await leave('page', [2]), true);
  assert.deepEqual([asked.splice(0), below.on], [[2], true]);
  const [, off3] = make(undefined);
  await leave('page', [7]); assert.deepEqual(asked.splice(0), ['没写']);
  await leave('close'); assert.deepEqual(asked, [1]);
  for (const f of [off1, off2, off3, un]) f();
});

test('存的时候又改了：说是存了，也不放行', async () => {
  const un = setAsker(async () => 'save'), off = hold(draft({ save: () => true }));
  assert.equal(await leave(), false);
  off(); un();
});
