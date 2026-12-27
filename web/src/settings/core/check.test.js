import test from 'node:test';
import assert from 'node:assert/strict';
import { checkManifest, locate, report } from './check.js';
import { claude } from '../manifest/make.js';

const row = (id, more = {}) => ({ type: 'toggle', id, label: id, bind: id, ...more });
const page = (id, rows, more = {}) => ({ id, group: 'g', title: id, sections: rows ? [{ id: 'main', rows }] : [], ...more });
const book = (pages, more = {}) => ({ pages, groups: [{ id: 'g', title: 'g' }], old: Object.fromEntries(pages.map((p) => [p.id, null])), kw: {}, excluded: {}, ...more });
const msgs = (pages, more) => checkManifest(book(pages, more)).map((p) => `${p.where}：${p.msg}`);
/** 恰好报出这一条，位置和说法都对 */
const only = (pages, re, more) => { const m = msgs(pages, more); assert.equal(m.length, 1, m.join('\n')); assert.match(m[0], re); };

test('写对的不报', () => {
  assert.deepEqual(msgs([page('g/a', [row('a.b'), row('a.c', { indent: true, when: [{ is: 'a.b' }] })]), page('g/b', null, { legacy: true, parent: 'g/a' })]), []);
});

test('id 与上下级', () => {
  only([page('g/a', [row('a.b')]), page('g/b', [row('a.b')])], /g\/b › main › a\.b：行 id「a\.b」重复，另一处在 g\/a › main/);
  only([page('g/a', [row('ab', { bind: 'a.b' })])], /要写成「域\.词」/);
  only([page('g/a', [row('a.b')], { parent: 'g/x' })], /上一级「g\/x」不存在/);
  only([page('g/a', [row('a.b')], { group: 'h' })], /没有「h」这个组/);
  assert.match(msgs([page('g/a', [row('a.b')], { parent: 'g/b' }), page('g/b', [row('b.b')], { parent: 'g/a' })]).join(), /parent 绕成了圈/);
  assert.match(msgs([page('a', [row('a.b')])]).join(), /页 id 要写成/);
  assert.match(msgs([page('g/a', [row('a.b')]), page('g/a', [row('a.c')])]).join(), /页的 id 重复/);
});

test('行里写错的', () => {
  only([page('g/a', [row('a.b', { danger: true })])], /标了 danger 却没写 confirm/);
  assert.deepEqual(msgs([page('g/a', [{ type: 'link', id: 'a.b', label: 'x', danger: true, go: { sheet: 'S', title: 'S' } }])], { hasSheet: () => true }), [], '点开弹层的，弹层就是确认');
  only([page('g/a', [row('a.b', { bind: 'ab' })])], /不是「适配层\.键」/);
  only([page('g/a', [row('a.b', { when: [{ whos: 'admin' }] })])], /不认识的出现条件 \{"whos":"admin"\}/);
  only([page('g/a', [row('a.b', { when: [{ any: [{ who: 'admin' }] }] })])], /any 里每一项都要是数组/);
  only([page('g/a', [row('a.b', { when: [{ plugin: 'devics' }] })])], /没有「devics」这个自带功能/, { plugins: ['devices'] });
  only([page('g/a', [row('a.b', { indent: true })])], /写了 indent 就要有 when/);
  only([page('g/a', [{ type: 'action', id: 'a.b', label: 'x', act: 'a.b' }])], /动作行要写 verb/);
  only([page('g/a', [row('a.b', { label: '' })])], /没有标签/);
  only([page('g/a', [row('a.b', { type: 'switch' })])], /没有「switch」这种行/);
  only([page('g/a', [row('a.b', { type: 'choice', options: [{ value: 1, label: 'x' }, { value: 1, label: 'y' }] })])], /选项的值重复/);
  only([page('g/a', [row('a.b', { label: '服务端日志' })])], /停用的叫法「服务端」/, { banned: (s) => (s.includes('服务端') ? '服务端' : '') });
});

test('指到别处的', () => {
  const link = (go) => ({ type: 'link', id: 'a.b', label: 'x', go });
  only([page('g/a', [link({ page: 'g/x' })])], /指向的页「g\/x」不存在/);
  only([page('g/a', [link({ page: 'g/b', row: 'b.x' })]), page('g/b', [row('b.b')])], /「g\/b」里没有「b\.x」这一行或这一节/);
  assert.deepEqual(msgs([page('g/a', [link({ page: 'g/b', row: 'b.x' })]), page('g/b', null, { legacy: true })]), [], '还没搬的页先不查行');
  assert.deepEqual(msgs([page('g/a', [link({ page: 'g/b', row: 'main' })]), page('g/b', [row('b.b')])]), [], '也可以指到节');
  only([page('g/a', [link({ page: 'g/b', tab: 't' })]), page('g/b', [row('b.b')])], /没有「t」这个标签/);
  only([page('g/a', [link({ sheet: 'S', title: 'x' })])], /panels\/sheets\/ 里没有「S」/, { hasSheet: () => false });
  only([page('g/a', [link({ sheet: 'S' })])], /没有弹层「S」的标题/, { hasSheet: () => true });
  only([page('g/a', [row('a.b')], { hero: 'x/H' })], /panels\/heroes\/ 里没有「x\/H」/, { hasHero: () => false });
  only([page('g/a', [{ type: 'panel', id: 'a.b', panel: 'P' }])], /panels\/ 里没有「P」/, { hasPanel: () => false });
  only([page('g/a', [row('a.b')])], /aliases\.js：指向的页「g\/x」不存在/, { aliases: [{ to: 'g/x', miss: '' }] });
  only([page('g/a', [row('a.b')])], /kw\/：没有「a\.c」这一页或这一行/, { kw: { 'a.b': 'x', 'a.c': 'y' } });
});

test('搬迁期的几样', () => {
  only([page('g/a', [row('a.b')], { legacy: true })], /还标着 legacy，却已经写了节/);
  only([page('g/a', [row('a.b')], { owes: ['claude.x'] })], /已经搬了还留着 owes/);
  only([page('g/a', null)], /一节都没有/);
  only([page('g/a', [row('a.b')])], /old\.js 里没有这一页/, { old: {} });
  assert.match(msgs([page('g/a', [row('a.b')])], { old: { 'g/a': 'x', 'g/b': 'y' } }).join(), /没有「g\/b」这一页/);
  only([page('g/a', null, { legacy: true, when: [{ any: [[{ is: 'a.b' }]] }] })], /is 只能写在 when 的最外层/);
});

test('标签页与整表保存之外的结构', () => {
  only([page('g/a', [row('a.b')], { tabs: [{ id: 't', title: 't' }] })], /要写明在哪个标签里：t/);
  only([{ ...page('g/a', [row('a.b')]), sections: [{ id: 'main', tab: 't', rows: [row('a.b')] }] }], /本页没有标签/);
  only([page('g/a', [row('a.b')], { dock: [row('a.c')] })], /dock 里只放动作和跳转/);
  only([{ ...page('g/a', null), sections: [{ id: 'main', rows: [] }] }], /一行都没有/);
});

test('注册表的键：没去处、写错、重复、忘了确认，都指得出是哪一个', () => {
  const refs = ['claude.a', 'claude.b'];
  only([page('g/a', [claude('a')])], /注册表：「claude\.b」没有去处/, { refs });
  only([page('g/a', [claude('a'), claude('c')])], /g\/a › main › claude\.c：注册表里没有「claude\.c」/, { refs, excluded: { 'claude.b': '理由' } });
  only([page('g/a', [claude('a'), claude('b')])], /claude\.b：注册表标了要确认/, { refs, mustAsk: ['claude.b'] });
  only([page('g/a', [claude('a')])], /没写理由/, { refs, excluded: { 'claude.b': '' } });
  only([page('g/a', [claude('a'), claude('b')])], /写了不出现/, { refs, excluded: { 'claude.b': '理由' } });
  only([page('g/a', [claude('a'), claude('b')]), page('g/b', null, { legacy: true, owes: ['claude.b'] })], /已经写成行了，从 owes 里去掉/, { refs });
  assert.deepEqual(msgs([page('g/a', [claude('a')]), page('g/b', null, { legacy: true, owes: ['claude.b'] })], { refs }), []);
});

test('引用注册表的行：外观字段要和注册表的类型对得上', () => {
  const describe = (ref) => ({ 'claude.a': { type: 'number', label: 'a', def: 0 }, 'claude.b': { type: 'text', label: 'b', def: '' } })[ref];
  only([page('g/a', [claude('a', { picker: 'folder', slider: true })])], /claude\.a：注册表里它是 number，用不上 picker/, { describe });
  assert.deepEqual(msgs([page('g/a', [claude('a', { slider: true, live: true }), claude('b', { lines: 1 })])], { describe }), []);
  assert.deepEqual(msgs([page('g/a', [claude('b', { slider: true })])], { describe: () => ({ load: 'idle' }) }), [], '注册表还没读到时不查');
  only([page('g/a', [claude('b', { go: { page: 'g/x' } })])], /指向的页「g\/x」不存在/);
});

test('浮起的动作也能当落点', () => {
  assert.deepEqual(msgs([page('g/a', [row('a.b')], { dock: [{ type: 'action', id: 'a.c', label: 'x', act: 'a.c' }] })], { aliases: [{ to: 'g/a@a.c' }] }), []);
});

test('报错带源码的文件和行号', () => {
  const sources = [{ file: 'manifest/a.js', src: "// x\nconst p = {\n  id: 'g/a', rows: [\n    { id: 'a.b' },\n    claude('keepAwake'),\n  ] };\nsub('accounts'),\n" }];
  assert.equal(locate({ where: '', key: 'a.b', msg: '' }, sources), 'manifest/a.js:4');
  assert.equal(locate({ where: '', key: 'claude.keepAwake', msg: '' }, sources), 'manifest/a.js:5');
  assert.equal(locate({ where: '', key: 'agents/codex/accounts', msg: '' }, sources), 'manifest/a.js:7');
  assert.equal(locate({ where: '', key: 'z.z', msg: '' }, sources), '');
  const p = [page('g/a', [row('a.b', { danger: true })])];
  assert.equal(report(checkManifest(book(p)), sources), 'manifest/a.js:4  g/a › main › a.b  标了 danger 却没写 confirm');
});
