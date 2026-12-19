// 速度档（12-12）在一轮编排里的落地：不起 Codex 进程，替掉 runTurn 看交给 App Server 的参数、session 事件与 sidecar。
//   号池：生效档 fast → serviceTier 'priority'（订阅只有 Fast，想要 Ultrafast 也按 Fast）；
//   模型中心：型号名拼「@fast / @ultrafast」交给 App Server，serviceTier 不给；sidecar 记本体型号 + 生效档。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCodexChat } from './codex.mjs';
import { getAppServer } from '../runtime/instances.mjs';
import * as codexHist from '../codex-history.mjs';
import { _setRegistryFileForTest } from '../pool/accounts.mjs';
import { _resetOwnershipForTest } from '../ownership.mjs';
import { _setCatalogForTest, _resetCatalogForTest, cachedModels } from '../models/catalog.mjs';
import { attachUltraBases } from '../models/ultra.mjs';
import { hubCatalog, hubServer } from '../hub/provider.mjs';
import { provideModelService } from '@bridge/core/runtime/model-services.mjs';

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = () => {};
  res.write = (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6)));
  };
  res.end = () => { res.writableEnded = true; };
  return res;
}

let seq = 0;
const tid = () => `0199aaaa-bbbb-7ccc-8ddd-${String(++seq).padStart(12, '0')}`;

function setup(t, server) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-speed-'));
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  const ctx = { key: 'speed-' + Math.random().toString(16).slice(2), codexHist: path.join(dir, 'hist'), kind: 'admin', shell: false, cwd: dir };
  const calls = [];
  const srv = server();
  srv.ensureStarted = async () => {};
  srv.runTurn = async (o) => {
    calls.push(o);
    const id = o.threadId || tid();
    o.onSession(id);
    return { text: 'ok', threadId: id, status: 'completed', isError: false, errorMsg: '', usage: null };
  };
  t.after(() => { delete srv.runTurn; delete srv.ensureStarted; rmSync(dir, { recursive: true, force: true }); });
  const chat = async (extra, sessionId) => {
    const res = fakeRes();
    await runCodexChat({}, res, {
      message: '你好', sessionId, codexEffort: 'medium',
      codexProject: { id: 'p1', name: '项目', path: dir }, attachments: [], attachmentMeta: [], ctx, ...extra,
    });
    const session = res.events.find((e) => e.type === 'session');
    return { session, meta: codexHist.readThreadMeta(session.sessionId, ctx.codexHist), call: calls.at(-1) };
  };
  return { chat, calls, ctx };
}

test('号池：独立 Ultra 只在匹配基础档时复用原生模式，跨轮保留用户选择', async (t) => {
  t.after(_resetCatalogForTest);
  const { chat, ctx } = setup(t, () => getAppServer('local'));
  const model = 'gpt-6.3-astra';
  const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const row = { model, isDefault: true, defaultReasoningEffort: 'medium', serviceTiers: [{ id: 'priority' }],
    supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort })) };
  _setCatalogForTest('local', [row, { ...row, model: 'gpt-sol', isDefault: false },
    { model: 'other', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }]);
  writeFileSync(path.join(ctx.cwd, 'models_cache.json'), JSON.stringify({ models: [
    { slug: model, multi_agent_reasoning_effort: 'xhigh' }, { slug: 'gpt-sol' },
  ] }));
  const catalog = cachedModels('local');
  await attachUltraBases(catalog, ctx.cwd);
  assert.deepEqual(catalog.map(m => m.ultraBase), ['xhigh', 'max', undefined]);
  const first = await chat({ codexModel: model, codexEffort: 'xhigh', codexUltra: true, codexServiceTier: 'fast' });
  assert.equal(first.call.effort, 'ultra');
  assert.equal(first.call.serviceTier, 'priority');
  assert.deepEqual([first.session.effort, first.session.ultra], ['xhigh', true]);
  const id = first.session.sessionId;
  for (const effort of levels.filter(e => !['ultra', 'xhigh'].includes(e))) {
    const result = await chat({ codexEffort: effort, codexUltra: true }, id);
    assert.equal(result.call.effort, effort);
    assert.equal(result.call.turn.additionalContext['bridge.ultra'].kind, 'application');
    assert.equal(result.meta.ultra, true);
    assert.equal(result.meta.effort, effort);
  }
  const restored = codexHist.loadConversation(id, ctx.codexHist, { home: null }).last;
  assert.equal(restored.ultra, true);
  assert.equal(restored.effort, 'persistent');
  const resume = await chat({ codexEffort: undefined }, id);
  assert.equal(resume.call.effort, 'persistent');
  assert.equal(resume.session.ultra, true);
  const matching = await chat({ codexEffort: 'xhigh', codexUltra: true }, id);
  assert.equal(matching.call.effort, 'ultra');
  assert.equal(matching.call.turn.additionalContext?.['bridge.ultra'], undefined);
  const off = await chat({ codexEffort: 'persistent', codexUltra: false }, id);
  assert.equal(off.meta.ultra, false);
  assert.match(off.call.turn.additionalContext['bridge.ultra'].value, /已结束/);
  const unsupported = await chat({ codexModel: 'other', codexUltra: true }, id);
  assert.equal(unsupported.meta.ultra, false);
  assert.equal(unsupported.call.turn.additionalContext?.['bridge.ultra'], undefined);
});

test('号池：fast / ultrafast / 老写法 priority → serviceTier priority、sidecar 记 fast；standard → 不带；续聊沿用上一轮', async (t) => {
  t.after(_resetCatalogForTest);
  _setCatalogForTest('local', [
    { id: 'gpt-a', model: 'gpt-a', displayName: 'A', isDefault: true, defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], serviceTiers: [{ id: 'priority', name: 'Fast' }] },
    { id: 'gpt-b', model: 'gpt-b', displayName: 'B', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], serviceTiers: [] },
  ]);
  const { chat } = setup(t, () => getAppServer('local'));
  for (const want of ['fast', 'ultrafast', 'priority']) {
    const r = await chat({ codexModel: 'gpt-a', codexServiceTier: want });
    assert.equal(r.call.model, 'gpt-a');
    assert.equal(r.call.serviceTier, 'priority', want);
    assert.equal(r.session.serviceTier, 'fast');
    assert.equal(r.meta.serviceTier, 'fast');
  }
  const std = await chat({ codexModel: 'gpt-a', codexServiceTier: 'standard' });
  assert.equal(std.call.serviceTier, null);
  assert.equal(std.meta.serviceTier ?? null, null);
  const noFast = await chat({ codexModel: 'gpt-b', codexServiceTier: 'fast' });
  assert.equal(noFast.call.serviceTier, null, '型号没有 Fast：不带');
  // 续聊不给档：沿用 sidecar 里记的
  const first = await chat({ codexModel: 'gpt-a', codexServiceTier: 'fast' });
  const again = await chat({}, first.session.sessionId);
  assert.equal(again.call.serviceTier, 'priority');
  assert.equal(again.meta.serviceTier, 'fast');
});

test('模型中心：型号名拼速度后缀交给 App Server，sidecar / session 记本体型号与生效档；续聊、计划模式都带后缀', async (t) => {
  const svc = provideModelService('speed-turn-test', 'OpenAI', {
    id: 'svc-oa', name: 'OpenAI 编排', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], members: true,
    models: [{ id: 'gpt-6.2-astra', speeds: ['fast', 'ultrafast'] }, { id: 'gpt-6.3-astra', speeds: ['fast'] }, { id: 'ds' }],
  });
  t.after(() => svc.dispose());
  // 先让 hub home 的配置落好（配置一变 hubServer 会换掉实例），再替掉这个实例的 runTurn
  const { chat } = setup(t, () => hubServer());
  const ids = Object.fromEntries(hubCatalog({ kind: 'admin' }).find((x) => x.name === 'OpenAI 编排').models.map((m) => [m.model, m.id]));

  const uf = await chat({ codexModel: ids['gpt-6.2-astra'], codexServiceTier: 'ultrafast' });
  assert.equal(uf.call.model, ids['gpt-6.2-astra'] + '@ultrafast');
  assert.equal(uf.call.serviceTier, null, 'App Server 的 serviceTier 不给（turn.mjs 落成 default）');
  assert.equal(uf.session.model, ids['gpt-6.2-astra'], 'session 事件记本体');
  assert.equal(uf.session.serviceTier, 'ultrafast');
  assert.equal(uf.meta.model, ids['gpt-6.2-astra'], 'sidecar 记本体');
  assert.equal(uf.meta.serviceTier, 'ultrafast');
  assert.equal(uf.meta.accountId, 'hub');

  // 续聊不给档：沿用 ultrafast；改成 standard 就不拼
  const again = await chat({}, uf.session.sessionId);
  assert.equal(again.call.model, ids['gpt-6.2-astra'] + '@ultrafast');
  const std = await chat({ codexServiceTier: 'standard' }, uf.session.sessionId);
  assert.equal(std.call.model, ids['gpt-6.2-astra']);
  assert.equal(std.meta.serviceTier ?? null, null);

  const down = await chat({ codexModel: ids['gpt-6.3-astra'], codexServiceTier: 'ultrafast' });
  assert.equal(down.call.model, ids['gpt-6.3-astra'] + '@fast', '没有 Ultrafast 的型号按 Fast');
  assert.equal(down.meta.serviceTier, 'fast');

  const none = await chat({ codexModel: ids.ds, codexServiceTier: 'fast' });
  assert.equal(none.call.model, ids.ds, '没有速度档的型号不拼');
  assert.equal(none.meta.serviceTier ?? null, null);

  const plan = await chat({ codexModel: ids['gpt-6.2-astra'], codexServiceTier: 'fast', codexMode: 'plan' });
  assert.equal(plan.call.model, ids['gpt-6.2-astra'] + '@fast');
  assert.equal(plan.call.turn.collaborationMode.settings.model, ids['gpt-6.2-astra'] + '@fast', '计划模式的 settings.model 也带后缀');
});
