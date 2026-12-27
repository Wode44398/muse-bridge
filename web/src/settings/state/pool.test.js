// node --test web/src/settings/state/pool.test.js —— 账号池画成什么：没有数的不当成零，一个数都没有就不画。
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawable, gauges, itemOf, share, usesAt } from './pool.js';

const use = (id, p, more) => ({ id, label: id, p, ...more });
const acct = (id, uses, more) => ({ id, name: id, plan: 'Ultra', times: 20, st: 'asleep', status: '备用', uses, ...more });

test('百分数换成几成：不是数的回 null，不回 0', () => {
  assert.deepEqual([share(0), share(50), share(130), share(undefined), share(null), share(NaN), share('5')], [0, .5, 1, null, null, null, null]);
});
test('一项用量都没读到就不画；有一项就画', () => {
  assert.equal(drawable([]), false);
  assert.equal(drawable([acct('a', [use('h', null), use('w', null)])]), false);
  assert.equal(drawable([acct('a', [use('h', null)]), acct('b', [use('h', 0)])]), true, '零也是读到了');
});
const long = { span: 'long' }, short = { span: 'short' };
test('头上的几根：只列有数的、不设限的；先长期、再短期、再别的，最前面那一对对上扇子的左右两片', () => {
  const g = gauges([acct('a', [use('h', .1, short), use('w', .2, long), use('f', null)]), acct('b', [use('h', null, short), use('w', .2, long), use('x', .5)])]);
  assert.deepEqual(g.map((x) => [x.id, x.role]), [['w', 'long'], ['h', 'short'], ['x', '']]);
  assert.deepEqual(gauges([acct('a', [use('m', .1, long)])]).map((x) => x.role), ['long'], '只有一项时短期那一片也落到它上面');
  const four = gauges([acct('a', [use('gh', .1, { ...short, group: 'G' }), use('gw', .1, { ...long, group: 'G', name: '本周' }), use('th', .1, { ...short, group: 'T' }), use('tw', .1, { ...long, group: 'T' })])]);
  assert.deepEqual(four.map((x) => [x.id, x.role]), [['gw', 'long'], ['gh', 'short'], ['tw', ''], ['th', '']], '同一组排在一起'); assert.equal(four[0].label, '本周');
  assert.deepEqual(gauges([acct('a', [use('h', .1, short), use('w', .1, long)]), acct('b', [use('m', .1, long)])]).map((x) => x.id), ['w', 'h', 'm'], '免费号的 30 天排在后面');
});
const left = (list, id) => +(gauges(list).find((x) => x.id === id)?.left ?? NaN).toFixed(4);
test('合起来按倍数加权；没读到的账号不算进去；认不出套餐的按一倍；这一项自己的倍数优先', () => {
  assert.equal(left([acct('a', [use('w', .5)]), acct('b', [use('w', 1)], { times: 5 }), acct('c', [use('w', null)])], 'w'), .4);
  assert.deepEqual(gauges([acct('c', [use('w', null)])]), []);
  assert.equal(left([acct('a', [use('w', 1, { times: 10 })]), acct('b', [use('w', 0)], { times: 10 })], 'w'), .5);
  assert.equal(left([acct('a', [use('w', 1)], { times: 0 }), acct('b', [use('w', 0)], { times: 1 })], 'w'), .5);
});
test('不能用的不算进去，和首页的扇子同一个口径；一个能用的都没有时照样列出来', () => {
  const ok = acct('a', [use('w', .8)]), full = [use('w', 0)];
  for (const bad of [{ st: 'suspended' }, { st: 'error' }, { out: true }]) assert.equal(left([ok, acct('b', full, bad)], 'w'), .2, JSON.stringify(bad));
  assert.equal(left([acct('b', full, { st: 'suspended' })], 'w'), 1);
  assert.equal(left([acct('a', [use('w', .8)], { key: 'local' }), acct('b', [use('w', .8)], { key: 'local' }), acct('c', full)], 'w'), .6, '同一个账号登记了两遍只算一次');
});
test('不设限的算满；都不设限才写「不限」', () => {
  const free = use('h', null, { free: true, note: '无限制' }), w = use('w', .5);
  const g = gauges([acct('a', [free, w])]).find((x) => x.id === 'h'); assert.deepEqual([g?.left, g?.free, g?.note], [1, true, '']);
  const m = gauges([acct('a', [free, w]), acct('b', [use('h', 1), w])]).find((x) => x.id === 'h'); assert.deepEqual([m?.left, m?.free], [.5, false]);
});
test('什么时候重置：一个账号照它写的；几个的取用过的里最早的，不一样时标出来；快用完看合起来的数', () => {
  const T = 1.8e12, now = T - 1e8, one = gauges([acct('a', [use('w', .95, { note: '周四重置', at: T, hot: true })])], now)[0]; assert.deepEqual([one.note, one.low, one.mixed], ['周四重置', true, false]);
  const two = gauges([acct('a', [use('w', .95, { at: T + 9e6, hot: true })]), acct('b', [use('w', .1, { at: T })]), acct('c', [use('w', 0, { at: T - 9e6 })])], now)[0]; assert.deepEqual([two.at, two.mixed, two.low], [T, true, false]);
  assert.equal(gauges([acct('a', [use('w', .5, { at: T })]), acct('b', [use('w', .5, { at: T + 1000 })])], now)[0].mixed, false);
  const past = gauges([acct('a', [use('w', .95, { note: '周四重置', at: now - 6e4, hot: true })]), acct('b', [use('w', .2, { at: T })])], now)[0]; assert.deepEqual([+past.left.toFixed(4), past.at, past.mixed], [.9, T, false], '过了重置时刻的按已经重置算，也不拿它当最早');
  const solo = gauges([acct('a', [use('w', .95, { note: '周四重置', at: now - 6e4, hot: true })])], now)[0]; assert.deepEqual([solo.left, solo.note, solo.low], [1, '', false]);
});
test('列表里的一项：没有数的那格标成 off，画「—」', () => {
  const it = itemOf(acct('a', [use('h', null, { note: '无限制' }), use('w', .95, { hot: true })], { tone: 'warn', tags: ['重置卡 1'] }), 'agents/claude/account');
  assert.deepEqual(it.meters.map((m) => m.tone), ['off', 'warn']); assert.ok(Math.abs(it.meters[1].value - .05) < 1e-9, '画还剩多少');
  assert.deepEqual(it.go, { page: 'agents/claude/account', arg: 'a' });
  assert.deepEqual([it.tone, it.sub, it.value], ['warn', 'Ultra · 重置卡 1', '备用']);
  assert.equal(itemOf(acct('a', [], { status: '3 个任务运行中 · 5 个子 agent', brief: '3 个任务运行中' }), 'p').value, '3 个任务运行中', '列表里写短的那一句');
});
test('写了出现在哪几处的：不上头的不算有图；只在账号页列的不进明细', () => {
  const a = acct('a', [use('h', .9, { on: ['table', 'detail'] }), use('w', .2), use('x', .5, { on: ['detail'] })]);
  assert.deepEqual(gauges([a]).map((x) => x.id), ['w']);
  assert.deepEqual(itemOf(a, 'p').meters.map((m) => m.label), ['h', 'w']);
  assert.deepEqual(usesAt(a, 'detail').map((u) => u.id), ['h', 'w', 'x']);
  assert.equal(drawable([acct('b', [use('h', .9, { on: ['table'] }), use('w', null)])]), false);
});
