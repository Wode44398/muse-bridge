// 设置里「新对话的 Codex 行为」真进 app-server：线程级 config 覆盖被 Codex 收下、并真的改了发给模型的请求。
// 临时 CODEX_HOME + 假 Responses 接口，不花额度、不碰 ~/.codex。BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/settings.it.test.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { _setRegistryFileForTest, upsertAccount } from './pool/accounts.mjs';
import { _setHostFactoryForTest } from './pool/hosts.mjs';
import { getAppServer, removeAppServer } from './runtime/instances.mjs';
import { editChatMemory, hostMemory, memoryConfig, memoryForThread, resetHostMemory, syncGeneration, withMemories } from './settings/host-memory.mjs';
import { library } from './settings/memory-library.mjs';
import { MOCK_ENV, writeMockConfig } from './testing/mock-responses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { codexInstalled } from './runtime/binary.mjs';
import { startHarness } from './testing/app-server-harness.mjs';
import { mockText } from './testing/mock-responses.mjs';
import { behaviorThreadParams, cleanBehavior } from './settings.mjs';
import { memorySettings, updateMemory } from './settings/memory.mjs';
import { styleContext } from './settings/style.mjs';
import { homeFeatures } from './approvals/index.mjs';

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);
const TIMEOUT = 120_000;

// 和 agents/codex/thread-setup.mjs 同一个拼法（那边还要并工具中枢，起不了真进程的环境里单测不了）
function threadParams(behavior) {
  const b = behaviorThreadParams({ webSearch: '', reasoningSummary: '', verbosity: '', askUser: true, networkAccess: false, instructions: '', ...cleanBehavior(behavior) });
  return {
    config: { ...b.config, features: homeFeatures(b.features) },
    developerInstructions: ['bridge 的基础指令', b.instructions ? '## 用户的自定义指令\n' + b.instructions : ''].filter(Boolean).join('\n\n'),
  };
}

const textOf = (body) => JSON.stringify(body?.input || []) + JSON.stringify(body?.instructions || '');

test('行为设置随 thread/start 下发：推理摘要进请求、自定义指令进开发者消息、关掉网页搜索就没有搜索工具', { skip, timeout: TIMEOUT }, async () => {
  const h = await startHarness({ script: () => ({ items: [mockText('好的', 'msg_set_1')] }) });
  try {
    const params = threadParams({ reasoningSummary: 'detailed', webSearch: 'disabled', networkAccess: true, askUser: false, instructions: '回答时先给结论 ZQX-7' });
    const r = await h.client.runTurn({
      message: '你好', cwd: h.workDir, sandbox: 'workspace-write', model: 'mock-model',
      thread: { params }, timeoutMs: 90_000,
    });
    assert.equal(r.status, 'completed', r.errorMsg);
    const body = h.mock.posts().at(-1)?.body;
    assert.ok(body, '假接口应收到一次模型调用');
    assert.match(textOf(body), /ZQX-7/, '自定义指令应进发给模型的上下文');
    if (body.reasoning) assert.equal(body.reasoning.summary, 'detailed');
    const tools = (body.tools || []).map((t) => t.type + ':' + (t.name || ''));
    assert.ok(!tools.some((t) => /^web_search/.test(t)), '网页搜索关了就不该给模型搜索工具：' + tools.join(', '));
  } finally { await h.cleanup(); }
});

test('行为设置全是默认时 thread/start 照常（只带推理摘要 auto，不带别的覆盖）', { skip, timeout: TIMEOUT }, async () => {
  const h = await startHarness({ script: () => ({ items: [mockText('ok', 'msg_set_2')] }) });
  try {
    const params = threadParams({});
    // 推理摘要默认也要真下发 auto：Codex 模型目录的默认是 none，不发就一个字的思考都不回（见 settings.mjs reasoningSummaryOf）
    assert.deepEqual(Object.keys(params.config), ['model_reasoning_summary', 'features']);
    assert.equal(params.config.model_reasoning_summary, 'auto');
    const r = await h.client.runTurn({ message: 'hi', cwd: h.workDir, sandbox: 'read-only', model: 'mock-model', thread: { params }, timeoutMs: 90_000 });
    assert.equal(r.status, 'completed', r.errorMsg);
  } finally { await h.cleanup(); }
});

test('每个枚举值 Codex 都收（thread/start 不报配置错）', { skip, timeout: TIMEOUT * 2 }, async () => {
  const h = await startHarness({});
  try {
    const combos = [
      { webSearch: 'live', reasoningSummary: 'auto', verbosity: 'high' },
      { webSearch: 'cached', reasoningSummary: 'concise', verbosity: 'medium' },
      { webSearch: 'indexed', reasoningSummary: 'detailed' },
      { webSearch: 'disabled', reasoningSummary: 'none', verbosity: 'low', networkAccess: true },
    ];
    for (const c of combos) {
      const { config, developerInstructions } = threadParams(c);
      const started = await h.client.request('thread/start', { cwd: h.workDir, sandbox: 'workspace-write', approvalPolicy: 'never', model: 'mock-model', config, developerInstructions });
      assert.ok(started?.thread?.id, '起线程失败：' + JSON.stringify(c));
    }
  } finally { await h.cleanup(); }
});

test('原生记忆开关写入独立账号的配置，工具设置取反，重置不改变开关', { skip, timeout: TIMEOUT }, async () => {
  const h = await startHarness();
  try {
    await h.client.ensureStarted();
    assert.equal((await memorySettings(h.client)).enabled, false);
    assert.equal((await updateMemory(h.client, { enabled: true })).enabled, true);
    assert.deepEqual(await updateMemory(h.client, { allowTools: false }), { enabled: true, allowTools: false });
    const { config } = await h.client.request('config/read', {});
    assert.equal(config.memories.disable_on_external_context, true);
    assert.equal(config.memories.generate_memories, true);
    assert.equal(config.memories.use_memories, true);
    await h.client.request('memory/reset', {});
    assert.deepEqual(await memorySettings(h.client), { enabled: true, allowTools: false });
    assert.deepEqual(await updateMemory(h.client, { enabled: false }), { enabled: false, allowTools: false });
  } finally { await h.cleanup(); }
});

test('已打开的线程下一轮收到新风格，原有上下文保留', { skip, timeout: TIMEOUT }, async () => {
  let id = 0;
  const h = await startHarness({ script: () => ({ items: [mockText('ok', 'msg_style_' + (++id))] }) });
  try {
    const args = { cwd: h.workDir, model: 'mock-model', sandbox: 'read-only' };
    const r = await h.client.runTurn({ ...args, message: 'hi' });
    assert.equal(r.status, 'completed', r.errorMsg);
    assert.ok(r.threadId);
    const additionalContext = styleContext({ 'bridge.test': { kind: 'application', value: 'KEEP_123' } }, { baseStyle: 'candid', emoji: 'less' });
    const next = await h.client.runTurn({ ...args, threadId: r.threadId, message: 'again', turn: { additionalContext } });
    assert.equal(next.status, 'completed', next.errorMsg);
    const body = textOf(h.mock.posts().at(-1).body);
    assert.match(body, /坦率直言/);
    assert.match(body, /尽量不用表情符号/);
    assert.match(body, /KEEP_123/);
  } finally { await h.cleanup(); }
});

test('两个独立原生进程：主机设置、跨账号召回、会话禁用与重置', { skip, timeout: TIMEOUT }, async () => {
  let index = 0;
  const h = await startHarness({ script: () => ({ items: [mockText('ok', 'msg_mem_' + (++index))] }) });
  const previous = process.env.CODEX_HOME;
  const other = path.join(h.root, 'other');
  const id = 'other-it';
  try {
    process.env.CODEX_HOME = h.home;
    _setRegistryFileForTest(path.join(h.root, 'accounts.json'));
    writeMockConfig(other, { baseUrl: h.mock.baseUrl });
    upsertAccount({ id, kind: 'chatgpt', home: other, label: 'other' });
    const server = getAppServer(id, { home: other, inherit: 'pool', env: MOCK_ENV });
    _setHostFactoryForTest(a => a.id === id ? server : h.client);
    await hostMemory({ enabled: true });
    for (const [dir, key] of [[h.home, 'LOCAL_IGNITE'], [other, 'OTHER_FOCUS']]) {
      mkdirSync(path.join(dir, 'memories'), { recursive: true });
      writeFileSync(path.join(dir, 'memories', 'memory_summary.md'), key + '\n\nSYMMETRY_123');
    }
    const ctx = { kind: 'admin' };
    const mode = await memoryForThread(ctx, server, null, false);
    assert.equal(mode.use, true);
    const config = { features: { memories: mode.enabled }, ...memoryConfig(mode) };
    const args = { cwd: h.workDir, sandbox: 'read-only', model: 'mock-model', message: 'test', timeoutMs: 30000 };
    const result = await server.runTurn({ ...args, thread: { params: { config } },
      turn: { additionalContext: withMemories({}, mode, h.workDir, 'test') } });
    assert.equal(result.status, 'completed', result.errorMsg);
    const body = textOf(h.mock.posts().at(-1).body);
    assert.match(body, /LOCAL_IGNITE/);
    assert.match(body, /OTHER_FOCUS/);
    assert.equal(body.split('SYMMETRY_123').length, 2);
    const tid = result.threadId;
    await editChatMemory(server, tid, { use: 'off', generate: 'off' });
    await server.stop();
    const no = await memoryForThread(ctx, server, tid, false);
    assert.equal(no.use, false);
    assert.equal(no.generate, false);
    const next = await server.runTurn({ ...args, threadId: tid, thread: {
      params: { config: { features: { memories: true }, ...memoryConfig(no) } },
      beforeTurn: () => syncGeneration(server, tid, no),
    } });
    assert.equal(next.status, 'completed', next.errorMsg);
    assert.equal((await memoryForThread(ctx, server, null, false)).use, true);
    await resetHostMemory();
    assert.deepEqual(library(), []);
    assert.equal((await hostMemory()).enabled, true);
  } finally {
    _setHostFactoryForTest(null);
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await removeAppServer(id, { graceful: false });
    await h.cleanup();
  }
});
