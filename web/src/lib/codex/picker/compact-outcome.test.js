import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactOutcome, lastTurnId, waitCompact } from './compact-outcome.js';

const old = [{ id: 'a', status: 'done' }, { id: 'b', status: 'done' }];

test('压缩那一轮收尾才有结果：还没看到、还在跑都不算', () => {
  assert.equal(lastTurnId(old), 'b');
  assert.equal(compactOutcome(old, 'b'), null);
  assert.equal(compactOutcome([...old, { id: null, live: true, status: 'think' }], 'b'), null);
  assert.deepEqual(compactOutcome([...old, { id: 'c', live: true, status: 'exec' }], 'b'), { phase: 'busy' });
  assert.deepEqual(compactOutcome([...old, { id: 'c', status: 'exec' }], 'b'), { phase: 'busy' });
  assert.deepEqual(compactOutcome([...old, { id: 'c', status: 'done' }], 'b'), { phase: 'ok' });
});

test('失败带原因，停掉退回原样；只看压缩那一轮，不看后面排着的', () => {
  assert.deepEqual(compactOutcome([...old, { id: 'c', status: 'error', error: { message: '额度' } }], 'b'), { phase: 'err', error: '额度' });
  assert.deepEqual(compactOutcome([...old, { id: 'c', status: 'stopped' }], 'b'), { phase: '' });
  assert.deepEqual(compactOutcome([...old, { id: 'c', status: 'done' }, { id: 'd', live: true, status: 'think' }], 'b'), { phase: 'ok' });
});

test('历史重读过、找不到压之前那一轮时不猜；并过轮的按并进去的编号认', () => {
  assert.equal(compactOutcome([{ id: 'x', status: 'done' }], 'b'), null);
  assert.deepEqual(compactOutcome([{ id: 'a', parts: ['a', 'b'], status: 'done' }, { id: 'c', status: 'done' }], 'b'), { phase: 'ok' });
});

const wait = (th, reload, more = {}) => waitCompact({ thread: () => th, prevId: 'b', alive: () => true, reload, tick: 2, gap: 10, maxQuiet: 60, ...more });

test('等：压得比不猜的时限还久也一直等到收尾，期间接着轮就不重读历史', async () => {
  const run = { id: 'c', live: true, status: 'exec' }, th = { running: true, turns: [...old, run] };
  let reads = 0;
  setTimeout(() => { Object.assign(run, { live: false, status: 'done' }); }, 150);
  assert.deepEqual(await wait(th, () => { reads++; }), { phase: 'ok' });
  assert.equal(reads, 0);
});

test('等：没接上那一轮的，从历史里读到结果；一直没有就退回原样，不会没完没了', async () => {
  const th = { running: false, turns: old };
  assert.deepEqual(await wait(th, () => { th.turns = [...old, { id: 'c', status: 'error', error: { message: '额度' } }]; }), { phase: 'err', error: '额度' });
  let reads = 0;
  assert.deepEqual(await wait({ running: false, turns: old }, () => { reads++; }), { phase: '' });
  assert.ok(reads >= 1);
  assert.equal(await wait(th, () => {}, { alive: () => false }), null);
});
