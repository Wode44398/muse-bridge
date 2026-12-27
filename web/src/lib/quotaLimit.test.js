import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quotaLimit, quotaLimitText, usesOwnKey } from './quotaLimit.js';

const LIMITS = { dayTurns: 100, weekTurns: 400, dayCostUsd: 20, weekCostUsd: 80 };
const u = (limits, [dt, dc], [wt, wc]) => ({ unlimited: false, limits, today: { turns: dt, costUsd: dc }, week: { turns: wt, costUsd: wc } });
const say = (x) => quotaLimitText(quotaLimit(x));

test('没有上限：不显示', () => {
  for (const x of [null, { unlimited: true }, u({}, [9, 9], [9, 9]), u({ dayMedia: 3 }, [9, 9], [9, 9])]) {
    assert.equal(quotaLimit(x), null);
    assert.equal(say(x), '');
  }
});

test('任何一项到上限都算拦住，即使单日轮次还有剩余', () => {
  assert.equal(say(u(LIMITS, [3, 1], [400, 10])), '已达近 7 日轮次上限');
  assert.equal(say(u(LIMITS, [3, 20], [3, 20])), '已达单日费用上限');
  assert.equal(say(u(LIMITS, [3, 1], [30, 80.5])), '已达近 7 日费用上限');
  assert.equal(say(u(LIMITS, [100, 1], [100, 1])), '已达单日轮次上限');
  assert.equal(quotaLimit(u(LIMITS, [3, 1], [400, 10])).blocked, true);
});

test('几项同时到上限：与服务端准入同一顺序', () => {
  assert.equal(quotaLimit(u(LIMITS, [100, 20], [400, 80])).key, 'dayTurns');
  assert.equal(quotaLimit(u(LIMITS, [1, 20], [400, 80])).key, 'dayCostUsd');
  assert.equal(quotaLimit(u(LIMITS, [1, 1], [400, 80])).key, 'weekTurns');
});

test('没被拦住：显示剩余最少的一项', () => {
  assert.equal(say(u(LIMITS, [60, 1], [100, 2])), '今日剩余 40 轮');
  assert.equal(say(u(LIMITS, [5, 1], [370, 2])), '近 7 日剩余 30 轮');
  assert.equal(say(u(LIMITS, [5, 18.5], [30, 20])), '今日剩余额度 $1.50');
  assert.equal(say(u(LIMITS, [5, 1], [30, 78])), '近 7 日剩余额度 $2.00');
});

test('同是轮次按剩余量比，不按比例', () => {
  assert.equal(say(u({ dayTurns: 10, weekTurns: 100 }, [8, 0], [90, 0])), '今日剩余 2 轮');
});

test('只设了一项、当天没有用量、剩余不足一美分', () => {
  assert.equal(say({ unlimited: false, limits: { weekTurns: 5 } }), '近 7 日剩余 5 轮');
  assert.equal(say(u({ dayCostUsd: 1 }, [2, 0.999], [2, 0.999])), '今日剩余额度 $0.01');
});

test('自带 Key 的模型不受服务器额度限制；管理员共享的与官方模型照常受限', () => {
  const models = [{ id: 'custom:mine:m1' }, { id: 'custom:host:m1', managed: true }];
  assert.equal(usesOwnKey('custom:mine:m1', models), true);
  for (const id of ['custom:host:m1', 'custom:gone:m1', 'claude-opus-5-5', null]) assert.equal(usesOwnKey(id, models), false);
});
