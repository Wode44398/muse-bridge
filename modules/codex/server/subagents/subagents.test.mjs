import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentLive } from './live.mjs';
import { slimItem } from './slim.mjs';
import { dayDirs } from './homes.mjs';
import { rowsIn, rowsInPast } from './index.mjs';

const T = 'child-1';
const feed = (live, list) => list.forEach(([m, p]) => live.note(m, { threadId: T, ...p }));

test('只记进行中的条目：增量并进条目，完成即丢，轮末清空', () => {
  const live = new AgentLive();
  const got = [];
  const off = live.watch(T, (ev) => got.push(ev));
  feed(live, [
    ['turn/started', { turn: { id: 'tu', startedAt: 1_700_000_000 } }],
    ['item/started', { item: { type: 'commandExecution', id: 'c', command: 'npm test', aggregatedOutput: null } }],
    ['item/commandExecution/outputDelta', { itemId: 'c', delta: 'ok 1\n' }],
    ['item/started', { item: { type: 'agentMessage', id: 'm', text: '' } }],
    ['item/agentMessage/delta', { itemId: 'm', delta: '前半' }],
    ['item/agentMessage/delta', { itemId: 'm', delta: '后半' }],
  ]);
  const now = live.current(T);
  assert.equal(now.startedAt, 1_700_000_000_000);
  assert.deepEqual(now.items.map((i) => i.aggregatedOutput || i.text), ['ok 1\n', '前半后半']);
  assert.deepEqual(live.step(T), { type: 'agentMessage', id: 'm' });
  feed(live, [['item/completed', { item: { type: 'agentMessage', id: 'm', text: '前半后半' } }]]);
  assert.equal(live.step(T).command, 'npm test');
  assert.equal('aggregatedOutput' in live.step(T), false);
  feed(live, [['turn/completed', { turn: { id: 'tu', status: 'failed', error: { message: '断了' }, completedAt: 1_700_000_009, durationMs: 9000 } }]]);
  assert.equal(live.current(T), null);
  assert.deepEqual(got.map((e) => e.type), ['turn', 'item', 'delta', 'item', 'delta', 'delta', 'item', 'turn-end']);
  assert.deepEqual(got.at(-1), { type: 'turn-end', turnId: 'tu', status: 'failed', error: '断了', completedAt: 1_700_000_009_000, durationMs: 9000 });
  off();
  feed(live, [['turn/started', { turn: { id: 'tu2' } }]]);
  assert.equal(got.length, 8);
  assert.equal(live.watchers.size, 0);
});

test('闲着时来的条目（下一层做完）只转发完成的那条，不算在跑', () => {
  const live = new AgentLive();
  const got = [];
  live.watch(T, (ev) => got.push(ev));
  const item = { type: 'subAgentActivity', id: 'x', kind: 'completed', agentThreadId: 'g', agentPath: '/root/a/b' };
  feed(live, [['item/started', { item, turnId: 'old' }], ['item/completed', { item, turnId: 'old' }]]);
  assert.equal(live.current(T), null);
  assert.deepEqual(got, [{ type: 'item', turnId: 'old', done: true, item }]);
});

test('思考摘要按段累计；进程退出时在跑的按中断收尾', () => {
  const live = new AgentLive();
  const got = [];
  live.watch(T, (ev) => got.push(ev));
  feed(live, [
    ['turn/started', { turn: { id: 'tu' } }],
    ['item/started', { item: { type: 'reasoning', id: 'r', summary: [] } }],
    ['item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: '一' }],
    ['item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 1, delta: '二' }],
  ]);
  assert.deepEqual(live.current(T).items[0].summary, ['一', '二']);
  live.reset();
  assert.equal(got.at(-1).status, 'interrupted');
  assert.equal(live.threads.size, 0);
});

test('沙箱里的进程乱报段号、只开不关条目，都不会让内存涨上去', () => {
  const live = new AgentLive();
  const got = [];
  live.watch(T, (ev) => got.push(ev));
  feed(live, [
    ['turn/started', { turn: { id: 'tu' } }],
    ['item/started', { item: { type: 'reasoning', id: 'r', summary: [] } }],
    ...[2e9, -1, 64].map((summaryIndex) => ['item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex, delta: 'x' }]),
  ]);
  assert.deepEqual(live.current(T).items[0].summary, []);
  assert.equal(got.length, 2);
  feed(live, Array.from({ length: 500 }, (_, i) => ['item/started', { item: { type: 'commandExecution', id: 'c' + i, command: 'x' } }]));
  assert.equal(live.current(T).items.length, 64);
  assert.equal(live.step(T).id, 'c499');
});

test('给界面的条目不带截图与回执原文，长输出留尾部、长改动留开头', () => {
  const img = 'data:image/png;base64,' + 'A'.repeat(5000);
  const d = slimItem({ type: 'dynamicToolCall', id: 'd', contentItems: [{ type: 'inputText', text: '好' }, { type: 'inputImage', imageUrl: img }] });
  assert.deepEqual(d.contentItems, [{ type: 'inputText', text: '好' }, { type: 'inputImage' }]);
  assert.equal('result' in slimItem({ type: 'mcpToolCall', id: 'x', result: { content: [img] }, error: null }), false);
  assert.equal('result' in slimItem({ type: 'imageGeneration', id: 'g', result: img, savedPath: 'a.png' }), false);
  assert.ok(slimItem({ type: 'commandExecution', id: 'c', aggregatedOutput: 'x'.repeat(90_000) + '末尾' }).aggregatedOutput.endsWith('末尾'));
  const e = slimItem({ type: 'fileChange', id: 'f', changes: [{ path: 'a', diff: '开头' + 'x'.repeat(90_000) }] });
  assert.ok(e.changes[0].diff.startsWith('开头') && e.changes[0].diff.length < 60_000);
});

/** 只会答名册和最后一轮的假进程；turns 改了就是那边的进展。 */
function fakeServer(id, { updatedAt = Math.floor(Date.now() / 1000) } = {}) {
  const s = { id, ready: true, runningThreads: new Set(), agentLive: new AgentLive(), turns: [], calls: 0 };
  s.request = async (method) => {
    s.calls++;
    s.ready = true;
    if (method === 'thread/list') return { data: [{ id: 'kid', parentThreadId: 'main', createdAt: updatedAt, updatedAt, status: { type: 'idle' } }] };
    return { data: s.turns.slice(-1).map((status) => ({ id: 't', status })) };
  };
  return s;
}
const status = async (p) => (await p)[0].status;

test('读名册时正好开轮、同一秒内又做完：不会一直停在「已中断」', async () => {
  const s = fakeServer('fake-a');
  assert.equal(await status(rowsIn(s, 'main')), 'running', '刚派出还没开轮');
  s.turns = ['inProgress'];
  assert.equal(await status(rowsIn(s, 'main')), 'running');
  s.turns = ['completed'];
  assert.equal(await status(rowsIn(s, 'main')), 'done');
  // 早就没动静、记录还停在「在跑」：进程断过，没做完
  const old = fakeServer('fake-b', { updatedAt: 1_700_000_000 });
  old.turns = ['inProgress'];
  assert.equal(await status(rowsIn(old, 'main')), 'stopped');
});

test('旧账号的进程停了：上次都停下来了就不拉起它；上次还有在跑的要重读，不会永远转圈', async () => {
  const s = fakeServer('fake-c');
  s.runningThreads.add('kid');
  assert.equal(await status(rowsInPast(s, 'main')), 'running');
  Object.assign(s, { ready: false, turns: ['completed'] });
  s.runningThreads.clear();
  assert.equal(await status(rowsInPast(s, 'main')), 'done');
  s.ready = false;
  const calls = s.calls;
  assert.equal(await status(rowsInPast(s, 'main')), 'done');
  assert.equal(s.calls, calls);
});

test('记录目录按线程号里的时刻推，不是完整线程号就不猜', () => {
  const id = Date.UTC(2026, 11, 25, 12).toString(16).padStart(12, '0');
  const dirs = dayDirs(`${id.slice(0, 8)}-${id.slice(8)}-7000-8000-000000000000`).map((d) => d.replace(/\\/g, '/'));
  assert.equal(dirs.length, 3);
  assert.ok(dirs.includes('2026/12/25'));
  assert.deepEqual(dayDirs('2026-12'), []);
});
