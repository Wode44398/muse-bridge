import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_IDLE_DISCONNECT_MS, shouldHoldDockStream, createDockStreamGate } from './streamGate.js';

function createFakeTimers() {
  let now = 0;
  let seq = 0;
  const tasks = [];
  return {
    setTimer(fn, ms) {
      const id = ++seq;
      tasks.push({ id, at: now + ms, fn });
      return id;
    },
    clearTimer(id) {
      const i = tasks.findIndex((t) => t.id === id);
      if (i >= 0) tasks.splice(i, 1);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        tasks.sort((a, b) => a.at - b.at);
        const t = tasks[0];
        if (!t || t.at > target) break;
        tasks.shift();
        now = t.at;
        t.fn();
      }
      now = target;
    },
    pendingCount: () => tasks.length,
  };
}

test('shouldHoldDockStream：仅在面板展开、分页未休眠、document 可见且有作用域时返回 true', () => {
  assert.equal(shouldHoldDockStream({ expanded: true, pageActive: true, docHidden: false, hasScope: true }), true);
  assert.equal(shouldHoldDockStream({ expanded: false, pageActive: true, docHidden: false, hasScope: true }), false);
  assert.equal(shouldHoldDockStream({ expanded: true, pageActive: false, docHidden: false, hasScope: true }), false);
  assert.equal(shouldHoldDockStream({ expanded: true, pageActive: true, docHidden: true, hasScope: true }), false);
  assert.equal(shouldHoldDockStream({ expanded: true, pageActive: true, docHidden: false, hasScope: false }), false);
});

test('createDockStreamGate：初始隐藏不连；可见即连；隐藏 <10s 切回不断流；隐藏 ≥10s 断开；再可见重连', () => {
  const tm = createFakeTimers();
  const events = [];
  const gate = createDockStreamGate({
    idleDisconnectMs: DEFAULT_IDLE_DISCONNECT_MS,
    onConnect: () => events.push('connect'),
    onDisconnect: () => events.push('disconnect'),
    setTimer: tm.setTimer,
    clearTimer: tm.clearTimer,
  });

  // 1. 挂载时窗口隐藏 → 不建连
  gate.setActive(false);
  assert.deepEqual(events, []);
  assert.equal(gate.isConnected(), false);

  // 2. 变为可见 → 立即建连
  gate.setActive(true);
  assert.deepEqual(events, ['connect']);
  assert.equal(gate.isConnected(), true);

  // 3. 短暂隐藏 5 秒后回来 → 取消宽限计时，不断流也不抖动重连
  gate.setActive(false);
  assert.equal(gate.hasPendingDisconnect(), true);
  tm.advance(5000);
  assert.equal(gate.isConnected(), true);
  gate.setActive(true);
  assert.equal(gate.hasPendingDisconnect(), false);
  tm.advance(10_000);
  assert.deepEqual(events, ['connect']);

  // 4. 隐藏超过 10 秒 → 自动断流释放连接槽
  gate.setActive(false);
  tm.advance(9999);
  assert.equal(gate.isConnected(), true);
  tm.advance(1);
  assert.equal(gate.isConnected(), false);
  assert.deepEqual(events, ['connect', 'disconnect']);

  // 5. 再次可见 → 立即重连（终端/浏览器由服务端快照恢复现场）
  gate.setActive(true);
  assert.equal(gate.isConnected(), true);
  assert.deepEqual(events, ['connect', 'disconnect', 'connect']);

  // 6. 收起 / 卸载（dispose）→ 立即断流，不空等 10 秒
  gate.dispose();
  assert.equal(gate.isConnected(), false);
  assert.equal(tm.pendingCount(), 0);
  assert.deepEqual(events, ['connect', 'disconnect', 'connect', 'disconnect']);

  // dispose 后不再响应任何调用
  gate.setActive(true);
  assert.equal(gate.isConnected(), false);
  assert.deepEqual(events, ['connect', 'disconnect', 'connect', 'disconnect']);
});

test('createDockStreamGate：immediate=true（如收起面板）立即断开并清宽限计时器', () => {
  const tm = createFakeTimers();
  let disconnects = 0;
  const gate = createDockStreamGate({
    idleDisconnectMs: 10_000,
    onConnect: () => {},
    onDisconnect: () => { disconnects += 1; },
    setTimer: tm.setTimer,
    clearTimer: tm.clearTimer,
  });

  gate.setActive(true);
  gate.setActive(false); // 挂上 10s 宽限
  assert.equal(gate.hasPendingDisconnect(), true);
  gate.setActive(false, { immediate: true });
  assert.equal(gate.isConnected(), false);
  assert.equal(disconnects, 1);
  assert.equal(tm.pendingCount(), 0);
});
