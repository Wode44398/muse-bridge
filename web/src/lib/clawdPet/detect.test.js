// 桌宠的状态判定（lib/clawdPet/detect.js）：一条消息此刻的状态 → 他演哪一套。
// 纯 JS，不起浏览器：node --test web/src/lib/clawdPet/detect.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneOf, toolScene, waitingOn, runningTool, toolErrors, endReaction } from './detect.js';

const turn = (over = {}) => ({ role: 'assistant', status: 'streaming', phase: 'shimmer', segments: [], ...over });
const tools = (...list) => ({ kind: 'tools', tools: list.map(([name, status = 'running', input]) => ({ name, status, input })) });
const scene = (m, ctx) => sceneOf(m, ctx).scene;

test('没有消息、最后一条是用户的、已经答完的：都是空闲', () => {
  assert.equal(scene(null), 'idle');
  assert.equal(scene({ role: 'user', text: 'hi' }), 'idle');
  assert.equal(scene(turn({ status: 'done' })), 'idle');
  assert.equal(scene(turn({ status: 'error', error: 'x' })), 'idle');
});

test('空闲时输入框里有附件在传：搬文件；一轮在跑时不抢', () => {
  assert.equal(scene(null, { uploading: true }), 'upload');
  assert.equal(scene(turn({ phase: 'thinking' }), { uploading: true }), 'think');
});

test('相位：等首字和思考是想，出正文是写', () => {
  assert.equal(scene(turn()), 'think');
  assert.equal(scene(turn({ phase: 'thinking' })), 'think');
  assert.equal(scene(turn({ phase: 'writing' })), 'compose');
});

test('工具期按还在跑的最后一个工具定', () => {
  const m = turn({ phase: 'tool', segments: [tools(['Read', 'done'], ['Bash', 'running']), { kind: 'text', md: 'x' }] });
  assert.equal(runningTool(m).name, 'Bash');
  assert.equal(scene(m), 'code');
  assert.equal(scene(turn({ phase: 'tool', segments: [tools(['Read', 'done'])] })), 'think');   // 都收尾了、下一步还没来
});

test('工具名 → 状态', () => {
  const of = (name, input) => toolScene({ name, input });
  for (const n of ['Read', 'Skill']) assert.equal(of(n), 'read', n);
  for (const n of ['Grep', 'Glob', 'ToolSearch']) assert.equal(of(n), 'search', n);
  for (const n of ['WebSearch', 'WebFetch', 'mcp__browser__browser', 'mcp__device__browser']) assert.equal(of(n), 'web', n);
  for (const n of ['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'mcp__terminal__terminal']) assert.equal(of(n), 'code', n);
  for (const n of ['Edit', 'MultiEdit', 'NotebookEdit']) assert.equal(of(n), 'write', n);
  for (const n of ['Task', 'Agent', 'Workflow', 'SendMessage', 'mcp__sessions__start_session', 'mcp__sessions__send_message']) assert.equal(of(n), 'agents', n);
  for (const n of ['TodoWrite', 'ExitPlanMode', 'EnterPlanMode']) assert.equal(of(n), 'plan', n);
  for (const n of ['mcp__media__generate_image', 'mcp__media__generate_video', 'mcp__visualize__show_widget']) assert.equal(of(n), 'draw', n);
  for (const n of ['mcp__media__generate_speech', 'mcp__media__generate_music']) assert.equal(of(n), 'listen', n);
  for (const n of ['mcp__phoneControl__phone_tap', 'mcp__github__read', 'mcp__linear__create_issue', 'mcp__bridge__call']) assert.equal(of(n), 'mcp', n);
  assert.equal(of('AskUserQuestion'), 'think');
  assert.equal(of('SomethingNew'), 'think');
});

test('写文件：文档在本子上写，代码搬出台式机', () => {
  assert.equal(toolScene({ name: 'Write', input: { file_path: 'C:/x/说明.md' } }), 'compose');
  assert.equal(toolScene({ name: 'Write', input: { file_path: 'src/a.js' } }), 'write');
  assert.equal(toolScene({ name: 'Edit', input: { file_path: 'notes.txt' } }), 'compose');
  assert.equal(toolScene({ name: 'Write' }), 'write');
});

test('压缩上下文：标记或者那条占位工具', () => {
  assert.equal(scene(turn({ phase: 'tool', compacting: true })), 'compact');
  assert.equal(toolScene({ name: '__compact__', compact: {} }), 'compact');
});

test('等人：提问、计划、审批卡、选在哪做、安全栅门暂停', () => {
  const ask = { kind: 'ask', answered: false }, plan = { kind: 'plan', answered: false };
  assert.deepEqual(sceneOf(turn({ segments: [ask] })), { scene: 'blocked', why: 'ask' });
  assert.deepEqual(sceneOf(turn({ segments: [plan] })), { scene: 'blocked', why: 'plan' });
  assert.deepEqual(sceneOf(turn({ phase: 'tool' }), { approvals: 1 }), { scene: 'blocked', why: 'perm' });
  assert.deepEqual(sceneOf(turn({ offerQid: 'q1' })), { scene: 'blocked', why: 'offer' });
  assert.deepEqual(sceneOf(turn({ paused: true })), { scene: 'blocked', why: 'paused' });
  assert.deepEqual(sceneOf(turn({ phase: 'waiting' })), { scene: 'blocked', why: 'ask' });
  assert.equal(waitingOn(turn({ segments: [{ kind: 'ask', answered: true }, { kind: 'plan', answered: true }] })), '');
  // 等人排在最前：哪怕同时还有工具在跑
  assert.equal(scene(turn({ phase: 'tool', segments: [tools(['Bash']), ask] })), 'blocked');
});

test('挂起等后台任务、很久没动静：端杯咖啡等', () => {
  assert.equal(scene(turn({ phase: 'waiting', bgHold: { count: 1 } })), 'bg');
  assert.equal(scene(turn({ phase: 'thinking', idle: true })), 'bg');
  assert.equal(scene(turn({ phase: 'tool', idle: true, segments: [tools(['Bash'])] })), 'code');   // 工具跑得久是常态，不算没动静
});

test('撞限额：到恢复时刻之前打盹，过了就不算', () => {
  const m = turn({ status: 'error', error: 'limit', limit: { type: 'five_hour', resetsAt: 5000 } });
  assert.deepEqual(sceneOf(m, { now: 1000 }), { scene: 'limit', until: 5000 });
  assert.equal(scene(m, { now: 6000 }), 'idle');
  assert.equal(scene(turn({ status: 'error', limit: { type: 'x', resetsAt: 0 } }), { now: 1000 }), 'idle');
});

test('出错的工具计数：被叫停带下来的不算', () => {
  const m = turn({ segments: [tools(['Bash', 'error'], ['Read', 'done']), { kind: 'text', md: 'x' }, { kind: 'tools', tools: [{ name: 'Edit', status: 'error', interrupted: true }, { name: 'Grep', status: 'error' }] }] });
  assert.equal(toolErrors(m), 2);
  assert.equal(toolErrors(null), 0);
});

test('一轮结束的反应', () => {
  assert.equal(endReaction(turn({ status: 'done' })), 'doneSmall');
  assert.equal(endReaction(turn({ status: 'done', elapsed: 120000 })), 'doneBig');
  assert.equal(endReaction(turn({ status: 'done', segments: [tools(['Read', 'done'], ['Read', 'done'], ['Edit', 'done']), tools(['Bash', 'done'], ['Bash', 'done'], ['Bash', 'done'])] })), 'doneBig');
  assert.equal(endReaction(turn({ status: 'done' }), true), 'interrupted');
  assert.equal(endReaction(turn({ status: 'error', error: 'x' })), 'failed');
  assert.equal(endReaction(turn({ status: 'error', error: 'x' }), true), 'failed');
  assert.equal(endReaction(turn({ status: 'error', limit: { type: 'x', resetsAt: 1 } })), '');
  assert.equal(endReaction(turn()), '');
  assert.equal(endReaction({ role: 'user' }), '');
});
