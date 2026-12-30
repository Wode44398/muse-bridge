// 全 agent 协作前端落地方案的服务端补丁（Antigravity 部分）：S2 最近一步的结构化活动、S3 need.obj / need.tool、S8 agy.run 的来源。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setCurrentGen, clearCurrentGenIfMatches } from '@bridge/core/runtime/gen.mjs';
import { busTap } from '@bridge/core/runtime/bus.mjs';
import { messageBlock } from '@bridge/core/runtime/session-family/envelopes.mjs';
import { agyStepMeta, agyNeedMeta } from './collab-step.mjs';
import { normalizeToolCall } from './events.mjs';
import { agyCollabDriver } from './collab.mjs';
import { agyGenKey, publishAgyRun, agyRelaySource } from './presence.mjs';
import { RELAY_NOTE, RELAY_AUTH_NOTE } from './mcp/deliver.mjs';
import * as relayNote from './mcp/relay-note.mjs';
import { noteSessionMeta } from './sessions.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-collab-fe-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

// 照 ACP tool_call 的原样（name / kind / rawInput / locations）走一遍 normalizeToolCall，和 agents/agy.mjs 收到的一样
const tc = (raw) => normalizeToolCall(raw, 'win32');

test('S2 映射表：agy 工具调用 → { act, obj }', () => {
  const m = (raw) => agyStepMeta(tc(raw));
  assert.deepEqual(m({ name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'npm   test', Cwd: 'E:/w' } }), { act: 'shell', obj: 'npm test' });
  assert.deepEqual(m({ name: 'write_to_file', kind: 'edit', rawInput: { TargetFile: 'E:\\w\\src\\a.ts' } }), { act: 'edit', obj: 'a.ts' });
  assert.deepEqual(m({ name: 'replace_file_content', rawInput: { TargetFile: 'file:///E:/w/b.md' } }), { act: 'edit', obj: 'b.md' }, '没给 kind 按名字推断成 edit');
  assert.deepEqual(m({ name: 'view_file', kind: 'read', rawInput: { AbsolutePath: 'E:/w/README.md' } }), { act: 'read', obj: 'README.md' });
  assert.deepEqual(m({ name: 'view_file', kind: 'read', locations: [{ path: 'E:/w/shot.PNG' }] }), { act: 'view', obj: 'shot.PNG' }, '图片 → 查看媒体');
  assert.deepEqual(m({ name: 'list_dir', kind: 'read', rawInput: { DirectoryPath: 'E:/w/src/' } }), { act: 'read', obj: 'src' });
  assert.deepEqual(m({ name: 'grep_search', kind: 'search', rawInput: { Query: 'TODO', SearchPath: 'E:/w' } }), { act: 'search', obj: 'TODO' });
  assert.deepEqual(m({ name: 'find_by_name', kind: 'search', rawInput: { Pattern: '*.ts', SearchDirectory: 'E:/w' } }), { act: 'search', obj: '*.ts' });
  assert.deepEqual(m({ name: 'search_web', kind: 'fetch', rawInput: { query: 'acp spec' } }), { act: 'search', obj: 'acp spec' }, '按名字认网页检索');
  assert.deepEqual(m({ name: 'read_url_content', kind: 'fetch', rawInput: { Url: 'https://x.dev/a' } }), { act: 'read', obj: 'https://x.dev/a' });
  assert.deepEqual(m({ name: 'some_fetch', kind: 'fetch', rawInput: { url: 'https://y.dev' } }), { act: 'read', obj: 'https://y.dev' });
  for (const name of ['task_boundary', 'update_steps', 'notify_user']) assert.deepEqual(m({ name, kind: 'other' }), { act: 'plan', obj: '' }, name);
  assert.deepEqual(m({ name: 'x', kind: 'think' }), { act: 'plan', obj: '' });
  assert.deepEqual(m({ name: 'browser_subagent', kind: 'other' }), { act: 'other', obj: 'browser_subagent' }, '浏览器归其它');
  assert.deepEqual(m({ name: 'generate_image', kind: 'other', rawInput: { Prompt: 'cat' } }), { act: 'other', obj: 'generate_image' });
  assert.deepEqual(m({ name: 'mcp_bridge_call', kind: 'other' }), { act: 'other', obj: 'mcp_bridge_call' });
  assert.equal(agyStepMeta(null), null);
  assert.equal(m({ name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'y'.repeat(400) } }).obj.length, 120);
});

test('S2 会话协作类：bridge 的 sessions(action) 与没合并的原名、call 的 collab.board_set；agy 自带的子代理工具照旧', () => {
  const m = (raw) => agyStepMeta(tc({ kind: 'other', ...raw }));
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'start', title: '跑一遍测试', prompt: '…', agent: 'codex' } }), { act: 'plan', obj: '跑一遍测试' });
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'send', to: 'api-tests', message: 'x' } }), { act: 'plan', obj: 'api-tests' });
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'send', to: 'codex:0199aaaa', message: 'x' } }), { act: 'plan', obj: '' }, '<agent>:<id> 是内部写法，不当对象显示');
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'send', to: 'parent', message: 'x' } }), { act: 'plan', obj: '' }, 'parent 不显示');
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'read', to: 'call_abcdefgh' } }), { act: 'read', obj: '' }, '调用号不显示');
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'read', to: 'api-tests' } }), { act: 'read', obj: 'api-tests' });
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'list' } }), { act: 'read', obj: '' });
  assert.deepEqual(m({ name: 'mcp_bridge_sessions', rawInput: { action: 'dismiss', task_id: 't' } }), { act: 'other', obj: 'mcp_bridge_sessions' }, '拿不准的不动');
  assert.deepEqual(m({ name: 'mcp_bridge_start_session', rawInput: { title: '老名字' } }), { act: 'plan', obj: '老名字' }, '没合并时的原名');
  assert.deepEqual(m({ name: 'mcp_bridge_0123abcd_sessions', rawInput: { action: 'start', title: 'T' } }), { act: 'plan', obj: 'T' });
  assert.deepEqual(m({ name: 'mcp_bridge_call', rawInput: { op: 'collab.board_set', args: {} } }), { act: 'plan', obj: '' });
  assert.deepEqual(m({ name: 'mcp_bridge_call', rawInput: { op: 'chat.send', args: {} } }), { act: 'other', obj: 'mcp_bridge_call' }, '别的 bridge 操作照旧');
  assert.deepEqual(m({ name: 'send_message', rawInput: { to: 'sub1' } }), { act: 'other', obj: 'send_message' }, 'agy 自带的（发给它自己的子代理）不动');
});

test('S3 need.obj / need.tool：审批卡的命令 / 路径原文与工具名', () => {
  const perm = (raw) => ({ requestId: 'r', toolCall: tc(raw) });
  assert.deepEqual(agyNeedMeta(perm({ name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'rm -rf build' } })), { obj: 'rm -rf build', tool: 'run_command' });
  assert.deepEqual(agyNeedMeta(perm({ name: 'write_to_file', kind: 'edit', rawInput: { TargetFile: 'E:\\w\\src\\a.ts' } })), { obj: 'E:\\w\\src\\a.ts', tool: 'write_to_file' }, '路径原文（不是文件名）');
  assert.deepEqual(agyNeedMeta(perm({ name: 'read_url_content', kind: 'fetch', rawInput: { Url: 'https://x.dev' } })), { obj: 'https://x.dev', tool: 'read_url_content' });
  assert.deepEqual(agyNeedMeta(perm({ name: 'mcp_bridge_terminal', kind: 'other', rawInput: { action: 'run', command: 'ls' } })), { obj: 'ls', tool: 'mcp_bridge_terminal' });
  assert.deepEqual(agyNeedMeta(perm({ name: 'invoke_subagent', kind: 'other', rawInput: { TypeName: 'x' } })), { tool: 'invoke_subagent' });
  assert.deepEqual(agyNeedMeta(null), {});
  assert.deepEqual(agyNeedMeta({ requestId: 'r' }), {});
});

test('S3：live 的 need 带 obj / tool（审批卡）；提问卡不带', () => {
  const key = 'u:agyfe';
  const ctx = { kind: 'user', key, allowAgy: true, agents: ['agy'], agyDir: path.join(tmp, 'agy') };
  noteSessionMeta(ctx.agyDir, 'agy-fe1', { title: 't', cwd: 'E:/w' });
  const g = {
    agent: 'agy', sessionId: 'agy-fe1', cwd: 'E:/w', userText: 'x', startedAt: 1, done: false,
    pendingPermission: null, pendingQuestion: null,
    pendingPermissions: [{ requestId: 'r1', toolCall: tc({ name: 'run_command', kind: 'execute', title: 'Run npm test', rawInput: { CommandLine: 'npm test' } }) }],
  };
  setCurrentGen(agyGenKey(key), g);
  try {
    assert.deepEqual(agyCollabDriver.live(ctx)[0].need, { kind: 'permission', text: 'Run npm test', obj: 'npm test', tool: 'run_command', id: 'r1' });
    // 只能用户本人答的那张：带标记；卡号照给，行上由 normNeed 剥掉
    g.pendingPermissions[0].userOnly = true;
    assert.deepEqual(agyCollabDriver.live(ctx)[0].need, { kind: 'permission', text: 'Run npm test', obj: 'npm test', tool: 'run_command', userOnly: true, id: 'r1' });
    g.pendingPermissions = [];
    g.pendingQuestion = { requestId: 'q1', message: '用哪个方案？' };
    assert.deepEqual(agyCollabDriver.live(ctx)[0].need, { kind: 'question', text: '用哪个方案？', id: 'q1' });
  } finally { clearCurrentGenIfMatches(agyGenKey(key), g); }
});

test('S8：转来消息开的轮——agy.run 带 relaySource；用户自己发的、CI 事件不带，形状与原来逐字相同', () => {
  assert.equal(RELAY_NOTE, relayNote.RELAY_NOTE);
  assert.equal(RELAY_AUTH_NOTE, relayNote.RELAY_AUTH_NOTE);
  const env = messageBlock({ from: 'cx-thread-1', fromName: '', fromTitle: '跑测试', relation: 'child', fromAgent: 'codex', text: '测试全过了', call: 'call_12345678' }, 'n2', 'agy');
  const got = [];
  const off = busTap((k, o) => { if (k === 'u:agy8' && o.type === 'agy.run') got.push(o); });
  try {
    const ctx = { key: 'u:agy8' };
    const relay = { sessionId: 'a1', userText: `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${env}`, startedAt: 3, done: false };
    publishAgyRun(ctx, relay);
    assert.equal(got[0].relaySource.agent, 'codex');
    assert.equal(got[0].relaySource.sessionId, 'cx-thread-1');
    assert.equal(got[0].relaySource.callId, 'call_12345678');
    assert.equal(agyRelaySource(relay), agyRelaySource(relay), '同一轮缓存');
    const own = { sessionId: 'a2', userText: '帮我看看', startedAt: 4, done: false, cwd: 'E:/w' };
    publishAgyRun(ctx, own);
    assert.deepEqual(Object.keys(got[1]), ['type', 'sessionId', 'cwd', 'projectId', 'userText', 'startedAt', 'pending', 'live', 'turn'], '用户自己的轮：形状不变');
    publishAgyRun(ctx, { sessionId: 'a3', userText: `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<ci-monitor-event>失败</ci-monitor-event>`, startedAt: 5, done: true });
    assert.ok(!('relaySource' in got[2]), 'CI 事件不是会话信封');
  } finally { off(); }
});
