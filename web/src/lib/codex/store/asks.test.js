import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearAsks, dropAsk, pushAsk } from './asks.js';

test('同时要批准的几张一张一张露出来：后来的不盖掉先来的，别处先答了后面那张也不影响眼前这张', () => {
  const th = { asks: [], ask: null };
  for (const qid of ['a', 'b', 'c', 'a']) pushAsk(th, { qid });
  assert.deepEqual([th.ask.qid, th.asks.length], ['a', 3]);
  dropAsk(th, 'b');
  assert.equal(th.ask.qid, 'a');
  dropAsk(th, 'a');
  assert.equal(th.ask.qid, 'c');
  clearAsks(th);
  assert.deepEqual(th, { asks: [], ask: null });
});
