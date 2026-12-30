import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundRows, PAGE, MAX } from './backgroundRows.js';

const row = (n, more = {}) => ({ id: 's' + n, title: '第 ' + n + ' 批', mtime: 10_000 - n, background: true, ...more });
const ids = (rows) => rows.map((s) => s.id);
/** 服务端：all 按最近活动倒序；?background=1 按位置翻页 */
function setup(all, o = {}) {
  const calls = [];
  const state = { rows: [], count: 0, more: false, busy: false, open: false, ...o.state };
  const server = { all };
  const bg = createBackgroundRows(state, {
    onSwitch: () => calls.push('switch'),
    load: async (offset, limit) => {
      calls.push([offset, limit]);
      if (o.gate) await o.gate();
      return { sessions: server.all.slice(offset, offset + limit), backgroundCount: server.all.length, more: server.all.length > offset + limit };
    },
  });
  return { bg, state, calls, server, list: (sessions = []) => ({ sessions, backgroundCount: server.all.length }) };
}
const many = (n) => Array.from({ length: n }, (_, i) => row(i + 1));

test('收起时只记数量，不多发请求；展开后取一页，之后跟着主列表一起刷新', async () => {
  const { bg, state, calls, list } = setup(many(3));
  await bg.align(list());
  assert.deepEqual([state.count, state.rows.length, calls.length], [3, 0, 0]);
  await bg.setOpen(true);
  assert.deepEqual([calls, ids(state.rows), state.more], [[[0, PAGE]], ['s1', 's2', 's3'], false]);
  await bg.align(list());
  assert.equal(calls.length, 2);
});

test('一条都没有、老服务端不回数量：分组不出现，也不发请求', async () => {
  const { bg, state, calls } = setup([], { state: { open: true, count: 2, rows: [row(1)] } });
  await bg.align({ sessions: [] });
  assert.deepEqual([state.count, state.rows, calls.length], [0, [], 0]);
});

test('显示更多接着往后取；刷新时已经放出来的都保留，不重复', async () => {
  const { bg, state, calls, server, list } = setup(many(45), { state: { open: true } });
  await bg.align(list());
  await bg.showMore();
  assert.deepEqual([calls.at(-1), state.rows.length, state.more], [[20, PAGE], 40, true]);
  server.all = [row(0), ...server.all];   // 期间新开了一条：位置整体后移，接缝处会重复一条
  await bg.showMore();
  assert.equal(new Set(ids(state.rows)).size, state.rows.length);
  await bg.align(list());
  assert.deepEqual([calls.at(-1), state.rows[0].id, state.rows.length, state.more], [[0, 60], 's0', 46, false]);
  server.all = [row(-1), ...server.all];
  await bg.align(list());
  assert.deepEqual([state.rows.length, state.more], [47, false], '已经全部放出来时，新增的直接补上，不冒出「显示更多 1」');
});

test('放出来的比一次能取的多：刷新前面那段，后面的接着留', async () => {
  const { bg, state, calls, list } = setup(many(MAX + 30), { state: { open: true } });
  await bg.align(list());
  while (state.more) await bg.showMore();
  await bg.align(list());
  assert.deepEqual([calls.at(-1), state.rows.length], [[0, MAX], MAX + 30]);
});

test('「显示更多」在路上时来了整表刷新：不把它作废；静默刷新不显示加载中', async () => {
  const waits = [];
  const { bg, state, calls, list } = setup(many(45), { gate: () => new Promise((r) => waits.push(r)), state: { open: true } });
  const first = bg.align(list());
  assert.equal(state.busy, true);
  waits.shift()(); await first;
  const more = bg.showMore();
  assert.equal(state.busy, true);
  await bg.align(list());
  assert.equal(calls.length, 2);
  waits.shift()(); await more;
  assert.deepEqual([state.rows.length, state.busy], [40, false]);
  const quiet = bg.align(list());
  assert.equal(state.busy, false);
  waits.shift()(); await quiet;
});

test('先发后到的响应不盖掉后发的', async () => {
  const waits = [];
  const { bg, state, server } = setup(many(1), { gate: () => new Promise((r) => waits.push(r)) });
  const a = bg.setOpen(true);
  const stale = waits.shift();
  const b = bg.refresh();
  server.all = [row(9)];
  waits.shift()(); await b;
  server.all = many(2);
  stale(); await a;
  assert.deepEqual(ids(state.rows), ['s9']);
});

test('认得哪些是后台会话：总线说过的、列出来的；回到普通列表的就不再算', async () => {
  const { bg, state, list } = setup(many(2), { state: { open: true } });
  assert.equal(bg.note('x'), true, '头一次听说：数量要更新');
  assert.equal(bg.note('x'), false);
  assert.equal(bg.has('x'), true);
  await bg.align(list([{ id: 'x' }]));
  assert.deepEqual([bg.has('x'), bg.has('s1'), bg.has('zz')], [false, true, false]);
  await bg.align(list([row(7)]));
  bg.note('s7'); await bg.align(list([row(7)]));
  assert.equal(bg.has('s7'), true, '等人处理、临时回到主列表的仍是后台');
  assert.equal(state.rows.length, 2);
});

test('收起时有刚插的临时行要分辨：照样去取一次', async () => {
  const { bg, calls, list } = setup(many(1));
  await bg.align(list(), true);
  assert.deepEqual([calls.length, bg.has('s1')], [1, true]);
});

test('状态与时刻就地更新；移走一条时数量减一，不在里面的不动', async () => {
  const { bg, state, list } = setup(many(3), { state: { open: true } });
  await bg.align(list());
  assert.equal(bg.patch('s3', { thinking: true }), true);
  assert.equal(state.rows[2].thinking, true);
  bg.touch('s3', 99_999);
  assert.deepEqual(ids(state.rows), ['s3', 's1', 's2']);
  assert.equal(bg.patch('nope', {}), false);
  assert.equal(bg.take('s3').id, 's3');
  assert.deepEqual([state.count, ids(state.rows), bg.has('s3')], [2, ['s1', 's2'], false]);
  assert.equal(bg.take('nope'), null);
  assert.equal(state.count, 2);
});

test('取不到时保留原样；换了账号一并清空，在路上的响应作废', async () => {
  const { bg, state } = setup(many(2), { gate: async () => { throw new Error('断网'); }, state: { open: true, rows: [row(1)], count: 1 } });
  await bg.align({ sessions: [], backgroundCount: 1 });
  assert.deepEqual([ids(state.rows), state.count, state.busy], [['s1'], 1, false]);
  bg.reset();
  assert.deepEqual([state.rows, state.count, bg.has('s1')], [[], 0, false]);
});

test('用户关闭了后台会话（响应里没有数量）：分组收空，以前认得的不再挡着主列表插行；数量是 0 时照旧认得', async () => {
  const { bg, state } = setup(many(2), { state: { open: true } });
  await bg.setOpen(true);
  bg.note('s9');
  await bg.align({ sessions: [], backgroundCount: 0 });
  assert.equal(bg.has('s9'), true, '刚听说、列表还没扫到的');
  await bg.align({ sessions: [{ id: 's1' }, { id: 's2' }] });
  assert.deepEqual([state.count, state.rows, ['s1', 's9'].some(bg.has)], [0, [], false]);
});

test('拨动「允许后台会话」要让翻页从头来：换了归属的老会话可能落在已经翻过的那一段里。头一次拿到、没变、换了账号都不算拨动', async () => {
  const { bg, calls } = setup([]);
  const on = { sessions: [], backgroundCount: 0 }, off = { sessions: [] };
  const flips = async (d) => { const n = calls.length; await bg.align(d); return calls.length - n; };
  assert.deepEqual([await flips(on), await flips(on), await flips(off), await flips(off), await flips(on)], [0, 0, 1, 0, 1]);
  bg.reset();
  assert.equal(await flips(off), 0);
});
