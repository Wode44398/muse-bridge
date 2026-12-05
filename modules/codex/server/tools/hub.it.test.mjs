// 工具中枢 × 真 app-server 集成测：临时 CODEX_HOME + 假 Responses 接口（不花额度、不碰 ~/.codex）。
// 中枢的清单经 thread/start 的 dynamicTools 下发，假模型按命名空间调用，item/tool/call 回到 hub.callHandler 执行，结果回到模型。
// 需要本机能找到 codex 程序；BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/tools/hub.it.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { codexInstalled } from '../runtime/binary.mjs';
import { startHarness } from '../testing/app-server-harness.mjs';
import { functionOutputs, mockFunctionCall, mockText } from '../testing/mock-responses.mjs';

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);
const TIMEOUT = 150_000;
const MODEL = 'mock-model';

const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { pendingQuestions } = await import('@bridge/core/runtime/questions.mjs');
const hub = await import('./hub.mjs');

// 假模型：第一次请求发一个命名空间工具调用，第二次收下结果、回一句话
function oneCall(namespace, name, args) {
  const seen = { tools: null, outputs: null };
  const script = (body, n) => {
    if (n === 0) {
      seen.tools = body?.tools || [];
      return { items: [mockFunctionCall(name, args, 'call_hub_1', { namespace })] };
    }
    seen.outputs = functionOutputs(body);
    return { items: [mockText('收到')] };
  };
  return { seen, script };
}

// 这一轮里弹出的审批卡一律按 value 作答（模拟用户在卡上点）
function autoAnswer(gen, value) {
  const done = new Set();
  const timer = setInterval(() => {
    for (const e of gen.events) {
      if (e.type !== 'perm_request' || done.has(e.qid)) continue;
      const entry = pendingQuestions.get(e.qid);
      if (entry) { done.add(e.qid); entry.settle(value); }
    }
  }, 20);
  return () => clearInterval(timer);
}

async function runWithHub(h, ctx, { approvalPolicy, answer = null }) {
  const spec = await hub.threadSpec(ctx, { cwd: h.workDir });
  const gen = {
    agent: 'codex', sessionId: null, turnId: null, ctxKey: ctx.key, cwd: h.workDir, approvalPolicy,
    events: [], subscribers: new Set(), abort: new AbortController(), done: false,
  };
  const toolsSeen = [];
  const stopAnswering = answer ? autoAnswer(gen, answer) : () => {};
  const r = await h.client.runTurn({
    message: '调一下 bridge 的工具', cwd: h.workDir, sandbox: 'read-only', model: MODEL, timeoutMs: 120_000,
    thread: { params: { dynamicTools: spec.dynamicTools, developerInstructions: spec.instructions } },
    onSession: (id) => { gen.sessionId = id; },
    onTurnStarted: (id) => { gen.turnId = id; },
    onTool: (t) => toolsSeen.push(t),
    onServerRequest: hub.callHandler(ctx, () => gen),
    signal: gen.abort.signal,
  });
  stopAnswering();
  gen.done = true;
  return { r, toolsSeen, spec, gen };
}

const outputText = (o) => (typeof o?.output === 'string' ? o.output : JSON.stringify(o?.output));

test('bridge.manual：清单经 dynamicTools 到模型，调用经中枢执行、结果回到模型', { skip, timeout: TIMEOUT }, async () => {
  const { seen, script } = oneCall('bridge', 'manual', { q: 'routines' });
  const h = await startHarness({ script });
  try {
    const ctx = { ...contextFor({ kind: 'admin' }), cwd: h.workDir };
    const { r, toolsSeen } = await runWithHub(h, ctx, { approvalPolicy: 'never' });
    assert.equal(r.status, 'completed', r.errorMsg);
    const ns = seen.tools.find((t) => t.type === 'namespace' && t.name === 'bridge');
    assert.ok(ns, '请求体里应有 bridge 命名空间');
    assert.deepEqual(ns.tools.map((t) => t.name).sort(), ['call', 'manual']);
    assert.ok(seen.tools.some((t) => t.type === 'namespace' && t.name === 'bridge_workspace'));
    const out = seen.outputs.find((o) => o.call_id === 'call_hub_1');
    assert.ok(out, JSON.stringify(seen.outputs));
    assert.match(outputText(out), /routines/i);
    const done = toolsSeen.find((t) => t.kind === 'bridge_tool' && t.status === 'completed');
    assert.ok(done, JSON.stringify(toolsSeen));
    assert.equal(done.namespace, 'bridge');
    assert.equal(done.tool, 'manual');
    assert.equal(done.success, true);
    assert.equal(done.contentItems, undefined);
    assert.ok(done.text.length > 0);
  } finally { await h.cleanup(); }
});

test('on-request 下要审批的工具（共享终端）弹审批卡，用户拒绝：success:false，模型收到原因', { skip, timeout: TIMEOUT }, async () => {
  const { seen, script } = oneCall('bridge_terminal', 'terminal', { action: 'status' });
  const h = await startHarness({ script });
  try {
    const ctx = { ...contextFor({ kind: 'admin' }), cwd: h.workDir };
    const { r, toolsSeen, gen } = await runWithHub(h, ctx, { approvalPolicy: 'on-request', answer: { decision: 'deny' } });
    const card = gen.events.find((e) => e.type === 'perm_request');
    assert.ok(card, '应弹过审批卡');
    assert.equal(card.preview.kind, 'tool');
    assert.equal(card.preview.namespace, 'bridge_terminal');
    assert.equal(r.status, 'completed', r.errorMsg);
    const out = seen.outputs.find((o) => o.call_id === 'call_hub_1');
    assert.ok(out, JSON.stringify(seen.outputs));
    assert.match(outputText(out), /没有批准/);
    const done = toolsSeen.find((t) => t.kind === 'bridge_tool' && t.status !== 'inProgress');
    assert.ok(done, JSON.stringify(toolsSeen));
    assert.equal(done.success, false);
    assert.equal(done.namespace, 'bridge_terminal');
  } finally { await h.cleanup(); }
});
