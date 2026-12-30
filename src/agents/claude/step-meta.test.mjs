// Claude 工具 → 协作在跑表的结构化活动（前端落地方案 S2），以及 Claude 驱动把卡片上记下的 obj / tool 带进 need（S3）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeStepMeta } from './step-meta.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'claude-step-meta-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
const { claudeRunView } = await import('../../collab/claude-driver.mjs');
const { sessionQuestions } = await import('../../runtime/questions.mjs');

test('claudeStepMeta：按工具名映射 act，obj 取命令 / 文件名 / 检索词 / 网址', () => {
  const m = (n, i, s) => claudeStepMeta(n, i, s);
  assert.deepEqual(m('Bash', { command: 'npm test', description: 'x' }), { act: 'shell', obj: 'npm test' });
  assert.deepEqual(m('PowerShell', { command: 'Get-ChildItem' }), { act: 'shell', obj: 'Get-ChildItem' });
  assert.deepEqual(m('Edit', { file_path: 'C:\\repo\\src\\a.js' }), { act: 'edit', obj: 'a.js' });
  assert.deepEqual(m('Write', { file_path: '/repo/b.md' }), { act: 'edit', obj: 'b.md' });
  assert.deepEqual(m('NotebookEdit', { notebook_path: '/n/x.ipynb' }), { act: 'edit', obj: 'x.ipynb' });
  assert.deepEqual(m('Read', { file_path: '/repo/README.md' }), { act: 'read', obj: 'README.md' });
  assert.deepEqual(m('Read', { file_path: '/repo/shot.PNG' }), { act: 'view', obj: 'shot.PNG' }, '读图片 = 看图');
  assert.deepEqual(m('WebFetch', { url: 'https://example.com/a' }), { act: 'read', obj: 'https://example.com/a' });
  assert.deepEqual(m('Grep', { pattern: 'recordStep' }), { act: 'search', obj: 'recordStep' });
  assert.deepEqual(m('Glob', { pattern: '**/*.mjs' }), { act: 'search', obj: '**/*.mjs' });
  assert.deepEqual(m('WebSearch', { query: 'node test runner' }), { act: 'search', obj: 'node test runner' });
  assert.deepEqual(m('TodoWrite', { todos: [{ content: 'a', status: 'completed' }, { content: '写测试', activeForm: '正在写测试', status: 'in_progress' }] }), { act: 'plan', obj: '正在写测试' });
  assert.deepEqual(m('TodoWrite', { todos: [] }), { act: 'plan', obj: '' });
  assert.deepEqual(m('mcp__device__inspect', {}), { act: 'view', obj: '' });
  assert.deepEqual(m('Agent', { description: '查代码' }, '查代码'), { act: 'other', obj: '查代码' });
  assert.deepEqual(m('mcp__x__y', null), { act: 'other', obj: '' });
  // ToolSearch 是装载工具的内部动作：不记（在跑表保持上一步）
  assert.equal(m('ToolSearch', { query: 'select:mcp__bridge__call' }, 'select:mcp__bridge__call'), null);
  // 会话协作工具：开会话、发消息 = 分派（plan）；看会话 = read
  assert.deepEqual(m('mcp__sessions__start_session', { title: '统计文件数量', prompt: 'p' }, '统计文件数量'), { act: 'plan', obj: '统计文件数量' });
  // 发给谁：只留派生时起的名字；parent、会话 id、调用号、grp_…、<agent>:<id> 是内部写法，不当对象显示（那一行只写「规划」）
  assert.deepEqual(m('mcp__sessions__send_message', { to: 'api-tests', message: '补一句' }), { act: 'plan', obj: 'api-tests' });
  for (const to of ['parent', 'agy:abcd1234', 'call_0a1b2c3d', 'grp_0c6a78be', '1b55ec92-83b0-4ba8-b426-3adc7d7e1a6f', '1b55ec92', '1b55ec92-83b0', 's-1b55ec', 's-1b55ec-2', '审契约', '', undefined]) {
    assert.deepEqual(m('mcp__sessions__send_message', { to, message: 'x' }), { act: 'plan', obj: '' }, String(to));
  }
  assert.deepEqual(m('mcp__sessions__read_session', { to: 'parent' }), { act: 'read', obj: '' });
  // 真名字不误伤：带十六进制以外的字母、或不是「s-六位十六进制」的照常显示
  for (const to of ['accept-codex', 'fe-review', 's-review', 'db', 'a1']) assert.deepEqual(m('mcp__sessions__send_message', { to, message: 'x' }), { act: 'plan', obj: to }, to);
  assert.deepEqual(m('mcp__sessions__read_session', { to: 'kid' }), { act: 'read', obj: 'kid' });
  assert.deepEqual(m('mcp__sessions__list_sessions', {}), { act: 'read', obj: '' });
  // bridge 操作：写看板 = plan；其余 other、对象是操作名
  assert.deepEqual(m('mcp__bridge__call', { op: 'collab.board_set', args: { plan: 'x' } }), { act: 'plan', obj: '' });
  assert.deepEqual(m('mcp__bridge__call', { op: 'chat.send', args: { agent: 'agy' } }, 'chat.send'), { act: 'other', obj: 'chat.send' });
  // 查 bridge 手册：读取，对象是查的那一章 / 关键词（不是没有图形的一串操作名）
  assert.deepEqual(m('mcp__bridge__manual', { q: 'collab.board_set' }, 'collab.board_set'), { act: 'read', obj: 'collab.board_set' });
  assert.deepEqual(m('mcp__bridge__manual', { topic: 'routines', q: 'x' }), { act: 'read', obj: 'routines' });
  assert.deepEqual(m('mcp__bridge__manual', {}), { act: 'read', obj: '' });
  assert.deepEqual(m('mcp__bridge__call', { op: 'manual', args: { q: 'collab.board_set' } }, 'manual'), { act: 'read', obj: 'collab.board_set' });
  assert.deepEqual(m('mcp__bridge__call', { op: 'manual' }, 'manual'), { act: 'read', obj: '' });
  assert.deepEqual(m(undefined, undefined), { act: 'other', obj: '' });
});

test('Claude 驱动的 need：卡片条目上记的 obj / tool 带出来；没有就不带', () => {
  const key = 'k-need-fe';
  const sid = 'aaaaaaaa-0000-4000-8000-00000000fe01';
  sessionQuestions.set(sid, { qid: 'perm-1', kind: 'permission', ownerKey: key, questions: [{ header: 'Bash', question: 'Claude wants to run rm -rf build' }], ts: 1, tool: 'Bash', obj: 'rm -rf build' });
  try {
    const v = claudeRunView(key, { sessionId: sid, userText: 'x', startedAt: 1 });
    assert.deepEqual(v.need, { kind: 'permission', text: 'Claude wants to run rm -rf build', obj: 'rm -rf build', tool: 'Bash', id: 'perm-1' });
    sessionQuestions.delete(sid);
    sessionQuestions.set(sid, { qid: 'q-1', kind: 'question', ownerKey: key, questions: [{ header: 'h', question: '选哪个？' }], ts: 2 });
    assert.deepEqual(claudeRunView(key, { sessionId: sid, userText: 'x', startedAt: 1 }).need, { kind: 'question', text: '选哪个？', id: 'q-1' });
  } finally { sessionQuestions.delete(sid); }
});

test('Claude 驱动的 need（跨会话消息待确认）：一条 =「来自「来源」的消息待确认」，多条 =「N 条跨会话消息待确认」', async () => {
  const { notePeerHold, _resetPeers } = await import('../../runtime/session-peers.mjs');
  const key = 'k-peer-fe';
  const ctx = { key, kind: 'admin' };
  const sid = 'aaaaaaaa-0000-4000-8000-00000000fe02';
  try {
    notePeerHold(ctx, sid, { state: 'held', message_uuid: 'u1', from: 'x', from_name: '构建机' }, null);
    assert.deepEqual(claudeRunView(key, { sessionId: sid, userText: 'x', startedAt: 1 }).need, { kind: 'peer', text: '来自「构建机」的消息待确认' });
    notePeerHold(ctx, sid, { state: 'held', message_uuid: 'u2', from: 'y', from_name: '' }, null);
    assert.deepEqual(claudeRunView(key, { sessionId: sid, userText: 'x', startedAt: 1 }).need, { kind: 'peer', text: '2 条跨会话消息待确认' });
  } finally { _resetPeers(); }
});

test('内置浏览器：打开网页 → 读取 + 网址，截图 → 查看媒体；点按 / 输入 / 等待 / 读页面这些中间动作不记；batch 按最说明问题的一步算', () => {
  const m = (input) => claudeStepMeta('mcp__browser__browser', input, String(input?.action || ''));
  assert.deepEqual(m({ action: 'navigate', url: 'http://127.0.0.1:8851/' }), { act: 'read', obj: 'http://127.0.0.1:8851/' });
  assert.deepEqual(m({ action: 'tab_new', url: 'https://example.com/a' }), { act: 'read', obj: 'https://example.com/a' });
  assert.deepEqual(m({ action: 'screenshot' }), { act: 'view', obj: '' });
  for (const action of ['click', 'type', 'key', 'scroll', 'hover', 'eval', 'wait_for', 'read_page', 'find', 'resize', 'tab_new', 'close']) {
    assert.equal(m({ action, text: 'batch' }), null, action + ' 不记（保持上一步）');
  }
  // batch：最后一次打开的网址 › 截图 › 不记——动作名「batch」不再当对象显示
  assert.deepEqual(m({ action: 'batch', actions: [{ action: 'navigate', url: 'https://a.dev' }, { action: 'click', x: 1, y: 2 }, { action: 'navigate', url: 'https://b.dev' }, { action: 'screenshot' }] }), { act: 'read', obj: 'https://b.dev' });
  assert.deepEqual(m({ action: 'batch', actions: [{ action: 'click', x: 1, y: 2 }, { action: 'wait_for', ms: 500 }, { action: 'screenshot' }] }), { act: 'view', obj: '' });
  assert.equal(m({ action: 'batch', actions: [{ action: 'click', x: 1, y: 2 }, { action: 'eval', js: '1' }] }), null);
  assert.equal(m({ action: 'batch' }), null, '没有步骤');
  assert.equal(m({ action: 'batch', actions: [null, 'x', 3] }), null, '形状不对的步骤跳过');
});
