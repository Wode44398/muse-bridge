// 任务面板操作判据：输出末尾、单停工作流 agent、从断点继续。
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasTaskOutput, isLeftover, agentStoppable, agentSkipped, workflowResumable, supersededRuns, outputPollMode } from './taskActions.js';

test('只有后台 shell / Monitor 有输出末尾，且要有合法任务 id', () => {
  assert.equal(hasTaskOutput({ taskId: 'bf8c7aow6', taskType: 'local_bash' }), true);
  assert.equal(hasTaskOutput({ taskId: 'm1abc', taskType: 'monitor_mcp' }), true);
  assert.equal(hasTaskOutput({ taskId: 'a3dc95c3', taskType: 'local_agent' }), false);
  assert.equal(hasTaskOutput({ taskId: 'w52wo5jd0', taskType: 'local_workflow' }), false);
  assert.equal(hasTaskOutput({ taskId: '', taskType: 'local_bash' }), false);
  assert.equal(hasTaskOutput({ taskId: '../x', taskType: 'local_bash' }), false);
  assert.equal(hasTaskOutput(null), false);
});

test('遗留任务按 reason 认', () => {
  assert.equal(isLeftover({ reason: 'unfinished_at_resume' }), true);
  assert.equal(isLeftover({ reason: 'worker_restart' }), false);
  assert.equal(isLeftover({}), false);
});

test('单停 agent：要 CLI 支持、有 agentId、还没结束', () => {
  const task = { agentStop: true };
  const a = { agentId: 'a2fe3d96fd51e8c5b' };
  assert.equal(agentStoppable(task, a, 'running'), true);
  assert.equal(agentStoppable(task, a, 'stalled'), true);
  assert.equal(agentStoppable(task, a, 'pending'), true);
  assert.equal(agentStoppable(task, a, 'done'), false);
  assert.equal(agentStoppable(task, a, 'error'), false);
  assert.equal(agentStoppable({}, a, 'running'), false, '旧 CLI 不给');
  assert.equal(agentStoppable(task, {}, 'running'), false, '排队还没拿到 agentId');
});

test('被单停的 agent 显示为已停止', () => {
  assert.equal(agentSkipped({ state: 'error', error: 'skipped' }), true);
  assert.equal(agentSkipped({ state: 'error', error: 'boom' }), false);
  assert.equal(agentSkipped({ state: 'done' }), false);
});

test('从断点继续：结束且没全部跑完、有 runId', () => {
  const t = { runId: 'wf_b6b4f1ad-949' };
  assert.equal(workflowResumable(t, 'failed'), true);
  assert.equal(workflowResumable(t, 'stopped'), true);
  assert.equal(workflowResumable(t, 'completed', 1), true, '完成但有 agent 被单停');
  assert.equal(workflowResumable(t, 'completed', 0), false);
  assert.equal(workflowResumable(t, 'running', 3), false);
  assert.equal(workflowResumable({}, 'failed'), false, '没有 runId 不给');
});

test('同一 runId 后面又跑过一次：前面的卡不再给续跑', () => {
  const s = supersededRuns([
    { key: 'k1', runId: 'wf_a' },
    { key: 'k2', runId: 'wf_b' },
    { key: 'k3', runId: 'wf_a' },
    { key: 'k4', runId: '' },
    { key: 'k5', runId: 'wf_a' },
  ]);
  assert.deepEqual([...s].sort(), ['k1', 'k3']);
});

test('输出轮询节奏：展开且在跑时轮询，结束后补拉一次，收起停', () => {
  assert.equal(outputPollMode({ open: true, running: true }), 'poll');
  assert.equal(outputPollMode({ open: true, running: false, fetchedAfterEnd: false }), 'once');
  assert.equal(outputPollMode({ open: true, running: false, fetchedAfterEnd: true }), 'idle');
  assert.equal(outputPollMode({ open: false, running: true }), 'idle');
});
