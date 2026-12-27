// Codex 重放缓冲的折叠（核心 runtime/gen-fold.mjs）：折叠后重放与逐条重放，界面上的这一轮必须一样；直播照收原始事件；体积不随输出行数涨。
import test from 'node:test';
import assert from 'node:assert/strict';
import { genEmit } from '@bridge/core/runtime/gen.mjs';
import { newTurn, applyEvent } from '../../../web/src/lib/codex/turns.js';

const tool = (id, status, output) => ({ type: 'tool', tool: { kind: 'command', id, status, command: 'run ' + id, output, exitCode: status === 'completed' ? 0 : null, commandActions: [] } });
const out = (itemId, delta) => ({ type: 'command-output', itemId, delta });
const diff = (n) => ({ type: 'diff', diff: `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1,${n} @@\n` + '+x\n'.repeat(n) });

function stream() {
  const evs = [tool('bg', 'inProgress'), tool('cut', 'inProgress')];
  for (let i = 0; i < 40; i++) {
    const lines = Array.from({ length: 30 }, (_, k) => [`${i}:${k}`, '\r\n']).flat();
    evs.push(tool('c' + i, 'inProgress'));
    lines.forEach((l, k) => { evs.push(out('c' + i, l)); if (k % 20 === 0) evs.push(out('bg', 'b' + k)); });
    evs.push(tool('c' + i, 'completed', lines.join('')));
    evs.push(diff(i + 1), { type: 'context-usage', contextUsage: { used: i }, turnUsage: { totalTokens: i } }, { type: 'queue' });
    if (i === 20) evs.push({ type: 'steer', id: 's1', text: '插一句' }, { type: 'commentary', itemId: 'm', text: '好' });
  }
  // 完成时带回来的输出被截短：流里那份更全，不能丢
  evs.push(out('cut', '很长的'), out('cut', '完整输出'), tool('cut', 'completed', '截短'));
  return JSON.parse(JSON.stringify(evs));
}
const view = (events) => {
  const turn = newTurn({ text: 'x', live: true });
  for (const ev of events) applyEvent(turn, structuredClone(ev));
  const { key, startedAt, ...rest } = turn;
  return rest;
};

test('折叠后的缓冲重放出来和逐条重放一样，直播不变，体积大幅下降', () => {
  const evs = stream();
  const live = [];
  const gen = { agent: 'codex', events: [], subscribers: new Set([{ write: (s) => live.push(JSON.parse(s.slice(6))) }]) };
  for (const ev of evs) genEmit(gen, structuredClone(ev));
  assert.deepEqual(live, evs);
  const got = view(gen.events);
  assert.deepEqual(got, view(evs));
  assert.equal(got.rows.find((r) => r.id === 'cut').out, '很长的完整输出');
  assert.equal(gen.events.filter((e) => e.type === 'diff').length, 1);
  assert.ok(gen.events.length * 10 < evs.length, `${gen.events.length} / ${evs.length}`);
});

test('别家同名的事件不折', () => {
  const gen = { agent: 'agy', events: [], subscribers: new Set() };
  for (let i = 0; i < 3; i++) genEmit(gen, { type: 'diff', toolCallId: 't' + i });
  assert.equal(gen.events.length, 3);
});

test('放回队列的插话：气泡撤掉，别的行不动', () => {
  const rows = view([{ type: 'steer', id: 'a', text: '一' }, { type: 'steer', id: 'b', text: '二' }, { type: 'steer-returned', id: 'a' }]).rows;
  assert.deepEqual(rows.map((r) => r.id), ['b']);
});
