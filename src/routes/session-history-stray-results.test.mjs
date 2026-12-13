// 并行工具调用落在主链之外的 tool_result（history-parse.mjs adoptStrayResults）：
// 一次回复里调了几个工具，CLI 把每个 tool_use 各落成一条 assistant 记录（同一个 message.id，依次链起来），
// 每个工具的 tool_result 挂在发起它的那条 assistant 下，主链只走其中一支：① 走到最后那条 assistant，前面工具的结果成了兄弟
// 节点（同步子 agent 走 SubagentHandback 交回时 Agent 行 taskId 空、状态 unknown、没有用量）；② 走第一个工具的结果，后面几条
// assistant 记录连同结果整支在链外（刷新后那几个工具行整个不见）。这里用最小的合成 jsonl 复现两种形状，
// 并守住「被回滚 / 编辑掉的分支不会被捞回来」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-hist-stray-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { readSessionMessages, readSessionHistory, _historyStats } = await import('./sessions.mjs');

const HANDBACK_TEXT = 'This agent\'s report was delivered to you as a message from "a808ff32e2acdab50" (its SubagentHandback call). Read it there; it is not repeated here.\n';
let clock = 0;
const ts = () => new Date(Date.UTC(2026, 11, 9, 10, 0, 0, ++clock)).toISOString();
const line = (o) => JSON.stringify({ isSidechain: false, timestamp: ts(), ...o });
const userText = (uuid, parentUuid, text) => line({ type: 'user', uuid, parentUuid, message: { role: 'user', content: text } });
const asstText = (uuid, parentUuid, text, mid) => line({ type: 'assistant', uuid, parentUuid, message: { id: mid, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
const asstTool = (uuid, parentUuid, mid, id, name, input) => line({ type: 'assistant', uuid, parentUuid, message: { id: mid, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name, input }] } });
const result = (uuid, parentUuid, id, content, extra = {}) => {
  const { isError, ...rest } = extra;
  return line({ type: 'user', uuid, parentUuid, sourceToolAssistantUUID: parentUuid, ...rest,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
};
// 同步子 agent 走 SubagentHandback 交回时 Agent 工具的 toolUseResult（字段取自 2.1.3xx 实录，数值缩短）
const handbackTur = {
  status: 'completed', agentId: 'a808ff32e2acdab50', agentType: 'Explore', handback: 'send',
  handbackReport: { text: '# 调研报告\n结论先行……' },
  content: [{ type: 'text', text: HANDBACK_TEXT }],
  resolvedModel: 'claude-haiku-5-5', totalDurationMs: 8314, totalTokens: 7390, totalToolUseCount: 23,
  usage: { input_tokens: 2, output_tokens: 626 },
};
const tools = (msgs) => msgs.filter((m) => m.role === 'assistant').flatMap((m) => m.segments.flatMap((s) => (s.kind === 'tools' ? s.tools : [])));
const write = (name, lines) => { const f = path.join(tmp, name + '.jsonl'); writeFileSync(f, lines.join('\n') + '\n'); return f; };

// 一轮：Agent（同步）+ Skill 并行；Agent 的结果 r1 挂在 a1 下，和 a2 是兄弟节点；主链 a3 → r2 → a2 → a1 → u1
function handbackTurn() {
  return [
    userText('u1', null, '派个 haiku 子 agent 查一下，同时加载技能'),
    asstTool('a1', 'u1', 'msg_1', 'toolu_agent', 'Agent', { description: '查仓库', subagent_type: 'Explore', model: 'haiku', prompt: '只读调研' }),
    asstTool('a2', 'a1', 'msg_1', 'toolu_skill', 'Skill', { skill: 'pdf' }),
    result('r1', 'a1', 'toolu_agent', [{ type: 'text', text: HANDBACK_TEXT }], { toolUseResult: handbackTur }),
    result('r2', 'a2', 'toolu_skill', 'Launching skill: pdf', { toolUseResult: { success: true, commandName: 'pdf' } }),
    line({ type: 'queue-operation', operation: 'enqueue', content: '<agent-message from="a808ff32e2acdab50">\n[Subagent hand-back] …\n</agent-message>' }),
    asstText('a3', 'r2', '子 agent 交回了报告。', 'msg_2'),
  ];
}

test('同步子 agent 交回（SubagentHandback）：链外的 Agent tool_result 仍回填 taskId / 状态 / 用量 / 模型', async () => {
  const msgs = await readSessionMessages(write('handback', handbackTurn()));
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant'], '链外那条 tool_result 记录不渲染成一轮');
  const [agent, skill] = tools(msgs);
  assert.equal(agent.id, 'toolu_agent');
  assert.equal(agent.task.taskId, 'a808ff32e2acdab50');
  assert.equal(agent.task.status, 'completed');
  assert.equal(agent.task.backgrounded, false);
  assert.deepEqual(agent.task.usage, { tokens: 7390, toolUses: 23, ms: 8314 });
  assert.equal(agent.task.model, 'claude-haiku-5-5');
  assert.equal(agent.task.result, HANDBACK_TEXT);
  assert.equal(agent.status, 'done');
  assert.equal(skill.id, 'toolu_skill');
  assert.equal(skill.status, 'done');
  assert.equal(msgs[1].text, '子 agent 交回了报告。');
});

// 形状②（12-09 隔离实例实录，2.1.321）：主链经过【第一个】工具的结果——它最后写完，交回的 queued_command 和续写都挂在它下面；
// 后面三条 assistant 记录（同一个 message.id）连同各自的结果整支在链外。修之前刷新后只剩 Agent A 一行。
function shape2Turn(parent = null) {
  const tur = (id) => ({ ...handbackTur, agentId: id, content: [{ type: 'text', text: HANDBACK_TEXT.replace('a808ff32e2acdab50', id) }] });
  return [
    userText('u1', parent, '并行派三个 haiku 子 agent，再跑一条 Bash'),
    line({ type: 'assistant', uuid: 'a0', parentUuid: 'u1', message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: '', signature: 'x' }] } }),
    asstTool('a1', 'a0', 'msg_1', 'toolu_A', 'Agent', { description: '数文件A', subagent_type: 'general-purpose', model: 'haiku', prompt: 'ls' }),
    asstTool('a2', 'a1', 'msg_1', 'toolu_B', 'Agent', { description: '算数B', subagent_type: 'general-purpose', model: 'haiku', prompt: 'echo' }),
    asstTool('a3', 'a2', 'msg_1', 'toolu_C', 'Agent', { description: '日期C', subagent_type: 'general-purpose', model: 'haiku', prompt: 'date' }),
    asstTool('a4', 'a3', 'msg_1', 'toolu_sh', 'Bash', { command: 'echo parallel-done' }),
    result('r4', 'a4', 'toolu_sh', 'parallel-done'),
    result('r2', 'a2', 'toolu_B', [{ type: 'text', text: HANDBACK_TEXT }], { toolUseResult: tur('agentB') }),
    result('r3', 'a3', 'toolu_C', [{ type: 'text', text: HANDBACK_TEXT }], { toolUseResult: tur('agentC') }),
    result('r1', 'a1', 'toolu_A', [{ type: 'text', text: HANDBACK_TEXT }], { toolUseResult: tur('agentA') }),
    line({ type: 'attachment', uuid: 'q1', parentUuid: 'r1', attachment: { type: 'queued_command', prompt: '<agent-message from="agentA">\n[Subagent hand-back] …\n</agent-message>' } }),
    asstText('a5', 'q1', '三个都交回了。', 'msg_2'),
  ];
}
test('三个同步子 agent + Bash 并行、主链走第一个结果：同一次回复的其余工具行与结果都接回来', async () => {
  const msgs = await readSessionMessages(write('shape2', shape2Turn()));
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant'], '链外的结果记录不渲染成一轮');
  const all = tools(msgs);
  assert.deepEqual(all.map((t) => t.id), ['toolu_A', 'toolu_B', 'toolu_C', 'toolu_sh'], '同一次回复的四个工具行都在，顺序同直播');
  for (const [t, id] of [[all[0], 'agentA'], [all[1], 'agentB'], [all[2], 'agentC']]) {
    assert.equal(t.task.taskId, id);
    assert.equal(t.task.status, 'completed');
    assert.deepEqual(t.task.usage, { tokens: 7390, toolUses: 23, ms: 8314 });
  }
  assert.equal(all[3].status, 'done');
  assert.equal(msgs[1].text, '三个都交回了。');
});

test('并行工具里先完成的那个报错、结果落在链外：工具行照样标成 error，后台命令照样拿到 taskId', async () => {
  const lines = [
    userText('u1', null, '并行跑三个'),
    asstTool('a1', 'u1', 'msg_1', 'toolu_edit', 'Edit', { file_path: 'C:/x.txt', old_string: 'a', new_string: 'b' }),
    asstTool('a2', 'a1', 'msg_1', 'toolu_bg', 'Bash', { command: 'npm run dev', run_in_background: true, description: '起 dev' }),
    asstTool('a3', 'a2', 'msg_1', 'toolu_ls', 'Bash', { command: 'ls' }),
    result('r1', 'a1', 'toolu_edit', '<tool_use_error>String to replace not found in file.</tool_use_error>', { isError: true, toolUseResult: 'Error: String to replace not found in file.' }),
    result('r2', 'a2', 'toolu_bg', 'Command running in background with ID: b7x1k. Output is being written to: C:/t/b7x1k.output', { toolUseResult: { backgroundTaskId: 'b7x1k' } }),
    result('r3', 'a3', 'toolu_ls', 'a.txt'),
    asstText('a4', 'r3', '好了', 'msg_2'),
  ];
  const msgs = await readSessionMessages(write('parallel', lines));
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);
  const byId = Object.fromEntries(tools(msgs).map((t) => [t.id, t]));
  assert.equal(byId.toolu_edit.status, 'error');
  assert.equal(byId.toolu_bg.task.taskId, 'b7x1k');
  assert.equal(byId.toolu_bg.task.status, 'running');
  assert.equal(byId.toolu_ls.status, 'done');
});

test('提问卡与另一个工具并行、答案落在链外：提问卡照样标成已作答', async () => {
  const lines = [
    userText('u1', null, '问我一下'),
    asstTool('a1', 'u1', 'msg_1', 'toolu_ask', 'AskUserQuestion', { questions: [{ header: '方案', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }] }),
    asstTool('a2', 'a1', 'msg_1', 'toolu_ls', 'Bash', { command: 'ls' }),
    result('r1', 'a1', 'toolu_ask', 'User has answered your questions: "选哪个？"="B".', { toolUseResult: { questions: [{ question: '选哪个？' }], answers: { '选哪个？': 'B' } } }),
    result('r2', 'a2', 'toolu_ls', 'a.txt'),
    asstText('a3', 'r2', '那就 B。', 'msg_2'),
  ];
  const msgs = await readSessionMessages(write('ask', lines));
  const ask = msgs[1].segments.find((s) => s.kind === 'ask');
  assert.equal(ask.answered, true);
  assert.deepEqual(ask.items[0].selected, ['B']);
});

test('不捞回被回滚掉的分支：链外那支自己发起的工具不出现；主链上已有结果的工具不被链外记录覆盖', async () => {
  const lines = [
    userText('u1', null, '第一问'),
    asstTool('a1', 'u1', 'msg_1', 'toolu_keep', 'Bash', { command: 'echo keep' }),
    result('r1', 'a1', 'toolu_keep', 'keep'),
    asstText('a2', 'r1', '第一答', 'msg_2'),
    // 被回滚掉的一轮（之后从 a2 重新分叉）：它自己的同步子 agent、链外结果、正文
    userText('u2', 'a2', '被回滚的问题'),
    asstTool('a3', 'u2', 'msg_3', 'toolu_gone', 'Agent', { description: '回滚前派的', prompt: 'x' }),
    asstTool('a4', 'a3', 'msg_3', 'toolu_gone2', 'Bash', { command: 'ls' }),
    result('r3', 'a3', 'toolu_gone', [{ type: 'text', text: HANDBACK_TEXT }], { toolUseResult: { ...handbackTur, agentId: 'agone' } }),
    result('r4', 'a4', 'toolu_gone2', 'x'),
    asstText('a5', 'r4', '回滚前的回答', 'msg_4'),
    // 链外一条冒名的 tool_result：指向主链上已经拿到结果的 toolu_keep，不能把它改成报错
    result('rx', 'a4', 'toolu_keep', 'boom', { isError: true }),
    // 回滚后的新分支
    userText('u3', 'a2', '换个问法'),
    asstText('a6', 'u3', '新回答', 'msg_5'),
  ];
  const msgs = await readSessionMessages(write('rewind', lines));
  assert.deepEqual(msgs.map((m) => m.role + ':' + (m.text || '')), ['user:第一问', 'assistant:第一答', 'user:换个问法', 'assistant:新回答']);
  const all = tools(msgs);
  assert.deepEqual(all.map((t) => t.id), ['toolu_keep']);
  assert.equal(all[0].status, 'done');
});

// 过 1MB 缓存门槛的底稿：140 轮纯文本；返回最后一条的 uuid，好把要测的那一轮接上去
function bulkBase(file, tag) {
  const PAD = 'x'.repeat(4000);
  const base = [];
  let prev = null;
  for (let i = 0; i < 140; i++) {
    base.push(userText(tag + 'u' + i, prev, '问题 ' + i + ' ' + PAD));
    base.push(asstText(tag + 'a' + i, tag + 'u' + i, '回答 ' + i + ' ' + PAD, tag + 'm' + i));
    prev = tag + 'a' + i;
  }
  writeFileSync(file, base.join('\n') + '\n');
  return prev;
}
const sameAsFull = async (file, label) => {
  const full = await readSessionMessages(file);
  const inc = await readSessionHistory(file, { key: 'admin' });
  assert.deepEqual(JSON.parse(JSON.stringify(inc)), JSON.parse(JSON.stringify(full)), label);
  return full;
};

test('增量缓存·形状①：链外结果分几次追加，续读 / 重建结果都与整份重建一致', async () => {
  const file = path.join(tmp, 'grow1.jsonl');
  const prev = bulkBase(file, 'g1');
  const s0 = _historyStats();
  await sameAsFull(file, '首次整份建');
  const turn = handbackTurn();
  turn[0] = userText('u1', prev, '派个 haiku 子 agent 查一下，同时加载技能');
  // 按 CLI 的落盘顺序分三次追加：发起两步 → 先完成的 Agent 结果（此刻它就是叶子）→ 另一步的结果与续写
  appendFileSync(file, turn.slice(0, 3).join('\n') + '\n');
  await sameAsFull(file, '两步都发起了');
  appendFileSync(file, turn.slice(3, 4).join('\n') + '\n');
  await sameAsFull(file, 'Agent 先完成');
  appendFileSync(file, turn.slice(4).join('\n') + '\n');
  const msgs = await sameAsFull(file, '另一步完成、续写');
  const agent = tools(msgs).find((t) => t.id === 'toolu_agent');
  assert.equal(agent.task.taskId, 'a808ff32e2acdab50');
  assert.equal(agent.task.status, 'completed');
  assert.deepEqual(agent.task.usage, { tokens: 7390, toolUses: 23, ms: 8314 });
  const s1 = _historyStats();
  assert.ok(s1.extends + s1.builds > s0.extends + s0.builds, '走过缓存');
});

test('增量缓存·形状②：四步发起、结果逐条落盘、交回与续写，每一步续读都与整份重建一致', async () => {
  const file = path.join(tmp, 'grow2.jsonl');
  const prev = bulkBase(file, 'g2');
  await sameAsFull(file, '首次整份建');
  const turn = shape2Turn(prev);
  // 一次回复的四条 assistant → Bash 结果 → B、C 的结果 → A 的结果（叶子换到 A 那支）→ 交回与续写
  for (const [k, label] of [[6, '四步都发起了'], [7, 'Bash 先完成'], [9, 'B、C 交回'], [10, 'A 交回'], [turn.length, '续写']]) {
    const done = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length - 280;
    appendFileSync(file, turn.slice(done, k).join('\n') + '\n');
    await sameAsFull(file, label);
  }
  const msgs = await sameAsFull(file, '收尾');
  assert.deepEqual(tools(msgs).map((t) => t.id + ':' + (t.task ? t.task.status : t.status)), ['toolu_A:completed', 'toolu_B:completed', 'toolu_C:completed', 'toolu_sh:done']);
});
