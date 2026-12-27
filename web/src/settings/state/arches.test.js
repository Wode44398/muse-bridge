// node --test web/src/settings/state/arches.test.js —— 首页分页扇的数：读不到的不许当成用完，没有上限的不许当成不知道。
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyBay, claudeBay, codexBay, dimensioBay, idleBay, memberBay, studioBay } from './arches.js';

const now = 1.8e12, later = now + 60 * 3600e3, none = { long: null, short: null }, near = (a, b) => assert.ok(typeof a === 'number' && Math.abs(a - b) < .006, `${a} ≠ ${b}`);
test('三家有号池的：没读到用量是不知道，不是零也不是满', () => {
  assert.deepEqual(claudeBay([{ id: 'a' }, { id: 'b' }], {}, now), none); assert.deepEqual(claudeBay([], {}, now), none); assert.deepEqual(codexBay([{ id: '1', limits: null }], now), none); assert.deepEqual(agyBay([{ id: 'a' }], {}, now), none);
});
test('几个账号合起来：按倍数加权，没读到的那个不拉低', () => {
  const b = claudeBay([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { a: { plan: 'ultra', seven_day: { pct: 60, resetsAt: later } }, b: { plan: 'pro', seven_day: { pct: 38, resetsAt: later } } }, now); near(b.long, (10 * .4 + .62) / 11); near(b.short, 1);
});
test('按模型数的两家：没有额度上限，两片都是满的；同一个型号只数一次；没有快照时不写数', () => {
  assert.deepEqual(studioBay({ image: { groups: [{ models: [{ key: 'v/1' }, { key: 'v/2' }] }] }, video: { groups: [{ models: [{ key: 'v/2' }] }] } }), { long: 1, short: 1, note: '2 个模型' });
  assert.equal(dimensioBay({ catalog: [{ id: 'p', models: ['a', 'b'] }, { id: 'q', models: ['c'] }, { id: 'x', custom: true, models: ['d'] }], providers: { p: true } }).note, '3 个模型');
  assert.deepEqual(dimensioBay(undefined), { long: 1, short: 1, note: '可用' });
});
test('成员：长期是近 7 天，短期是今天；周额度用完了今天也用不了；不限量是满的，没读到是不知道', () => {
  assert.deepEqual(memberBay({ week: { turns: 25 }, today: { turns: 5 }, limits: { weekTurns: 100, dayTurns: 10 } }), { long: .75, short: .5 }); assert.deepEqual(memberBay({ week: { turns: 100 }, today: { turns: 0 }, limits: { weekTurns: 100, dayTurns: 10 } }), { long: 0, short: 0 });
  assert.deepEqual(memberBay({ today: { turns: 4 }, limits: { dayTurns: 10 } }), { long: 1, short: .6 }); assert.deepEqual(memberBay(null), none);
  for (const m of [{ unlimited: true }, { week: { turns: 3 }, limits: {} }]) assert.deepEqual(memberBay(m), { long: 1, short: 1, note: '可用' });
});
test('没在用的几种各写差什么；在用的不归它管', () => {
  const on = { runnable: true, switch: true, authed: true };
  assert.equal(idleBay(on, 'claude'), null); assert.equal(idleBay(null, 'claude'), null);
  assert.equal(idleBay({ ...on, authed: false }, 'dimensio').note, '未配置模型服务'); assert.equal(idleBay({ ...on, authed: false }, 'studio').note, '未配置媒体服务'); assert.equal(idleBay(null, 'codex', { installed: false, pending: {} }).tone, 'warn'); assert.equal(idleBay({ ...on, authed: false }, 'codex').tone, 'warn');
  assert.deepEqual(idleBay({ ...on, switch: false }, 'codex'), { ...none, st: 'stopped', note: '已关闭' }); assert.equal(idleBay(null, 'codex', { installed: false }).st, 'invited');
});
