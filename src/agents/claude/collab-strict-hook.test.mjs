// 工作组严格模式的 Claude 钩子（collab-strict-hook.mjs，协作第 4 期 G4）：用真的父子表 + 调用台账 + 协作空间在临时数据目录里成组，
// 钉住判定表——不严格放行；严格时看 / 问 / 派活 / 只读 git 放、动手的与子 agent 拒（拒绝文案带组号）；bridge 操作按读写；
// 项目对话只管 mcp__bridge__call（还没派过活时也管）；判断不了时写类 / 执行类拒、读类照放。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'claude-strict-hook-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const F = await import('../../runtime/session-family.mjs');
const C = await import('../../collab/calls.mjs');
const S = await import('../../collab/spaces.mjs');
const { recordChatPrefs } = await import('../../runtime/chat-prefs.mjs');
const { _setTitleResolver } = await import('../../collab/claude-driver.mjs');
const G = await import('../../collab/groups.mjs');
const { makeCollabStrictHook } = await import('./collab-strict-hook.mjs');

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

const P = 'aaaaaaaa-0000-4000-8000-0000000000b1';
const K = 'cccccccc-0000-4000-8000-0000000000b1';
const ops = { 'collab.overview': 'read', 'collab.board': 'read', 'files.write': 'write', 'routines.create': 'write' };
const opAccess = (n) => ops[n] || '';
const call = (hook, tool_name, tool_input = {}, extra = {}) => hook({ hook_event_name: 'PreToolUse', tool_name, tool_input, session_id: P, ...extra });
const decision = (r) => (r && r.hookSpecificOutput ? r.hookSpecificOutput.permissionDecision : 'pass');

test('不严格（没开、不是规划者、组员）：一律放行，什么都不改', async () => {
  spawnLink(P, K);
  const hook = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess });
  for (const [t, i] of [['Write', { file_path: 'a', content: 'b' }], ['Bash', { command: 'npm test' }], ['Task', {}], ['mcp__bridge__call', { op: 'files.write' }]]) {
    assert.deepEqual(await call(hook, t, i), { continue: true }, t);
  }
  // 组员：组开了严格也不受约束（只约束规划者本人）
  const id = G.groupOfSession(ctx, 'claude', P).id;
  G.updateGroup(ctx, id, { strict: true });
  assert.deepEqual(await call(hook, 'Write', {}, { session_id: K }), { continue: true });
  G.updateGroup(ctx, id, { strict: false });
});

test('严格的规划者：看 / 问 / 派活 / 图表放，动手的与子 agent 拒（文案带组号），只读 git 补上 --no-optional-locks 后直接放', async () => {
  const id = G.groupOfSession(ctx, 'claude', P).id;
  G.updateGroup(ctx, id, { strict: true });
  // 会话 id 入参没带时取这一轮的 gen
  const hook = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess });
  for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'AskUserQuestion', 'TodoWrite', 'mcp__sessions__start_session', 'mcp__sessions__send_message', 'mcp__visualize__show_widget', 'ExitPlanMode', 'EnterPlanMode']) {
    assert.deepEqual(await call(hook, t, {}), { continue: true }, t);
  }
  for (const t of ['Write', 'Edit', 'NotebookEdit', 'Task', 'Agent', 'Workflow', 'mcp__workspace__move', 'mcp__terminal__run', 'PowerShell']) {
    const r = await call(hook, t, {});
    assert.equal(decision(r), 'deny', t);
    assert.match(r.hookSpecificOutput.permissionDecisionReason, new RegExp(`^严格模式：你是工作组 ${id} 的规划者，只派活不动手。`));
  }
  const noSid = await hook({ tool_name: 'Write', tool_input: {} });
  assert.equal(decision(noSid), 'deny', '入参没带会话 id 时取 gen 上的');
  // 已经在跑的子 agent 的调用（带 agent_id）同样按严格判
  assert.equal(decision(await call(hook, 'Edit', {}, { agent_id: 'agent-1' })), 'deny');
  // Bash：只读 git / gh 放（带上 --no-optional-locks、不进后台），别的拒
  const ro = await call(hook, 'Bash', { command: 'git status', run_in_background: true });
  assert.equal(decision(ro), 'allow');
  assert.match(ro.hookSpecificOutput.updatedInput.command, /--no-optional-locks/);
  assert.equal(ro.hookSpecificOutput.updatedInput.run_in_background, false);
  assert.equal(ro.hookSpecificOutput.permissionDecisionReason, '严格模式下的只读查询（bridge 给这条 git 命令补了几个关掉外部程序的开关（fsmonitor、外部 diff、textconv、签名程序），输出照常）', '和协调者钩子同一句口径');
  const rw = await call(hook, 'Bash', { command: 'npm test' });
  assert.equal(decision(rw), 'deny');
  assert.match(rw.hookSpecificOutput.permissionDecisionReason, /这一次：只读的 git \/ gh 查询以外的命令不能跑/);
  // bridge 操作：读的、chat.send、chat.stop、collab.board_set 放，其余拒
  for (const op of ['collab.overview', 'collab.board', 'chat.send', 'chat.stop', 'collab.board_set']) assert.deepEqual(await call(hook, 'mcp__bridge__call', { op }), { continue: true }, op);
  for (const op of ['files.write', 'routines.create', '']) assert.equal(decision(await call(hook, 'mcp__bridge__call', { op })), 'deny', op || '（没写）');
  // 缺省按操作登记表判读写
  const real = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }) });
  assert.equal(decision(await call(real, 'mcp__bridge__call', { op: 'chat.answer' })), 'deny');
  G.updateGroup(ctx, id, { strict: false });
  assert.deepEqual(await call(hook, 'Write', {}), { continue: true }, '关掉严格之后下一次调用就放行');
});

test('项目对话（协调者）：只按操作过滤 mcp__bridge__call，别的工具交给协调者白名单；还没派过活（还不是规划者）也照样管', async () => {
  const PP = 'abababab-0000-4000-8000-0000000000b1';
  recordChatPrefs(ctx, PP, { shape: 'project' });
  const hook = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: PP }), project: true, opAccess });
  const pc = (t, i) => hook({ tool_name: t, tool_input: i, session_id: PP });
  assert.equal(G.groupOfSession(ctx, 'claude', PP), null, '还没派过活');
  assert.equal(decision(await pc('mcp__bridge__call', { op: 'files.write' })), 'deny');
  assert.deepEqual(await pc('mcp__bridge__call', { op: 'collab.board' }), { continue: true });
  assert.deepEqual(await pc('Task', {}), { continue: true }, 'worker 是协调者本来就有的');
  assert.deepEqual(await pc('Bash', { command: 'npm test' }), { continue: true }, 'Bash 归协调者的只读钩子管');
  spawnLink(PP, 'cdcdcdcd-0000-4000-8000-0000000000b1');
  const id = G.groupOfSession(ctx, 'claude', PP).id;
  assert.deepEqual(G.strictFor(ctx, 'claude', PP), { strict: true, group: id }, '派过活之后组模块也认它是严格的规划者');
  const r = await pc('mcp__bridge__call', { op: 'routines.create' });
  assert.match(r.hookSpecificOutput.permissionDecisionReason, new RegExp(`工作组 ${id} 的规划者`));
});

test('判断不了（strictFor 抛错 / 回「不确定」/ 钩子自己出错 / 会话 id 拿不到）：写类、执行类、起子 agent 拒，读类照放（交给后面的审批）', async () => {
  const { UNSURE_TEXT } = await import('./collab-strict-hook.mjs');
  const throwing = () => { throw new Error('坏了'); };
  const hooks = {
    '抛错': makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess, strictOf: throwing }),
    '不确定': makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess, strictOf: () => ({ strict: false, group: null, unsure: true }) }),
    '会话 id 拿不到': makeCollabStrictHook({ ctx, getGen: throwing, opAccess }),
  };
  for (const [why, hook] of Object.entries(hooks)) {
    const sidOf = why === '会话 id 拿不到' ? {} : { session_id: P };
    const run = (t, i = {}) => hook({ tool_name: t, tool_input: i, ...sidOf });
    for (const [t, i] of [['Write', { file_path: 'a' }], ['Edit', {}], ['Bash', { command: 'npm test' }], ['Task', {}], ['Agent', {}], ['mcp__sessions__start_session', {}], ['mcp__bridge__call', { op: 'files.write' }], ['mcp__workspace__move', {}]]) {
      const r = await run(t, i);
      assert.equal(decision(r), 'deny', `${why}：${t}`);
      assert.equal(r.hookSpecificOutput.permissionDecisionReason, UNSURE_TEXT);
    }
    for (const [t, i] of [['Read', { file_path: 'a' }], ['Grep', {}], ['WebFetch', {}], ['AskUserQuestion', {}], ['mcp__sessions__list_sessions', {}], ['mcp__bridge__call', { op: 'collab.board' }], ['Bash', { command: 'git log --oneline' }]]) {
      assert.deepEqual(await run(t, i), { continue: true }, `${why}：${t} 照放（不替它直接放行）`);
    }
  }
  // 钩子自己出错（这里让入参的 tool_input 一读就抛）：同样按判断不了处理，不抛出去
  const id = G.groupOfSession(ctx, 'claude', P).id;
  G.updateGroup(ctx, id, { strict: true });
  const hook = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess });
  const bad = { tool_name: 'Write', session_id: P };
  Object.defineProperty(bad, 'tool_input', { get() { throw new Error('读不了'); } });
  const r = await hook(bad);
  assert.equal(decision(r), 'deny');
  assert.equal(r.hookSpecificOutput.permissionDecisionReason, UNSURE_TEXT);
  G.updateGroup(ctx, id, { strict: false });
  // 「不确定」但明确是严格：照严格判（不降级）
  const strictUnsure = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess, strictOf: () => ({ strict: true, group: id, unsure: true }) });
  assert.match((await strictUnsure({ tool_name: 'Write', tool_input: {}, session_id: P })).hookSpecificOutput.permissionDecisionReason, /^严格模式：/);
  // 明确不严格的正常路径：什么都不改；入参是空的照放
  const plainHook = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), opAccess, strictOf: () => ({ strict: false, group: null }) });
  assert.deepEqual(await plainHook({ tool_name: 'Write', tool_input: {}, session_id: P }), { continue: true });
  assert.deepEqual(await plainHook(null), { continue: true });
  // 项目对话：bridge 操作在判断不了时同样只放读的
  const proj = makeCollabStrictHook({ ctx, getGen: () => ({ sessionId: P }), project: true, opAccess, strictOf: throwing });
  assert.equal(decision(await proj({ tool_name: 'mcp__bridge__call', tool_input: { op: 'files.write' }, session_id: P })), 'deny');
  assert.deepEqual(await proj({ tool_name: 'mcp__bridge__call', tool_input: { op: 'collab.overview' }, session_id: P }), { continue: true });
});
