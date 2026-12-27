// 夹具的核对，和仓库里现有的每一份。跑法：node --test web/scripts/settings-qa/fixtures.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedKeys, draftOf, fixtures, mismatch, problems, shapeOf, wrongBody } from './lib/fixtures.mjs';
import { PAGES } from '../../src/settings/manifest/index.js';
import { regRef } from '../../src/settings/core/target.js';

test('录下来的只有字段名和类型：内容、当键用的编号和名字都不留', () => {
  const real = { ok: true, name: 'real-name', n: 3, none: null, list: [{ id: 'a1', at: 1 }, { id: 'b2', note: 'x' }], byUser: { 'someone@example.com': { used: 1 }, 'b@x.y': { used: 2 } }, bySid: { a1b2c3d4e5f6: 1 } };
  const s = shapeOf(real);
  assert.deepEqual(s, { ok: 'boolean', name: 'string', n: 'number', none: 'null', list: [{ id: 'string', 'at?': 'number', 'note?': 'string' }], byUser: { '*': { used: 'number' } }, bySid: { '*': 'number' } });
  assert.doesNotMatch(JSON.stringify(s), /real-name|someone|a1b2/);
  assert.deepEqual(mismatch(s, real), []);
  assert.deepEqual(mismatch(s, draftOf(s)), [], '照形状造的占位内容自己对得上');
});

test('对不上的都说得出是哪个字段', () => {
  const s = shapeOf({ a: 1, b: { c: 'x' }, list: [{ v: 1 }, { v: null }] });
  assert.deepEqual(mismatch(s, { a: '1', b: { d: 'x' }, list: [{ v: 'x' }] }), ['a：录下来是 number，写的是 string', 'b.c：真接口有，夹具里没写', 'b.d：真接口没有这个字段', 'list[0].v：录下来的几种类型都对不上，写的是 string']);
  assert.deepEqual(mismatch(s, { a: 2, b: { c: 'y' }, list: [{ v: null }] }), []);
  assert.deepEqual(mismatch(s, []), ['最外层：录下来是 object，写的是 array']);
});

test('写请求：$next 的位置跟着改成的值，多一个少一个字段都算错', () => {
  const want = { patch: { replyLanguage: '$next' }, scope: 'mine' };
  assert.deepEqual(wrongBody(want, { patch: { replyLanguage: 'en' }, scope: 'mine' }, 'en'), []);
  assert.deepEqual(wrongBody(want, { patch: { replyLanguage: 'zh', x: 1 } }, 'en'), ['patch.replyLanguage 应为 "en"，发的是 "zh"', 'patch.x：多发了这个字段', 'scope 应为 "mine"，发的是 undefined']);
});

test('列表里逐项的开关：$item 要是那一项', () => {
  const want = { id: '$item', enabled: '$next' };
  assert.deepEqual(wrongBody(want, { id: 'a', enabled: true }, true, '', 'a'), []);
  assert.deepEqual(wrongBody(want, { id: 'b', enabled: true }, true, '', 'a'), ['id 应为 "a"，发的是 "b"']);
});

test('本机存储写到了哪：整块 JSON 的写明字段，缓存不算', () => {
  const was = { p: '{"a":1,"b":2}', q: '1', 'bridge-lk1:x': '1' }, now = { p: '{"a":1,"b":3,"c":0}', q: '2', r: '{"x":1}', 'bridge-lk1:x': '2' };
  assert.deepEqual(changedKeys(was, now), ['p.b', 'p.c', 'q', 'r'], '头一次写的只写键名');
  assert.deepEqual(changedKeys({ p: 'true' }, { p: '[1]' }), ['p']);
});

const known = { pages: PAGES.map((p) => p.id), rows: PAGES.flatMap((p) => [...p.sections.flatMap((s) => s.rows), ...(p.dock || [])]).map((r) => (r.type === 'reg' ? regRef(r) : r.id)) };
for (const f of fixtures()) test(`夹具 ${f.name}：和录下来的字段对得上`, () => { assert.deepEqual(problems(f, known), []); });
test('夹具写错了会被认出来', () => {
  const out = problems({ pages: ['x/none'], replies: { 'POST /api/x': { body: {}, unrecorded: 'x' }, 'GET /api/y': { body: {} } }, writes: { 'no.row': { request: '/api/x' } }, linked: { 'no.row': [] } }, known);
  assert.equal(out.length, 6, out.join('\n'));
});
