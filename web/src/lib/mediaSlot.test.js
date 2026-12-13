import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSlotQueue, isMediaLoaded, markMediaLoaded } from './mediaSlot.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

test('createSlotQueue：严格限制并发为 2，释放后按 FIFO 顺序放行后续请求', async () => {
  const q = createSlotQueue({ max: 2, holdTimeoutMs: 0 });
  const order = [];
  const releases = [];

  const run = async (id) => {
    const rel = await q.acquire();
    order.push('start-' + id);
    releases.push({ id, rel });
  };

  const p1 = run(1);
  const p2 = run(2);
  const p3 = run(3);
  const p4 = run(4);
  await flush();

  assert.deepEqual(order, ['start-1', 'start-2']);
  assert.deepEqual(q.stats(), { active: 2, queued: 2, max: 2 });

  // 释放 1 号槽 → 3 号立即接上，rel() 幂等不重复扣减也不多放行 4 号
  order.push('end-1');
  releases[0].rel();
  releases[0].rel();
  await flush();
  assert.deepEqual(order, ['start-1', 'start-2', 'end-1', 'start-3']);
  assert.equal(q.stats().active, 2);

  // 释放剩余全部
  releases[1].rel();
  await flush();
  releases[2].rel();
  await flush();
  releases[3].rel();
  await Promise.all([p1, p2, p3, p4]);
  assert.deepEqual(q.stats(), { active: 0, queued: 0, max: 2 });
});

test('createSlotQueue：排队期间 abort 立即返回 null 且不占槽；超时兜底自动释放防死锁', async () => {
  let timers = [];
  const q = createSlotQueue({
    max: 2,
    holdTimeoutMs: 5000,
    setTimer: (fn, ms) => { const item = { fn, ms, cleared: false }; timers.push(item); return item; },
    clearTimer: (item) => { if (item) item.cleared = true; },
  });

  const r1 = await q.acquire();
  const r2 = await q.acquire();
  assert.equal(q.stats().active, 2);

  // 3 号排队期间组件卸载 abort → 立刻退出队列并返回 null
  const ac3 = new AbortController();
  const p3 = q.acquire(ac3.signal);
  const p4 = q.acquire();
  assert.equal(q.stats().queued, 2);

  ac3.abort();
  assert.equal(await p3, null);
  assert.equal(q.stats().queued, 1);

  // 模拟 1 号 <img> 永不触发 onload/onerror：到点兜底自动释放，4 号顺利拿槽
  assert.equal(timers.length, 2);
  timers[0].fn();
  const r4 = await p4;
  assert.equal(typeof r4, 'function');
  assert.equal(q.stats().active, 2);

  r1();
  r2();
  r4();
  assert.equal(q.stats().active, 0);
});

test('isMediaLoaded / markMediaLoaded：已加载缩略图记录命中', () => {
  const u = 'https://bridge.example.invalid/api/agy/artifact?path=a.mp4&thumb=grid';
  assert.equal(isMediaLoaded(u), false);
  markMediaLoaded(u);
  assert.equal(isMediaLoaded(u), true);
});
