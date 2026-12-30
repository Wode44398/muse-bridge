import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingRow, answering, liveThink, logRows, ballState, frontLabel, tokenCount, tokenSpeed } from './front.js';

test('计时行区分未上报和零值，速度按本轮输出计算，大数保持紧凑', () => {
  assert.deepEqual([null, 0, 999, 1234, 125980, 999999, 1234567].map(tokenCount), ['—', '0', '999', '1.23k', '126k', '1M', '1.23M']);
  assert.equal(tokenSpeed(null), '—');
  assert.equal(tokenSpeed({ outputTokens: null, elapsedMs: 1000 }), '—');
  assert.equal(tokenSpeed({ outputTokens: 3, elapsedMs: 0 }), '—');
  assert.equal(tokenSpeed({ outputTokens: 0, elapsedMs: 1200 }), '0');
  assert.equal(tokenSpeed({ totalTokens: 125980, outputTokens: 2370, elapsedMs: 73000 }), '32.5');
});

const turn = (o = {}) => ({ live: true, status: 'think', rows: [], answer: '', shown: 0, ...o });

test('pendingRow：取最后一条在跑 / 等批准的', () => {
  const a = { kind: 'cmd', status: 'ok' }, b = { kind: 'cmd', status: 'run' }, c = { kind: 'say' };
  assert.equal(pendingRow(turn({ rows: [a, b, c] })), b);
  assert.equal(pendingRow(turn({ rows: [a, c] })), null);
  assert.equal(pendingRow({}), null);
});

test('answering：在跑、在写、已经放出字才算', () => {
  assert.equal(answering(turn({ status: 'write', answer: '你好', shown: 2 })), true);
  assert.equal(answering(turn({ status: 'write', answer: '你好', shown: 0 })), false);
  assert.equal(answering(turn({ status: 'write', answer: '', shown: 0 })), false);
  assert.equal(answering(turn({ live: false, status: 'done', answer: '你好', shown: -1 })), false);
});

test('liveThink / logRows：在写的最后一条思考归前沿，写完或开始回答就回到记录里', () => {
  const think = { kind: 'think', text: '**读文件**' };
  const cmd = { kind: 'cmd', status: 'ok' };
  const t1 = turn({ rows: [cmd, think] });
  assert.equal(liveThink(t1), think);
  assert.deepEqual(logRows(t1), [cmd]);
  // 后面来了别的：这条思考写完了，回到记录里
  const t2 = turn({ rows: [think, cmd] });
  assert.equal(liveThink(t2), null);
  assert.deepEqual(logRows(t2), [think, cmd]);
  // 开始回答、跑完、等你：都不再替它画
  assert.equal(liveThink(turn({ rows: [think], status: 'write', answer: '好', shown: 1 })), null);
  assert.equal(liveThink(turn({ rows: [think], live: false, status: 'done' })), null);
  assert.equal(liveThink(turn({ rows: [think], status: 'ask' })), null);
});

test('ballState：等你停住、跑命令压成下划线、其余呼吸', () => {
  assert.equal(ballState(turn({ status: 'ask' })), 'wait');
  assert.equal(ballState(turn({ rows: [{ kind: 'cmd', status: 'run' }] })), 'exec');
  assert.equal(ballState(turn({ rows: [{ kind: 'edit', status: 'run' }] })), 'think');
  assert.equal(ballState(turn({ rows: [{ kind: 'cmd', status: 'ok' }] })), 'think');
});

test('frontLabel：按状态挑字', () => {
  assert.deepEqual(frontLabel(turn()), { key: 'think', head: '' });
  assert.deepEqual(frontLabel(turn({ rows: [{ kind: 'cmd', status: 'run' }] })), { key: 'work', head: '' });
  // 等批准的命令就在正上方、自己写着：前沿不再重复
  assert.deepEqual(frontLabel(turn({ status: 'ask', rows: [{ kind: 'cmd', status: 'wait' }] }), { kind: 'perm' }), { key: 'none', head: '' });
  assert.deepEqual(frontLabel(turn({ status: 'ask' }), { kind: 'question' }), { key: 'ask', head: '' });
  assert.deepEqual(frontLabel(turn({ status: 'ask' }), { kind: 'perm' }), { key: 'perm', head: '' });
  assert.deepEqual(frontLabel(turn({ rows: [{ kind: 'think', text: '**看一下 math.js**\n\n…' }] })), { key: 'head', head: '看一下 math.js' });
  assert.deepEqual(frontLabel(turn({ rows: [{ kind: 'think', text: '' }] })), { key: 'think', head: '' });
  assert.deepEqual(frontLabel(turn({ joining: true })), { key: 'none', head: '' }, '刚接上、还不知道在做什么');
});

test('压缩上下文：在压时由前沿写，压完才进记录', () => {
  const cmd = { kind: 'cmd', status: 'ok' }, run = { kind: 'compact', status: 'run' }, ok = { kind: 'compact', status: 'ok' }, steer = { kind: 'steer' };
  assert.deepEqual(frontLabel(turn({ status: 'exec', rows: [cmd, run] })), { key: 'compact', head: '' });
  assert.deepEqual(logRows(turn({ rows: [cmd, run, steer] })), [cmd, steer]);
  assert.deepEqual(frontLabel(turn({ status: 'exec', rows: [cmd, ok] })), { key: 'think', head: '' });
  assert.deepEqual(logRows(turn({ rows: [cmd, ok] })), [cmd, ok]);
});
