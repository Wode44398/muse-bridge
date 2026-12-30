// agy 进程中途没了（断电、崩溃、重启），会话库里留下停在「运行中 / 排队」的步骤：不能当成 agy 自己醒来
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-orphan-'));
process.env.BRIDGE_DATA_DIR = path.join(root, 'data');
mkdirSync(process.env.BRIDGE_DATA_DIR, { recursive: true });
writeFileSync(path.join(process.env.BRIDGE_DATA_DIR, 'config.json'), JSON.stringify({ token: 'orphan-test-token-0123456789', vault: root }));

const { noteAgyProcessStart } = await import('./proc-epoch.mjs');
const { readDbActivity, readSubagentTree } = await import('./subagents.mjs');
const { unansweredSenders } = await import('./background.mjs');
const { readSwarmSnapshot } = await import('./swarm.mjs');
const {
  armSubagentMonitor, getPassiveBackgroundGen, setMonitorTimingForTest, stopAllSubagentMonitors, syncSessionSubagents,
} = await import('./subagent-monitor.mjs');

const opened = [];
after(() => {
  stopAllSubagentMonitors();
  for (const db of opened) { try { db.close(); } catch {} }
  try { rmSync(root, { recursive: true, force: true }); } catch {}
});

const NOW = Math.floor(Date.now() / 1000) * 1000;
const MIN = 60_000;

/** steps.metadata 的开头：第 1 个字段是 Timestamp{ 秒, 纳秒 }，后面跟别的字段 */
function metaAt(ms) {
  const sec = [];
  for (let n = Math.floor(ms / 1000); ; n = Math.floor(n / 128)) {
    if (n < 128) { sec.push(n); break; }
    sec.push((n % 128) | 128);
  }
  const ts = [0x08, ...sec, 0x10, 0x05];
  return Buffer.from([0x0a, ts.length, ...ts, 0x18, 0x01]);
}

function makeSession(dataDir, sid, rows) {
  const logs = path.join(dataDir, 'brain', sid, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  mkdirSync(path.join(dataDir, 'conversations'), { recursive: true });
  const done = rows.filter((r) => r.status === 3);
  writeFileSync(path.join(logs, 'transcript_full.jsonl'), done.map((r) => JSON.stringify({
    step_index: r.idx, type: r.type === 15 ? 'PLANNER_RESPONSE' : 'USER_INPUT', status: 'DONE', created_at: new Date(r.at).toISOString(), content: 'x',
  })).join('\n') + '\n');
  const db = new DatabaseSync(path.join(dataDir, 'conversations', sid + '.db'));
  opened.push(db);
  db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, metadata blob)');
  const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)');
  for (const r of rows) ins.run(r.idx, r.type, r.status, r.meta === undefined ? metaAt(r.at) : r.meta);
  return db;
}

// 断电时的样子：模型刚说完要并行调四个工具，第一个在跑、其余在排队
const cutOff = (at, over = {}) => [
  { idx: 0, type: 14, status: 3, at: at - MIN },
  { idx: 1, type: 15, status: 3, at: at - 1000 },
  { idx: 2, type: 132, status: 2, at, ...over },
  { idx: 3, type: 132, status: 1, at, ...over },
];

function harness(name) {
  const dataDir = path.join(root, name);
  const ctx = { key: 'admin', agyDir: path.join(root, 'agy-' + name) };
  const client = { dataDir, hasActiveTurn: () => false, historyUpdates: new Map(), mountedSessions: new Map(), cancelSession() {} };
  return { dataDir, ctx, client, poll: (sid) => syncSessionSubagents(ctx, client, sid), passive: (sid) => getPassiveBackgroundGen('admin', sid) };
}

test('随旧进程断掉的步骤不算在跑：反复检查都不开空轮', async () => {
  const h = harness('cut');
  const sid = '11111111-aaaa-4333-8444-000000000001';
  makeSession(h.dataDir, sid, cutOff(NOW - 10 * MIN));
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);

  const act = readDbActivity(h.dataDir, sid);
  assert.equal(act.hasRunning, false);
  assert.equal(act.activeTurnStepIdxs.size, 0);
  assert.equal(act.orphaned, true);
  assert.equal(act.hasActiveSteps, true, '会话保护的口径不变');
  assert.equal(readSubagentTree(h.dataDir, sid).hasActive, false);
  for (let i = 0; i < 3; i++) {
    await h.poll(sid);
    assert.equal(h.passive(sid), null);
  }
});

test('当前进程里真的醒来了：照常开一轮；进程中途没了，这一轮要能收尾', async () => {
  const h = harness('live');
  const sid = '11111111-aaaa-4333-8444-000000000002';
  noteAgyProcessStart(h.dataDir, NOW - 20 * MIN);
  makeSession(h.dataDir, sid, cutOff(NOW - 10 * MIN));
  await h.poll(sid);
  assert.ok(h.passive(sid), '晚于进程启动的步骤是真在跑');

  const gen = h.passive(sid);
  noteAgyProcessStart(h.dataDir, NOW - MIN);   // 库文件一个字节没变，只是进程换了
  await h.poll(sid);
  assert.equal(h.passive(sid), null);
  assert.equal(gen.events.at(-1).type, 'interrupted', '断掉的不能报成已完成');
});

test('停在生成中、待审批的残留同样认得出；残留之后又正常跑完的，不算断在这里', () => {
  const h = harness('shapes');
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);
  const id = (n) => '11111111-bbbb-4333-8444-00000000000' + n;
  const at = NOW - 10 * MIN;
  [8, 9].forEach((status, i) => {
    makeSession(h.dataDir, id(i), [{ idx: 0, type: 14, status: 3, at }, { idx: 1, type: status === 8 ? 15 : 132, status, at }]);
    const a = readDbActivity(h.dataDir, id(i));
    assert.deepEqual([a.hasRunning, a.hasWaiting, a.orphaned], [false, false, true], String(status));
  });
  makeSession(h.dataDir, id(2), [{ idx: 0, type: 14, status: 3, at }, { idx: 1, type: 132, status: 9, at }, { idx: 2, type: 15, status: 3, at: NOW - MIN }]);
  const b = readDbActivity(h.dataDir, id(2));
  assert.deepEqual([b.hasRunning, b.orphaned], [false, false]);
  // 并行的两步，靠后的先做完：仍是断在这里
  makeSession(h.dataDir, id(3), [{ idx: 0, type: 14, status: 3, at }, { idx: 1, type: 15, status: 3, at }, { idx: 2, type: 132, status: 2, at }, { idx: 3, type: 132, status: 3, at }]);
  const c = readDbActivity(h.dataDir, id(3));
  assert.deepEqual([c.hasRunning, c.orphaned], [false, true]);
});

test('断在半路、又有子代理汇报没回：只是打开看，不自动续跑', async () => {
  const h = harness('report');
  const sid = '11111111-aaaa-4333-8444-000000000009';
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);
  makeSession(h.dataDir, sid, cutOff(NOW - 10 * MIN));
  appendFileSync(path.join(h.dataDir, 'brain', sid, '.system_generated', 'logs', 'transcript_full.jsonl'), JSON.stringify({
    step_index: 2, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: new Date(NOW - 10 * MIN).toISOString(),
    content: '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-21T00:39:20Z sender=a0fc4bfc-9c8a-43e5-a41a-90650455772e priority=MESSAGE_PRIORITY_HIGH content=做完了\n</SYSTEM_MESSAGE>',
  }) + '\n');
  assert.equal(unansweredSenders(h.dataDir, sid).length, 1, '前提：确实有没回的汇报');
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    setMonitorTimingForTest({ activePollMs: 60_000, quietPollMs: 60_000, wakeGraceDbMs: 0, wakeGraceNoDbMs: 0 });
    const mon = armSubagentMonitor(h.ctx, h.client, sid);
    let wakes = 0;
    Object.defineProperty(mon, 'waking', { get: () => false, set: (v) => { if (v) { wakes += 1; throw new Error('不该续跑'); } } });
    for (let i = 0; i < 3; i++) await h.poll(sid).catch(() => {});
    assert.equal(wakes, 0);
  } finally { console.error = orig; setMonitorTimingForTest(); }
});

test('沙箱里的小进程读回来的，创建时间也带得回来', async () => {
  const { _setDbStartForTest, askActivity, stopDbReaders } = await import('./member/db.mjs');
  const h = harness('box');
  const sid = '11111111-aaaa-4333-8444-00000000000a', at = NOW - 10 * MIN;
  makeSession(h.dataDir, sid, cutOff(at));
  const worker = fileURLToPath(new URL('./member/db-worker.mjs', import.meta.url));
  _setDbStartForTest(() => spawn(process.execPath, ['--no-warnings', worker], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
  try { assert.equal((await askActivity(path.join(h.dataDir, 'conversations', sid + '.db'))).turnStepAt, at); } finally { stopDbReaders(); }
});

test('残留之后又有新步骤在跑：以最新的为准', () => {
  const h = harness('mixed');
  const sid = '11111111-aaaa-4333-8444-000000000003';
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);
  makeSession(h.dataDir, sid, [...cutOff(NOW - 10 * MIN), { idx: 4, type: 15, status: 8, at: NOW - MIN }]);
  const act = readDbActivity(h.dataDir, sid);
  assert.equal(act.hasRunning, true);
  assert.equal(act.activeTurnStepIdxs.has(4), true);
});

test('与进程启动落在同一秒、或读不出创建时间：不下「断了」的结论', () => {
  const h = harness('unsure');
  noteAgyProcessStart(h.dataDir, NOW + 500);
  const same = '11111111-aaaa-4333-8444-000000000004', none = '11111111-aaaa-4333-8444-000000000005', junk = '11111111-aaaa-4333-8444-000000000006';
  makeSession(h.dataDir, same, cutOff(NOW));
  makeSession(h.dataDir, none, cutOff(NOW - 10 * MIN, { meta: null }));
  makeSession(h.dataDir, junk, cutOff(NOW - 10 * MIN, { meta: Buffer.from([0x0a, 0x06, 0x08, 0xff, 0xff]) }));
  for (const sid of [same, none, junk]) assert.equal(readDbActivity(h.dataDir, sid).hasRunning, true, sid);
});

test('随旧进程断掉的子代理显示已停止，不再一直算在跑', () => {
  const h = harness('child');
  const sid = '11111111-aaaa-4333-8444-000000000007', kid = '11111111-aaaa-4333-8444-000000000008';
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);
  makeSession(h.dataDir, sid, cutOff(NOW - 11 * MIN).slice(0, 2));
  makeSession(h.dataDir, kid, cutOff(NOW - 10 * MIN));
  const refs = path.join(h.dataDir, 'brain', sid, '.system_generated', 'subagents');
  mkdirSync(refs, { recursive: true });
  const ref = path.join(refs, kid + '.json');
  writeFileSync(ref, JSON.stringify({ conversationId: kid, state: 'SUBAGENT_STATE_ALIVE', role: 'worker' }));
  utimesSync(ref, new Date(NOW - 11 * MIN), new Date(NOW - 11 * MIN));   // 派出时间取自这份文件
  const tree = readSubagentTree(h.dataDir, sid);
  assert.equal(tree.agents.length, 1);
  assert.equal(tree.agents[0].status, 'killed');
  assert.equal(tree.counts.active, 0);

  // 重启后父代理又派了活、新步骤还没落库：不能说它已停止
  const inbox = path.join(h.dataDir, 'brain', kid, '.system_generated', 'messages');
  mkdirSync(inbox, { recursive: true });
  writeFileSync(path.join(inbox, 'm1.json'), JSON.stringify({ id: 'm1', sender: sid, recipient: kid, content: '接着做', timestamp: new Date(NOW - MIN).toISOString() }));
  assert.notEqual(readSubagentTree(h.dataDir, sid).agents[0].status, 'killed');
});

test('随旧进程断掉的 Swarm 成员不再一直算在干活', () => {
  const h = harness('swarm');
  const sid = '11111111-aaaa-4333-8444-00000000000b', mate = '11111111-aaaa-4333-8444-00000000000c';
  const at = NOW - 10 * MIN;
  makeSession(h.dataDir, sid, cutOff(at).slice(0, 2));
  makeSession(h.dataDir, mate, [{ idx: 0, type: 14, status: 3, at }, { idx: 1, type: 15, status: 8, at }]);
  const dir = path.join(h.dataDir, 'brain', sid, '.system_generated', 'swarm');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'members.json'), JSON.stringify({ title: 't', members: { helper: { conversation_id: mate, role: 'helper' } } }));
  const statusNow = () => readSwarmSnapshot(h.dataDir, sid).members.find((m) => m.name === 'helper').status;
  noteAgyProcessStart(h.dataDir, NOW - 20 * MIN);
  assert.equal(statusNow(), 'working');
  noteAgyProcessStart(h.dataDir, NOW - 5 * MIN);
  assert.equal(statusNow(), 'waiting');
});
