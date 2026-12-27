import test from 'node:test';
import assert from 'node:assert/strict';
import { FAILED, cellFailed, condKind, every, holds, judge, readCell, some } from './when.js';
import { makeCx } from '../testkit.js';

const T = [{ who: 'admin' }], F = [{ who: 'guest' }], U = [{ is: 'x.unknown' }];

test('三种结果：不成立压过还不知道，还不知道压过成立', () => {
  const cx = makeCx();
  assert.equal(holds(undefined, cx), true);
  assert.equal(holds([], cx), true);
  assert.equal(holds([...T, ...U], cx), undefined);
  assert.equal(holds([...U, ...F, ...T], cx), false);
  assert.equal(every([true, undefined, false]), false);
  assert.equal(some([false, undefined]), undefined);
  assert.equal(some([undefined, true]), true);
});

test('any 与 not 里也传三种结果', () => {
  const cx = makeCx();
  assert.equal(holds([{ any: [F, U] }], cx), undefined);
  assert.equal(holds([{ any: [U, T] }], cx), true);
  assert.equal(holds([{ any: [F, F] }], cx), false);
  assert.equal(holds([{ any: [] }], cx), false);
  assert.equal(holds([{ not: U }], cx), undefined);
  assert.equal(holds([{ not: [...T, ...F] }], cx), true);
  assert.equal(holds([{ not: [{ any: [F, T] }] }], cx), false);
});

test('is：值、eq、in；null 是旧服务器没给，按假算；参数一路带到', () => {
  const vals = { 'a.on': true, 'a.off': false, 'a.zero': 0, 'a.none': null, 'a.mode': 'x' };
  const seen = [];
  const cx = makeCx({ read: (ref, at) => { seen.push(at); return vals[ref]; } });
  assert.equal(holds([{ is: 'a.on' }], cx), true);
  assert.equal(holds([{ is: 'a.off' }], cx), false);
  assert.equal(holds([{ is: 'a.zero' }], cx), false);
  assert.equal(holds([{ is: 'a.zero', eq: 0 }], cx), true);
  assert.equal(holds([{ is: 'a.none' }], cx), false);
  assert.equal(holds([{ is: 'a.none', eq: null }], cx), false);
  assert.equal(holds([{ is: 'a.missing', eq: undefined }], cx), undefined);
  assert.equal(holds([{ is: 'a.mode', in: ['x', 'y'] }], cx), true);
  assert.equal(holds([{ is: 'a.mode', eq: 'z' }], cx), false);
  holds([{ any: [[{ not: [{ is: 'a.on' }] }]] }], cx, { arg: '甲' });
  assert.deepEqual(seen.at(-1), { arg: '甲' });
});

test('身份与端', () => {
  const trusted = makeCx({ who: ['member', 'trusted'], on: 'android' });
  assert.equal(holds([{ who: ['admin', 'member'] }], trusted), true);
  assert.equal(holds([{ who: 'admin' }], trusted), false);
  assert.equal(holds([{ on: ['web', 'android'] }, { touch: true }, { cap: 'android.notices' }], trusted), true);
  assert.equal(holds([{ plugin: 'devices' }], makeCx({ off: ['devices'] })), false);
  assert.equal(holds([{ single: false }], makeCx({ single: true })), false);
  const hosted = makeCx({ hosted: true, controlled: ['network'] });
  assert.equal(holds([{ unless: 'network' }], hosted), false);
  assert.equal(holds([{ unless: 'members' }, { hosted: true }], hosted), true);
});

test('登录信息还没到时全是还不知道，不会先当成立', () => {
  const cx = makeCx({ who: null });
  Object.assign(cx, { who: undefined, multiUser: undefined, hosted: undefined });
  for (const c of [{ who: 'admin' }, { not: [{ who: 'guest' }] }, { multiUser: true }, { hosted: false }, { unless: 'network' }]) assert.equal(holds([c], cx), undefined, JSON.stringify(c));
});

test('写错的条件报错，不悄悄放行', () => {
  const cx = makeCx();
  for (const c of [{ whos: 'admin' }, {}, { who: 'admin', on: 'web' }, { on: 'web', eq: 1 }, null, 'admin']) {
    assert.equal(condKind(c), '', JSON.stringify(c));
    assert.throws(() => holds([c], cx), /不认识的出现条件/);
  }
});

test('单元格 → 条件里的值：没读到是不知道，读取失败又没有旧数据也是不知道，另外说得出原因', () => {
  assert.equal(readCell(null), null);
  assert.equal(readCell(undefined), undefined);
  assert.equal(readCell({ load: 'idle' }), undefined);
  assert.equal(readCell({ load: 'loading' }), undefined);
  assert.equal(readCell({ load: 'failed' }), undefined);
  assert.deepEqual([{ load: 'failed' }, { load: 'failed', value: 1 }, { load: 'loading' }, { load: 'ready' }, null, undefined].map(cellFailed), [true, false, false, false, false, false]);
  assert.equal(readCell({ load: 'ready' }), null);
  assert.equal(readCell({ load: 'stale', value: false }), false);
});

test('读取失败：条件仍算不知道，不当成「没有」，judge 说得出是它', () => {
  const cx = makeCx({ read: (ref) => (ref === 'a.on' ? true : undefined), failed: (what) => what === 'a.bad' || what === 'vault' });
  cx.probe = () => undefined;
  const bad = [{ is: 'a.bad' }];
  assert.deepEqual([holds(bad, cx), judge(bad, cx)], [undefined, FAILED]);
  assert.deepEqual([holds([{ not: bad }], cx), judge([{ not: bad }], cx)], [undefined, FAILED], '写在 not 里也不会反过来成立');
  assert.equal(judge([{ is: 'a.slow' }], cx), undefined, '只是还没读到');
  assert.deepEqual([judge([{ probe: 'vault' }], cx), judge([{ probe: 'hub' }], cx)], [FAILED, undefined]);
  assert.equal(judge([...bad, ...F], cx), false, '已经不成立的，读没读到都一样');
  assert.equal(judge([{ any: [bad, T] }], cx), true);
  assert.equal(judge([{ is: 'a.slow' }, ...bad, ...T], cx), FAILED, '一个没读到、一个失败，记失败的：它不会自己好');
  assert.equal(judge([{ any: [[...bad, ...F], U] }], cx), undefined, '失败的那条已经不起作用');
});

test('自带功能的名单没到时也是还不知道', () => {
  assert.equal(holds([{ plugin: 'devices' }], { ...makeCx(), plugin: () => undefined }), undefined);
});
