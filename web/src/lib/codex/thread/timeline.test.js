import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outsOfRow, isBreakRow, turnSegments } from './timeline.js';
import { turnFromHistory, rowsSummary } from '../turns.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p) => readFileSync(join(src, ...p), 'utf8');

test('turnSegments：单阶段普通轮合成一个 work 段并收集其媒体产出', () => {
  const rows = [
    { id: 'c1', kind: 'cmd', cmd: 'echo 1', status: 'ok' },
    { id: 'm1', kind: 'tool', ns: 'bridge_media', tool: 'generate_speech', status: 'ok', args: { text: '你好' }, text: 'C:\\m\\11111111-1111-4111-8111-111111111111.wav' },
    { id: 's1', kind: 'say', text: '做好了' },
  ];
  const segs = turnSegments(rows);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'work');
  assert.equal(segs[0].rows.length, 3);
  assert.equal(segs[0].outs.length, 1);
  assert.equal(segs[0].outs[0].seg.id, '11111111-1111-4111-8111-111111111111');
  assert.equal(outsOfRow(rows[1]).length, 1);
  assert.equal(isBreakRow(rows[0]), false);
});

test('turnSegments：多步复杂轮按用户插话和异步提问分段，媒体留在各自阶段内，提问在被回复后标记 answered', () => {
  const speech = (id, uuid, prompt) => ({
    type: 'dynamicToolCall', id, namespace: 'bridge_media', tool: 'generate_speech', status: 'completed', success: true,
    arguments: { text: prompt },
    contentItems: [{ type: 'inputText', text: `已生成 C:\\m\\${uuid}.wav` }],
  });
  const turn = turnFromHistory({
    id: 't-complex', status: 'inProgress',
    items: [
      { type: 'userMessage', id: 'u0', content: [{ type: 'text', text: '开始配音' }] },
      speech('sp1', '11111111-1111-4111-8111-111111111111', '老声线1'),
      speech('sp2', '22222222-2222-4222-8222-222222222222', '老声线2'),
      { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: '这个声音太显老了' }] },
      speech('sp3', '33333333-3333-4333-8333-333333333333', '青年版 Puck'),
      speech('sp4', '44444444-4444-4444-8444-444444444444', '青年版 Achird'),
      {
        type: 'agentMessage', id: 'q1', phase: 'final_answer', delivery: 'async',
        text: '你更喜欢哪把声音？\n- 第一段 Puck\n- 第二段 Achird',
        questions: [{ title: '你更喜欢哪把声音？', options: ['第一段 Puck', '第二段 Achird'] }],
      },
      { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ffprobe a.wav', exitCode: 0 },
      { type: 'userMessage', id: 'u2', content: [{ type: 'text', text: 'puck' }] },
      { type: 'agentMessage', id: 'say2', phase: 'commentary', text: '就用 Puck，全片统一按这个方向来。' },
      { type: 'commandExecution', id: 'c2', status: 'inProgress', command: 'ffprobe b.wav' },
    ],
  });

  // 1. 完整时间线（已有用户回复 puck）
  const segs = turnSegments(turn.rows);
  assert.deepEqual(
    segs.map((s) => (s.kind === 'work' ? ['work', s.outs.map((o) => o.seg.prompt)] : [s.row.kind, s.row.text, s.answered])),
    [
      ['work', ['老声线1', '老声线2']],
      ['steer', '这个声音太显老了', false],
      ['work', ['青年版 Puck', '青年版 Achird']],
      ['mid', '你更喜欢哪把声音？\n- 第一段 Puck\n- 第二段 Achird', true],
      ['work', []],
      ['steer', 'puck', false],
      ['work', []],
    ],
  );
  // 每个 work 段只统计自己的命令，不跨段重复
  assert.equal(rowsSummary(segs[4].rows).commands, 1);
  assert.equal(rowsSummary(segs[6].rows).commands, 1);

  // 2. 在用户回复 puck 之前：异步提问的 answered 为 false（展示快捷选项）
  const beforeReply = turnSegments(turn.rows.slice(0, 6));
  const qSeg = beforeReply.find((s) => s.kind === 'row' && s.row.kind === 'mid');
  assert.equal(qSeg.answered, false);
});

test('插话气泡样式防回归：宽度上限设在 .steer-in，.msg-steer 用 max-width: 100%（不把短词压成竖条）', () => {
  const log = read('components', 'codex', 'LogRow.svelte');
  const css = read('components', 'codex', 'theme.css');
  assert.match(log, /\.steer-in\s*\{[^}]*max-width:\s*min\(76%,\s*500px\)/);
  assert.match(css, /\.msg-steer\s*\{[^}]*max-width:\s*100%/);
});
