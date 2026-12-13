// 剧本编译与 transcript 写手：编译稳定（同一剧本同一结果）、时间换算对；写手写出的记录经真的历史解析器
// 读回来，正文、工具行、审批结论、工作流卡（含 .output 里的逐 agent 进度）都在。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-scene-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
fs.mkdirSync(process.env.BRIDGE_DATA_ROOT, { recursive: true });

const { compileScript, parseTime, parseDuration } = await import('./scene/compile.mjs');
const { makeWriter } = await import('./writer.mjs');
const { readSessionMessages } = await import('../routes/sessions/history-parse.mjs');

const SCRIPT = {
  version: 1,
  stage: { at: '2026-12-10T10:00:00+08:00', seed: 7 },
  projects: [{ id: 'p', name: '项目' }],
  sessions: [
    { id: 'old', project: 'p', title: '旧会话', updated: '-1d2h', past: [{ user: '你好', blocks: [{ text: '好的' }] }] },
    { id: 's1', live: [{ user: '开始', blocks: [{ text: '第一句', cue: 'c1' }, { tool: 'Bash', input: { command: 'ls' }, approve: 'click', result: 'a.txt' }] }] },
  ],
};

test('编译：时间与时长换算、按位置编号、同一剧本结果相同', () => {
  const at = Date.parse('2026-12-10T10:00:00+08:00');
  assert.equal(parseTime('-1d2h', at, 'x'), at - 26 * 3600_000);
  assert.equal(parseTime('+90s', at, 'x'), at + 90_000);
  assert.equal(parseDuration('1.5s', 'x'), 1500);
  assert.throws(() => parseDuration('1.5 秒', 'x'), /时长写法不对/);
  const a = compileScript(SCRIPT, { baseDir: tmp });
  const b = compileScript(SCRIPT, { baseDir: tmp });
  assert.deepEqual(a, b);
  assert.equal(a.sessions[1].live[0].send, 'type');
  assert.equal(a.sessions[1].live[0].blocks[1].id, 's1.l1.b2');
  assert.equal(a.sessions[0].updated, at - 26 * 3600_000);
  assert.match(a.sessions[0].sid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a.sessions[0].sid, a.sessions[1].sid);
  assert.throws(() => compileScript({ ...SCRIPT, sessions: [{ id: 'x', project: 'nope' }] }), /项目 nope 没有定义/);
});

test('写手的记录经历史解析器读回：正文、工具行、工作流卡', async () => {
  const cwd = path.join(tmp, 'vault');
  fs.mkdirSync(cwd, { recursive: true });
  const sid = '0640f604-7bd0-46d8-8f6f-0b258270beb5';
  const w = makeWriter({ seed: 7, key: 'admin', sid, cwd, touch: false });
  const ts = Date.parse('2026-12-10T02:00:00Z');
  const u = w.user('开始', { ts, uuid: '11111111-1111-4111-8111-111111111111' });
  w.assistant([{ type: 'text', text: '第一句' }], { msgId: 'msg_1', model: 'claude-opus-5-5', usage: {}, ts: ts + 1000 });
  const src = w.assistant([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls', description: '列目录' } }], { msgId: 'msg_2', model: 'claude-opus-5-5', usage: {}, stopReason: 'tool_use', ts: ts + 2000 });
  w.toolResult('toolu_1', 'a.txt', { sourceUuid: src, ts: ts + 3000, permissionDecision: 'allow' });
  const wsrc = w.assistant([{ type: 'tool_use', id: 'toolu_2', name: 'Workflow', input: { script: 'export const meta = {\n  name: "wf",\n  description: "并行写",\n}\n' } }], { msgId: 'msg_3', model: 'claude-opus-5-5', usage: {}, stopReason: 'tool_use', ts: ts + 4000 });
  const out = w.taskOutputPath('t1');
  w.toolResult('toolu_2', 'Workflow launched in background. Task ID: t1', { sourceUuid: wsrc, ts: ts + 4100, toolUseResult: { status: 'async_launched', taskId: 't1', taskType: 'local_workflow', workflowName: 'wf', outputFile: out } });
  w.writeTaskOutput('t1', { workflowProgress: [{ type: 'workflow_agent', index: 1, label: 'write:a', state: 'done', tokens: 10 }], result: '写好了', totalTokens: 10, totalToolCalls: 1 });
  w.notification(`<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>toolu_2</tool-use-id>\n<output-file>${out}</output-file>\n<status>completed</status>\n<summary>Dynamic workflow "并行写" completed</summary>\n</task-notification>`, ts + 9000);
  w.assistant([{ type: 'text', text: '完成' }], { msgId: 'msg_4', model: 'claude-opus-5-5', usage: {}, ts: ts + 10_000 });

  const msgs = await readSessionMessages(w.file);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[0].text, '开始');
  assert.equal(msgs[0].uuid, u);
  const a = msgs[1];
  assert.equal(a.role, 'assistant');
  const tools = a.segments.flatMap((s) => (s.kind === 'tools' ? s.items || [] : s.kind === 'tool' ? [s] : []));
  const flat = JSON.stringify(a.segments);
  assert.match(flat, /第一句/);
  assert.match(flat, /完成/);
  assert.match(flat, /"name":"Bash"/);
  assert.match(flat, /"taskType":"local_workflow"/);
  assert.match(flat, /"status":"completed"/);
  assert.match(flat, /write:a/);
  assert.ok(tools !== null);
});

test('编译：工作流上的 approve 保留下来；stage.models 只认 custom:p-… 写法', () => {
  const s = compileScript({ ...SCRIPT, stage: { ...SCRIPT.stage, models: { 'custom:p-0a1b2c3d:m': 'M' } },
    sessions: [{ id: 's1', live: [{ user: 'x', blocks: [{ workflow: { name: 'w', agents: [{ label: 'a' }] }, approve: 'click' }] }] }] }, { baseDir: tmp });
  assert.equal(s.sessions[0].live[0].blocks[0].approve, 'click');
  assert.deepEqual(s.models, { 'custom:p-0a1b2c3d:m': 'M' });
  assert.throws(() => compileScript({ ...SCRIPT, stage: { ...SCRIPT.stage, models: { 'deepseek': 'x' } } }, { baseDir: tmp }), /不是 custom:p-/);
  assert.throws(() => compileScript({ ...SCRIPT, sessions: [{ id: 's1', live: [{ user: 'x', blocks: [{ text: 'a', approve: 'click' }] }] }] }, { baseDir: tmp }), /能写 approve/);
});

test('validate：没登记的自定义模型——开子会话时是错误，别处只是提醒', async () => {
  const { validateScript } = await import('./scene/validate.mjs');
  const base = { version: 1, stage: { at: '2026-12-10T10:00:00+08:00' } };
  const spawn = validateScript({ ...base, sessions: [
    { id: 's1', live: [{ user: 'x', blocks: [{ spawn: { session: 's2', model: 'custom:p-0a1b2c3d:m' } }] }] },
    { id: 's2', parent: { session: 's1' }, live: [{ user: 'y', send: 'auto', blocks: [{ text: 'ok' }] }] }] }, { baseDir: tmp });
  assert.equal(spawn.errors.length, 1);
  const wf = validateScript({ ...base, sessions: [{ id: 's1', live: [{ user: 'x', blocks: [{ workflow: { name: 'w', agents: [{ label: 'a', model: 'custom:p-0a1b2c3d:m' }] }, cue: 'c' }, { text: 'a', cue: 'c', colr: 1 }] }] }] }, { baseDir: tmp });
  assert.deepEqual(wf.errors, []);
  assert.ok(wf.warnings.some((w) => /没登记/.test(w)));
  assert.ok(wf.warnings.some((w) => /重名/.test(w)));
  assert.ok(wf.warnings.some((w) => /colr/.test(w)));
});

test('导出：审批读 permissionDecision、脱敏路径、标出乱码、长结果进素材', async () => {
  const { exportScenes } = await import('./export/index.mjs');
  const cfg = path.join(tmp, 'exp-claude');
  const side = path.join(tmp, 'exp-member', '.bridge');
  const cwd = path.join(tmp, 'exp-member');
  const sid = '11111111-2222-4333-8444-555555555555';
  const dir = path.join(cfg, 'projects', 'x');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(side, { recursive: true });
  const ts = (s) => new Date(Date.parse('2026-10-30T10:00:00Z') + s * 1000).toISOString();
  const rec = (o) => JSON.stringify({ isSidechain: false, cwd, sessionId: sid, ...o });
  const garbled = 'ƽ\uFFFD\uFFFD O(n log n) \uFFFD\uFFFD\uFFFD';
  const lines = [
    rec({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: ts(0), message: { role: 'user', content: [{ type: 'text', text: `在 ${cwd} 里跑基准` }] } }),
    rec({ type: 'ai-title', aiTitle: '基准' }),
    rec({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: ts(2), message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `cd ${cwd} && py bench.py` } }] } }),
    rec({ type: 'user', uuid: 'r1', parentUuid: 'a1', timestamp: ts(60), permissionDecision: { decision: 'accept', source: 'user_temporary' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: garbled + 'x'.repeat(2100) }] } }),
    rec({ type: 'assistant', uuid: 'a2', parentUuid: 'r1', timestamp: ts(61), message: { id: 'm2', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'rm ../x' } }] } }),
    rec({ type: 'user', uuid: 'r2', parentUuid: 'a2', timestamp: ts(62), permissionDecision: { decision: 'reject', source: 'hook' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'hook error', is_error: true }] } }),
    rec({ type: 'assistant', uuid: 'a3', parentUuid: 'r2', timestamp: ts(63), message: { id: 'm3', model: 'claude-opus-5-5', content: [{ type: 'text', text: '跑完了' }] } }),
  ];
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), lines.join('\n') + '\n');
  const out = path.join(tmp, 'exp-out');
  const r = exportScenes({ sids: [sid], configDir: cfg, sideDir: side, names: ['exp-member'], out });
  assert.equal(r.garbled, 1);
  const j = JSON.parse(fs.readFileSync(path.join(out, '剧本.json'), 'utf8'));
  const [t1, t2] = j.sessions[0].live[0].blocks.filter((b) => b.tool);
  assert.equal(t1.approve, 'click', '用户批准 → 光标去点');
  assert.equal(t2.approve, undefined, '钩子拦下的不是审批卡');
  assert.equal(t2.error, true);
  assert.ok(t1.result.file, '长结果放进素材');
  const all = JSON.stringify(j) + fs.readFileSync(path.join(out, t1.result.file), 'utf8');
  assert.ok(!all.includes(cwd) && !all.includes(cwd.replace(/\\/g, '/')), '真实路径要换掉');
  assert.match(fs.readFileSync(path.join(out, '替换清单.md'), 'utf8'), /源转录里就是乱码/);
});
