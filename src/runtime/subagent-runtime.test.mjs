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
    assert.deepEqual(rAuto, { model: 'claude-opus-5-5', effort: 'xhigh', servedModel: 'claude-opus-5-5' });

    // custom:<服务>:<模型> 不被 assistant 裸模型名降级
    writeFileSync(path.join(sub, 'agent-a3.meta.json'), JSON.stringify({ model: 'custom:p-1:deepseek-v4' }));
    writeFileSync(path.join(sub, 'agent-a3.jsonl'),
      JSON.stringify({ type: 'api-request', params: { model: 'deepseek-v4', output_config: { effort: 'medium' } } }) + '\n'
      + JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'deepseek-v4', content: [] } }) + '\n');
    assert.deepEqual(resolveSubagentRuntime(sub, 'a3'), { model: 'custom:p-1:deepseek-v4', effort: 'medium', servedModel: 'deepseek-v4' });

    // default / inherit 占位未解析时返回空串
    writeFileSync(path.join(sub, 'agent-a4.meta.json'), JSON.stringify({ model: 'inherit' }));
    assert.deepEqual(resolveSubagentRuntime(sub, 'a4'), { model: '', effort: '' });
  } finally { clean(); }
});

const apiReq = (model, effort = 'medium') => JSON.stringify({ type: 'api-request', params: { model, output_config: { effort } } }) + '\n';
const reply = (model) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [] } }) + '\n';

test('servedModel：点名的第三方型号带上实际答话的那个，点名的名字不被它顶掉', () => {
  const { sub, clean } = makeSubDir();
  try {
    const put = (id, model, body) => {
      writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ model, effort: 'high' }));
      if (body) writeFileSync(path.join(sub, `agent-${id}.jsonl`), body);
    };
    // 服务带日期后缀的、换成另一个型号的，都原样给出；meta 里型号与档位已经齐了也要读
    put('s1', 'custom:p-1:gpt-6.3-astra', apiReq('custom:p-1:gpt-6.3-astra') + reply('deepseek-v4.1-flash'));
    assert.deepEqual(resolveSubagentRuntime(sub, 's1'), { model: 'custom:p-1:gpt-6.3-astra', effort: 'high', servedModel: 'deepseek-v4.1-flash' });
    // 裸名字缺档位时会读转录：点名的 gpt-5 不能变成 gpt-5-mini，否则看不出换过
    writeFileSync(path.join(sub, 'agent-s2.meta.json'), JSON.stringify({ model: 'gpt-5' }));
    writeFileSync(path.join(sub, 'agent-s2.jsonl'), apiReq('gpt-5') + reply('gpt-5-mini'));
    assert.deepEqual(resolveSubagentRuntime(sub, 's2'), { model: 'gpt-5', effort: 'medium', servedModel: 'gpt-5-mini' });
    // 只有合成的报错回复、或还没答话：没有实际服务的型号
    put('s3', 'custom:p-1:nope', apiReq('custom:p-1:nope') + reply('<synthetic>'));
    assert.deepEqual(resolveSubagentRuntime(sub, 's3'), { model: 'custom:p-1:nope', effort: 'high' });
    put('s4', 'custom:p-1:later');
    assert.deepEqual(resolveSubagentRuntime(sub, 's4'), { model: 'custom:p-1:later', effort: 'high' });
    // auto:<档> 只有推算落点时不冒充实际
    writeFileSync(path.join(sub, 'agent-s5.meta.json'), JSON.stringify({ model: 'auto:hard' }));
    assert.deepEqual(resolveSubagentRuntime(sub, 's5', { autoServed: () => ({ model: 'gpt-6.3-astra', effort: 'high' }) }), { model: 'gpt-6.3-astra', effort: 'high' });
  } finally { clean(); }
});

test('servedModel：点 Claude 名字的，官方会话不为它读转录，自定义服务会话照给', () => {
  const { sub, clean } = makeSubDir();
  try {
    writeFileSync(path.join(sub, 'agent-c1.meta.json'), JSON.stringify({ model: 'claude-opus-5-5', effort: 'high' }));
    writeFileSync(path.join(sub, 'agent-c1.jsonl'), reply('deepseek-v4'));
    assert.deepEqual(resolveSubagentRuntime(sub, 'c1'), { model: 'claude-opus-5-5', effort: 'high' });
    assert.deepEqual(resolveSubagentRuntime(sub, 'c1', { thirdParty: true }), { model: 'claude-opus-5-5', effort: 'high', servedModel: 'deepseek-v4' });
  } finally { clean(); }
});

test('servedModel：直播缓存先没读到，答话后补上；完成通知不等重读间隔；拿到后不再读盘', () => {
  const { sub, clean } = makeSubDir();
  try {
    const cache = new Map();
    const get = (o = {}) => resolveSubagentRuntime(sub, 'l1', { cache, ...o }).servedModel;
    writeFileSync(path.join(sub, 'agent-l1.meta.json'), JSON.stringify({ model: 'custom:p-1:a', effort: 'high' }));
    assert.equal(get(), undefined);
    writeFileSync(path.join(sub, 'agent-l1.jsonl'), apiReq('custom:p-1:a') + reply('b'));
    assert.equal(get(), undefined);               // 刚落空过，不重读
    cache.get('sa:l1').at = 0;
    assert.equal(get(), 'b');
    rmSync(path.join(sub, 'agent-l1.jsonl'));
    assert.equal(get(), 'b');

    cache.clear();
    assert.equal(get(), undefined);
    writeFileSync(path.join(sub, 'agent-l1.jsonl'), reply('b'));
    assert.equal(get({ final: true }), 'b');      // 几秒内就跑完的短任务，最后一帧也得有
  } finally { clean(); }
});

test('servedModel 随 task_* 事件、悬停清单与历史重建一起给出', async () => {
  const { sessFile, sub, clean } = makeSubDir();
  try {
    writeFileSync(path.join(sub, 'agent-e1.meta.json'), JSON.stringify({ model: 'custom:p-1:a', effort: 'high' }));
    const sent = [];
    const guard = { mainTools: new Set(['tu_e1']), foreignTasks: new Set() };
    const wf = { dir: () => sub, cache: new Map(), thirdParty: false };
    const emit = (m) => emitTaskEvent((e) => sent.push(e), { task_id: 'e1', tool_use_id: 'tu_e1', ...m }, new Map([['e1', 'local_agent']]), guard, null, wf);
    emit({ subtype: 'task_started', task_type: 'local_agent', description: 'x' });
    writeFileSync(path.join(sub, 'agent-e1.jsonl'), reply('b'));
    emit({ subtype: 'task_notification', status: 'completed', summary: 'ok' });
    assert.equal('servedModel' in sent[0], false);
    assert.deepEqual([sent[1].model, sent[1].servedModel], ['custom:p-1:a', 'b']);
    const bg = bgPayload({ bgInfo: new Map(), wfLive: wf, plan: {} }, [{ task_id: 'e1', task_type: 'local_agent' }]);
    assert.equal(bg[0].servedModel, 'b');

    // 第三方会话里点了 Claude 名字的：直播与悬停按本轮的服务判断，历史按主线程答话的型号判断
    writeFileSync(path.join(sub, 'agent-e2.meta.json'), JSON.stringify({ model: 'claude-opus-5-5', effort: 'high' }));
    writeFileSync(path.join(sub, 'agent-e2.jsonl'), reply('b'));
    const task = [{ task_id: 'e2', task_type: 'local_agent' }];
    assert.equal(bgPayload({ bgInfo: new Map(), wfLive: { dir: () => sub, cache: new Map() }, plan: { custom: { id: 'p-1' } } }, task)[0].servedModel, 'b');
    assert.equal('servedModel' in bgPayload({ bgInfo: new Map(), wfLive: { dir: () => sub, cache: new Map() }, plan: {} }, task)[0], false);

    const history = async (mainModel) => {
      const call = (id) => ({ type: 'tool_use', id: 'tu_' + id, name: 'Agent', input: { description: id } });
      const result = (id, model) => ({ uuid: 'r' + id, parentUuid: 'a1', type: 'user', toolUseResult: { status: 'completed', agentId: id, resolvedModel: model },
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_' + id, content: 'done' }] } });
      const r2 = { ...result('e2', 'claude-opus-5-5'), parentUuid: 're1' };
      writeFileSync(sessFile, [
        { uuid: 'u1', parentUuid: null, type: 'user', message: { role: 'user', content: 'go' } },
        { uuid: 'a1', parentUuid: 'u1', type: 'assistant', message: { role: 'assistant', model: mainModel, content: [call('e1'), call('e2')] } },
        result('e1', 'custom:p-1:a'), r2,
      ].map((r) => JSON.stringify(r)).join('\n') + '\n');
      const tools = (await readSessionMessages(sessFile)).flatMap((m) => m.segments || []).flatMap((s) => s.tools || []);
      return tools.map((t) => [t.task.model, t.task.servedModel]);
    };
    assert.deepEqual(await history('deepseek-v4'), [['custom:p-1:a', 'b'], ['claude-opus-5-5', 'b']]);
    assert.deepEqual(await history('claude-opus-5-5'), [['custom:p-1:a', 'b'], ['claude-opus-5-5', undefined]]);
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

test('readAgentTranscript：servedModel 只认答过话的型号，不拿请求里的名字顶替', () => {
  const { sub, clean } = makeSubDir();
  try {
    const f = path.join(sub, 'agent-t2.jsonl');
    writeFileSync(f, apiReq('custom:p-1:a') + reply('<synthetic>'));
    const first = readAgentTranscript(f);
    assert.deepEqual([first.model, first.servedModel], ['custom:p-1:a', '']);
    writeFileSync(f, apiReq('custom:p-1:a') + reply('<synthetic>') + reply('b'));
    assert.deepEqual([readAgentTranscript(f).model, readAgentTranscript(f, { from: first.offset }).servedModel], ['b', 'b']);
  } finally { clean(); }
});
