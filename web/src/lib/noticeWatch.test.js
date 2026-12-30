import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantsWatch } from './noticeWatch.js';

const on = { live: true, agyLive: true };

test('普通会话开跑照旧拉起后台跟踪；老服务端（不推 notice）不拉', () => {
  for (const ev of [
    { type: 'run.start', sessionId: 'a' },
    { type: 'agy.run', sessionId: 'a', live: true },
    { type: 'hello', runs: [{ sessionId: 'a' }] },
    { type: 'hello', runs: [], ext: [{ agent: 'agy', runs: [{ sessionId: 'a' }] }] },
  ]) {
    assert.equal(wantsWatch(ev, on), true, JSON.stringify(ev));
    assert.equal(wantsWatch(ev, {}), false, JSON.stringify(ev));
  }
  assert.equal(wantsWatch({ type: 'agy.run', live: true }, { live: true }), false);
  assert.equal(wantsWatch({ type: 'agy.run', live: false }, on), false);
  assert.equal(wantsWatch({ type: 'hello' }, on), false);
});

test('后台会话开跑不拉，停在等人处理的卡上才拉', () => {
  const quiet = { sessionId: 'a', background: true };
  assert.equal(wantsWatch({ type: 'run.start', ...quiet }, on), false);
  assert.equal(wantsWatch({ type: 'agy.run', live: true, ...quiet, pending: '' }, on), false);
  assert.equal(wantsWatch({ type: 'agy.run', live: true, ...quiet, pending: 'permission' }, on), true);
  assert.equal(wantsWatch({ type: 'question', sessionId: 'a', pending: true }, on), true);
  assert.equal(wantsWatch({ type: 'question', sessionId: 'a', pending: false }, on), false);
  assert.equal(wantsWatch({ type: 'hello', runs: [quiet], pending: [], ext: [{ agent: 'agy', runs: [quiet] }] }, on), false);
  assert.equal(wantsWatch({ type: 'hello', runs: [quiet], pending: ['a'] }, on), true);
  assert.equal(wantsWatch({ type: 'hello', runs: [quiet, { sessionId: 'b' }] }, on), true, '有一条普通的就拉');
});
