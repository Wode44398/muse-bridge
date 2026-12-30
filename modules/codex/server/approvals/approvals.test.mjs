import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { handleAnswer, pendingQuestions, sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { INTERNAL_IDENTITY } from '@bridge/core/runtime/identity.mjs';
import { AppServerClient } from '../runtime/client.mjs';
import { approvalHandler, askTool, homeFeatureLines, homeFeatures } from './index.mjs';
import { _resetToolGrants, askToolCard } from './bridge.mjs';
import { qidOf, UNATTENDED_WAIT_MS } from './cards.mjs';
import * as E from './events.mjs';

const ADMIN = { kind: 'admin', key: 'admin' };
const TID = 'thread-1';

// 一轮的替身：gen（会话 id、停止信号、收尾 Promise）+ 事件收集
function fakeTurn({ ctx = ADMIN, unattended, approvalPolicy = 'on-request', cwd } = {}) {
  let settle;
  const gen = {
    sessionId: TID, cwd, approvalPolicy, events: [], abort: new AbortController(),
    settled: new Promise((r) => { settle = r; }),
  };
  const events = [];
  const send = (ev) => { events.push(ev); gen.events.push(ev); };
  const handler = approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal, ...(unattended !== undefined ? { unattended } : {}) });
  return { ctx, gen, events, send, handler, finish: () => settle() };
}

const tick = () => new Promise((r) => setImmediate(r));
async function cardFor(events, type, qid) {
  for (let i = 0; i < 50; i++) {
    const ev = events.find((e) => e.type === type && (!qid || e.qid === qid));
    if (ev) return ev;
    await tick();
  }
  throw new Error('没等到 ' + type);
}
function answer(qid, value) {
  const entry = pendingQuestions.get(qid);
  assert.ok(entry, '应有待答的卡 ' + qid);
  entry.settle(value);
}

const commandReq = (id, extra = {}) => ({
  id, method: 'item/commandExecution/requestApproval',
  params: {
    kind: 'command', threadId: TID, turnId: 'turn-1', itemId: 'call_' + id,
    command: '"powershell.exe" -Command \'Set-Content -Path a.txt -Value v1\'', cwd: 'C:\\work',
    commandActions: [{ type: 'unknown', command: 'Set-Content -Path a.txt -Value v1' }],
    proposedExecpolicyAmendment: ['Set-Content', '-Path', 'a.txt'],
    availableDecisions: ['accept', 'cancel'],
    ...extra,
  },
});

test('命令审批：卡片形状、待回答点，各档答复映射成 Codex 的 decision', async () => {
  const cases = [
    [{ decision: 'once' }, { decision: 'accept' }, 'once'],
    [{ decision: 'always' }, { decision: 'acceptForSession' }, 'always'],
    [{ decision: 'rule' }, { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['Set-Content', '-Path', 'a.txt'] } } }, 'rule'],
    [{ decision: 'deny' }, { decision: 'decline' }, 'deny'],
    [{ cancelled: true }, { decision: 'cancel' }, 'cancelled'],
    [{ decision: 'whatever' }, { decision: 'decline' }, 'deny'],
  ];
  for (const [ans, want, shown] of cases) {
    const t = fakeTurn();
    const pending = t.handler(commandReq(7));
    const card = await cardFor(t.events, 'perm_request');
    assert.equal(card.qid, qidOf(TID, 7));
    assert.equal(card.qid, 'codex:thread-1:7');
    assert.equal(card.sessionId, TID);
    assert.equal(card.toolUseId, 'call_7');
    assert.equal(card.preview.kind, 'command');
    assert.match(card.preview.command, /Set-Content/);
    assert.equal(card.preview.cwd, 'C:\\work');
    assert.equal(card.canAlways, true);
    assert.deepEqual(card.codex.proposedRule, ['Set-Content', '-Path', 'a.txt']);
    assert.equal(card.codex.canRule, true);
    assert.ok(sessionQuestions.hasFor(TID, 'admin'), '会话应亮待回答点');
    answer(card.qid, ans);
    assert.deepEqual(await pending, { result: want });
    const done = t.events.find((e) => e.type === 'perm_answer');
    assert.equal(done.qid, card.qid);
    assert.equal(done.decision, shown);
    assert.equal(sessionQuestions.hasFor(TID, 'admin'), false);
    assert.equal(pendingQuestions.has(card.qid), false);
  }
});

test('命令审批：成员拿不到「以后这类命令都允许」，选了也只放行这一次', async () => {
  const member = { kind: 'user', key: 'u:bob', cwd: os.tmpdir() };
  const t = fakeTurn({ ctx: member });
  const pending = t.handler(commandReq(1, { cwd: os.tmpdir() }));
  const card = await cardFor(t.events, 'perm_request');
  assert.equal(card.codex.canRule, false);
  assert.ok(sessionQuestions.hasFor(TID, 'u:bob'));
  assert.equal(sessionQuestions.hasFor(TID, 'admin'), false, '别人的卡不该给 admin 看');
  answer(card.qid, { decision: 'rule' });
  assert.deepEqual(await pending, { result: { decision: 'accept' } });
});

test('命令审批：成员的命令工作目录不在工作空间内，不弹卡直接拒', async () => {
  const member = { kind: 'user', key: 'u:bob', cwd: os.tmpdir() };
  const t = fakeTurn({ ctx: member });
  const r = await t.handler(commandReq(2, { cwd: path.parse(os.tmpdir()).root + 'Windows' }));
  assert.deepEqual(r, { result: { decision: 'decline' } });
  assert.equal(t.events.some((e) => e.type === 'perm_request'), false);
  assert.ok(t.events.some((e) => e.type === 'warning'));
});

test('改文件审批：diff 取自同 itemId 的 item/started；没接通知时退回事件缓冲', async () => {
  const t = fakeTurn();
  const changes = [
    { path: 'C:\\work\\fa.txt', kind: { type: 'add' }, diff: 'hi\n' },
    { path: 'C:\\work\\b.txt', kind: { type: 'update', move_path: 'C:\\work\\c.txt' }, diff: '@@\n-a\n+b\n' },
  ];
  t.handler.onNotification('item/started', { threadId: TID, turnId: 'turn-1', item: { type: 'fileChange', id: 'call_a_1', changes, status: 'inProgress' } });
  const pending = t.handler({ id: 3, method: 'item/fileChange/requestApproval', params: { threadId: TID, turnId: 'turn-1', itemId: 'call_a_1', reason: null, grantRoot: null } });
  const card = await cardFor(t.events, 'perm_request');
  assert.equal(card.preview.kind, 'edit');
  assert.deepEqual(card.preview.files, [
    { path: 'C:\\work\\fa.txt', kind: 'add', diff: 'hi\n' },
    { path: 'C:\\work\\b.txt', kind: 'update', movePath: 'C:\\work\\c.txt', diff: '@@\n-a\n+b\n' },
  ]);
  answer(card.qid, { decision: 'always' });
  assert.deepEqual(await pending, { result: { decision: 'acceptForSession' } });

  const t2 = fakeTurn();
  t2.send({ type: 'tool', tool: { kind: 'file_change', id: 'call_b_1', status: 'inProgress', changes: [changes[0]] } });
  const p2 = t2.handler({ id: 4, method: 'item/fileChange/requestApproval', params: { threadId: TID, itemId: 'call_b_1' } });
  const c2 = await cardFor(t2.events, 'perm_request');
  assert.equal(c2.preview.files.length, 1);
  answer(c2.qid, { decision: 'deny' });
  assert.deepEqual(await p2, { result: { decision: 'decline' } });
});

test('成员的改文件 / 权限申请越出工作空间：不弹卡直接拒，并留一句原因', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-fence-'));
  const ws = path.join(root, 'ws');
  mkdirSync(ws);
  try {
    const member = { kind: 'user', key: 'u:amy', cwd: ws };
    const t = fakeTurn({ ctx: member, cwd: ws });
    t.handler.onNotification('item/started', { threadId: TID, item: { type: 'fileChange', id: 'x1', changes: [{ path: path.join(root, 'outside.txt'), kind: { type: 'add' }, diff: 'x' }] } });
    assert.deepEqual(await t.handler({ id: 1, method: 'item/fileChange/requestApproval', params: { threadId: TID, itemId: 'x1' } }), { result: { decision: 'decline' } });
    // 看不到改什么：成员一律拒
    assert.deepEqual(await t.handler({ id: 2, method: 'item/fileChange/requestApproval', params: { threadId: TID, itemId: 'nope' } }), { result: { decision: 'decline' } });
    const perm = { network: null, fileSystem: { read: null, write: [path.join(root, 'elsewhere')], entries: [] } };
    assert.deepEqual(await t.handler({ id: 3, method: 'item/permissions/requestApproval', params: { threadId: TID, itemId: 'p', cwd: ws, permissions: perm } }), { result: { permissions: {}, scope: 'turn' } });
    assert.equal(t.events.filter((e) => e.type === 'perm_request').length, 0);
    assert.equal(t.events.filter((e) => e.type === 'warning').length, 3);

    // 工作空间里的（相对路径按 cwd 解析）照常弹卡
    t.handler.onNotification('item/started', { threadId: TID, item: { type: 'fileChange', id: 'x2', changes: [{ path: 'sub/new.txt', kind: { type: 'add' }, diff: 'y' }] } });
    const pending = t.handler({ id: 4, method: 'item/fileChange/requestApproval', params: { threadId: TID, itemId: 'x2' } });
    const card = await cardFor(t.events, 'perm_request');
    answer(card.qid, { decision: 'once' });
    assert.deepEqual(await pending, { result: { decision: 'accept' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('权限审批：once = 这一轮、always = 本会话，拒绝回空权限', async () => {
  const permissions = { network: { enabled: true }, fileSystem: { read: null, write: ['C:\\out'], entries: [{ path: { type: 'path', path: 'C:\\out' }, access: 'write' }] } };
  for (const [ans, want] of [
    [{ decision: 'once' }, { permissions, scope: 'turn' }],
    [{ decision: 'always' }, { permissions, scope: 'session' }],
    [{ decision: 'deny' }, { permissions: {}, scope: 'turn' }],
    [{ cancelled: true }, { permissions: {}, scope: 'turn' }],
  ]) {
    const t = fakeTurn();
    const pending = t.handler({ id: 5, method: 'item/permissions/requestApproval', params: { threadId: TID, turnId: 't', itemId: 'call_p1', cwd: 'C:\\w', reason: 'need to write outside', permissions } });
    const card = await cardFor(t.events, 'perm_request');
    assert.equal(card.preview.kind, 'fields');
    assert.deepEqual(card.preview.network, { enabled: true });
    assert.ok(card.preview.fields.some(([k]) => k === 'write'));
    assert.equal(card.reason, 'need to write outside');
    answer(card.qid, ans);
    assert.deepEqual(await pending, { result: want });
  }
});

test('request_user_input：与 AskUserQuestion 同形的提问；另写的记成 user_note；取消回空答', async () => {
  const params = {
    threadId: TID, turnId: 't', itemId: 'call_ui1', isBlocking: true,
    questions: [
      { id: 'pick_db', header: 'DB', question: 'Which database?', isOther: true, isSecret: false, options: [{ label: 'Postgres (Recommended)', description: 'robust' }, { label: 'SQLite', description: 'simple' }] },
      { id: 'name', header: 'Name', question: 'Project name?', isOther: true, isSecret: true, options: [{ label: 'alpha', description: 'a' }] },
      { id: 'skip', header: 'Skip', question: '不答这题', isOther: false, isSecret: false, options: [{ label: 'x', description: '' }] },
    ],
  };
  const t = fakeTurn();
  const pending = t.handler({ id: 0, method: 'item/tool/requestUserInput', params });
  const q = await cardFor(t.events, 'question');
  assert.equal(q.qid, 'codex:thread-1:0');
  assert.deepEqual(q.questions[0], { id: 'pick_db', header: 'DB', question: 'Which database?', options: [{ label: 'Postgres (Recommended)', description: 'robust' }, { label: 'SQLite', description: 'simple' }], multiSelect: false, isOther: true, isSecret: false });
  assert.equal(q.questions[1].isSecret, true);
  assert.equal(sessionQuestions.list(TID).find((e) => e.qid === q.qid)?.kind, 'question');
  answer(q.qid, { answers: [{ selected: ['SQLite'] }, { selected: [], custom: 'my-proj' }, { selected: [] }] });
  assert.deepEqual(await pending, { result: { answers: { pick_db: { answers: ['SQLite'] }, name: { answers: ['user_note: my-proj'] } } } });
  const a = t.events.find((e) => e.type === 'answer');
  assert.equal(a.qid, q.qid);
  assert.equal(a.cancelled, false);
  assert.equal(a.answers.length, 3);

  const t2 = fakeTurn();
  const p2 = t2.handler({ id: 1, method: 'item/tool/requestUserInput', params });
  const q2 = await cardFor(t2.events, 'question');
  answer(q2.qid, { cancelled: true });
  assert.deepEqual(await p2, { result: { answers: {} } });
  assert.equal(t2.events.find((e) => e.type === 'answer').cancelled, true);
});

const mcpApproval = (id) => ({
  id, method: 'mcpServer/elicitation/request',
  params: {
    threadId: TID, turnId: 't', serverName: 'elic', mode: 'form',
    _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_name: 'plain', tool_description: 'Plain tool', tool_params: { x: 'y' }, tool_params_display: [] },
    message: 'Allow the elic MCP server to run tool "plain"?', requestedSchema: { type: 'object', properties: {} },
  },
});

test('MCP 工具审批：once / 本会话允许（_meta.persist:session）/ 拒绝 / 取消', async () => {
  for (const [ans, want] of [
    [{ decision: 'once' }, { action: 'accept', content: null, _meta: null }],
    [{ decision: 'always' }, { action: 'accept', content: null, _meta: { persist: 'session' } }],
    [{ decision: 'deny' }, { action: 'decline', content: null, _meta: null }],
    [{ cancelled: true }, { action: 'cancel', content: null, _meta: null }],
  ]) {
    const t = fakeTurn();
    const pending = t.handler(mcpApproval(2));
    const card = await cardFor(t.events, 'perm_request');
    assert.equal(card.preview.kind, 'mcp');
    assert.equal(card.preview.server, 'elic');
    assert.equal(card.preview.tool, 'plain');
    assert.deepEqual(card.preview.params, { x: 'y' });
    assert.deepEqual(card.mcp, { server: 'elic', tool: 'plain', own: false });
    assert.equal(card.tool, 'mcp__elic__plain');
    assert.equal(card.canAlways, true);
    answer(card.qid, ans);
    assert.deepEqual(await pending, { result: want });
  }
});

test('MCP 表单：枚举→选项、字符串→自由输入、布尔与数字换回原类型；全空按拒绝；URL 模式问办完没有', async () => {
  const params = {
    threadId: TID, turnId: 't', serverName: 'elic', mode: 'form', _meta: null, message: 'Pick a color',
    requestedSchema: {
      type: 'object', required: ['color'],
      properties: {
        color: { type: 'string', title: 'Color', enum: ['red', 'blue'] },
        note: { type: 'string', title: 'Note' },
        ok: { type: 'boolean', title: 'OK?' },
        n: { type: 'integer', title: 'Count', default: 3 },
        tags: { type: 'array', items: { type: 'string', enum: ['a', 'b', 'c'] } },
      },
    },
  };
  const t = fakeTurn();
  const pending = t.handler({ id: 3, method: 'mcpServer/elicitation/request', params });
  const q = await cardFor(t.events, 'question');
  assert.equal(q.message, 'Pick a color');
  assert.equal(q.codex.source, 'mcp_form');
  assert.deepEqual(q.questions.map((x) => [x.id, x.options.map((o) => o.label), x.isOther, x.multiSelect, x.optional]), [
    ['color', ['red', 'blue'], false, false, false],
    ['note', [], true, false, true],
    ['ok', ['是', '否'], false, false, true],
    ['n', [], true, false, true],
    ['tags', ['a', 'b', 'c'], false, true, true],
  ]);
  answer(q.qid, { answers: [{ selected: ['blue'] }, { custom: 'hi' }, { selected: ['否'] }, { custom: '7.9' }, { selected: ['a', 'c'] }] });
  assert.deepEqual(await pending, { result: { action: 'accept', content: { color: 'blue', note: 'hi', ok: false, n: 7, tags: ['a', 'c'] }, _meta: null } });

  const t2 = fakeTurn();
  const p2 = t2.handler({ id: 4, method: 'mcpServer/elicitation/request', params });
  answer((await cardFor(t2.events, 'question')).qid, { answers: [] });
  assert.deepEqual(await p2, { result: { action: 'decline', content: null, _meta: null } });

  const t3 = fakeTurn();
  const p3 = t3.handler({ id: 5, method: 'mcpServer/elicitation/request', params: { threadId: TID, serverName: 'elic', mode: 'url', message: 'Open this URL to authorize', url: 'https://example.com/a', elicitationId: 'el-1', _meta: null } });
  const q3 = await cardFor(t3.events, 'question');
  assert.equal(q3.url, 'https://example.com/a');
  assert.equal(q3.codex.source, 'mcp_url');
  answer(q3.qid, { answers: [{ selected: [q3.questions[0].options[0].label] }] });
  assert.deepEqual(await p3, { result: { action: 'accept', content: null, _meta: null } });

  const t4 = fakeTurn();
  const p4 = t4.handler({ id: 6, method: 'mcpServer/elicitation/request', params: { ...params, requestedSchema: { type: 'object', properties: {} } } });
  const q4 = await cardFor(t4.events, 'question');
  answer(q4.qid, { cancelled: true });
  assert.deepEqual(await p4, { result: { action: 'cancel', content: null, _meta: null } });
});

test('serverRequest/resolved：卡片收掉（perm_answer by:codex），待回答点熄灭', async () => {
  const t = fakeTurn();
  const pending = t.handler(commandReq(9));
  const card = await cardFor(t.events, 'perm_request');
  // 别的请求 id 的 resolved 不动这张卡
  t.handler.onNotification('serverRequest/resolved', { threadId: TID, requestId: 8 });
  await tick();
  assert.ok(pendingQuestions.has(card.qid));
  t.handler.onNotification('serverRequest/resolved', { threadId: TID, requestId: 9 });
  assert.deepEqual(await pending, { result: { decision: 'cancel' } });
  const done = t.events.find((e) => e.type === 'perm_answer');
  assert.deepEqual([done.decision, done.by], ['cancelled', 'codex']);
  assert.equal(sessionQuestions.hasFor(TID, 'admin'), false);
});

test('这一轮被停止：挂着的审批与提问都收掉，审批回 cancel、提问回空答', async () => {
  const t = fakeTurn();
  const p1 = t.handler(commandReq(1));
  const p2 = t.handler({ id: 2, method: 'item/tool/requestUserInput', params: { threadId: TID, questions: [{ id: 'q', header: 'h', question: 'q?', options: [] }] } });
  await cardFor(t.events, 'perm_request');
  await cardFor(t.events, 'question');
  t.gen.abort.abort();
  assert.deepEqual(await p1, { result: { decision: 'cancel' } });
  assert.deepEqual(await p2, { result: { answers: {} } });
  assert.equal(t.events.find((e) => e.type === 'perm_answer').by, 'abort');
  assert.equal(t.events.find((e) => e.type === 'answer').by, 'abort');
  assert.equal(sessionQuestions.hasFor(TID, 'admin'), false);
  // 停了之后再来的请求不再发卡
  const before = t.events.length;
  assert.deepEqual(await t.handler(commandReq(3)), { result: { decision: 'cancel' } });
  assert.equal(t.events.filter((e) => e.type === 'perm_request').length, 1);
  assert.ok(t.events.length - before <= 1);
});

test('这一轮收尾时还挂着的卡（没走停止信号）一并收掉', async () => {
  const t = fakeTurn();
  const pending = t.handler(mcpApproval(4));
  await cardFor(t.events, 'perm_request');
  t.finish();
  assert.deepEqual(await pending, { result: { action: 'cancel', content: null, _meta: null } });
  assert.equal(t.events.find((e) => e.type === 'perm_answer').by, 'closed');
});

test('无人值守：30 分钟没人答 → 回 decline 并中断这一轮；交互轮不设超时', async (tt) => {
  tt.mock.timers.enable({ apis: ['setTimeout'] });
  const t = fakeTurn({ unattended: true });
  const pending = t.handler(commandReq(1));
  const card = await cardFor(t.events, 'perm_request');
  tt.mock.timers.tick(UNATTENDED_WAIT_MS - 1);
  await tick();
  assert.ok(pendingQuestions.has(card.qid));
  tt.mock.timers.tick(1);
  assert.deepEqual(await pending, { result: { decision: 'decline' } });
  assert.equal(t.gen.abort.signal.aborted, true, '应中断这一轮');
  assert.equal(t.events.find((e) => e.type === 'perm_answer').by, 'timeout');

  const t2 = fakeTurn({ unattended: true });
  const p2 = t2.handler({ id: 2, method: 'item/tool/requestUserInput', params: { threadId: TID, questions: [{ id: 'q', header: 'h', question: 'q?', options: [] }] } });
  await cardFor(t2.events, 'question');
  tt.mock.timers.tick(UNATTENDED_WAIT_MS);
  assert.deepEqual(await p2, { result: { answers: {} } });

  const t3 = fakeTurn();
  const p3 = t3.handler(commandReq(3));
  const c3 = await cardFor(t3.events, 'perm_request');
  tt.mock.timers.tick(UNATTENDED_WAIT_MS * 10);
  await tick();
  assert.ok(pendingQuestions.has(c3.qid), '交互轮的卡不该超时');
  answer(c3.qid, { decision: 'once' });
  assert.deepEqual(await p3, { result: { decision: 'accept' } });
});

test('不归审批桥管的请求交给下一级', () => {
  const t = fakeTurn();
  for (const method of ['item/tool/call', 'currentTime/read', 'attestation/generate', 'execCommandApproval']) {
    assert.equal(t.handler({ id: 1, method, params: { threadId: TID } }), undefined, method);
  }
  assert.equal(t.events.length, 0);
});

test('经协议客户端分发：回复按 {result} 原样写回 Codex；这一轮摘掉后晚到的 resolved 也能收卡', async () => {
  const client = new AppServerClient();
  const writes = [];
  client.proc = { pid: 1, stdin: { writable: true, write: (line) => writes.push(JSON.parse(line)), end() {} }, kill() {} };
  try {
    const t = fakeTurn();
    client.setThreadRequestHandler(TID, () => undefined);
    client.setThreadRequestHandler(TID, t.handler);
    client._handleLine(JSON.stringify(commandReq(11)));
    const card = await cardFor(t.events, 'perm_request');
    answer(card.qid, { decision: 'always' });
    for (let i = 0; i < 20 && !writes.length; i++) await tick();
    assert.deepEqual(writes, [{ id: 11, result: { decision: 'acceptForSession' } }]);
    // 处理器不接手的方法照旧落到安全默认
    client._handleLine(JSON.stringify({ id: 12, method: 'item/tool/call', params: { threadId: TID } }));
    await tick();
    assert.equal(writes.at(-1).id, 12);
    assert.equal(writes.at(-1).result.success, false);
    // 没有在跑的轮（client.turns 为空），resolved 只经线程订阅到达
    client._handleLine(JSON.stringify(commandReq(13)));
    const c13 = await cardFor(t.events, 'perm_request', qidOf(TID, 13));
    client._handleLine(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: TID, requestId: 13 } }));
    for (let i = 0; i < 20 && writes.at(-1).id !== 13; i++) await tick();
    assert.deepEqual(writes.at(-1), { id: 13, result: { decision: 'cancel' } });
    assert.equal(t.events.find((e) => e.type === 'perm_answer' && e.qid === c13.qid).by, 'codex');
    assert.equal(client.threadSubscribers.has(TID), false, '卡收完应退订');
  } finally { client.proc = null; }
});

test('POST /api/answer 原样把 decision 交给 Codex 的卡；别人的身份答不了', async () => {
  const t = fakeTurn();
  const pending = t.handler(commandReq(21));
  const card = await cardFor(t.events, 'perm_request');
  const call = async (identity, body) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.headers = {};
    const res = { code: 0, writeHead(c) { this.code = c; }, end() {} };
    await handleAnswer(req, res, { identify: () => identity });
    return res.code;
  };
  assert.equal(await call({ kind: 'user', user: 'eve', tier: 'user' }, { qid: card.qid, decision: 'once' }), 403);
  assert.ok(pendingQuestions.has(card.qid));
  assert.equal(await call({ kind: 'admin' }, { qid: card.qid, decision: 'always' }), 200);
  assert.deepEqual(await pending, { result: { decision: 'acceptForSession' } });
});

test('工具中枢的审批卡：preview.kind:tool；「始终允许」按会话记住 namespace + tool；策略 never 直接放行', async () => {
  _resetToolGrants();
  const t = fakeTurn();
  const o = { getGen: () => t.gen, send: t.send, signal: t.gen.abort.signal };
  const req = { namespace: 'bridge_terminal', tool: 'terminal', args: { command: 'ls' }, title: '在终端运行 ls' };
  const p1 = askToolCard(ADMIN, o, req);
  const card = await cardFor(t.events, 'perm_request');
  assert.equal(card.preview.kind, 'tool');
  assert.equal(card.preview.namespace, 'bridge_terminal');
  assert.equal(card.preview.tool, 'terminal');
  assert.deepEqual(card.preview.fields, [['command', 'ls']]);
  assert.equal(card.tool, 'bridge_terminal.terminal');
  assert.equal(card.title, '在终端运行 ls');
  assert.match(card.qid, /^codex:thread-1:local-/);
  answer(card.qid, { decision: 'always' });
  assert.equal(await p1, 'always');
  // 同一会话不再问
  assert.equal(await askToolCard(ADMIN, o, req), 'always');
  assert.equal(t.events.filter((e) => e.type === 'perm_request').length, 1);
  // 别的工具、别的会话照样问
  const p2 = askToolCard(ADMIN, o, { ...req, tool: 'other', requestId: 31, callId: 'call_x' });
  const c2 = await cardFor(t.events, 'perm_request', 'codex:thread-1:31');
  assert.equal(c2.toolUseId, 'call_x');
  answer(c2.qid, { decision: 'deny' });
  assert.equal(await p2, 'deny');
  const other = fakeTurn();
  other.gen.sessionId = 'thread-2';
  const p3 = askToolCard(ADMIN, { getGen: () => other.gen, send: other.send, signal: other.gen.abort.signal }, req);
  const c3 = await cardFor(other.events, 'perm_request');
  other.gen.abort.abort();
  assert.equal(await p3, 'cancelled');
  assert.equal(other.events.find((e) => e.qid === c3.qid && e.type === 'perm_answer').by, 'abort');
  // 带 requestId 的卡随 Codex 了结那条请求收掉
  const p4 = askToolCard(ADMIN, o, { ...req, tool: 'third', requestId: 32 });
  await cardFor(t.events, 'perm_request', 'codex:thread-1:32');
  t.handler.onNotification('serverRequest/resolved', { threadId: TID, requestId: 32 });
  assert.equal(await p4, 'cancelled');

  const never = fakeTurn({ approvalPolicy: 'never' });
  assert.equal(await askTool(ADMIN, { getGen: () => never.gen, send: never.send, signal: never.gen.abort.signal }, req), 'once');
  assert.equal(never.events.length, 0);
  _resetToolGrants();
});

test('用户同意卡（userOnly）：卡面与待回答条目都标上、不给「始终允许」；字段行按给的顺序；用户照常能答', async () => {
  _resetToolGrants();
  const t = fakeTurn();
  const o = { getGen: () => t.gen, send: t.send, signal: t.gen.abort.signal };
  const fields = [['工具', 'configure_session'], ['settings.permission_mode', 'full'], ['zzz', 'x'.repeat(50)]];
  const p = askToolCard(ADMIN, o, { namespace: 'bridge_sessions', tool: 'configure_session', args: { zzz: 'x'.repeat(5000), settings: { permission_mode: 'full' } }, title: 't', detail: '工具: configure_session', strict: true, userOnly: true, fields });
  const card = await cardFor(t.events, 'perm_request');
  assert.equal(card.userOnly, true);
  assert.equal(card.canAlways, false);
  assert.deepEqual(card.preview.fields.slice(0, 2), [['工具', 'configure_session'], ['settings.permission_mode', 'full']]);
  assert.equal(sessionQuestions.list(TID).find((e) => e.qid === card.qid)?.userOnly, true);
  answer(card.qid, { decision: 'once' });
  assert.equal(await p, 'once');
  _resetToolGrants();
});

test('会话 id 还没有时（会话表里登记不上）：同意卡靠待答条目自己的标记拦住助手，本人照常能答；普通工具卡助手照样能答', async () => {
  _resetToolGrants();
  const t = fakeTurn();
  t.gen.sessionId = null;
  const o = { getGen: () => t.gen, send: t.send, signal: t.gen.abort.signal };
  const call = async (body, inner) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.headers = {};
    if (inner) req[INTERNAL_IDENTITY] = { kind: 'admin', user: null };
    const res = { code: 0, body: '', writeHead(c) { this.code = c; }, end(s) { this.body = s || ''; } };
    await handleAnswer(req, res, { identify: () => ({ kind: 'admin' }) });
    return [res.code, JSON.parse(res.body || '{}').code];
  };
  const ask = (extra) => askToolCard(ADMIN, o, { namespace: 'bridge_sessions', tool: 'manage_session', args: {}, title: 't', detail: 'd', ...extra });

  const p = ask({ strict: true, userOnly: true });
  const card = await cardFor(t.events, 'perm_request');
  for (const decision of ['once', 'deny']) assert.deepEqual(await call({ qid: card.qid, decision }, true), [403, 'user_only'], decision);
  assert.ok(pendingQuestions.has(card.qid), '卡还在等');
  assert.equal((await call({ qid: card.qid, decision: 'once' }))[0], 200);
  assert.equal(await p, 'once');

  t.events.length = 0;
  const p2 = ask({ tool: 'third' });
  const plain = await cardFor(t.events, 'perm_request');
  assert.equal((await call({ qid: plain.qid, decision: 'once' }, true))[0], 200);
  assert.equal(await p2, 'once');
  _resetToolGrants();
});

test('home 的特性开关：默认打开默认模式下的 request_user_input', () => {
  assert.deepEqual(homeFeatures(), { default_mode_request_user_input: true });
  assert.deepEqual(homeFeatures({ userInputInDefaultMode: false }), { default_mode_request_user_input: false });
  assert.deepEqual(homeFeatureLines(), ['default_mode_request_user_input = true']);
});

test('通知里的命令去掉 powershell / bash 包装，只留真正要跑的那句', () => {
  assert.equal(E.shownCommand(String.raw`"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe" -Command 'Set-Content -Path probe.txt -Value hi'`), 'Set-Content -Path probe.txt -Value hi');
  assert.equal(E.shownCommand("/bin/bash -lc 'npm test'"), 'npm test');
  assert.equal(E.shownCommand('npm run build'), 'npm run build');
});

test('设置里关着「敏感操作须本人批准」：同意卡照弹、照旧不给「始终允许」，只是不标「只能用户本人答」', async () => {
  const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');
  _resetToolGrants();
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'codex-own-'));
  setClaudeSettings({ ...ADMIN, dataDir }, { userOnlyCards: false });
  const t = fakeTurn();
  const o = { getGen: () => t.gen, send: t.send, signal: t.gen.abort.signal };
  const p = askToolCard({ ...ADMIN, dataDir }, o, { namespace: 'bridge_sessions', tool: 'manage_session', args: { action: 'delete' }, title: 't', strict: true, userOnly: true });
  const card = await cardFor(t.events, 'perm_request');
  assert.deepEqual(['userOnly' in card, card.canAlways], [false, false]);
  assert.equal('userOnly' in sessionQuestions.list(TID).find((e) => e.qid === card.qid), false);
  t.gen.abort.abort();
  await p;
  rmSync(dataDir, { recursive: true, force: true });
});
