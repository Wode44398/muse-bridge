// 任务帧 → 前端事件里新接的三样：Workflow 起飞结果的 runId / 脚本路径、后台 shell 的运行时长、恢复会话时收掉的遗留任务。
// 帧形状取自 CLI 2.1.348 实测（探针：后台 shell、三 agent 工作流、杀进程后 resume）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emitTaskEvent, emitWorkflowLaunch } from './task-events.mjs';
import { parseTaskNotification } from '../../runtime/tool-summary.mjs';

const collect = () => { const out = []; return { out, send: (e) => out.push(e) }; };

test('Workflow 起飞结果 → task_update 带 runId 与脚本路径', () => {
  const { out, send } = collect();
  emitWorkflowLaunch(send, { type: 'user', tool_use_result: { status: 'async_launched', taskId: 'w52wo5jd0', taskType: 'local_workflow', runId: 'wf_b6b4f1ad-949', scriptPath: 'C:/x/workflows/scripts/probe-wf-wf_b6b4f1ad-949.js' } });
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'task_update');
  assert.equal(out[0].taskId, 'w52wo5jd0');
  assert.equal(out[0].runId, 'wf_b6b4f1ad-949');
  assert.match(out[0].scriptPath, /probe-wf-wf_b6b4f1ad-949\.js$/);
});

test('不是工作流的起飞结果、没有 runId、runId 不合规：不发', () => {
  const { out, send } = collect();
  emitWorkflowLaunch(send, { tool_use_result: { status: 'async_launched', taskId: 'a1', taskType: 'local_agent', runId: 'wf_x' } });
  emitWorkflowLaunch(send, { tool_use_result: { status: 'async_launched', taskId: 'w1', taskType: 'local_workflow' } });
  emitWorkflowLaunch(send, { tool_use_result: { status: 'async_launched', taskId: 'w1', runId: 'wf x/../y' } });
  emitWorkflowLaunch(send, { tool_use_result: { stdout: '', backgroundTaskId: 'b1' } });
  emitWorkflowLaunch(send, { tool_use_result: 'text' });
  emitWorkflowLaunch(send, {});
  assert.equal(out.length, 0);
});

test('后台 shell 完成：duration_ms 折进 usage.ms', () => {
  const { out, send } = collect();
  emitTaskEvent(send, { type: 'system', subtype: 'task_notification', task_id: 'bf8c7aow6', tool_use_id: 'toolu_1', status: 'completed', output_file: '', summary: 'Background command "x" completed (exit code 0)', duration_ms: 12622 }, new Map([['bf8c7aow6', 'local_bash']]));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].usage, { tokens: 0, toolUses: 0, ms: 12622 });
  assert.equal(out[0].reason, undefined);
});

test('有 usage 的任务不被 duration_ms 覆盖', () => {
  const { out, send } = collect();
  emitTaskEvent(send, { type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', output_file: '', summary: 'ok', usage: { total_tokens: 5, tool_uses: 1, duration_ms: 900 }, duration_ms: 1 }, new Map([['a1', 'local_agent']]));
  assert.deepEqual(out[0].usage, { tokens: 5, toolUses: 1, ms: 900 });
});

test('恢复会话时收掉的遗留任务：带 reason，类型取帧上的 task_type，agent 的模板句不当回复', () => {
  const { out, send } = collect();
  const types = new Map();
  emitTaskEvent(send, { type: 'system', subtype: 'task_notification', task_id: 'a3dc95c3c2c55959c', status: 'stopped', reason: 'unfinished_at_resume', task_type: 'local_agent', output_file: '', summary: 'Background agent "sleeper" didn\'t finish before the previous session ended' }, types, { mainTools: new Set(), foreignTasks: new Set() });
  emitTaskEvent(send, { type: 'system', subtype: 'task_notification', task_id: 'b8gosr36b', tool_use_id: 'toolu_011k', status: 'stopped', reason: 'unfinished_at_resume', output_file: '', summary: 'Background shell command didn\'t finish before the previous session ended' }, types, { mainTools: new Set(), foreignTasks: new Set() });
  assert.equal(out.length, 2);
  assert.equal(out[0].reason, 'unfinished_at_resume');
  assert.equal(out[0].status, 'stopped');
  assert.equal(out[0].result, undefined);
  assert.equal(out[1].reason, 'unfinished_at_resume');
  assert.equal(out[1].toolUseId, 'toolu_011k');
});

test('历史重建：落盘的遗留任务通知按 <note> 认出 reason', () => {
  const left = [
    '<task-notification>', '<task-id>b8gosr36b</task-id>', '<tool-use-id>toolu_011k</tool-use-id>', '<status>stopped</status>',
    '<summary>Background shell command didn\'t finish before the previous session ended</summary>',
    '<note>No completion record was found for it in the previous session. It may have been stopped.</note>', '</task-notification>',
  ].join('\n');
  assert.equal(parseTaskNotification(left).reason, 'unfinished_at_resume');
  const normal = [
    '<task-notification>', '<task-id>bf8c7aow6</task-id>', '<status>completed</status>',
    '<summary>Background command "x" completed (exit code 0)</summary>', '</task-notification>',
  ].join('\n');
  assert.equal(parseTaskNotification(normal).reason, '');
});
