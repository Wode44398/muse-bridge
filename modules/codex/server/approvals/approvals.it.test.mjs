// 审批桥的真进程集成测：临时 CODEX_HOME + 假 Responses 接口 + 真 app-server，卡片由测试代答（等同 POST /api/answer）。
// BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/approvals/approvals.it.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pendingQuestions, sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { codexInstalled } from '../runtime/binary.mjs';
import { startHarness } from '../testing/app-server-harness.mjs';
import { functionOutputs, mockCustomToolCall, mockFunctionCall, mockText, toolDefinition } from '../testing/mock-responses.mjs';
import { approvalHandler, homeFeatureLines } from './index.mjs';

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);
const TIMEOUT = 180_000;
const MODEL = 'mock-model';
const ADMIN = { kind: 'admin', key: 'admin' };
const MCP_FIXTURE = fileURLToPath(new URL('../testing/mcp-elicit-server.mjs', import.meta.url));

async function withHarness(options, fn) {
  const h = await startHarness(options);
  try { return await fn(h); } finally { await h.cleanup(); }
}

// 往 home 的 [features] 表里加几行（表已由 writeMockConfig 声明，TOML 不许再声明一次）；要在进程起来之前改
function addFeatures(home, lines) {
  const file = path.join(home, 'config.toml');
  const toml = readFileSync(file, 'utf8');
  assert.ok(toml.includes('[features]\n'));
  writeFileSync(file, toml.replace('[features]\n', '[features]\n' + lines.join('\n') + '\n'));
}

// 按用户消息里的 CASE:<名> 走剧本：第 k 步 = 这条消息之后已有 k 个工具结果
function scripted(cases) {
  return (body) => {
    const input = Array.isArray(body?.input) ? body.input : [];
    let at = -1;
    let name = '';
    for (let i = input.length - 1; i >= 0; i--) {
      const m = input[i]?.type === 'message' && input[i]?.role === 'user' ? JSON.stringify(input[i].content || '').match(/CASE:([\w-]+)/) : null;
      if (m) { at = i; name = m[1]; break; }
    }
    const steps = cases[name] || [];
    const outs = input.slice(at + 1).filter((x) => /_output$/.test(x?.type || '')).length;
    const step = steps[outs];
    if (!step) return { items: [mockText('done ' + name)] };
    return { items: [].concat(typeof step === 'function' ? step(body) : step) };
  };
}

// 服务端请求与回复的旁听（只记录，不改行为）
function spy(client) {
  const requests = [];
  const replies = [];
  const handle = client._handleServerRequest.bind(client);
  client._handleServerRequest = (m) => { requests.push(m); handle(m); };
  const respond = client.respond.bind(client);
  const respondError = client.respondError.bind(client);
  client.respond = (id, result) => { replies.push({ id, result }); return respond(id, result); };
  client.respondError = (id, error) => { replies.push({ id, error }); return respondError(id, error); };
  return { requests, replies };
}

/**
 * 跑一轮，卡片交给 onCard(ev, turn) 代答。返回这一轮的事件与结果；收尾（gen.settled）由调用方 finish()。
 */
async function cardTurn(h, { ctx = ADMIN, onCard = null, message, threadId, model = MODEL, sandbox = 'workspace-write', approvalPolicy = 'on-request', turn = null }) {
  let settle;
  const gen = { sessionId: threadId || null, cwd: h.workDir, approvalPolicy, events: [], abort: new AbortController(), settled: new Promise((r) => { settle = r; }) };
  const t = { gen, events: gen.events, finish: () => settle() };
  const send = (ev) => {
    gen.events.push(ev);
    if (onCard && (ev.type === 'perm_request' || ev.type === 'question')) setImmediate(() => { try { onCard(ev, t); } catch (e) { console.error(e); } });
  };
  const handler = approvalHandler(ctx, { getGen: () => gen, send, signal: gen.abort.signal });
  t.result = await h.client.runTurn({
    message, threadId, model, sandbox, approvalPolicy, cwd: h.workDir, turn, timeoutMs: 120_000,
    onSession: (id) => { gen.sessionId = id; },
    onTurnStarted: (id) => { gen.turnId = id; },
    onServerRequest: handler,
    onNotification: handler.onNotification,
    signal: gen.abort.signal,
  });
  return t;
}

const answer = (qid, value) => {
  const entry = pendingQuestions.get(qid);
  assert.ok(entry, '卡应还在等 ' + qid);
  entry.settle(value);
};
const cards = (t, type) => t.events.filter((e) => e.type === type);
const lastOutputs = (mock) => functionOutputs(mock.posts().at(-1)?.body);
const outputText = (o) => (typeof o?.output === 'string' ? o.output : JSON.stringify(o?.output));

async function until(check, ms = 30_000, what = '条件') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('等 ' + what + ' 超时');
}

const writeCmd = (file, id) => mockFunctionCall('exec_command', { cmd: `Set-Content -Path ${file} -Value v1` }, id);

test('命令审批：批准后真的执行；拒绝后不执行、模型收到拒绝；resolved 后待回答点熄灭', { skip, timeout: TIMEOUT }, () => withHarness({
  script: scripted({ accept: [writeCmd('accept.txt', 'call_acc')], decline: [writeCmd('decline.txt', 'call_dec')] }),
}, async (h) => {
  const s = spy(h.client);
  const t1 = await cardTurn(h, { message: 'CASE:accept', approvalPolicy: 'untrusted', onCard: (ev) => answer(ev.qid, { decision: 'once' }) });
  t1.finish();
  assert.equal(t1.result.status, 'completed', t1.result.errorMsg);
  const c1 = cards(t1, 'perm_request');
  assert.equal(c1.length, 1);
  assert.equal(c1[0].preview.kind, 'command');
  assert.match(c1[0].preview.command, /accept\.txt/);
  assert.equal(c1[0].qid, `codex:${t1.result.threadId}:${c1[0].codex.requestId}`);
  assert.ok(Array.isArray(c1[0].codex.proposedRule));
  assert.deepEqual(cards(t1, 'perm_answer').map((e) => e.decision), ['once']);
  assert.ok(existsSync(path.join(h.workDir, 'accept.txt')), '批准的命令应已执行');
  assert.deepEqual(s.replies.find((r) => r.id === c1[0].codex.requestId).result, { decision: 'accept' });
  assert.equal(sessionQuestions.has(t1.result.threadId), false);

  const t2 = await cardTurn(h, { message: 'CASE:decline', approvalPolicy: 'untrusted', onCard: (ev) => answer(ev.qid, { decision: 'deny' }) });
  t2.finish();
  assert.equal(t2.result.status, 'completed', t2.result.errorMsg);
  const c2 = cards(t2, 'perm_request');
  assert.equal(c2.length, 1);
  assert.deepEqual(s.replies.find((r) => r.id === c2[0].codex.requestId).result, { decision: 'decline' });
  assert.equal(existsSync(path.join(h.workDir, 'decline.txt')), false, '拒绝的命令不应执行');
  const out = lastOutputs(h.mock).find((o) => o.call_id === 'call_dec');
  assert.ok(out, '模型应收到这次调用的结果');
  assert.match(outputText(out), /reject|declin|denied|not approved|拒/i);
  assert.equal(h.client.serverRequests.size, 0, 'Codex 应已了结全部请求');
}));

test('改文件审批：卡片带上同 itemId 的 diff；批准后落盘', { skip, timeout: TIMEOUT }, () => withHarness({
  model: 'gpt-5.5',
  script: scripted({ patch: [mockCustomToolCall('apply_patch', '*** Begin Patch\n*** Add File: fa.txt\n+hi\n*** End Patch\n', 'call_patch')] }),
}, async (h) => {
  const s = spy(h.client);
  const t = await cardTurn(h, { message: 'CASE:patch', model: 'gpt-5.5', onCard: (ev) => answer(ev.qid, { decision: 'once' }) });
  t.finish();
  assert.equal(t.result.status, 'completed', t.result.errorMsg);
  const c = cards(t, 'perm_request');
  assert.equal(c.length, 1, '应弹一张改文件审批卡：' + JSON.stringify(s.requests.map((r) => r.method)));
  assert.equal(c[0].tool, 'fileChange');
  assert.equal(c[0].preview.kind, 'edit');
  assert.equal(c[0].preview.files.length, 1);
  assert.match(c[0].preview.files[0].path, /fa\.txt$/);
  assert.equal(c[0].preview.files[0].kind, 'add');
  assert.equal(c[0].preview.files[0].diff, 'hi\n');
  assert.deepEqual(s.replies.find((r) => r.id === c[0].codex.requestId).result, { decision: 'accept' });
  assert.equal(readFileSync(path.join(h.workDir, 'fa.txt'), 'utf8').replace(/\r\n/g, '\n'), 'hi\n');
}));

test('权限审批：本会话允许回 scope:session，原样还回申请的权限', { skip, timeout: TIMEOUT }, () => withHarness({}, async (h) => {
  // 申请的目录要等临时目录建好才知道，剧本在这里才定
  const outside = path.join(h.root, 'outside');
  mkdirSync(outside, { recursive: true });
  h.mock.setScript(scripted({ perm: [mockFunctionCall('request_permissions', { permissions: { file_system: { write: [outside] } }, reason: 'need to write outside' }, 'call_perm')] }));
  addFeatures(h.home, ['request_permissions_tool = true', 'exec_permission_approvals = true']);
  const s = spy(h.client);
  const t = await cardTurn(h, { message: 'CASE:perm', onCard: (ev) => answer(ev.qid, { decision: 'always' }) });
  t.finish();
  assert.equal(t.result.status, 'completed', t.result.errorMsg);
  const c = cards(t, 'perm_request');
  assert.equal(c.length, 1, JSON.stringify(s.requests.map((r) => r.method)));
  assert.equal(c[0].tool, 'permissions');
  assert.equal(c[0].preview.kind, 'fields');
  assert.equal(c[0].reason, 'need to write outside');
  assert.ok(c[0].preview.fields.some(([k, v]) => k === 'write' && v.toLowerCase().includes('outside')));
  const req = s.requests.find((r) => r.method === 'item/permissions/requestApproval');
  assert.deepEqual(s.replies.find((r) => r.id === req.id).result, { permissions: req.params.permissions, scope: 'session' });
}));

function userInputCall(body, callId) {
  const tool = toolDefinition(body, 'request_user_input');
  if (!tool) return mockText('没有 request_user_input 工具');
  const props = tool.parameters?.properties?.questions?.items?.properties || {};
  const question = { id: 'pick', header: '方案', question: '用哪种方案？', options: [{ label: 'A', description: '方案 A' }, { label: 'B', description: '方案 B' }] };
  for (const key of Object.keys(question)) if (!(key in props)) delete question[key];
  return mockFunctionCall('request_user_input', { questions: [question] }, callId);
}

test('提问：Plan 模式往返（选项 + 另写）；home 开了特性开关后默认模式也能问', { skip, timeout: TIMEOUT }, () => withHarness({
  script: scripted({ plan: [(b) => userInputCall(b, 'call_plan')], dflt: [(b) => userInputCall(b, 'call_dflt')] }),
}, async (h) => {
  addFeatures(h.home, homeFeatureLines());
  const s = spy(h.client);
  const t = await cardTurn(h, {
    message: 'CASE:plan', turn: { collaborationMode: { mode: 'plan', settings: { model: MODEL } } },
    onCard: (ev) => answer(ev.qid, { answers: [{ selected: ['B'], custom: '再加个缓存' }] }),
  });
  t.finish();
  assert.equal(t.result.status, 'completed', t.result.errorMsg);
  const q = cards(t, 'question');
  assert.equal(q.length, 1, JSON.stringify(s.requests.map((r) => r.method)));
  assert.equal(q[0].questions[0].question, '用哪种方案？');
  assert.deepEqual(q[0].questions[0].options.map((o) => o.label), ['A', 'B']);
  assert.equal(q[0].codex.source, 'request_user_input');
  const req = s.requests.find((r) => r.method === 'item/tool/requestUserInput');
  const qid = req.params.questions[0].id;
  assert.deepEqual(s.replies.find((r) => r.id === req.id).result, { answers: { [qid]: { answers: ['B', 'user_note: 再加个缓存'] } } });
  assert.match(outputText(lastOutputs(h.mock).find((o) => o.call_id === 'call_plan')), /user_note: 再加个缓存/);
  assert.equal(cards(t, 'answer')[0].cancelled, false);

  const t2 = await cardTurn(h, { message: 'CASE:dflt', onCard: (ev) => answer(ev.qid, { answers: [{ selected: ['A'] }] }) });
  t2.finish();
  assert.equal(t2.result.status, 'completed', t2.result.errorMsg);
  assert.equal(cards(t2, 'question').length, 1, '开了 default_mode_request_user_input，默认模式下也应有提问工具');
}));

function mcpCall(body, want, callId) {
  for (const tool of body?.tools || []) {
    if (tool.type === 'namespace' && /elic/.test(tool.name)) {
      const inner = (tool.tools || []).find((x) => x.name.endsWith(want));
      if (inner) return { ...mockFunctionCall(inner.name, {}, callId), namespace: tool.name };
    }
    if (tool.type === 'function' && /elic/.test(tool.name) && tool.name.endsWith(want)) return mockFunctionCall(tool.name, {}, callId);
  }
  return mockText('找不到 MCP 工具 ' + want + '：' + JSON.stringify((body?.tools || []).map((x) => x.name)));
}

test('MCP：工具审批 + 表单 elicitation 往返；「本会话允许」之后同一工具不再问', { skip, timeout: TIMEOUT }, () => withHarness({
  script: scripted({
    form: [(b) => mcpCall(b, 'ask', 'call_ask')],
    p1: [(b) => mcpCall(b, 'plain', 'call_p1')],
    p2: [(b) => mcpCall(b, 'plain', 'call_p2')],
  }),
  extraToml: ['[mcp_servers.elic]', `command = "${process.execPath.replace(/\\/g, '/')}"`, `args = ["${MCP_FIXTURE.replace(/\\/g, '/')}"]`, 'startup_timeout_sec = 20', ''].join('\n'),
}, async (h) => {
  const s = spy(h.client);
  const onCard = (ev) => {
    if (ev.type === 'perm_request') answer(ev.qid, { decision: 'once' });
    else answer(ev.qid, { answers: [{ selected: ['blue'] }, { custom: 'hi' }] });
  };
  const t = await cardTurn(h, { message: 'CASE:form', onCard });
  t.finish();
  assert.equal(t.result.status, 'completed', t.result.errorMsg);
  const perm = cards(t, 'perm_request');
  assert.equal(perm.length, 1, JSON.stringify(s.requests.map((r) => [r.method, r.params?._meta?.codex_approval_kind])));
  assert.equal(perm[0].preview.kind, 'mcp');
  assert.equal(perm[0].preview.server, 'elic');
  assert.equal(perm[0].preview.tool, 'ask');
  assert.equal(perm[0].canAlways, true);
  const q = cards(t, 'question');
  assert.equal(q.length, 1);
  assert.equal(q[0].codex.source, 'mcp_form');
  assert.deepEqual(q[0].questions.map((x) => x.id), ['color', 'note']);
  const out = outputText(lastOutputs(h.mock).find((o) => o.call_id === 'call_ask'));
  assert.match(out, /"action\\?":\\?"accept/);
  assert.match(out, /blue/);
  assert.match(out, /hi/);

  // 「本会话允许」：同一线程的下一轮再调同一工具，不应再来审批；也不该写进这个号的 config.toml
  const tomlBefore = readFileSync(path.join(h.home, 'config.toml'), 'utf8');
  const a = await cardTurn(h, { message: 'CASE:p1', onCard: (ev) => answer(ev.qid, { decision: 'always' }) });
  a.finish();
  assert.equal(readFileSync(path.join(h.home, 'config.toml'), 'utf8'), tomlBefore);
  assert.equal(a.result.status, 'completed', a.result.errorMsg);
  assert.equal(cards(a, 'perm_request').length, 1);
  const persistReq = s.requests.filter((r) => r.method === 'mcpServer/elicitation/request').at(-1);
  assert.deepEqual(s.replies.find((r) => r.id === persistReq.id).result, { action: 'accept', content: null, _meta: { persist: 'session' } });
  assert.match(outputText(lastOutputs(h.mock).find((o) => o.call_id === 'call_p1')), /plain ok/);
  const before = s.requests.length;
  const b = await cardTurn(h, { message: 'CASE:p2', threadId: a.result.threadId, onCard: (ev) => answer(ev.qid, { decision: 'deny' }) });
  b.finish();
  assert.equal(b.result.status, 'completed', b.result.errorMsg);
  assert.equal(s.requests.slice(before).filter((r) => r.method === 'mcpServer/elicitation/request').length, 0, '本会话已允许，不该再问');
  assert.equal(cards(b, 'perm_request').length, 0);
  assert.match(outputText(lastOutputs(h.mock).find((o) => o.call_id === 'call_p2')), /plain ok/);

  // 对照：只允许这一次的，同一线程下一轮照样再问（证明上面不再问是 persist 起的作用）
  const c1 = await cardTurn(h, { message: 'CASE:p1', onCard: (ev) => answer(ev.qid, { decision: 'once' }) });
  c1.finish();
  assert.equal(cards(c1, 'perm_request').length, 1);
  const c2 = await cardTurn(h, { message: 'CASE:p2', threadId: c1.result.threadId, onCard: (ev) => answer(ev.qid, { decision: 'once' }) });
  c2.finish();
  assert.equal(c2.result.status, 'completed', c2.result.errorMsg);
  assert.equal(cards(c2, 'perm_request').length, 1, '只允许一次的，下一轮应再问');
}));

test('被别处打断（不经停止信号）：Codex 先收轮、后推 resolved，卡片照样收掉（by:codex）', { skip, timeout: TIMEOUT }, () => withHarness({
  script: scripted({ hang: [writeCmd('hang.txt', 'call_hang')] }),
}, async (h) => {
  const t = await cardTurn(h, {
    message: 'CASE:hang', approvalPolicy: 'untrusted',
    onCard: (ev, turn) => {
      // 直接对 Codex 发 turn/interrupt，模拟别的设备 / 接口打断
      h.client.request('turn/interrupt', { threadId: turn.gen.sessionId, turnId: turn.gen.turnId }).catch(() => {});
    },
  });
  assert.equal(t.result.status, 'interrupted');
  const done = await until(() => cards(t, 'perm_answer')[0], 15_000, 'perm_answer');
  t.finish();
  assert.equal(done.decision, 'cancelled');
  assert.equal(done.by, 'codex');
  assert.equal(pendingQuestions.has(done.qid), false);
  assert.equal(sessionQuestions.has(t.result.threadId), false);
  assert.equal(existsSync(path.join(h.workDir, 'hang.txt')), false);
}));

test('停止这一轮：挂着的卡被收掉（by:abort），这一轮按 interrupted 收', { skip, timeout: TIMEOUT }, () => withHarness({
  script: scripted({ stop: [writeCmd('stop.txt', 'call_stop')] }),
}, async (h) => {
  const s = spy(h.client);
  const t = await cardTurn(h, { message: 'CASE:stop', approvalPolicy: 'untrusted', onCard: (_ev, turn) => turn.gen.abort.abort() });
  t.finish();
  assert.equal(t.result.status, 'interrupted');
  const done = cards(t, 'perm_answer');
  assert.equal(done.length, 1);
  assert.deepEqual([done[0].decision, done[0].by], ['cancelled', 'abort']);
  const req = s.requests.find((r) => r.method === 'item/commandExecution/requestApproval');
  await until(() => s.replies.find((r) => r.id === req.id), 5_000, '回复');
  assert.deepEqual(s.replies.find((r) => r.id === req.id).result, { decision: 'cancel' });
  assert.equal(sessionQuestions.has(t.result.threadId), false);
  assert.equal(existsSync(path.join(h.workDir, 'stop.txt')), false);
}));
