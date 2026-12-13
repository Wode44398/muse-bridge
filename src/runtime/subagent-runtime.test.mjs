// 普通子 agent 的模型与 effort 解析（直播 task_* / bg_hold、历史重建、安全输入子集）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataRoot = mkdtempSync(path.join(os.tmpdir(), 'bridge-sa-rt-'));
process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { resolveSubagentRuntime, toolInputSubset } = await import('./tool-summary.mjs');
const { emitTaskEvent } = await import('../agents/claude/task-events.mjs');
const { bgPayload } = await import('../agents/claude/bg-hold.mjs');
const { readSessionMessages } = await import('../routes/sessions/history-parse.mjs');
const { readAgentTranscript } = await import('../routes/claude-tasks.mjs');

function makeSubDir() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-sa-case-'));
  const sub = path.join(root, 'sess', 'subagents');
  mkdirSync(sub, { recursive: true });
  return { root, sessFile: path.join(root, 'sess.jsonl'), sub, clean: () => rmSync(root, { recursive: true, force: true }) };
}

test('toolInputSubset 保留 model 与 effort 安全字段', () => {
  const out = toolInputSubset('Agent', { description: '审查', model: 'opus', effort: 'high', secret: 'nope' });
  assert.deepEqual(out, { description: '审查', model: 'opus', effort: 'high' });
});

test('resolveSubagentRuntime：meta 短别名升级为 jsonl 精确模型，且不误取 pickedEffortModel', () => {
  const { sub, clean } = makeSubDir();
  try {
    writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({
      model: 'opus', effort: 'high', pickedEffortModel: 'claude-fable-5-2',
    }));
    // 刚起步只有 .meta.json：立刻给出短别名 + effort
    assert.deepEqual(resolveSubagentRuntime(sub, 'a1'), { model: 'opus', effort: 'high' });

    // 写了 api-request（还没 assistant 回复）：升级为 params.model
    writeFileSync(path.join(sub, 'agent-a1.jsonl'),
      JSON.stringify({ type: 'api-request', params: { model: 'claude-opus-5-5', output_config: { effort: 'high' } } }) + '\n');
    assert.deepEqual(resolveSubagentRuntime(sub, 'a1'), { model: 'claude-opus-5-5', effort: 'high' });

    // auto:<档> 优先取 autoServed 的 effort 与 assistant 实际模型
    writeFileSync(path.join(sub, 'agent-a2.meta.json'), JSON.stringify({ model: 'auto:hard', effort: 'low' }));
    writeFileSync(path.join(sub, 'agent-a2.jsonl'),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [] } }) + '\n');
    const rAuto = resolveSubagentRuntime(sub, 'a2', {
      autoServed: (n) => (n === 'auto:hard' ? { model: 'claude-opus-5-5', effort: 'xhigh' } : null),
    });
    assert.deepEqual(rAuto, { model: 'claude-opus-5-5', effort: 'xhigh' });

    // custom:<服务>:<模型> 不被 assistant 裸模型名降级
    writeFileSync(path.join(sub, 'agent-a3.meta.json'), JSON.stringify({ model: 'custom:p-1:deepseek-v4' }));
    writeFileSync(path.join(sub, 'agent-a3.jsonl'),
      JSON.stringify({ type: 'api-request', params: { model: 'deepseek-v4', output_config: { effort: 'medium' } } }) + '\n'
      + JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'deepseek-v4', content: [] } }) + '\n');
    assert.deepEqual(resolveSubagentRuntime(sub, 'a3'), { model: 'custom:p-1:deepseek-v4', effort: 'medium' });

    // default / inherit 占位未解析时返回空串
    writeFileSync(path.join(sub, 'agent-a4.meta.json'), JSON.stringify({ model: 'inherit' }));
    assert.deepEqual(resolveSubagentRuntime(sub, 'a4'), { model: '', effort: '' });
  } finally { clean(); }
});

test('emitTaskEvent 与 bgPayload 为普通 / SendMessage 恢复的 local_agent 补 model 与 effort，不碰 local_bash', () => {
  const { sub, clean } = makeSubDir();
  try {
    writeFileSync(path.join(sub, 'agent-a80e.meta.json'), JSON.stringify({
      toolUseId: 'toolu_orig', model: 'fable', effort: 'xhigh',
    }));
    writeFileSync(path.join(sub, 'agent-a80e.jsonl'),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-fable-5-2', content: [] } }) + '\n');

    const sent = [];
    const taskTypes = new Map();
    const guard = { mainTools: new Set(['toolu_resume', 'toolu_bash']), foreignTasks: new Set() };
    const wf = { dir: () => sub, cache: new Map() };

    emitTaskEvent((e) => sent.push(e), {
      subtype: 'task_started', task_id: 'a80e', tool_use_id: 'toolu_resume', task_type: 'local_agent', description: '复核',
    }, taskTypes, guard, null, wf);
    emitTaskEvent((e) => sent.push(e), {
      subtype: 'task_progress', task_id: 'a80e', tool_use_id: 'toolu_resume', last_tool_name: 'Read',
    }, taskTypes, guard, null, wf);
    emitTaskEvent((e) => sent.push(e), {
      subtype: 'task_notification', task_id: 'a80e', tool_use_id: 'toolu_resume', status: 'completed', summary: 'ok',
    }, taskTypes, guard, null, wf);
    emitTaskEvent((e) => sent.push(e), {
      subtype: 'task_started', task_id: 'b123', tool_use_id: 'toolu_bash', task_type: 'local_bash', description: 'ls',
    }, taskTypes, guard, null, wf);

    assert.equal(sent[0].model, 'claude-fable-5-2');
    assert.equal(sent[0].effort, 'xhigh');
    assert.equal(sent[1].model, 'claude-fable-5-2');
    assert.equal(sent[1].effort, 'xhigh');
    assert.equal(sent[2].model, 'claude-fable-5-2');
    assert.equal(sent[2].effort, 'xhigh');
    assert.equal(sent[3].model, undefined);
    assert.equal(sent[3].effort, undefined);

    const bg = bgPayload({ bgInfo: new Map(), wfLive: wf, plan: {} }, [
      { task_id: 'a80e', task_type: 'local_agent', description: '复核' },
      { task_id: 'b123', task_type: 'local_bash', description: 'ls' },
    ]);
    assert.equal(bg[0].model, 'claude-fable-5-2');
    assert.equal(bg[0].effort, 'xhigh');
    assert.equal(bg[1].model, undefined);
  } finally { clean(); }
});

test('history-parse：异步/同步 Agent 均补 model+effort，SendMessage 恢复通知按 taskId 回填原行', async () => {
  const { sessFile, sub, clean } = makeSubDir();
  try {
    writeFileSync(path.join(sub, 'agent-bg1.meta.json'), JSON.stringify({ model: 'fable', effort: 'xhigh' }));
    writeFileSync(path.join(sub, 'agent-sync1.meta.json'), JSON.stringify({ model: 'opus', effort: 'medium' }));
    const recs = [
      { uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: '查一下' } },
      { uuid: 'a1', parentUuid: 'u1', type: 'assistant', message: { role: 'assistant', content: [
        { type: 'tool_use', id: 'tu_bg', name: 'Agent', input: { description: '后台审查', run_in_background: true } },
        { type: 'tool_use', id: 'tu_sync', name: 'Agent', input: { description: '同步审查' } },
      ] } },
      { uuid: 'u2', parentUuid: 'a1', type: 'user',
        toolUseResult: { status: 'async_launched', agentId: 'bg1', resolvedModel: 'claude-fable-5-2' },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_bg', content: 'Async agent launched\nagentId: bg1' }] } },
      { uuid: 'u3', parentUuid: 'u2', type: 'user',
        toolUseResult: { status: 'completed', agentId: 'sync1', resolvedModel: 'claude-opus-5-5' },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_sync', content: 'done\nagentId: sync1' }] } },
      // SendMessage 恢复 bg1，完成通知的 tool-use-id 是 tu_sm（无 task）
      { uuid: 'a2', parentUuid: 'u3', type: 'assistant', message: { role: 'assistant', content: [
        { type: 'tool_use', id: 'tu_sm', name: 'SendMessage', input: { to: 'bg1', summary: '复核' } },
      ] } },
      { uuid: 'u4', parentUuid: 'a2', type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_sm', content: '{"success":true,"resumedAgentId":"bg1"}' }] } },
      { type: 'queue-operation', content: '<task-notification><task-id>bg1</task-id><tool-use-id>tu_sm</tool-use-id><status>completed</status><summary>Agent "后台审查" finished</summary><result>复核通过</result></task-notification>' },
    ];
    writeFileSync(sessFile, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const msgs = await readSessionMessages(sessFile);
    const tools = msgs[1].segments.flatMap((s) => (s.kind === 'tools' ? s.tools : []));
    const bg = tools.find((t) => t.id === 'tu_bg');
    const sy = tools.find((t) => t.id === 'tu_sync');
    assert.equal(bg.task.model, 'claude-fable-5-2');
    assert.equal(bg.task.effort, 'xhigh');
    assert.equal(bg.task.status, 'completed');
    assert.equal(bg.task.result, '复核通过');
    assert.equal(sy.task.model, 'claude-opus-5-5');
    assert.equal(sy.task.effort, 'medium');
    assert.equal(sy.task.status, 'completed');
  } finally { clean(); }
});

test('readAgentTranscript 从 api-request 提取 effort 与兜底 model', () => {
  const { sub, clean } = makeSubDir();
  try {
    const f = path.join(sub, 'agent-t1.jsonl');
    writeFileSync(f,
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }) + '\n'
      + JSON.stringify({ type: 'api-request', params: { model: 'claude-fable-5-2', output_config: { effort: 'xhigh' } } }) + '\n');
    const r = readAgentTranscript(f);
    assert.equal(r.model, 'claude-fable-5-2');
    assert.equal(r.effort, 'xhigh');
  } finally { clean(); }
});
