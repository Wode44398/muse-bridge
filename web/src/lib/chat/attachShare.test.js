import test from 'node:test';
import assert from 'node:assert/strict';
import { coalesceBufferedEvent, buildReplaySnapshot, canShareAttach, openSharedAttach } from './attachShare.js';

/** 模拟同源浏览器里的 Web Locks（按锁名排队，支持 AbortSignal 撤队）。 */
function createFakeLocks() {
  const held = new Map(); // name -> { waiters: [] }
  function request(name, opts, cb) {
    const signal = opts && opts.signal;
    if (signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
    return new Promise((resolve, reject) => {
      let entry = held.get(name);
      const grant = () => {
        if (signal?.aborted) {
          release();
          reject(new DOMException('aborted', 'AbortError'));
          return;
        }
        Promise.resolve().then(() => cb()).then(
          (v) => { release(); resolve(v); },
          (e) => { release(); reject(e); },
        );
      };
      const release = () => {
        const cur = held.get(name);
        if (!cur) return;
        const next = cur.waiters.shift();
        if (next) next();
        else held.delete(name);
      };
      if (!entry) {
        entry = { waiters: [] };
        held.set(name, entry);
        grant();
      } else {
        const onAbort = () => {
          const i = entry.waiters.indexOf(run);
          if (i >= 0) entry.waiters.splice(i, 1);
          reject(new DOMException('aborted', 'AbortError'));
        };
        const run = () => {
          signal?.removeEventListener('abort', onAbort);
          grant();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        entry.waiters.push(run);
      }
    });
  }
  return {
    request,
    isHeld: (name) => held.has(name),
  };
}

/** 模拟同源 BroadcastChannel：广播给同名其它实例（不回传给自己）。 */
function createFakeBroadcastHub() {
  const peers = new Map(); // name -> Set<ch>
  return function createChannel(name) {
    if (!peers.has(name)) peers.set(name, new Set());
    const set = peers.get(name);
    const ch = {
      name,
      closed: false,
      onmessage: null,
      postMessage(data) {
        if (ch.closed) return;
        const cloned = structuredClone(data);
        for (const other of [...set]) {
          if (other === ch || other.closed) continue;
          queueMicrotask(() => {
            if (!other.closed && typeof other.onmessage === 'function') {
              other.onmessage({ data: structuredClone(cloned) });
            }
          });
        }
      },
      close() {
        ch.closed = true;
        set.delete(ch);
      },
    };
    set.add(ch);
    return ch;
  };
}

/** 可控假流：测试随时 push(ev) / beat() / end() / fail()。 */
function createControllableStream() {
  const listeners = { onEvent: null, onByte: null, finish: null };
  const pending = [];
  let finished = false;
  let endHow = 'ended';
  const res = {
    __aborted: false,
    __attemptAbort() {
      res.__aborted = true;
      finish('aborted');
    },
  };
  function finish(how) {
    if (finished) return;
    finished = true;
    endHow = how;
    listeners.finish?.(how);
  }
  async function pump(_res, onEvent, signal, onByte) {
    listeners.onEvent = onEvent;
    listeners.onByte = onByte;
    const onAbort = () => finish('aborted');
    if (signal.aborted) return 'aborted';
    signal.addEventListener('abort', onAbort, { once: true });
    for (const ev of pending.splice(0)) {
      if (finished) break;
      onByte?.();
      onEvent(ev);
    }
    if (finished) {
      signal.removeEventListener('abort', onAbort);
      return endHow;
    }
    return await new Promise((resolve) => {
      listeners.finish = (how) => {
        signal.removeEventListener('abort', onAbort);
        resolve(how);
      };
    });
  }
  return {
    res,
    pump,
    push(ev) {
      if (finished) return;
      if (listeners.onEvent) { listeners.onByte?.(); listeners.onEvent(ev); }
      else pending.push(ev);
    },
    beat() { listeners.onByte?.(); },
    end() { finish('ended'); },
  };
}

const flush = async (n = 4) => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r));
};

/** 模拟 events.js 的重放语义：收到 attach 清空重绘，收到 text 追加，据此验证绝不重复渲染。 */
function createMiniRenderer() {
  const state = { text: '', thinking: '', tools: [], done: false, attachCount: 0, lastElapsedMs: 0 };
  return {
    state,
    onEvent(ev) {
      if (ev.type === 'attach') {
        state.attachCount += 1;
        state.text = '';
        state.thinking = '';
        state.tools = [];
        state.done = false;
        state.lastElapsedMs = ev.elapsedMs || 0;
      } else if (ev.type === 'text') {
        state.text += ev.text || '';
      } else if (ev.type === 'thinking') {
        state.thinking += ev.text || '';
      } else if (ev.type === 'tool') {
        state.tools.push(ev.name);
      } else if (ev.type === 'done') {
        state.done = true;
      }
    },
  };
}

test('coalesceBufferedEvent 与 buildReplaySnapshot：合并相邻正文增量并重锚 elapsedMs', () => {
  const buf = [];
  coalesceBufferedEvent(buf, { type: 'attach', sessionId: 's1', elapsedMs: 1200 });
  coalesceBufferedEvent(buf, { type: 'thinking', text: '先想' });
  coalesceBufferedEvent(buf, { type: 'thinking', text: '再做' });
  coalesceBufferedEvent(buf, { type: 'tool', id: 't1', name: 'Read' });
  coalesceBufferedEvent(buf, { type: 'text', text: '你' });
  coalesceBufferedEvent(buf, { type: 'text', text: '好' });
  coalesceBufferedEvent(buf, { type: 'text', text: '！' });

  assert.equal(buf.length, 4);
  assert.deepEqual(buf[1], { type: 'thinking', text: '先想再做' });
  assert.deepEqual(buf[3], { type: 'text', text: '你好！' });

  const snap = buildReplaySnapshot(buf, 10_000, () => 13_500);
  assert.equal(snap[0].elapsedMs, 4700, 'elapsedMs 应叠加领头收到 attach 后经过的 3.5 秒');
  assert.equal(buf[0].elapsedMs, 1200, '原缓冲里的基准值不被污染');
});

test('同会话双窗口合并：仅领头连 1 条 /api/attach，晚加入跟随窗拿到完整重放且不重复渲染，收尾后不重连', async () => {
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();
  const stream = createControllableStream();
  let fetchCount = 0;
  let clock = 50_000;
  const watchReleases = [];
  const watchFn = () => ({ touch() {}, release() { watchReleases.push(1); } });

  const ctrlA = new AbortController();
  const openA = await openSharedAttach('s-1', ctrlA, {
    locks, createChannel, watchFn,
    now: () => clock,
    openFetch: async () => { fetchCount += 1; return stream.res; },
    pumpFn: stream.pump,
  });
  assert.equal(openA.status, 'attached');
  assert.equal(openA.role, 'leader');
  assert.equal(fetchCount, 1);

  const viewA = createMiniRenderer();
  let doneA = null;
  openA.start(viewA.onEvent, (info) => { doneA = info; });

  // 领头已收到前半段事件
  stream.push({ type: 'attach', sessionId: 's-1', elapsedMs: 1000 });
  stream.push({ type: 'text', text: '第一段' });
  stream.push({ type: 'tool', name: 'Bash' });
  stream.push({ type: 'text', text: '第二段' });
  await flush();
  assert.equal(viewA.state.text, '第一段第二段');

  // 2 秒后镜像窗口 B 加入同一会话 → 不再发起 fetch，走跟随
  clock = 52_000;
  const ctrlB = new AbortController();
  const openB = await openSharedAttach('s-1', ctrlB, {
    locks, createChannel, watchFn,
    now: () => clock,
    openFetch: async () => { fetchCount += 1; return stream.res; },
    pumpFn: stream.pump,
  });
  assert.equal(openB.status, 'attached');
  assert.equal(openB.role, 'follower');
  assert.equal(fetchCount, 1, '跟随窗口绝不发起第二条 /api/attach');

  const viewB = createMiniRenderer();
  let doneB = null;
  openB.start(viewB.onEvent, (info) => { doneB = info; });
  await flush();

  // 镜像窗口 B 立即重放了完整前半段且无重复、elapsedMs 对齐
  assert.equal(viewB.state.text, '第一段第二段');
  assert.deepEqual(viewB.state.tools, ['Bash']);
  assert.equal(viewB.state.lastElapsedMs, 3000);

  // 领头继续收到后半段与 done → 两扇窗完全一致，且结束时不触发跟随窗重连
  stream.push({ type: 'text', text: '·收尾' });
  stream.push({ type: 'done' });
  stream.end();
  await flush();

  assert.equal(viewA.state.text, '第一段第二段·收尾');
  assert.equal(viewB.state.text, '第一段第二段·收尾');
  assert.equal(viewA.state.done, true);
  assert.equal(viewB.state.done, true);
  assert.equal(doneA.terminal, true);
  assert.equal(doneB.terminal, true);
  assert.equal(fetchCount, 1, '正常收尾后跟随窗不应接班重连');
  assert.equal(locks.isHeld('bridge-attach:claude:s-1'), false, '收尾后锁已彻底释放');
});

test('领头放锁/关窗自动接班：跟随窗 B 晋升新领头续连 /api/attach，窗 C 无缝继续跟随且无重复渲染', async () => {
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();
  const stream1 = createControllableStream();
  const stream2 = createControllableStream();
  let fetchCount = 0;
  const openFetch = async () => {
    fetchCount += 1;
    return fetchCount === 1 ? stream1.res : stream2.res;
  };
  const pumpFn = (res, onEv, sig, onByte) => (res === stream1.res ? stream1.pump(res, onEv, sig, onByte) : stream2.pump(res, onEv, sig, onByte));
  const watchFn = () => ({ touch() {}, release() {} });

  // A 当领头
  const ctrlA = new AbortController();
  const openA = await openSharedAttach('s-2', ctrlA, { locks, createChannel, watchFn, openFetch, pumpFn });
  const viewA = createMiniRenderer();
  openA.start(viewA.onEvent, () => {});
  stream1.push({ type: 'attach', sessionId: 's-2', elapsedMs: 500 });
  stream1.push({ type: 'text', text: '前半截' });
  await flush();

  // B 与 C 加入跟随
  const ctrlB = new AbortController();
  const openB = await openSharedAttach('s-2', ctrlB, { locks, createChannel, watchFn, openFetch, pumpFn });
  const viewB = createMiniRenderer();
  let doneB = null;
  openB.start(viewB.onEvent, (info) => { doneB = info; });

  const ctrlC = new AbortController();
  const openC = await openSharedAttach('s-2', ctrlC, { locks, createChannel, watchFn, openFetch, pumpFn });
  const viewC = createMiniRenderer();
  let doneC = null;
  openC.start(viewC.onEvent, (info) => { doneC = info; });
  await flush();

  assert.equal(fetchCount, 1);
  assert.equal(viewB.state.text, '前半截');
  assert.equal(viewC.state.text, '前半截');

  // 领头 A 关窗 / 切会话 → abort 放锁
  ctrlA.abort();
  await flush();

  // 排队第一的 B 应已接班发起第 2 条 /api/attach（C 仍跟随，绝不发起第 3 条）
  assert.equal(fetchCount, 2);

  // 服务端在 stream2 上从头重放完整缓冲 + 新增量 + done
  stream2.push({ type: 'attach', sessionId: 's-2', elapsedMs: 2500 });
  stream2.push({ type: 'text', text: '前半截' });
  stream2.push({ type: 'text', text: '后半截' });
  stream2.push({ type: 'done' });
  stream2.end();
  await flush();

  assert.equal(viewB.state.text, '前半截后半截', '接班后由 attach 帧清屏重放，不重复');
  assert.equal(viewC.state.text, '前半截后半截', '剩余跟随窗无缝切到新领头，不重复');
  assert.equal(doneB.terminal, true);
  assert.equal(doneC.terminal, true);
  assert.equal(fetchCount, 2);
  assert.equal(locks.isHeld('bridge-attach:claude:s-2'), false);
});

test('无 Web Locks 时退回直连；start() 前 abort 自动放锁不泄漏；领头 204/401 同步通知跟随窗', async () => {
  assert.equal(canShareAttach('s1', null, () => {}), false);
  assert.equal(canShareAttach('', { request() {} }, () => {}), false);

  // 1. 无 Web Locks 退回直连
  const stream = createControllableStream();
  let directFetches = 0;
  const ctrlDirect = new AbortController();
  const openedDirect = await openSharedAttach('s-3', ctrlDirect, {
    locks: null,
    createChannel: null,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { directFetches += 1; return stream.res; },
    pumpFn: stream.pump,
  });
  assert.equal(openedDirect.status, 'attached');
  assert.equal(openedDirect.role, 'direct');
  assert.equal(directFetches, 1);
  const viewD = createMiniRenderer();
  let doneD = null;
  openedDirect.start(viewD.onEvent, (info) => { doneD = info; });
  stream.push({ type: 'attach', sessionId: 's-3', elapsedMs: 100 });
  stream.push({ type: 'text', text: '直连内容' });
  stream.push({ type: 'done' });
  stream.end();
  await flush();
  assert.equal(viewD.state.text, '直连内容');
  assert.equal(doneD.terminal, true);

  // 2. start() 前 abort：必须释放 Web Lock 与通道，不能卡死后续窗口
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();
  const sPre = createControllableStream();
  const ctrlPre = new AbortController();
  const openedPre = await openSharedAttach('s-pre', ctrlPre, {
    locks, createChannel,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => sPre.res,
    pumpFn: sPre.pump,
  });
  assert.equal(openedPre.status, 'attached');
  assert.equal(locks.isHeld('bridge-attach:claude:s-pre'), true);
  ctrlPre.abort();
  await flush();
  assert.equal(locks.isHeld('bridge-attach:claude:s-pre'), false, 'start() 前 abort 必须释放锁');
  assert.equal(sPre.res.__aborted, true);

  // 3. 领头收到 204 empty → 同时正在排队的跟随窗也直接收到 empty，不发起重复请求
  let emptyFetches = 0;
  let resolveFetch;
  const fetchPromise = new Promise((r) => { resolveFetch = r; });
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = openSharedAttach('s-empty', c1, {
    locks, createChannel,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { emptyFetches += 1; return await fetchPromise; },
    pumpFn: stream.pump,
  });
  const p2 = openSharedAttach('s-empty', c2, {
    locks, createChannel,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { emptyFetches += 1; return null; },
    pumpFn: stream.pump,
  });
  await flush();
  resolveFetch(null);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 'empty');
  assert.equal(r2.status, 'empty');
  assert.equal(emptyFetches, 1);
  assert.equal(locks.isHeld('bridge-attach:claude:s-empty'), false);
});

test('领头心跳转发保活跟随窗看门狗，避免工具静默期误杀跟随流', async () => {
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();
  const stream = createControllableStream();
  let clock = 10_000;
  let followerTouches = 0;

  const ctrlA = new AbortController();
  const openA = await openSharedAttach('s-beat', ctrlA, {
    locks, createChannel,
    now: () => clock,
    beatIntervalMs: 5000,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => stream.res,
    pumpFn: stream.pump,
  });
  openA.start(() => {}, () => {});
  stream.push({ type: 'attach', sessionId: 's-beat', elapsedMs: 0 });
  await flush();

  const ctrlB = new AbortController();
  const openB = await openSharedAttach('s-beat', ctrlB, {
    locks, createChannel,
    now: () => clock,
    watchFn: () => ({ touch() { followerTouches += 1; }, release() {} }),
    openFetch: async () => stream.res,
    pumpFn: stream.pump,
  });
  openB.start(() => {}, () => {});
  await flush();
  const baseTouches = followerTouches;

  // 2 秒内心跳被节流不刷屏；过 6 秒后心跳广播到达跟随窗并刷新其看门狗
  clock = 12_000;
  stream.beat();
  await flush();
  assert.equal(followerTouches, baseTouches);

  clock = 16_000;
  stream.beat();
  await flush();
  assert.equal(followerTouches, baseTouches + 1);

  ctrlA.abort();
  ctrlB.abort();
  await flush();
});

test('领头被后台节流/静默持锁不回 snap 时，跟随窗超 silentLeaderTimeoutMs 自动退回直连（不误报 unreachable）', async () => {
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();

  // 模拟一个持锁但完全不响应 BroadcastChannel 的僵死领头
  let releaseStuck = null;
  locks.request('bridge-attach:claude:s-stuck', {}, () => new Promise((r) => { releaseStuck = r; }));
  await flush();
  assert.equal(locks.isHeld('bridge-attach:claude:s-stuck'), true);

  const directStream = createControllableStream();
  let fetchCount = 0;
  const ctrl = new AbortController();
  const opened = await openSharedAttach('s-stuck', ctrl, {
    locks,
    createChannel,
    silentLeaderTimeoutMs: 60,
    handshakeTimeoutMs: 500,
    askRetryMs: 25,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { fetchCount += 1; return directStream.res; },
    pumpFn: directStream.pump,
  });

  assert.equal(opened.status, 'attached');
  assert.equal(opened.role, 'direct');
  assert.equal(fetchCount, 1);

  const view = createMiniRenderer();
  opened.start(view.onEvent, () => {});
  directStream.push({ type: 'attach', sessionId: 's-stuck', elapsedMs: 0 });
  directStream.push({ type: 'text', text: '直连兜底成功' });
  directStream.push({ type: 'done' });
  directStream.end();
  await flush();

  assert.equal(view.state.text, '直连兜底成功');
  releaseStuck?.();
  await flush();
});

test('存活领头尚在等首帧时回 wait 信号，跟随窗耐心等待不拆出第二条连接；skipShare 可单次绕过共享', async () => {
  const locks = createFakeLocks();
  const createChannel = createFakeBroadcastHub();
  const stream = createControllableStream();
  let fetchCount = 0;
  let resolveSlowFetch = null;

  // 领头 A 抢到锁，但 /api/attach 响应头 120ms 后才返回（大于 silentLeaderTimeoutMs=60ms）
  const ctrlA = new AbortController();
  const openAPromise = openSharedAttach('s-slow', ctrlA, {
    locks,
    createChannel,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: () => new Promise((resolve) => {
      fetchCount += 1;
      resolveSlowFetch = () => resolve(stream.res);
    }),
    pumpFn: stream.pump,
  });
  await flush();

  // 跟随窗 B 在领头 A 尚未吐出首帧时加入；领头 A 回 wait，所以 B 不应过早退回直连
  const ctrlB = new AbortController();
  const openBPromise = openSharedAttach('s-slow', ctrlB, {
    locks,
    createChannel,
    silentLeaderTimeoutMs: 60,
    handshakeTimeoutMs: 2000,
    askRetryMs: 20,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { fetchCount += 1; return stream.res; },
    pumpFn: stream.pump,
  });

  await new Promise((r) => setTimeout(r, 110));
  assert.equal(fetchCount, 1, '收到领头 wait 后不应另起直连');

  resolveSlowFetch();
  const openA = await openAPromise;
  const viewA = createMiniRenderer();
  openA.start(viewA.onEvent, () => {});
  stream.push({ type: 'attach', sessionId: 's-slow', elapsedMs: 100 });
  stream.push({ type: 'text', text: '慢首帧到了' });

  const openB = await openBPromise;
  assert.equal(openB.status, 'attached');
  assert.equal(openB.role, 'follower');
  assert.equal(fetchCount, 1);

  const viewB = createMiniRenderer();
  openB.start(viewB.onEvent, () => {});
  await flush();
  assert.equal(viewB.state.text, '慢首帧到了');

  // skipShare: true 允许单次绕过持锁领头直接拉流
  const directStream = createControllableStream();
  const ctrlC = new AbortController();
  const openC = await openSharedAttach('s-slow', ctrlC, {
    locks,
    createChannel,
    skipShare: true,
    watchFn: () => ({ touch() {}, release() {} }),
    openFetch: async () => { fetchCount += 1; return directStream.res; },
    pumpFn: directStream.pump,
  });
  assert.equal(openC.status, 'attached');
  assert.equal(openC.role, 'direct');
  assert.equal(fetchCount, 2);

  ctrlA.abort();
  ctrlB.abort();
  ctrlC.abort();
  await flush();
});
