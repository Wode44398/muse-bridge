import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTurn, applyTool, rowsSummary } from '../turns.js';
import { summaryLine } from './words.js';
import { activityGroups, activitySummary, activeStep, failureCount, commandPreview } from './activity.js';

test('连续命令和工具共用一组，开始、结束和追加均保留首行与原始记录', () => {
  const turn = newTurn({ live: true });
  const command = { kind: 'command', id: 'a', command: 'git status', status: 'inProgress' };
  applyTool(turn, command);
  const first = activityGroups(turn.rows, true)[0].row;
  applyTool(turn, { ...command, status: 'completed', output: 'clean' });
  for (let i = 0; i < 15; i++) applyTool(turn, {
    kind: 'bridge_tool', id: 'b' + i, namespace: 'bridge', tool: 'call', args: { op: 'api.get' },
    status: i === 14 ? 'inProgress' : 'completed', success: i !== 1,
  });
  const groups = activityGroups(turn.rows, true);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].row, first);
  assert.equal(first.out, 'clean');
  assert.deepEqual(activeStep(groups[0].steps.at(-1)), ['正在调用', 'api.get']);
  assert.equal(failureCount(groups[0].steps), 1);
  assert.equal(activitySummary(groups[0].steps), '1 条命令 · 15 次工具调用');
  assert.equal(summaryLine('done', rowsSummary(turn.rows)).text, '1 条命令 · 15 次工具调用');
  assert.deepEqual(activityGroups(turn.rows, false).map(g => g.row), turn.rows);
});

test('说明、插话、提醒、审批和内联产物独立保留并截断分组', () => {
  for (const boundary of [
    ...['say', 'note', 'mid', 'steer', 'agent', 'compact', 'review', 'unknown'].map(kind => ({ kind })),
    { kind: 'cmd', status: 'wait' }, { kind: 'edit', status: 'deny' }, { kind: 'cmd', status: 'stop' },
    { kind: 'image', gen: true },
    { kind: 'tool', ns: 'bridge_visualize', tool: 'show_widget', args: { widget_code: '<svg/>' } },
    { kind: 'tool', ns: 'bridge_media', tool: 'generate_image' },
  ]) {
    const rows = [{ kind: 'cmd' }, { kind: 'think' }, boundary, { kind: 'web' }, { kind: 'mcp' }];
    const groups = activityGroups(rows, true);
    assert.deepEqual(groups.map(g => g.steps?.length), [2, undefined, 2]);
    assert.deepEqual(groups.flatMap(g => g.steps || g.row), rows);
  }
});

test('文件去重，已合并的查看行中失败的操作仍有计数', () => {
  const rows = [
    { kind: 'edit', files: [{ path: 'a' }] }, { kind: 'edit', files: [{ path: 'a' }] },
    { kind: 'explore', states: { a: 'fail', b: 'ok', c: 'fail' }, items: [{ type: 'search' }] },
    { kind: 'web', status: 'fail' },
  ];
  assert.equal(activitySummary(rows), '已更改 1 个文件 · 1 次网页搜索 · 1 次搜索');
  assert.equal(failureCount(rows), 3);
});

test('只精简前置的 PowerShell 编码设置，独立设置、普通命令和引号保持不动', () => {
  const prefix = '$OutputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)';
  assert.equal(commandPreview("'" + prefix + '; git status' + "'"), 'git status');
  assert.equal(commandPreview(prefix + '\r\nnpm test'), 'npm test');
  for (const raw of [prefix, prefix + '; ', 'echo ' + prefix + '; git status', "'echo test'"]) assert.equal(commandPreview(raw), raw);
});
