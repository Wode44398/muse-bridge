// 真 app-server 集成测：临时 CODEX_HOME + 假 Responses 接口，不花额度、不碰 ~/.codex。
// 需要本机能找到 codex 程序；BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/codex-appserver.it.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { codexInstalled } from './runtime/binary.mjs';
import { startHarness, waitForThread, pidAlive, pluginCloneDirs } from './testing/app-server-harness.mjs';
import { functionOutputs, mockFunctionCall, mockReasoning, mockText, toolDefinition } from './testing/mock-responses.mjs';

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);
const TIMEOUT = 120_000;

// 每个用例自带收尾：harness 起的进程树与临时目录在 finally 里清掉
async function withHarness(options, fn) {
  const h = await startHarness(options);
  try { return await fn(h); } finally { await h.cleanup(); }
}

const MODEL = 'mock-model';

test('握手带 experimentalApi：thread/queue/list 不报能力错误', { skip, timeout: TIMEOUT }, () => withHarness({}, async ({ client, workDir }) => {
  const started = await client.request('thread/start', { cwd: workDir, sandbox: 'read-only', approvalPolicy: 'never', model: MODEL });
  const threadId = started?.thread?.id;
  assert.ok(threadId);
  const result = await client.request('thread/queue/list', { threadId }).then((r) => ({ r }), (e) => ({ e }));
  if (result.e) assert.doesNotMatch(String(result.e.message), /experimentalApi/i, '应已声明 experimentalApi');
}));

test('一整轮：文本分片、推理摘要、用量映射到回调，终态 completed', { skip, timeout: TIMEOUT }, () => withHarness({
  script: () => ({
    items: [mockReasoning('先想一想'), mockText('你好，世界', 'msg_it_1')],
    textDeltas: ['你好', '，世界'],
  }),
}, async ({ client, workDir, mock }) => {
  const texts = [];
  const thinking = [];
  const usages = [];
  let session = null;
  const r = await client.runTurn({
    message: '打个招呼', cwd: workDir, sandbox: 'read-only', model: MODEL,
    onSession: (id) => { session = id; },
    onText: (d) => texts.push(d),
    onThinking: (d) => thinking.push(d),
    onUsage: (u) => usages.push(u),
    timeoutMs: 90_000,
  });
  assert.equal(r.status, 'completed', r.errorMsg);
  assert.equal(r.isError, false);
  assert.equal(r.text, '你好，世界');
  assert.equal(texts.join(''), '你好，世界');
  assert.equal(thinking.join(''), '先想一想');
  assert.ok(session && r.threadId === session);
  assert.ok(r.usage && r.usage.total_tokens > 0);
  assert.ok(usages.length > 0);
  assert.ok(mock.posts().length >= 1);
  assert.equal(client.turns.size, 0);
}));

test('Plan 模式：request_user_input 没有处理器时回空答，这一轮不挂住', { skip, timeout: TIMEOUT }, () => {
  let toolSeen = null;
  let outputs = null;
  // 只记录、不接手的进程级处理器：证明请求真的到了 bridge，且最后是安全默认回的 result。
  // 光看模型收到的工具结果分不出来——回 RPC 错误时 Codex 也会给模型落成 {"answers":{}}。
  const seen = [];
  const replies = [];
  return withHarness({
    clientOptions: { onServerRequest: (req) => { seen.push({ id: req.id, method: req.method }); return undefined; } },
    script: (body, n) => {
      const tool = toolDefinition(body, 'request_user_input');
      if (n === 0) {
        toolSeen = tool;
        if (!tool) return { items: [mockText('没有 request_user_input 工具')] };
        // 按请求体里的工具定义填参数
        const props = tool.parameters?.properties?.questions?.items?.properties || {};
        const question = { id: 'q1', header: '选择', question: '用哪种方案？', options: [{ label: 'A', description: '方案 A' }, { label: 'B', description: '方案 B' }] };
        for (const key of Object.keys(question)) if (!(key in props)) delete question[key];
        return { items: [mockFunctionCall('request_user_input', { questions: [question] }, 'call_rui_1')] };
      }
      outputs = functionOutputs(body);
      return { items: [mockText('收到，按默认来')] };
    },
  }, async ({ client, workDir }) => {
    const respond = client.respond.bind(client);
    const respondError = client.respondError.bind(client);
    client.respond = (id, result) => { replies.push({ id, result }); return respond(id, result); };
    client.respondError = (id, error) => { replies.push({ id, error }); return respondError(id, error); };
    const started = await client.request('thread/start', { cwd: workDir, sandbox: 'read-only', approvalPolicy: 'never', model: MODEL });
    const threadId = started.thread.id;
    const resolved = [];
    const offAsk = client.subscribeThread(threadId, (method, params) => { if (method === 'serverRequest/resolved') resolved.push(params.requestId); });
    const done = waitForThread(client, threadId, (m) => m === 'turn/completed', 90_000, 'turn/completed');
    const turn = await client.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: '帮我规划' }],
      collaborationMode: { mode: 'plan', settings: { model: MODEL } },
    });
    assert.ok(turn?.turn?.id);
    const completed = await done;
    offAsk();
    assert.ok(toolSeen, 'Plan 模式下请求体里应有 request_user_input 工具');
    assert.equal(completed.params.turn.status, 'completed');
    assert.ok(outputs?.length, '第二次请求应带回函数调用结果');
    const output = outputs.find((o) => o.call_id === 'call_rui_1');
    assert.ok(output, JSON.stringify(outputs));
    const text = typeof output.output === 'string' ? output.output : JSON.stringify(output.output);
    assert.match(text, /"answers"\s*:\s*\{\s*\}/);
    const asked = seen.filter((r) => r.method === 'item/tool/requestUserInput');
    assert.equal(asked.length, 1, JSON.stringify(seen));
    const reply = replies.find((r) => r.id === asked[0].id);
    assert.ok(reply, '应回复过这条服务端请求');
    assert.equal(reply.error, undefined, '应回 result 而不是 RPC 错误');
    assert.deepEqual(reply.result, { answers: {} });
    assert.ok(resolved.includes(asked[0].id), 'Codex 应确认这条请求已了结');
    assert.equal(client.serverRequests.size, 0);
  });
});

test('刚开跑就停：打断早于 Codex 真正开轮也照样停得下来', { skip, timeout: TIMEOUT }, () => withHarness({
  script: () => ({ items: [mockText('做完了')], delayMs: 3_000 }),
}, async ({ client, workDir }) => {
  const ends = [];
  for (let i = 0; i < 4; i++) {
    const ac = new AbortController(), at = Date.now();
    // 请求已经写出去、还没有回音的那一刻
    const r = await client.runTurn({ message: '慢慢来', cwd: workDir, sandbox: 'read-only', model: MODEL, signal: ac.signal, onSession: () => setImmediate(() => ac.abort()) });
    ends.push([r.status, Date.now() - at < 2_500]);
  }
  assert.deepEqual(ends, Array(4).fill(['interrupted', true]));
}));

test('杀掉子进程后，下一次请求自动重启', { skip, timeout: TIMEOUT }, () => withHarness({}, async ({ client }) => {
  await client.ensureStarted();
  const proc = client.proc;
  const pid = proc.pid;
  const closed = new Promise((r) => proc.once('close', r));
  // 只杀自己起的这个 PID（整棵树）
  const { spawnSync } = await import('node:child_process');
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 });
  else process.kill(-pid, 'SIGKILL');
  await closed;
  assert.equal(client.proc, null);
  const list = await client.request('model/list', {});
  assert.ok(list);
  assert.ok(client.proc && client.proc.pid !== pid);
  assert.equal(client.status().state, 'ready');
}));

test('优雅停止：有轮在跑时拒绝；空闲时关 stdin 自然退出', { skip, timeout: TIMEOUT }, () => withHarness({
  script: (body, n) => (n === 0 ? { items: [mockText('慢慢来')], delayMs: 4_000 } : null),
}, async ({ client, workDir }) => {
  const abort = new AbortController();
  const running = client.runTurn({ message: '慢一点', cwd: workDir, sandbox: 'read-only', model: MODEL, signal: abort.signal, timeoutMs: 90_000 });
  const until = Date.now() + 30_000;
  while (!client.turns.size && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  assert.ok(client.turns.size, '轮应已开始');
  assert.equal(await client.stop({ graceful: true }), false);
  assert.ok(client.proc, '拒绝停止时进程照常');
  const r = await running;
  assert.equal(r.status, 'completed', r.errorMsg);

  const proc = client.proc;
  const t0 = Date.now();
  assert.equal(await client.stop({ graceful: true }), true);
  assert.equal(client.proc, null);
  assert.ok(proc.exitCode != null || proc.signalCode != null, '进程应已退出');
  assert.ok(Date.now() - t0 < 8_000 + 4_000);
  assert.equal(pidAlive(proc.pid), false);
}));

test('临时 home 不联网拉插件市场', { skip, timeout: TIMEOUT }, () => withHarness({}, async ({ client, home, workDir }) => {
  await client.request('thread/start', { cwd: workDir, sandbox: 'read-only', approvalPolicy: 'never', model: MODEL });
  // 插件市场的 clone 在启动后几秒内开始，给它留出时间
  await new Promise((r) => setTimeout(r, 5_000));
  assert.deepEqual(pluginCloneDirs(home), []);
  // 进程若从用户主目录起，会把真 ~/.codex 当项目级目录并在 stderr 里点名它
  const realHome = path.join(os.homedir(), '.codex').toLowerCase();
  assert.equal(client.stderrTail.join('').toLowerCase().includes(realHome), false, '独立 home 的实例不该碰本机的 ~/.codex');
}));
