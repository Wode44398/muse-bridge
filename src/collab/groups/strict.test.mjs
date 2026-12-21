// 严格模式：Claude 工具名的放行表（只读 git / gh、bridge 操作按读写、会话工具放行、动手的拒），别家不实现；strictFor 只认规划者。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-strict-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../../runtime/session-family.mjs');
const C = await import('../calls.mjs');
const S = await import('../spaces.mjs');
const { recordChatPrefs } = await import('../../runtime/chat-prefs.mjs');
const { _setTitleResolver } = await import('../claude-driver.mjs');
const G = await import('../groups.mjs');
const store = await import('./store.mjs');

S._setPluginStoreFile(path.join(tmp, 'no-plugin.json'));
_setTitleResolver(async () => '');
const space = path.join(tmp, 'work', 'space');
mkdirSync(space, { recursive: true });
const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data'), cwd: space, agents: ['claude'], configDir: path.join(tmp, 'cfg') };
S.setSpace(ctx, { path: space, on: true });
function spawnLink(parent, child) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid: child }, brief: { title: 't', text: 't' }, ws: space, state: 'running' });
  F.addLink(ctx, child, { parent, title: 't', kind: 'fresh', call: c.id });
  G.invalidateGroups(ctx);
}

const ops = { 'collab.overview': 'read', 'files.write': 'write', 'chat.answer': 'write', 'sessions.read': 'read' };
const v = (tool, input) => G.strictVerdict('claude', tool, input, { opAccess: (n) => ops[n] || '' });

test('放行：看、问、待办、会话工具、图表、项目记忆、只读 git / gh', () => {
  for (const t of ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'mcp__search__web_search', 'ToolSearch', 'AskUserQuestion', 'TodoWrite', 'mcp__bridge__manual',
    'mcp__sessions__start_session', 'mcp__sessions__send_message', 'mcp__visualize__show_widget', 'mcp__project__memory_write']) {
    assert.equal(v(t, {}).allow, true, t);
  }
  const git = v('Bash', { command: 'git log --oneline -5' });
  assert.equal(git.allow, true);
  assert.match(git.command, /--no-optional-locks/);
  assert.equal(v('Bash', { command: 'gh pr view 12' }).allow, true);
});

test('拒：改文件、普通命令、子 agent、终端 / 浏览器 / 设备、没登记的工具', () => {
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'mcp__terminal__terminal', 'mcp__browser__browser', 'mcp__device__shell', 'Whatever']) {
    const r = v(t, {});
    assert.equal(r.allow, false, t);
    assert.ok(r.reason);
  }
  assert.equal(v('Bash', { command: 'npm test' }).allow, false);
  assert.equal(v('Bash', { command: 'git push' }).allow, false);
  assert.equal(v('Bash', { command: 'git log | head' }).allow, false);
});

test('放行（G4 接入后补的）：计划模式进出、Skill、ListAgents、PR 状态、看屏幕、后台任务的收尾与读输出', () => {
  for (const t of ['EnterPlanMode', 'ExitPlanMode', 'Skill', 'ListAgents', 'mcp__pr__get_status', 'mcp__device__inspect',
    'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'KillBash', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']) {
    assert.equal(v(t, {}).allow, true, t);
  }
});

test('仍然拒：CLI 自带的 SendMessage、起 worker 的、设备上动手的、PR 上改东西的', () => {
  for (const t of ['SendMessage', 'Task', 'Agent', 'Workflow', 'mcp__device__act', 'mcp__device__shell', 'mcp__device__files', 'mcp__device__browser', 'mcp__device__ports',
    'mcp__pr__bind_pr', 'mcp__pr__set_auto_merge', 'mcp__pr__sync_with_base_branch']) {
    assert.equal(v(t, {}).allow, false, t);
  }
});

test('共享浏览器按动作判：只读的放（含全只读的 batch），操作页面的、认不出的、带 tab 切前台的拒', async () => {
  const { BROWSER_ACTIONS } = await import('../../runtime/browser-actions.mjs');
  const ro = G.STRICT_ALLOW.byAction.mcp__browser__browser;
  for (const a of ro) assert.ok(BROWSER_ACTIONS.includes(a), `${a} 是浏览器工具真有的动作`);
  for (const a of ro) assert.equal(v('mcp__browser__browser', { action: a }).allow, true, a);
  for (const a of BROWSER_ACTIONS.filter((x) => !ro.includes(x) && x !== 'batch')) assert.equal(v('mcp__browser__browser', { action: a }).allow, false, a);
  assert.equal(v('mcp__browser__browser', { action: 'nope' }).allow, false);
  assert.equal(v('mcp__browser__browser', {}).allow, false);
  assert.equal(v('mcp__browser__browser', { action: 'screenshot', tab: 2 }).allow, false, '带 tab 会切换前台标签');
  assert.equal(v('mcp__browser__browser', { action: 'batch', actions: [{ action: 'screenshot' }, { action: 'page_text' }] }).allow, true);
  assert.equal(v('mcp__browser__browser', { action: 'batch', actions: [{ action: 'screenshot' }, { action: 'click', x: 1, y: 1 }] }).allow, false);
  assert.equal(v('mcp__browser__browser', { action: 'batch', actions: [{ action: 'screenshot', tab: 1 }] }).allow, false);
  assert.equal(v('mcp__browser__browser', { action: 'batch', actions: [] }).allow, false);
  assert.match(v('mcp__browser__browser', { action: 'navigate', url: 'x' }).reason, /navigate/);
});

test('共享终端与工作区按动作判：只读的放，会改东西的、认不出的拒', () => {
  for (const a of ['status', 'read', 'wait']) assert.equal(v('mcp__terminal__terminal', { action: a }).allow, true, a);
  for (const a of ['run', 'write', 'keys', 'resize', 'restart', 'nope']) assert.equal(v('mcp__terminal__terminal', { action: a }).allow, false, a);
  for (const a of ['view', 'screenshot', 'draft']) assert.equal(v('mcp__workspace__workspace', { action: a }).allow, true, a);
  for (const a of ['move', 'goto', 'refresh', 'nope']) assert.equal(v('mcp__workspace__workspace', { action: a }).allow, false, a);
  assert.equal(v('mcp__workspace__workspace', { action: 'preview' }).allow, true, 'preview：给用户看成果');
});

test('bridge 操作：读的放、chat.send / chat.stop / collab.board_set 放、别的写操作拒、认不出的拒', () => {
  assert.equal(v('mcp__bridge__call', { op: 'collab.overview' }).allow, true);
  assert.equal(v('mcp__bridge__call', { op: 'sessions.read' }).allow, true);
  for (const op of ['chat.send', 'chat.stop', 'collab.board_set', 'collab.release_wait']) assert.equal(v('mcp__bridge__call', { op }).allow, true, op);
  assert.equal(v('mcp__bridge__call', { op: 'files.write' }).allow, false);
  assert.equal(v('mcp__bridge__call', { op: 'chat.answer' }).allow, false);
  assert.equal(v('mcp__bridge__call', { op: 'nope.nope' }).allow, false);
  assert.equal(v('mcp__bridge__call', {}).allow, false);
});

test('别家本期没有拦法：一律放行并标 unsupported', () => {
  assert.deepEqual(G.strictVerdict('agy', 'edit_file', {}), { allow: true, unsupported: true });
  assert.deepEqual(G.strictVerdict('codex', 'Write', {}), { allow: true, unsupported: true });
});

test('strictFor：只认开着严格的组的规划者；组员、空间外、没开的都是 false；拒绝文案带组 id', () => {
  const P = 'aaaaaaaa-0000-4000-8000-000000000001';
  const C1 = 'cccccccc-0000-4000-8000-000000000001';
  spawnLink(P, C1);
  const id = store.groupIdFor('claude', P);
  assert.deepEqual(G.strictFor(ctx, 'claude', P), { strict: false, group: id });
  G.updateGroup(ctx, id, { strict: true });
  assert.deepEqual(G.strictFor(ctx, 'claude', P), { strict: true, group: id });
  assert.deepEqual(G.strictFor(ctx, 'claude', C1), { strict: false, group: null });
  assert.deepEqual(G.strictFor(ctx, 'claude', 'ffffffff-0000-4000-8000-000000000000'), { strict: false, group: null });
  assert.match(G.strictDenyText(id), new RegExp(`严格模式：你是工作组 ${id} 的规划者，只派活不动手`));
});

test('项目对话做规划者：kind project、天然严格、关不掉、不能接任；讨论串的已解决、暂停、项目说明现读', async () => {
  const { updateProject } = await import('../../runtime/project-mode.mjs');
  const PP = 'abababab-0000-4000-8000-000000000001';
  const T1 = 'cdcdcdcd-0000-4000-8000-000000000001';
  recordChatPrefs(ctx, PP, { shape: 'project' });
  spawnLink(PP, T1);
  updateProject(ctx, PP, { instructions: '只改 web/', paused: true, resolve: { id: T1, value: true } });
  const id = store.groupIdFor('claude', PP);
  const g = G.groupById(ctx, id);
  assert.equal(g.kind, 'project');
  assert.equal(g.strict, true);
  assert.equal(g.paused, true);
  assert.equal(g.members[0].resolved, true);
  assert.deepEqual(G.strictFor(ctx, 'claude', PP), { strict: true, group: id });
  assert.equal(G.boardOf(ctx, id).board.instructions, '只改 web/');
  assert.throws(() => G.updateGroup(ctx, id, { strict: false }), (e) => e.status === 409);
  await assert.rejects(G.handover(ctx, id, 'claude:' + T1, { callOp: async () => ({}), env: {} }), (e) => e.status === 409);
  assert.equal(G.isProjectPlanner(ctx, 'claude', PP), true);
  assert.equal(G.isProjectPlanner(ctx, 'agy', PP), false);
  assert.equal(G.projectInfo(ctx, 'claude', T1), null);
});
