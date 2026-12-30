// 全 agent 协作前端落地方案的服务端补丁（Codex 部分）：S2 最近一步的结构化活动、S3 need.obj / need.tool、S8 codex.run 的来源与正文摘要。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tryStartGen, clearCurrentGenIfMatches } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { busTap } from '@bridge/core/runtime/bus.mjs';
import { messageBlock, hintFor } from '@bridge/core/runtime/session-family/envelopes.mjs';
import { codexStepMeta, STEP_ACTS } from './agents/codex/step-act.mjs';
import { codexNeedMeta, cardNeedOf } from './approvals/need-meta.mjs';
import { commandEvent, fileChangeEvent, permissionsEvent, mcpToolEvent, hubToolEvent, userInputEvent } from './approvals/events.mjs';
import { presentCard } from './approvals/cards.mjs';
import { codexCollabDriver, _resetCodexCollabCache } from './collab.mjs';
import { codexGenKey, publishRun } from './agents/codex/gen.mjs';
import { streamCallbacks } from './agents/codex/stream.mjs';
import { RELAY_NOTE } from './tools/deliver.mjs';
import { RELAY_NOTE as RELAY_NOTE_SRC, relayDigest, relayOfGen } from './tools/relay-text.mjs';

test('S2 映射表：Codex 工具条目 → { act, obj }', () => {
  const m = codexStepMeta;
  assert.deepEqual(m({ kind: 'command', command: 'npm   test', commandActions: [{ type: 'unknown', command: 'npm test' }] }), { act: 'shell', obj: 'npm test' });
  assert.deepEqual(m({ kind: 'command', command: '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-ChildItem\'' }), { act: 'shell', obj: 'Get-ChildItem' }, '去掉 powershell 外壳');
  assert.deepEqual(m({ kind: 'command', command: 'cat src/a.js', commandActions: [{ type: 'read', name: 'a.js', path: 'src/a.js' }] }), { act: 'read', obj: 'a.js' });
  assert.deepEqual(m({ kind: 'command', command: 'ls src', commandActions: [{ type: 'listFiles', path: 'src\\lib' }] }), { act: 'read', obj: 'lib' });
  assert.deepEqual(m({ kind: 'command', command: 'rg foo', commandActions: [{ type: 'read', name: 'a.js' }, { type: 'search', query: 'foo', path: 'src' }] }), { act: 'search', obj: 'foo' });
  assert.deepEqual(m({ kind: 'command', command: 'cat a && rm b', commandActions: [{ type: 'read', name: 'a' }, { type: 'unknown', command: 'rm b' }] }), { act: 'shell', obj: 'cat a && rm b' }, '混着写操作的按运行命令');
  assert.deepEqual(m({ kind: 'file_change', changes: [{ path: 'E:\\w\\src\\a.mjs' }, { path: 'b' }] }), { act: 'edit', obj: 'a.mjs' });
  assert.deepEqual(m({ kind: 'web_search', query: 'node 24 release' }), { act: 'search', obj: 'node 24 release' });
  assert.deepEqual(m({ kind: 'todo', text: '- a' }), { act: 'plan', obj: '' });
  assert.deepEqual(m({ kind: 'image_view', path: '/tmp/shot.png' }), { act: 'view', obj: 'shot.png' });
  assert.deepEqual(m({ kind: 'mcp', server: 'bridge', tool: 'call' }), { act: 'other', obj: 'bridge.call' });
  assert.deepEqual(m({ kind: 'bridge_tool', namespace: 'bridge', tool: 'browser' }), { act: 'other', obj: 'browser' });
  for (const kind of ['collab_agent', 'subagent', 'image_generation', 'review', 'compaction', 'nope']) assert.equal(m({ kind }).act, 'other', kind);
  assert.equal(m(null), null);
  assert.equal(m({ kind: 'command', command: 'x'.repeat(300) }).obj.length, 120, 'obj ≤120 字');
  for (const k of ['command', 'file_change', 'web_search', 'todo', 'image_view', 'mcp']) assert.ok(STEP_ACTS.includes(m({ kind: k }).act));
});

test('S2 会话协作类：开会话 / 发消息 / 改看板 → plan，读 / 列会话 → read；别的 bridge 工具照旧', () => {
  const m = (namespace, tool, args = {}) => codexStepMeta({ kind: 'bridge_tool', status: 'inProgress', namespace, tool, args });
  assert.deepEqual(m('bridge_sessions', 'start_session', { title: '跑一遍测试', prompt: '…', agent: 'agy' }), { act: 'plan', obj: '跑一遍测试' });
  assert.deepEqual(m('bridge_sessions', 'send_message', { to: 'api-tests', message: 'x' }), { act: 'plan', obj: 'api-tests' });
  assert.deepEqual(m('bridge_sessions', 'send_message', { to: 'agy:7f3c-1', message: 'x' }), { act: 'plan', obj: '' }, '<agent>:<id> 是内部写法，不当对象显示');
  assert.deepEqual(m('bridge_sessions', 'send_message', { to: 'parent', message: 'x' }), { act: 'plan', obj: '' }, 'parent 不显示');
  assert.deepEqual(m('bridge_sessions', 'read_session', { to: 'call_abcdefgh' }), { act: 'read', obj: '' }, '调用号不显示');
  assert.deepEqual(m('bridge_sessions', 'read_session', { to: 'api-tests' }), { act: 'read', obj: 'api-tests' });
  assert.deepEqual(m('bridge_sessions', 'list_sessions'), { act: 'read', obj: '' });
  assert.deepEqual(m('bridge_sessions', 'configure_session', { to: 'api-tests', effort: 'high' }), { act: 'plan', obj: 'api-tests' });
  assert.deepEqual(m('bridge_sessions', 'stop_session', { to: 'api-tests' }), { act: 'plan', obj: 'api-tests' });
  assert.deepEqual(m('bridge_sessions', 'dismiss_task', { task_id: 't' }), { act: 'other', obj: 'dismiss_task' }, '拿不准的不动');
  assert.deepEqual(m('bridge', 'call', { op: 'collab.board_set', args: {} }), { act: 'plan', obj: '' });
  assert.deepEqual(m('bridge', 'call', { op: 'chat.send', args: {} }), { act: 'other', obj: 'call' }, '别的 bridge 操作照旧');
  assert.deepEqual(m('bridge_terminal', 'terminal', { action: 'run' }), { act: 'other', obj: 'terminal' });
  assert.deepEqual(codexStepMeta({ kind: 'dynamic_tool', tool: 'start_session' }), { act: 'other', obj: 'start_session' }, '不是 bridge 命名空间的同名工具不认');
});

test('S2：流映射里工具那一步照旧记一句话，结构化活动随第五个参数交给 recordStep（内核收下后带在 gen.collabStep 上）', () => {
  const g = { agent: 'codex', sessionId: 't', ctxKey: 'admin' };
  const { callbacks } = streamCallbacks({ send: () => {}, gen: g, cwd: 'E:/w', artifacts: { noteTool() {} }, meta: {}, onThread: () => {} });
  callbacks.onTool({ kind: 'command', status: 'inProgress', command: 'npm test', commandActions: [] });
  assert.deepEqual([g.collabStep.kind, g.collabStep.text], ['tool', '运行：npm test']);
  // 内核的 step.mjs 收下第五个参数之后才有这两项（另一条分支）；收下了就必须是这个值
  if ('act' in g.collabStep) assert.deepEqual([g.collabStep.act, g.collabStep.obj], ['shell', 'npm test']);
  callbacks.onThinking('想');
  assert.equal(g.collabStep.kind, 'think');
});

test('S3 need.obj / need.tool：各种卡从哪取', () => {
  const cmd = commandEvent({ qid: 'q', sessionId: 't', requestId: 1, params: { command: '"/bin/bash" -lc \'npm  test\'', cwd: '/w', itemId: 'i' } });
  assert.deepEqual(codexNeedMeta(cmd), { obj: 'npm test', tool: 'commandExecution' });
  const edit = fileChangeEvent({ qid: 'q', sessionId: 't', requestId: 2, params: {}, changes: [{ path: 'E:\\w\\src\\a.mjs', kind: 'update', diff: '' }, { path: 'b' }] });
  assert.deepEqual(codexNeedMeta(edit), { obj: 'E:\\w\\src\\a.mjs', tool: 'fileChange' }, '路径原文');
  const perms = permissionsEvent({ qid: 'q', sessionId: 't', requestId: 3, params: { permissions: { network: { enabled: true }, fileSystem: { write: ['E:/out', 'E:/tmp'] } } } });
  assert.deepEqual(codexNeedMeta(perms), { obj: 'E:/out', tool: 'permissions' }, '跳过联网那一行、多个路径取第一个');
  const netOnly = permissionsEvent({ qid: 'q', sessionId: 't', requestId: 4, params: { permissions: { network: { enabled: true } } } });
  assert.deepEqual(codexNeedMeta(netOnly), { tool: 'permissions' });
  const mcp = mcpToolEvent({ qid: 'q', sessionId: 't', requestId: 5, params: { serverName: 'fs', _meta: { tool_name: 'write', tool_params: { path: '/w/a.txt', content: 'x' } } } });
  assert.deepEqual(codexNeedMeta(mcp), { obj: '/w/a.txt', tool: 'mcp__fs__write' });
  const hub = hubToolEvent({ qid: 'q', sessionId: 't', namespace: 'bridge', tool: 'terminal', args: { action: 'run', command: 'ls -la' } });
  assert.deepEqual(codexNeedMeta(hub), { obj: 'ls -la', tool: 'bridge.terminal' });
  const hubNoObj = hubToolEvent({ qid: 'q', sessionId: 't', namespace: 'bridge', tool: 'spawn', args: { title: '查一下' } });
  assert.deepEqual(codexNeedMeta(hubNoObj), { tool: 'bridge.spawn' }, '没有命令 / 路径 / 地址就不带 obj');
  const q = userInputEvent({ qid: 'q', sessionId: 't', requestId: 6, params: { questions: [{ id: 'a', question: '选哪个？' }] } });
  assert.deepEqual(codexNeedMeta(q), { tool: 'request_user_input' });
  assert.deepEqual(codexNeedMeta(null), {});
});

test('S3：presentCard 登记的卡 → live 的 need 带 obj / tool（条目对象本身不多字段）；没登记过的卡照旧只有 kind / text', async () => {
  _resetCodexCollabCache();
  sessionQuestions.clear();
  const key = 'admin';
  const tid = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0042';
  const ctx = { kind: 'admin', key, allowCodex: true, agents: ['codex'] };
  const g = { agent: 'codex', sessionId: tid, userText: 'x', startedAt: 1, done: false, cwd: 'E:/w', ctxKey: key };
  assert.ok(tryStartGen(codexGenKey(key), g).ok);
  const ac = new AbortController();
  try {
    const ev = commandEvent({ qid: 'codex:t:1', sessionId: tid, requestId: 1, params: { command: 'rm -rf build', cwd: 'E:/w' } });
    const p = presentCard(ctx, { getGen: () => g, send: () => {}, signal: ac.signal }, { qid: 'codex:t:1', sessionId: tid, ev, kind: 'permission', questions: [{ header: '命令', question: '允许运行 rm -rf build？' }] });
    const [entry] = sessionQuestions.list(tid);
    assert.deepEqual(Object.keys(entry).sort(), ['agent', 'kind', 'ownerKey', 'qid', 'questions', 'ts'], '条目形状不变');
    assert.deepEqual(cardNeedOf(entry), { obj: 'rm -rf build', tool: 'commandExecution' });
    const [r] = codexCollabDriver.live(ctx);
    assert.deepEqual(r.need, { kind: 'permission', text: '允许运行 rm -rf build？', obj: 'rm -rf build', tool: 'commandExecution', id: 'codex:t:1' });
    ac.abort();
    await p;
    // 只能用户本人答的那张：带标记；卡号照给，行上由 normNeed 剥掉
    sessionQuestions.set(tid, { qid: 'c8', kind: 'permission', ownerKey: key, agent: 'codex', userOnly: true, questions: [{ question: '停下别的会话？' }], ts: 2 });
    assert.deepEqual(codexCollabDriver.live(ctx)[0].need, { kind: 'permission', text: '停下别的会话？', userOnly: true, id: 'c8' });
    sessionQuestions.clear();
    sessionQuestions.set(tid, { qid: 'c9', kind: 'question', ownerKey: key, agent: 'codex', questions: [{ question: '老卡' }], ts: 2 });
    assert.deepEqual(codexCollabDriver.live(ctx)[0].need, { kind: 'question', text: '老卡', id: 'c9' });
  } finally { clearCurrentGenIfMatches(codexGenKey(key), g); sessionQuestions.clear(); }
});

test('S8：转来消息开的轮——codex.run 带 relaySource、userText 换成正文摘要；用户自己发的、CI 事件照旧', () => {
  assert.equal(RELAY_NOTE, RELAY_NOTE_SRC, 'deliver.mjs 接着导出同一句原文');
  const env = messageBlock({ from: 'claude-sid-1', fromName: '规划', fromTitle: '修构建', relation: 'peer', fromAgent: 'claude', text: '请把 **src/a.js** 的测试跑一遍，\n结果回给我。', call: 'call_abcdefgh' }, 'n1', 'codex') + '\n' + hintFor('claude-sid-1');
  const relayText = `${RELAY_NOTE}\n\n${env}`;
  assert.equal(relayDigest(relayText), '请把 src/a.js 的测试跑一遍， 结果回给我。');
  const got = [];
  const off = busTap((k, o) => { if (k === 'u:cx8' && o.type === 'codex.run') got.push(o); });
  try {
    const ctx = { key: 'u:cx8' };
    const relayGen = { sessionId: 's1', done: false, startedAt: 5, userText: relayText, source: 'chat', accountId: 'a' };
    publishRun(ctx, relayGen);
    assert.equal(got[0].userText, '请把 src/a.js 的测试跑一遍， 结果回给我。');
    assert.equal(got[0].source, 'chat', 'source 这个键原样（字符串）');
    assert.equal(got[0].relaySource.agent, 'claude');
    assert.equal(got[0].relaySource.sessionId, 'claude-sid-1');
    assert.equal(got[0].relaySource.title, '修构建');
    assert.equal(got[0].relaySource.kind, 'message');
    assert.equal(relayOfGen(relayGen), relayOfGen(relayGen), '同一轮缓存');
    const own = { sessionId: 's2', done: false, startedAt: 6, userText: '帮我跑测试' + 'x'.repeat(300) };
    publishRun(ctx, own);
    assert.equal(got[1].userText, ('帮我跑测试' + 'x'.repeat(300)).slice(0, 200));
    assert.ok(!('relaySource' in got[1]));
    const ci = { sessionId: 's3', done: true, startedAt: 7, userText: `${RELAY_NOTE}\n\n<ci-monitor-event pr="1">检查失败</ci-monitor-event>` };
    publishRun(ctx, ci);
    assert.equal(got[2].userText, ci.userText.slice(0, 200), 'CI 事件不是会话信封：照旧');
    assert.ok(!('relaySource' in got[2]));
    assert.deepEqual(Object.keys(got[1]), ['type', 'sessionId', 'live', 'startedAt', 'userText', 'source', 'accountId'], '用户自己的轮：事件形状与原来逐字相同');
  } finally { off(); }
});

test('收工通知的标题：人发的轮取消息第一行；转来的轮用这条线程自己的标题（会话树里起的 → 问驱动），不再剥成空的退回「Codex」', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { noticeCodexEnd } = await import('./agents/codex/notices.mjs');
  const { recentNotices } = await import('@bridge/core/runtime/notices.mjs');
  const F = await import('@bridge/core/runtime/session-family.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-notice-'));
  const ctx = { key: 'u:cxn-' + Date.now().toString(36), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude', 'codex'] };
  const P = 'aaaaaaaa-0000-4000-8000-0000000000c1';   // Claude 父会话
  const KID = '01999999-0000-7000-8000-0000000000c2'; // Codex 线程（P 派出来的）
  const PEER = '01999999-0000-7000-8000-0000000000c3'; // Codex 线程（不在会话树里）
  const env = messageBlock({ from: P, fromName: '', fromTitle: '规划', relation: 'parent', fromAgent: 'claude', text: '请跑一遍测试', call: 'call_abcdefgh' }, 'n1', 'codex');
  const relayText = `${RELAY_NOTE}\n\n${env}`;
  const done = (sessionId, userText) => ({ sessionId, userText, events: [{ type: 'done', result: '跑完了，全部通过' }] });
  const last = () => recentNotices(ctx.key).at(-1);
  F._setDriverForTest('codex', { agent: 'codex', label: 'Codex', live: () => [], caps: { steer: true }, available: () => true, state: () => 'idle', title: (_c, sid) => (sid === PEER ? '线程自己的标题' : ''), report: () => '' });
  try {
    // 人发的轮：照旧取第一行
    noticeCodexEnd(ctx, done(KID, '帮我看一下这个报错\n第二行'));
    assert.deepEqual([last().title, last().agent, last().kind, last().body], ['帮我看一下这个报错', 'codex', 'done', '跑完了，全部通过']);
    // 转来的轮、在会话树里：用派它的那一方起的标题
    F.addLink(ctx, KID, { parent: P, title: '验收：Claude → Codex', name: 'accept-codex', agent: 'codex' });
    noticeCodexEnd(ctx, done(KID, relayText));
    assert.equal(last().title, '验收：Claude → Codex');
    // 转来的轮、不在会话树里：问驱动要线程自己的标题（异步，晚一拍发）
    const n = recentNotices(ctx.key).length;
    noticeCodexEnd(ctx, done(PEER, relayText));
    for (let i = 0; i < 50 && recentNotices(ctx.key).length === n; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(recentNotices(ctx.key).length, n + 1, '照发');
    assert.equal(last().title, '线程自己的标题');
    // 被停下的、认领的轮照旧不发
    noticeCodexEnd(ctx, { sessionId: KID, userText: relayText, events: [{ type: 'interrupted' }] });
    noticeCodexEnd(ctx, { sessionId: KID, userText: relayText, events: [{ type: 'done', result: 'x', adopted: true }] });
    assert.equal(recentNotices(ctx.key).length, n + 1);
  } finally { F._setDriverForTest('codex', null); F._resetFamily(); try { rmSync(dir, { recursive: true, force: true }); } catch {} }
});
