import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateHelloSnapshot,
  createBusShareController,
} from './busShare.js';

function makeClock(start = 1000) {
  let t = start;
  let seq = 1;
  const timers = new Map();
  const intervals = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const id = seq++;
      timers.set(id, { fn, at: t + Math.max(0, ms) });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    setIntervalFn: (fn, ms) => {
      const id = seq++;
      intervals.set(id, { fn, step: Math.max(1, ms), next: t + Math.max(1, ms) });
      return id;
    },
    clearIntervalFn: (id) => { intervals.delete(id); },
    advance: (ms) => {
      const target = t + ms;
      for (;;) {
        let nextAt = Infinity;
        let pick = null;
        for (const [id, item] of timers) {
          if (item.at <= target && item.at < nextAt) { nextAt = item.at; pick = { kind: 't', id, item }; }
        }
        for (const [id, item] of intervals) {
          if (item.next <= target && item.next < nextAt) { nextAt = item.next; pick = { kind: 'i', id, item }; }
        }
        if (!pick) break;
        t = nextAt;
        if (pick.kind === 't') {
          timers.delete(pick.id);
          pick.item.fn();
        } else {
          pick.item.next = t + pick.item.step;
          pick.item.fn();
        }
      }
      t = target;
    },
  };
}

test('updateHelloSnapshot：完整保留服务端 hello 字段并随增量事件续写', () => {
  let snap = updateHelloSnapshot(null, {
    type: 'hello',
    runs: [{ sessionId: 's1', userText: 'hi', startedAt: 10, source: 'web' }],
    pending: ['s2'],
    library: { fav: ['s1'] },
    archiveRev: 7,
    peerHolds: { s2: [{ uuid: 'u1' }] },
    claudeSettings: { fast: true },
    claudeModels: [{ id: 'm1' }],
    noticesV: 1,
    collabV: 2,
    noticeAgents: ['claude', 'agy'],
    ext: [{ agent: 'agy', label: 'Antigravity', runs: [{ sessionId: 'a1' }] }],
    restart: null,
    serverVersion: 'test',
  });
  assert.equal(snap.archiveRev, 7);
  assert.deepEqual(snap.library, { fav: ['s1'] });
  assert.deepEqual(snap.peerHolds, { s2: [{ uuid: 'u1' }] });
  assert.deepEqual(snap.claudeSettings, { fast: true });
  assert.equal(snap.noticesV, 1);
  assert.equal(snap.collabV, 2);

  snap = updateHelloSnapshot(snap, { type: 'run.start', sessionId: 's3', userText: 'go', startedAt: 20, source: 'web' });
  assert.deepEqual(snap.runs.map((r) => r.sessionId), ['s1', 's3']);

  snap = updateHelloSnapshot(snap, { type: 'run.end', sessionId: 's1', pending: true });
  assert.deepEqual(snap.runs.map((r) => r.sessionId), ['s3']);
  assert.ok(snap.pending.includes('s1'));

  snap = updateHelloSnapshot(snap, { type: 'agy.run', sessionId: 'a2', live: true, userText: 'task', startedAt: 30 });
  const agyExt = snap.ext.find((e) => e.agent === 'agy');
  assert.deepEqual(agyExt.runs.map((r) => r.sessionId), ['a1', 'a2']);

  snap = updateHelloSnapshot(snap, { type: 'library', library: { fav: ['s3'] } });
  assert.deepEqual(snap.library, { fav: ['s3'] });
});

test('多窗定向回复：新跟随窗 ask 只定向回复自己，不重复惊动已有跟随窗', () => {
  const clk = makeClock();
  const peers = [];
  const bus = (sender) => (msg) => {
    for (const p of peers) if (p !== sender) p.handleMessage(msg);
  };

  const evA = [];
  const evB = [];
  const evC = [];
  const leader = createBusShareController({ peerId: 'A', post: (m) => bus(leader)(m), onEvent: (e) => evA.push(e), ...clk });
  const folB = createBusShareController({ peerId: 'B', post: (m) => bus(folB)(m), onEvent: (e) => evB.push(e), ...clk });
  const folC = createBusShareController({ peerId: 'C', post: (m) => bus(folC)(m), onEvent: (e) => evC.push(e), ...clk });
  peers.push(leader, folB, folC);

  leader.promoteToLeader();
  leader.setLeaderConnected(true);
  leader.noteLeaderEvent({ type: 'hello', runs: [{ sessionId: 's1' }], pending: [], archiveRev: 3 });

  folB.startFollower();
  assert.equal(folB.isConnected(), true);
  assert.equal(evB.length, 1);
  assert.equal(evB[0].type, 'hello');
  assert.equal(evB[0].archiveRev, 3);

  // 窗口 C 晚加入：只给 C 回 hello，不重复给 B 发第二遍 hello
  folC.startFollower();
  assert.equal(folC.isConnected(), true);
  assert.equal(evC.length, 1);
  assert.equal(evC[0].type, 'hello');
  assert.equal(evB.length, 1);

  // 后续实时事件仍广播给全部跟随窗
  leader.noteLeaderEvent({ type: 'run.start', sessionId: 's2', userText: 'hi', startedAt: 99 });
  assert.equal(evB.length, 2);
  assert.equal(evC.length, 2);
  assert.equal(evB[1].type, 'run.start');
  assert.equal(evC[1].type, 'run.start');

  leader.stop();
  folB.stop();
  folC.stop();
});

test('领头心跳保活与失联降级：领头被节流/挂死后 peerUp 自动翻 false，让 4s 兜底轮询生效', () => {
  const clk = makeClock();
  let dropLeaderToFollower = false;
  const sentByFollower = [];

  const leader = createBusShareController({
    peerId: 'L',
    post: (m) => { if (!dropLeaderToFollower) follower.handleMessage(m); },
    ...clk,
    beatIntervalMs: 10_000,
  });
  const follower = createBusShareController({
    peerId: 'F',
    post: (m) => {
      sentByFollower.push(m);
      if (!dropLeaderToFollower) leader.handleMessage(m);
    },
    ...clk,
    peerProbeMs: 22_000,
    peerStaleMs: 35_000,
    tickMs: 5_000,
  });

  leader.promoteToLeader();
  leader.setLeaderConnected(true);
  leader.noteLeaderEvent({ type: 'hello', runs: [], pending: [] });
  follower.startFollower();
  assert.equal(follower.isConnected(), true);

  // 领头持续有服务器 :ping 字节 → 每 10s 转发 beat，跟随者 60s 内始终在线
  for (let i = 0; i < 6; i++) {
    clk.advance(10_000);
    leader.noteLeaderByte();
  }
  assert.equal(follower.isConnected(), true);

  // 模拟领头窗口被后台节流/挂死（不再转发任何 beat / 不再应答 ask）
  dropLeaderToFollower = true;
  const asksBefore = sentByFollower.length;

  clk.advance(25_000);
  // 超过 22s 探活阈值：跟随者主动发 ask 试探
  assert.ok(sentByFollower.length > asksBefore);
  assert.equal(follower.isConnected(), true);

  clk.advance(15_000);
  // 累计 40s > 35s 失联阈值：peerUp 诚实翻回 false，外层 4s 兜底轮询得以接管
  assert.equal(follower.isConnected(), false);

  // 领头恢复后（或新领头接班）应答下一次 ask 重试，跟随者自动恢复在线
  dropLeaderToFollower = false;
  clk.advance(10_000);
  assert.equal(follower.isConnected(), true);

  leader.stop();
  follower.stop();
});

test('初始 ask 撞上领头未就绪时自动重试，切回前台触发 resyncOnVisible', () => {
  const clk = makeClock();
  const asks = [];
  const received = [];

  const leader = createBusShareController({
    peerId: 'L',
    post: (m) => follower.handleMessage(m),
    ...clk,
  });
  const follower = createBusShareController({
    peerId: 'F',
    post: (m) => {
      asks.push(m);
      leader.handleMessage(m);
    },
    onEvent: (ev) => received.push(ev),
    ...clk,
  });

  // 跟随者先启动，此时领头尚未连接
  leader.promoteToLeader();
  follower.startFollower();
  assert.equal(follower.isConnected(), false);
  assert.equal(asks.length, 1);

  // 400ms 后领头连上但未重发 hello 之前，500ms 重试会触发补问
  leader.setLeaderConnected(true);
  leader.noteLeaderEvent({ type: 'hello', runs: [{ sessionId: 's9' }], pending: [] });
  assert.equal(follower.isConnected(), true);
  assert.equal(received.at(-1)?.type, 'hello');

  // 切回前台时主动 ask 对账一次最新 hello
  const before = asks.length;
  follower.resyncOnVisible();
  assert.equal(asks.length, before + 1);
  assert.equal(follower.getLastHello()?.runs?.[0]?.sessionId, 's9');

  leader.stop();
  follower.stop();
});
