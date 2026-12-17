// 任务面板上的操作判据（纯函数）：哪些任务能看输出末尾、工作流里哪个 agent 能单停、哪个工作流能从断点继续、
// 续跑时发给 Claude 的那句话。按钮只在这些判据成立时出现——给一个按了没反应的键不如不给。
import { taskNoun } from './taskModel.js';

const ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

/** 后台 shell / Monitor 才有可读的输出末尾（get_task_output 只认这两种）；要有任务 id。 */
export function hasTaskOutput(task) {
  if (!task || !ID_RE.test(String(task.taskId || ''))) return false;
  const n = taskNoun(task.taskType);
  return n === 'shell' || n === 'monitor';
}

/** 恢复会话时替上一个进程收掉的遗留任务。 */
export function isLeftover(task) {
  return !!task && task.reason === 'unfinished_at_resume';
}

/**
 * 工作流里这个 agent 现在能不能单停：工作流在跑、这一版 CLI 支持（task.agentStop）、agent 有 id、
 * 还没结束（排队中也算——它已占了位，停掉就不再开跑）。state 是 taskModel.agentState 的结果。
 */
export function agentStoppable(task, agent, state) {
  if (!task || !task.agentStop || !agent) return false;
  if (!ID_RE.test(String(agent.agentId || ''))) return false;
  return state === 'running' || state === 'stalled' || state === 'pending';
}

/** 被用户单停的 agent：CLI 记成 error:'skipped'（脚本里 agent() 返回 null），界面上按「已停止」显示，不当失败。 */
export function agentSkipped(agent) {
  return !!agent && agent.state === 'error' && agent.error === 'skipped';
}

/**
 * 工作流能否从断点继续：已结束、有 runId，且没有全部跑完（失败 / 被停，或完成但有 agent 出错、被单停）。
 * errorCount 是 deriveWorkflow 的 counts.error。
 */
export function workflowResumable(task, status, errorCount = 0) {
  if (!task || !task.runId) return false;
  if (status === 'running') return false;
  return status === 'failed' || status === 'stopped' || errorCount > 0;
}

/**
 * 已经续跑过的工作流：同一个 runId 后面又出现过一次运行（续跑的新任务）→ 前面那张卡不再给续跑键。
 * rows 按出现顺序：[{ key, runId }]；返回被后来者接替的 key 集合。
 */
export function supersededRuns(rows) {
  const out = new Set();
  const last = new Map();
  for (const r of rows || []) {
    if (!r || !r.runId) continue;
    const prev = last.get(r.runId);
    if (prev !== undefined) out.add(prev);
    last.set(r.runId, r.key);
  }
  return out;
}

/**
 * 输出末尾的轮询节奏：运行中且展开时每 interval 拉一次；结束后只再拉一次（CLI 会在末尾补退出码）。
 * 返回 'poll' | 'once' | 'idle'。
 */
export function outputPollMode({ open, running, fetchedAfterEnd }) {
  if (!open) return 'idle';
  if (running) return 'poll';
  return fetchedAfterEnd ? 'idle' : 'once';
}
