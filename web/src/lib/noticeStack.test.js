import test from 'node:test';
import assert from 'node:assert/strict';
import { stackNotice } from './noticeStack.js';

test('同一个会话的下一条沿用原来的卡、排到最前，别的会话各占一张', () => {
  let L = stackNotice([], { id: 'a1', sessionId: 'a' }, 1);
  L = stackNotice(L, { id: 'b1', sessionId: 'b' }, 2);
  L = stackNotice(L, { id: 'a2', sessionId: 'a' }, 3);
  assert.deepEqual(L.map((x) => [x.key, x.rev, x.id]), [[1, 3, 'a2'], [2, 2, 'b1']]);
});
test('没有会话的（定时任务、测试通知）互不顶替；超过三张丢最旧的', () => {
  let L = [];
  for (let i = 1; i <= 4; i++) L = stackNotice(L, { id: 't' + i, sessionId: null }, i);
  assert.deepEqual(L.map((x) => x.key), [4, 3, 2]);
});
