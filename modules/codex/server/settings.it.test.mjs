// 设置里「新对话的 Codex 行为」真进 app-server：线程级 config 覆盖被 Codex 收下、并真的改了发给模型的请求。
// 临时 CODEX_HOME + 假 Responses 接口，不花额度、不碰 ~/.codex。BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/settings.it.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { codexInstalled } from './runtime/binary.mjs';
import { startHarness } from './testing/app-server-harness.mjs';
import { mockText } from './testing/mock-responses.mjs';
import { behaviorThreadParams, cleanBehavior } from './settings.mjs';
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
