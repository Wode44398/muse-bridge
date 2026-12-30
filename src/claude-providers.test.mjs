// 自定义 API（模型服务）的契约：注册表校验与密钥不外泄、参数注入优先级、思考预算与输出上限联动、兼容裁剪、
// 模型映射、OpenAI 请求翻译、流式翻译（文本 / 思考 / 工具调用）、代理端到端（假上游）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-providers-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const P = await import('./runtime/claude-providers.mjs');
const T = await import('./runtime/claude-providers-transform.mjs');
const X = await import('./runtime/claude-providers-proxy.mjs');
// fetch（undici 全局连接池）照代理回的 Keep-Alive: timeout=65 把空闲连接留约一分钟，进程得挂到那时才退：跑完关掉它
test.after(() => globalThis[Symbol.for('undici.globalDispatcher.1')]?.close());

test('Claude 订阅 Astra 只展示可直传的档位，保留 Codex 的目录和独立的工作流开关', async () => {
  const { planThinking } = await import('./runtime/model-hub/chatgpt/capabilities.mjs');
  const { claudeEffortOptions } = await import('./config/capabilities.mjs');
  const fixed = ['low', 'medium', 'high', 'xhigh', 'max'];
  const source = { id: 'gpt-6.3-astra', reasoningLevels: [...fixed, 'ultra', 'persistent'], defaultReasoningLevel: 'medium' };
  const spec = { ...source, ...planThinking(source), speeds: ['fast'] };
  const service = { plugin: 'model-hub', sid: 'test', name: 'Plan', protocol: 'openai', baseUrl: 'https://api.example.com', models: [spec] };
  const { provider, error } = P.providerFromModelService(service);
  assert.equal(error, '');
  const model = provider.models[0];
  assert.deepEqual(model.efforts.map(t => t.id), fixed);
  assert.deepEqual(spec.efforts.map(t => t.id), source.reasoningLevels);
  assert.equal(model.effortDefault, 'medium');
  assert.deepEqual(model.speeds, ['fast']);
  assert.equal(P.customTopTier(model), 'max');
  assert.equal(claudeEffortOptions(P.customTopTier(model), true).settings.ultracode, true);
  for (const tier of fixed) assert.equal(T.openAIReasoning({}, model, tier).reasoning_effort, tier);
  const other = P.providerFromModelService({ ...service, plugin: 'other' });
  assert.deepEqual(other.provider.models[0].efforts.map(t => t.id), source.reasoningLevels);
});

const base = (over = {}) => P.normalizeProvider({
  name: 'Test', protocol: 'anthropic', baseUrl: 'https://api.example.com/anthropic',
  models: [
    { id: 'big-1', label: 'Big', contextWindow: 128000, maxOutput: 16000, thinking: 'budget', vision: true },
    { id: 'tiny-1', label: 'Tiny', maxOutput: 4000, thinking: 'none', vision: false },
  ],
  fastModel: 'tiny-1',
  ...over,
});

test('注册表：坏地址 / 保留请求头 / 重复模型一律 400', () => {
  assert.throws(() => P.normalizeProvider({ baseUrl: 'ftp://x' }), /http/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://u:p@x.com' }), /用户名和密码/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', headers: [{ name: 'Authorization', value: 'x' }] }), /bridge 自己管/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', models: [{ id: 'a' }, { id: 'a' }] }), /重复/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', params: { temperature: 3 } }), /temperature/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', params: { extraBody: '[1]' } }), /JSON 对象/);
  const p = base();
  assert.equal(p.defaultModel, 'big-1');
  assert.equal(p.authStyle, 'x-api-key');
});

test('注册表：Key 只给尾 4 位；custom 模型 id 解析与停用', () => {
  const p = P.createProvider({ name: 'A', baseUrl: 'https://a.example.com', apiKey: 'sk-secret-123456', models: [{ id: 'm/x:1', label: 'M' }] });
  assert.equal(p.hasKey, true);
  assert.equal(p.keyTail, '3456');
  assert.ok(!JSON.stringify(P.listProviders()).includes('sk-secret'));
  assert.equal(P.providerKey(p.id), 'sk-secret-123456');
  const cid = P.customModelId(p.id, 'm/x:1');
  assert.deepEqual(P.parseCustomModel(cid), { pid: p.id, mid: 'm/x:1' });
  assert.ok(P.resolveCustomModel(cid));
  P.updateProvider(p.id, { models: [{ id: 'm/x:1', enabled: false }] });
  assert.equal(P.resolveCustomModel(cid), null);
  P.updateProvider(p.id, { apiKey: '' });
  assert.equal(P.providerKey(p.id), '');
  P.deleteProvider(p.id);
  assert.equal(P.getProvider(p.id), null);
});

test('参数优先级：CLI < 服务级 < 模型级 < 额外请求体；输出上限不超模型上限', () => {
  const p = base({ params: { temperature: 0.3, topP: 0.9, stop: ['END'], maxTokens: 99999 } });
  p.models[0].params = P.normalizeParams({ temperature: 0.7, extraBody: '{"metadata":{"user_id":"u1"},"top_k":5}' });
  const { body } = T.applyParams({ model: 'big-1', max_tokens: 32000, messages: [], temperature: 1 }, p, p.models[0], 'off-unknown');
  assert.equal(body.temperature, 0.7);
  assert.equal(body.top_p, 0.9);
  assert.equal(body.top_k, 5);
  assert.deepEqual(body.stop_sequences, ['END']);
  assert.equal(body.metadata.user_id, 'u1');
  assert.ok(body.max_tokens <= 16000);
});

test('思考：按强度给预算，预算 < 输出上限；服务策略 off / 模型不支持就不发', () => {
  const p = base();
  const hi = T.applyParams({ model: 'big-1', max_tokens: 8000, messages: [] }, p, p.models[0], 'high').body;
  assert.equal(hi.thinking.type, 'enabled');
  assert.ok(hi.thinking.budget_tokens < hi.max_tokens);
  const lo = T.applyParams({ model: 'big-1', max_tokens: 8000, messages: [] }, p, p.models[0], 'low').body;
  assert.ok(lo.thinking.budget_tokens < hi.thinking.budget_tokens);
  const off = T.applyParams({ model: 'big-1', max_tokens: 8000, messages: [], thinking: { type: 'enabled', budget_tokens: 4000 } }, base({ params: { thinking: 'off' } }), p.models[0], 'high').body;
  assert.equal(off.thinking, undefined);
  const tiny = T.applyParams({ model: 'tiny-1', max_tokens: 8000, messages: [] }, p, p.models[1], 'high').body;
  assert.equal(tiny.thinking, undefined);
});

test('模型映射：后台 haiku → 小任务模型；未知 → 会话主模型', () => {
  const p = base();
  assert.equal(T.mapModel('claude-haiku-4-5', p, 'big-1'), 'tiny-1');
  assert.equal(T.mapModel('claude-opus-5-5', p, 'big-1'), 'big-1');
  assert.equal(T.mapModel('tiny-1', p, 'big-1'), 'tiny-1');
});

test('兼容裁剪：去缓存标记 / 精简字段 / 服务端工具 / 不认图片 / 历史思考', () => {
  const p = base();
  const body = {
    model: 'tiny-1', max_tokens: 100, context_management: {}, output_config: { effort: 'high' },
    system: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }],
    tools: [{ name: 'Bash', input_schema: {} }, { type: 'web_search_20250305', name: 'web_search' }],
    messages: [
      { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }, { type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'text', text: 'ok' }] },
    ],
  };
  const { body: b } = T.applyParams(body, p, p.models[1], 'high');
  assert.equal(b.context_management, undefined);
  assert.equal(b.output_config, undefined);
  assert.equal(b.system[0].cache_control, undefined);
  assert.deepEqual(b.tools.map((t) => t.name), ['Bash']);
  assert.equal(b.messages[0].content[0].type, 'text');
  assert.deepEqual(b.messages[1].content.map((x) => x.type), ['text']);
});

test('OpenAI 请求翻译：系统 / 工具调用 / 工具结果 / 图片 / reasoning_effort', () => {
  const p = base({ protocol: 'openai', baseUrl: 'https://o.example.com/v1', compat: { maxTokensField: 'max_completion_tokens' } });
  // 档位按模型自定义：xhigh 原样发（以前被折成 high）
  const m = { ...p.models[0], thinking: 'effort', efforts: [{ id: 'low', name: 'Low', value: 'low' }, { id: 'xhigh', name: 'Extra', value: 'xhigh' }], effortField: '' };
  const body = {
    model: 'big-1', max_tokens: 500, stream: true, system: 'S',
    tools: [{ name: 'Read', description: 'r', input_schema: { type: 'object', properties: { p: { type: 'string' } } } }],
    tool_choice: { type: 'any' },
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'calling' }, { type: 'tool_use', id: 'functions.Read:0', name: 'Read', input: { p: 'a' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'functions.Read:0', content: [{ type: 'text', text: 'file' }] }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] },
    ],
  };
  const o = T.openAIReasoning(T.toOpenAI(body, p, m), m, 'xhigh');
  assert.equal(o.messages[0].role, 'system');
  assert.equal(o.messages[2].tool_calls[0].id, 'functions_Read_0');
  assert.equal(o.messages[3].role, 'tool');
  assert.equal(o.messages[3].tool_call_id, 'functions_Read_0');
  assert.equal(o.messages[4].content[0].type, 'image_url');
  assert.equal(o.tools[0].function.name, 'Read');
  assert.equal(o.tool_choice, 'required');
  assert.equal(o.max_completion_tokens, 500);
  assert.equal(o.reasoning_effort, 'xhigh');
  assert.deepEqual(o.stream_options, { include_usage: true });
});

// —— 2026-10-21：自动识别 / 按模型的档位 / 老配置迁移 ——
const K = await import('./runtime/claude-model-knowledge.mjs');

test('识别：非对话模型 / 型号表 / 接口元数据 / 协议决定思考写法', () => {
  for (const id of ['mimo-v2.5-asr', 'mimo-v2.5-tts-voiceclone', 'text-embedding-3-small', 'whisper-1', 'bge-reranker-v2', 'gpt-image-1', 'gpt-live-1', 'gpt-live-1.1']) assert.equal(K.guessKind(id), 'other', id);
  for (const id of ['mimo-v2.6-pro', 'deepseek-flash', 'qwen3.8-max', 'gpt-5', 'claude-opus-5-5', 'k3']) assert.equal(K.guessKind(id), 'chat', id);
  const a = K.guessModel('mimo-v2.6-pro', { protocol: 'anthropic' });
  assert.equal(a.contextWindow, 1_000_000);
  assert.equal(a.maxOutput, 131_072);
  assert.equal(a.vision, true);
  assert.equal(a.alwaysThinks, true);
  assert.deepEqual(a.efforts.map((t) => t.id), ['off', 'on']);
  assert.deepEqual(a.efforts[0].value, { thinking: { type: 'disabled' } });
  assert.equal(a.effortDefault, '');
  assert.equal(a.source.contextWindow, 'table');
  const o = K.guessModel('mimo-v2.6-pro', { protocol: 'openai' });
  assert.equal(o.effortField, 'reasoning_effort');
  assert.deepEqual(o.efforts.map((t) => t.value), ['none', 'high']);
  // Anthropic Models API 的字段
  const api = K.guessModel('claude-x', { api: { id: 'claude-x', max_input_tokens: 500000, max_tokens: 64000, capabilities: { image_input: { supported: false } } } });
  assert.equal(api.contextWindow, 500000);
  assert.equal(api.maxOutput, 64000);
  assert.equal(api.vision, false);
  assert.equal(api.source.contextWindow, 'api');
  // OpenRouter 风格
  const orr = K.guessModel('vendor/some-model:free', { protocol: 'openai', api: { id: 'vendor/some-model:free', context_length: 65536, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['reasoning'] } });
  assert.equal(orr.contextWindow, 65536);
  assert.equal(orr.vision, true);
  assert.equal(orr.thinking, 'effort');
  // 什么都不知道：默认值、不思考、不看图
  const u = K.guessModel('my-own-model');
  assert.equal(u.contextWindow, 200_000);
  assert.equal(u.vision, false);
  assert.equal(u.thinking, 'none');
  assert.equal(u.source.contextWindow, 'default');
});

test('老配置迁移：小米那份（anthropic + …/v1、asr 当默认、全 200K）读进来就改对，原有行为不丢', () => {
  assert.equal(K.fixKnownBaseUrl('anthropic', 'https://token-plan-cn.xiaomimimo.com/v1'), 'https://token-plan-cn.xiaomimimo.com/anthropic');
  assert.equal(K.fixKnownBaseUrl('openai', 'https://token-plan-cn.xiaomimimo.com/v1'), 'https://token-plan-cn.xiaomimimo.com/v1');
  assert.equal(K.fixKnownBaseUrl('anthropic', 'https://api.deepseek.com/anthropic'), 'https://api.deepseek.com/anthropic');
  const legacyModel = (id, thinking = 'none') => ({ id, label: id, enabled: true, contextWindow: 200000, maxOutput: 32000, vision: true, thinking, params: {} });
  const p = P.normalizeProvider({
    name: '小米', protocol: 'anthropic', baseUrl: 'https://token-plan-cn.xiaomimimo.com/anthropic', defaultModel: 'mimo-v2.5-asr',
    models: [legacyModel('mimo-v2.5-asr'), legacyModel('mimo-v2.5-tts'), legacyModel('mimo-v2.6-flash'), legacyModel('mimo-v2.6-pro', 'effort'), legacyModel('my-budget', 'budget'), legacyModel('my-adaptive', 'adaptive')],
  });
  const by = Object.fromEntries(p.models.map((m) => [m.id, m]));
  assert.equal(by['mimo-v2.5-asr'].kind, 'other');
  assert.equal(by['mimo-v2.5-tts'].kind, 'other');
  assert.equal(by['mimo-v2.5-asr'].enabled, false);   // 老配置没标 kind：认出是非对话的就默认不启用
  assert.equal(by['mimo-v2.5-tts'].enabled, false);
  assert.equal(by['mimo-v2.6-flash'].enabled, true);
  assert.equal(p.defaultModel, 'mimo-v2.6-flash');
  const pro = by['mimo-v2.6-pro'];
  assert.equal(pro.contextWindow, 1_000_000);
  assert.equal(pro.maxOutput, 131_072);
  assert.equal(pro.alwaysThinks, true);
  assert.deepEqual(pro.efforts.map((t) => t.id), ['off', 'on']);
  assert.equal(pro.effortDefault, '');
  // 老的 budget：五档、默认 high（以前没选也按 high 发）；老的 adaptive：单档自适应
  assert.deepEqual(by['my-budget'].efforts.map((t) => t.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(by['my-budget'].effortDefault, 'high');
  assert.deepEqual(by['my-adaptive'].efforts.map((t) => t.id), ['adaptive']);
  // 迁移只做一次：规范化后的再规范化不变；落盘后 kind 有值，人手动打开的非对话模型不再被关掉
  const again = P.normalizeProvider(p, p);
  assert.deepEqual(again.models.map((m) => [m.id, m.kind, m.enabled, m.contextWindow, m.efforts.length, m.effortDefault]), p.models.map((m) => [m.id, m.kind, m.enabled, m.contextWindow, m.efforts.length, m.effortDefault]));
  const reopened = P.normalizeProvider({ ...p, models: p.models.map((m) => (m.id === 'mimo-v2.5-asr' ? { ...m, enabled: true } : m)) }, p);
  assert.equal(reopened.models.find((m) => m.id === 'mimo-v2.5-asr').enabled, true);
  // 选择器清单只给对话模型；「显示在模型列表」关掉的标 hidden
  const created = P.createProvider({ ...p, showInPicker: false });
  const view = P.customModelsView().filter((m) => m.provider === created.id);
  assert.deepEqual(view.map((m) => m.name).sort(), ['mimo-v2.6-flash', 'mimo-v2.6-pro', 'my-adaptive', 'my-budget']);
  assert.ok(view.every((m) => m.hidden === true));
  // 菜单的上下文徽章要知道值是不是估的（table / guess / default 加「≈」）：来源原样带出去
  const srcOf = (id) => (P.getProvider(created.id).models.find((m) => P.customModelId(created.id, m.id) === id)?.source?.contextWindow) || '';
  assert.ok(view.length && view.every((m) => m.ctxSource === srcOf(m.id)));
  assert.ok(view.some((m) => m.ctxSource), '迁移来的模型带着来源');
  assert.deepEqual(view.find((m) => m.name === 'mimo-v2.6-pro').efforts, [{ id: 'off', name: '关闭' }, { id: 'on', name: '开启' }]);
  const cid = P.customModelId(created.id, 'mimo-v2.6-pro');
  assert.equal(P.customEffortOk(cid, 'off'), true);
  assert.equal(P.customEffortOk(cid, 'xhigh'), false);
  assert.ok(P.resolveCustomModel(cid));   // 隐藏不影响正在用的会话
  P.deleteProvider(created.id);
});

test('档位：按模型的档位表发；没选用默认档、默认档空就什么都不发；不在表里的按没选', () => {
  const p = P.normalizeProvider({ name: 'M', protocol: 'anthropic', baseUrl: 'https://x.example.com/anthropic', models: [{ id: 'mimo-v2.6-pro' }] });
  const m = p.models[0];
  const send = (eff) => T.applyParams({ model: m.id, max_tokens: 1000, messages: [], thinking: { type: 'adaptive' }, output_config: { effort: 'high' } }, p, m, eff).body;
  assert.equal(send('').thinking, undefined);            // 不选 = 不发（厂商默认）
  assert.equal(send('').output_config, undefined);       // CLI 自己的 output_config.effort 不转发
  assert.deepEqual(send('off').thinking, { type: 'disabled' });
  assert.deepEqual(send('on').thinking, { type: 'enabled' });
  assert.equal(send('xhigh').thinking, undefined);       // 官方档位带过来：按没选
  // 服务策略 off：压到「关闭」档；on：没选时用最高档
  const pOff = { ...p, params: { ...p.params, thinking: 'off' } };
  assert.deepEqual(T.applyParams({ model: m.id, max_tokens: 100, messages: [] }, pOff, m, 'on').body.thinking, { type: 'disabled' });
  const pOn = { ...p, params: { ...p.params, thinking: 'on' } };
  assert.deepEqual(T.applyParams({ model: m.id, max_tokens: 100, messages: [] }, pOn, m, '').body.thinking, { type: 'enabled' });
  // 自定义写入字段：点分路径
  const q = P.normalizeProvider({ name: 'Q', protocol: 'openai', baseUrl: 'https://q.example.com/v1', models: [{ id: 'x', thinking: 'effort', efforts: [{ id: 'deep', name: '深', value: 'high' }], effortField: 'reasoning.effort', effortDefault: 'deep' }] });
  const qm = q.models[0];
  const { body, effort } = T.applyParams({ model: 'x', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }, q, qm, '');
  assert.equal(effort, 'deep');
  const oai = T.openAIReasoning(T.toOpenAI(body, q, qm), qm, effort);
  assert.deepEqual(oai.reasoning, { effort: 'high' });
  // 档位校验
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', models: [{ id: 'a', thinking: 'effort', efforts: [{ id: 'Bad Id' }] }] }), /档位 ID/);
  assert.throws(() => P.normalizeProvider({ baseUrl: 'https://x.com', models: [{ id: 'a', thinking: 'effort', efforts: [{ id: 'a' }], effortField: '__proto__.x' }] }), /写入字段/);
  // 切到「不思考」后看不见的档位表不校验（前端也放行），直接清空
  const none = P.normalizeProvider({ baseUrl: 'https://x.com', models: [{ id: 'a', thinking: 'none', efforts: [{ id: '高' }], effortDefault: '高' }] });
  assert.deepEqual([none.models[0].efforts, none.models[0].effortDefault], [[], '']);
});

test('老版 apk 的编辑器：带回空档位表又选了预算 / 自适应 / 档位，按老规则补档位，别变成什么都不发', () => {
  const p = P.normalizeProvider({ baseUrl: 'https://x.com/v1', protocol: 'openai', models: [
    { id: 'b', thinking: 'budget', efforts: [] }, { id: 'a', thinking: 'adaptive', efforts: [] }, { id: 'e', thinking: 'effort', efforts: [] }, { id: 'n', thinking: 'none', efforts: [] },
  ] });
  const by = Object.fromEntries(p.models.map((m) => [m.id, m]));
  assert.deepEqual(by.b.efforts.map((t) => t.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(by.b.effortDefault, 'high');
  assert.deepEqual([by.a.efforts.map((t) => t.id), by.a.effortDefault], [['adaptive'], 'adaptive']);
  assert.deepEqual([by.e.efforts.map((t) => t.id), by.e.effortDefault], [['low', 'medium', 'high'], 'high']);
  assert.deepEqual(by.n.efforts, []);
  const ap = P.normalizeProvider({ baseUrl: 'https://x.com/anthropic', models: [{ id: 'b', thinking: 'budget', efforts: [], maxOutput: 32000 }] });
  assert.equal(T.applyParams({ model: 'b', max_tokens: 8000, messages: [] }, ap, ap.models[0], '').body.thinking.type, 'enabled');
});

test('小任务模型只认启用的对话模型：指到 asr 上的就地清掉，env 也不映射过去', async () => {
  const p = P.normalizeProvider({ baseUrl: 'https://x.com/anthropic', fastModel: 'mimo-v2.5-asr', models: [{ id: 'mimo-v2.6-flash', kind: 'chat' }, { id: 'mimo-v2.5-asr', kind: 'other', enabled: true }] });
  assert.equal(p.fastModel, '');
  const off = P.normalizeProvider({ baseUrl: 'https://x.com/anthropic', fastModel: 'b', models: [{ id: 'a', kind: 'chat' }, { id: 'b', kind: 'chat', enabled: false }] });
  assert.equal(off.fastModel, '');
  const env = await X.providerEngineEnv({}, { provider: { ...p, id: 'p-000000', fastModel: 'mimo-v2.5-asr' }, model: p.models[0], effort: '' });
  assert.equal(env.ANTHROPIC_SMALL_FAST_MODEL, 'mimo-v2.6-flash');
});

test('上游报错：非 JSON 的 429 保留 429（CLI 照样重试、错误卡说限流），非 JSON 的 4xx 才改 400', () => {
  const prov = { name: '网关', protocol: 'openai', baseUrl: 'https://g.example.com/v1' };
  const r429 = X.upstreamError(prov, 'https://g.example.com/v1/chat/completions', 429, '<html>429 Too Many Requests</html>');
  assert.deepEqual([r429.status, r429.type], [429, 'rate_limit_error']);
  const r502 = X.upstreamError(prov, 'u', 502, 'Bad Gateway');
  assert.deepEqual([r502.status, r502.type], [502, 'api_error']);
  const r418 = X.upstreamError(prov, 'u', 418, 'teapot');
  assert.deepEqual([r418.status, r418.type], [400, 'invalid_request_error']);
  assert.equal(X.upstreamError(prov, 'u', 429, JSON.stringify({ error: { message: 'slow down' } })), null);   // JSON 的照原样转发
});

test('隐私：safeguards 一律不发给第三方；metadata 只有官方端点才转发', () => {
  const p = base();
  const b = T.applyParams({ model: 'tiny-1', max_tokens: 10, messages: [], safeguards: [{ classifier_context: { home_dir: 'C:/Users/x' } }], metadata: { user_id: 'acct' } }, p, p.models[1], '').body;
  assert.equal(b.safeguards, undefined);
  assert.equal(b.metadata, undefined);
  const official = base({ preset: 'anthropic', baseUrl: 'https://api.anthropic.com', compat: { slimBody: false } });
  const b2 = T.applyParams({ model: 'tiny-1', max_tokens: 10, messages: [], safeguards: [{}], metadata: { user_id: 'acct' } }, official, official.models[1], '').body;
  assert.equal(b2.safeguards, undefined);
  assert.equal(b2.metadata.user_id, 'acct');
});

test('不思考的模型才剥历史思考；不发参数也会想的（alwaysThinks）留着', () => {
  const p = P.normalizeProvider({ name: 'A', baseUrl: 'https://a.example.com', models: [{ id: 'plain', thinking: 'none', efforts: [] }, { id: 'thinker', thinking: 'none', efforts: [], alwaysThinks: true }] });
  const msgs = [{ role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'text', text: 'ok' }] }];
  assert.deepEqual(T.applyParams({ model: 'plain', max_tokens: 10, messages: msgs }, p, p.models[0], '').body.messages[0].content.map((x) => x.type), ['text']);
  assert.deepEqual(T.applyParams({ model: 'thinker', max_tokens: 10, messages: msgs }, p, p.models[1], '').body.messages[0].content.map((x) => x.type), ['thinking', 'text']);
});

test('探测解析：输出上限与 reasoning_effort 可选值从报错原文里读', () => {
  assert.equal(X.parseLimit("'max_tokens' 10000000 is out of supported range (0, 131072]"), 131072);
  assert.equal(X.parseLimit('max_tokens supports at most 131072 completion tokens'), 131072);
  assert.equal(X.parseLimit('valid range of max_tokens is [1, 393216]'), 393216);
  assert.equal(X.parseLimit('Range of max_tokens should be [1, 131072]'), 131072);
  assert.equal(X.parseLimit('nothing here'), null);
  assert.deepEqual(X.parseEffortList("reasoning_effort must be one of 'none', 'low', 'medium' or 'high'"), ['none', 'low', 'medium', 'high']);
});

test('压缩点：自定义模型没设压缩点注整窗（CLI 新版第三方模型的「自动」是约 400K），设了按比例', async () => {
  const C = await import('./runtime/ctx-usage.mjs');
  assert.equal(C.customCompactWindow(undefined, 1_000_000), 1_000_000);
  assert.deepEqual(C.customCompactPlan(undefined, 1_000_000), { window: 1_000_000, auto: true });
  assert.equal(C.customCompactWindow(undefined, 0), 200_000);   // 没填窗口按 200K
  assert.equal(C.customCompactWindow(0.5, 1_000_000), 533_000);
  assert.equal(C.customCompactPlan(0.5, 1_000_000).auto, false);
  assert.equal(C.customCompactWindow(0.5, 32_000), 100_000);   // 到不了原生窗口以下：整窗夹进合法区间，CLI 按 min(真实窗口, 设置) 夹回
  // 官方模型同理：没拖过 = 整窗、拖到默认点以上 = 整窗、拖低了按比例
  assert.deepEqual(C.compactPlan(undefined, 'claude-opus-5-5'), { window: 1_000_000, auto: true });
  assert.deepEqual(C.compactPlan(0.99, 'claude-opus-5-5'), { window: 1_000_000, auto: true });
  assert.deepEqual(C.compactPlan(0.4, 'claude-opus-5-5'), { window: 433_000, auto: false });
  // 200K 窗口设得低：夹到 100K（约 67K 压缩），别退回不覆盖（约 167K 才压）；原生窗口不到 100K 的 CLI 自己按 min 夹回
  assert.equal(C.customCompactWindow(0.3, 200_000), 100_000);
  assert.equal(C.customCompactWindow(0.1, 64_000), 100_000);
});

const parseSse = (s) => s.split('\n\n').filter(Boolean).map((blk) => JSON.parse(blk.split('\n').find((l) => l.startsWith('data:')).slice(5)));

test('OpenAI 流式翻译：思考 → 文本 → 两个工具调用 → 用量与停止原因', () => {
  const t = new T.OpenAIStream('m1');
  let out = '';
  out += t.push({ choices: [{ delta: { reasoning_content: 'think ' } }] });
  out += t.push({ choices: [{ delta: { content: 'Hi' } }] });
  out += t.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Bash', arguments: '{"cmd":' } }] } }] });
  out += t.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] } }] });
  out += t.push({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'Read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
  out += t.push({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 7 } });
  out += t.end();
  const ev = parseSse(out);
  const types = ev.map((e) => e.type);
  assert.equal(types[0], 'message_start');
  const starts = ev.filter((e) => e.type === 'content_block_start').map((e) => e.content_block.type);
  assert.deepEqual(starts, ['thinking', 'text', 'tool_use', 'tool_use']);
  const json = ev.filter((e) => e.delta && e.delta.type === 'input_json_delta' && e.index === 2).map((e) => e.delta.partial_json).join('');
  assert.deepEqual(JSON.parse(json), { cmd: 'ls' });
  const md = ev.find((e) => e.type === 'message_delta');
  assert.equal(md.delta.stop_reason, 'tool_use');
  assert.equal(md.usage.output_tokens, 7);
  assert.equal(types.at(-1), 'message_stop');
  // 每个 start 都有配对的 stop
  assert.equal(ev.filter((e) => e.type === 'content_block_stop').length, 4);
});

// —— 代理端到端：假上游（Anthropic / OpenAI 两种），走真代理 + 真改写 ——
async function fakeUpstream(handler) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    seen.push({ url: req.url, headers: req.headers, body });
    handler(req, res, body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}

test('代理：Anthropic 协议改写参数、换鉴权、不外泄 OAuth、按强度给思考', async () => {
  const up = await fakeUpstream((req, res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 3, output_tokens: 1 } })); });
  try {
    const p = P.createProvider({ name: 'Fake', baseUrl: up.url, apiKey: 'k-anth', compat: { useProxy: false }, params: { temperature: 0.2 }, models: [{ id: 'big-1', thinking: 'budget', maxOutput: 20000 }] });
    const env = await X.providerEngineEnv({ CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret', PATH: 'x' }, { provider: P.getProvider(p.id), model: P.getProvider(p.id).models[0], effort: 'low' });
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.ok(env.ANTHROPIC_BASE_URL.includes('/p/' + p.id + '/low/big-1'));
    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer oauth-secret', 'anthropic-beta': 'x' }, body: JSON.stringify({ model: 'big-1', max_tokens: 1000, messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r.status, 200);
    const s = up.seen[0];
    assert.equal(s.headers['x-api-key'], 'k-anth');
    assert.equal(s.headers.authorization, undefined);
    assert.equal(s.headers['anthropic-beta'], undefined);
    assert.equal(s.body.temperature, 0.2);
    assert.equal(s.body.thinking.type, 'enabled');
    assert.ok(X.providerLog(p.id).length >= 1);
    P.deleteProvider(p.id);
  } finally { up.close(); }
});

test('计费头：非官方上游剥掉 CLI 每次都变的 x-anthropic-billing-header（否则前缀缓存全灭）', async () => {
  const H = 'x-anthropic-billing-header: cc_version=2.1.321.eac; cc_entrypoint=sdk-ts; cch=b4b20; cc_prompt_id=71917140-f0fb-41c4-bb4d-eea6fbcbbba1;';
  const sys = [{ type: 'text', text: H }, { type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }];
  assert.deepEqual(T.stripBillingHeader({ system: sys }).system, [sys[1]]);
  assert.equal(T.stripBillingHeader({ system: H + '\nrest' }).system, 'rest');
  assert.deepEqual(T.stripBillingHeader({ system: [{ type: 'text', text: H + '\nkeep me' }] }).system, [{ type: 'text', text: 'keep me' }]);
  const plain = { system: [{ type: 'text', text: 'mentions x-anthropic-billing-header: later' }] };
  assert.equal(T.stripBillingHeader(plain), plain);
  const up = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })); });
  const anth = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 3, output_tokens: 1 } })); });
  try {
    const send = async (p) => {
      const env = await X.providerEngineEnv({ PATH: 'x' }, { provider: P.getProvider(p.id), model: P.getProvider(p.id).models[0], effort: '' });
      const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', max_tokens: 100, system: sys, messages: [{ role: 'user', content: 'hi' }] }) });
      assert.equal(r.status, 200);
      P.deleteProvider(p.id);
    };
    await send(P.createProvider({ name: 'O', protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'k', compat: { useProxy: false }, models: [{ id: 'm' }] }));
    assert.equal(up.seen[0].body.messages[0].role, 'system');
    assert.equal(up.seen[0].body.messages[0].content, 'You are Claude Code.');
    await send(P.createProvider({ name: 'A', baseUrl: anth.url, apiKey: 'k', compat: { useProxy: false }, models: [{ id: 'm' }] }));
    assert.ok(!JSON.stringify(anth.seen[0].body.system).includes('billing-header'));
  } finally { up.close(); anth.close(); }
});

test('fast：只有官方 api.anthropic.com + 实测支持的 Opus 才算；第三方地址、OpenAI 协议、Sonnet 一律不算', () => {
  const off = P.normalizeProvider({ name: 'A', baseUrl: 'https://api.anthropic.com', models: [{ id: 'claude-opus-5-5' }, { id: 'claude-opus-4-7' }, { id: 'claude-sonnet-5-5' }] });
  assert.equal(P.customSupportsFast(off, off.models[0]), true);
  assert.equal(P.customSupportsFast(off, off.models[1]), false);   // Opus 4.7 走 API 带 speed 必 400
  assert.equal(P.customSupportsFast(off, off.models[2]), false);
  const relay = P.normalizeProvider({ name: 'R', baseUrl: 'https://relay.example.com', models: [{ id: 'claude-opus-5-5' }] });
  assert.equal(P.customSupportsFast(relay, relay.models[0]), false);
  const oai = P.normalizeProvider({ name: 'O', protocol: 'openai', baseUrl: 'https://api.anthropic.com/v1', models: [{ id: 'claude-opus-5-5' }] });
  assert.equal(P.customSupportsFast(oai, oai.models[0]), false);
  // 探测结论压过实测表
  P._resetFastProbesForTests({ 'claude-opus-5-5': { ok: false, at: Date.now() }, 'claude-sonnet-5-5': { ok: true, at: Date.now() } });
  assert.equal(P.customSupportsFast(off, off.models[0]), false);
  assert.equal(P.customSupportsFast(off, off.models[2]), true);
  // 过期的探测不算，回落实测表
  P._resetFastProbesForTests({ 'claude-opus-5-5': { ok: false, at: Date.now() - P.FAST_PROBE_TTL - 1 } });
  assert.equal(P.customSupportsFast(off, off.models[0]), true);
  P._resetFastProbesForTests();
});

test('官方 API：CLI 的 beta 头照转（context_management 离了 beta 头必 400）；第三方剥头时连依赖字段一起剥；speed 只由开关决定', () => {
  const body = { model: 'claude-opus-5-5', max_tokens: 100, messages: [], context_management: { edits: [] }, speed: 'fast' };
  const off = P.normalizeProvider({ name: 'A', preset: 'anthropic', baseUrl: 'https://api.anthropic.com', compat: { stripBetas: true, slimBody: false }, params: { extraBody: '{"speed":"fast","x":1}' }, models: [{ id: 'claude-opus-5-5' }] });
  assert.equal(T.keepsBetas(off), true);                      // 老配置勾着「去掉 beta 请求头」也照转
  const o = T.applyParams(body, off, off.models[0], '').body;
  assert.deepEqual(o.context_management, { edits: [] });
  assert.equal(o.speed, undefined);                           // CLI 带的、额外请求体写的 speed 都不发
  assert.equal(o.x, 1);
  const third = P.normalizeProvider({ name: 'R', baseUrl: 'https://relay.example.com', compat: { stripBetas: true, slimBody: false }, models: [{ id: 'claude-opus-5-5' }] });
  assert.equal(T.keepsBetas(third), false);
  assert.equal(T.applyParams(body, third, third.models[0], '').body.context_management, undefined);
  const keep = P.normalizeProvider({ name: 'K', baseUrl: 'https://relay.example.com', compat: { stripBetas: false, slimBody: false }, models: [{ id: 'm' }] });
  assert.deepEqual(T.applyParams(body, keep, keep.models[0], '').body.context_management, { edits: [] });
  assert.equal(T.applyParams(body, keep, keep.models[0], '').body.speed, 'fast');   // 第三方的 speed 不归开关管，原样
});

test('fast 自动识别：官方地址逐个型号真打一次，200 / fast 额度 429 = 支持，400 不认 speed = 不支持，网络错不下结论', async () => {
  P._fastHostForTests('127.0.0.1');
  P._resetFastProbesForTests();
  X._resetFastProbeStateForTests();
  const up = await fakeUpstream((req, res, body) => {
    const err = (status, type, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };
    if (body.model === 'claude-sonnet-5-5') return err(400, 'invalid_request_error', "'claude-sonnet-5-5' does not support the `speed` parameter. This feature is only available on supported models.");
    if (body.model === 'claude-opus-5') return err(429, 'rate_limit_error', 'rate limit of 0 fast mode input tokens per minute');
    if (body.model === 'flaky') return err(500, 'api_error', 'boom');
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [], usage: { input_tokens: 1, output_tokens: 1, speed: 'fast' } }));
  });
  try {
    const p = P.createProvider({ name: 'Anth', baseUrl: up.url, apiKey: 'k', compat: { useProxy: false }, models: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5' }, { id: 'flaky' }, { id: 'off', enabled: false }] });
    const changes = [];
    const unsub = X.onFastProbeChange((e) => changes.push(e));
    assert.equal(await X.ensureFastProbes(P.getProvider(p.id)), 3);
    const sent = up.seen.filter((s) => s.body);
    assert.ok(sent.every((s) => s.body.speed === 'fast' && s.body.max_tokens === 1 && /fast-mode-2026-02-01/.test(s.headers['anthropic-beta'])));
    assert.ok(!sent.some((s) => s.body.model === 'off'));
    assert.equal(P.fastProbe('claude-opus-5-5'), true);
    assert.equal(P.fastProbe('claude-sonnet-5-5'), false);
    assert.equal(P.fastProbe('claude-opus-5'), true);
    assert.equal(P.fastProbe('flaky'), null);
    assert.equal(changes.length, 3);
    const view = P.customModelsView().filter((m) => m.provider === p.id);
    assert.deepEqual(view.map((m) => [m.id.split(':').pop(), m.fast]), [['claude-opus-5-5', true], ['claude-sonnet-5-5', false], ['claude-opus-5', true], ['flaky', false]]);
    // 探过的不重探；不下结论的 10 分钟内也不重探
    const n = up.seen.length;
    assert.equal(await X.ensureFastProbes(P.getProvider(p.id)), 0);
    assert.equal(up.seen.length, n);
    unsub();
    P.deleteProvider(p.id);
  } finally { up.close(); P._resetFastProbesForTests(); X._resetFastProbeStateForTests(); }
});

test('代理 fast：带 speed 与 beta 头；fast 额度 429 当场按普通速度重发、退避期内不再带、通知正在跑的轮', async () => {
  P._fastHostForTests('127.0.0.1');
  X._resetFastForTests();
  let refuse = false;
  const up = await fakeUpstream((req, res, body) => {
    if (refuse && body.speed === 'fast') { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed your organization’s rate limit of 0 fast mode input tokens per minute' } })); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 3, output_tokens: 1 } }));
  });
  try {
    const p = P.createProvider({ name: 'Anth', baseUrl: up.url, apiKey: 'k', compat: { useProxy: false }, retries: 2, models: [{ id: 'claude-opus-5-5' }] });
    const prov = P.getProvider(p.id);
    const env = await X.providerEngineEnv({}, { provider: prov, model: prov.models[0], effort: 'high', fast: true });
    assert.ok(env.ANTHROPIC_BASE_URL.includes('/p/' + p.id + '/high.f/claude-opus-5-5'));
    const call = () => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal((await call()).status, 200);
    assert.equal(up.seen[0].body.speed, 'fast');
    assert.match(up.seen[0].headers['anthropic-beta'], /fast-mode-2026-02-01/);

    refuse = true;
    const events = [];
    const off = X.onFastFallback((e) => events.push(e));
    const n = up.seen.length;
    assert.equal((await call()).status, 200);
    assert.equal(up.seen.length - n, 2);                  // fast 那次不走通用重试：一次 429 + 一次普通速度
    assert.equal(up.seen.at(-1).body.speed, undefined);
    assert.equal(up.seen.at(-1).headers['anthropic-beta'], undefined);
    assert.equal(events.length, 1);
    assert.equal(X.fastCooling(p.id), true);
    off();

    const m = up.seen.length;
    assert.equal((await call()).status, 200);             // 退避期内直接普通速度
    assert.equal(up.seen.length - m, 1);
    assert.equal(up.seen.at(-1).body.speed, undefined);

    // 不开 fast 的轮（路径没有 .f）从不带
    const plain = await X.providerEngineEnv({}, { provider: prov, model: prov.models[0], effort: 'high' });
    assert.ok(!plain.ANTHROPIC_BASE_URL.includes('.f/'));
    P.deleteProvider(p.id);
  } finally { up.close(); X._resetFastForTests(); }
});

test('代理：OpenAI 协议流式整体翻译成 Anthropic SSE', async () => {
  const up = await fakeUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  try {
    const p = P.createProvider({ name: 'Oai', protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'k-oai', compat: { useProxy: false }, models: [{ id: 'gpt-x' }] });
    const env = await X.providerEngineEnv({}, { provider: P.getProvider(p.id), model: P.getProvider(p.id).models[0], effort: '' });
    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-x', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
    const text = await r.text();
    const ev = parseSse(text);
    const textOut = ev.filter((e) => e.delta && e.delta.type === 'text_delta').map((e) => e.delta.text).join('');
    assert.equal(textOut, 'Hello');
    assert.equal(up.seen[0].url, '/v1/chat/completions');
    assert.equal(up.seen[0].headers.authorization, 'Bearer k-oai');
    assert.equal(ev.find((e) => e.type === 'message_delta').usage.output_tokens, 2);
    P.deleteProvider(p.id);
  } finally { up.close(); }
});

// —— 直接填官方 OpenAI 地址的服务 ——
// 真地址一个请求都不许发出去：发往 api.openai.com 的改打本机假上游，记下原来的地址
async function withFakeOpenAI(handler, run) {
  const up = await fakeUpstream(handler);
  const real = globalThis.fetch, sent = [];
  globalThis.fetch = (url, init = {}) => {
    const u = new URL(String(url));
    if (!/(^|\.)openai\.(azure\.)?com$/.test(u.hostname)) return real(url, init);
    sent.push(u.hostname + u.pathname);
    const { dispatcher: _d, ...rest } = init;
    return real(up.url + u.pathname + u.search, rest);
  };
  try { await run({ up, sent }); } finally { globalThis.fetch = real; up.close(); }
}
const sseEnd = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')); };
const CALL_STREAM = [
  { type: 'response.created', response: { id: 'r1' } },
  { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs1' } },
  { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: '先看目录' },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs1', summary: [{ type: 'summary_text', text: '先看目录' }], encrypted_content: 'ENC-DIRECT' } },
  { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_1', name: 'Bash', arguments: '' } },
  { type: 'response.function_call_arguments.delta', item_id: 'fc1', output_index: 1, delta: '{"command":"ls"}' },
  { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_1', name: 'Bash', arguments: '{"command":"ls"}' } },
  { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 5 } } },
];
const TOOL = { name: 'Bash', description: 'run', input_schema: { type: 'object', properties: { command: { type: 'string' } } } };
const ASTRA = { id: 'gpt-6.3-astra', thinking: 'effort', efforts: [{ id: 'off', value: 'none' }, { id: 'high', value: 'high' }, { id: 'max', value: 'max' }] };
const officialSvc = (over = {}) => P.createProvider({ name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', authStyle: 'bearer', apiKey: 'k-off', retries: 0, compat: { maxTokensField: 'max_completion_tokens' }, models: [ASTRA], ...over });
async function askAs(pid, effort, body) {
  const provider = P.getProvider(pid);
  const env = await X.providerEngineEnv({}, { provider, model: provider.models[0], effort });
  return fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: provider.models[0].id, max_tokens: 1000, messages: [{ role: 'user', content: 'ls' }], ...body }) });
}

test('直接填官方 OpenAI：带工具又要推理的走 Responses，翻回 Anthropic，下一步带回推理', async () => {
  await withFakeOpenAI((req, res) => {
    if (req.url !== '/v1/responses') { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Function tools with reasoning_effort are not supported in /v1/chat/completions. Please use /v1/responses instead.', type: 'invalid_request_error' } })); return; }
    sseEnd(res, CALL_STREAM);
  }, async ({ up, sent }) => {
    const p = officialSvc();
    try {
      const r = await askAs(p.id, 'high', { stream: true, tools: [TOOL] });
      assert.equal(r.status, 200);
      const ev = parseSse(await r.text());
      assert.deepEqual(sent, ['api.openai.com/v1/responses'], '没有先去 Chat 撞一次 400');
      const b = up.seen[0].body;
      assert.equal(b.model, 'gpt-6.3-astra');
      assert.equal(b.reasoning.effort, 'high');
      assert.equal(b.store, false);
      assert.equal(b.max_output_tokens, 1000);
      assert.deepEqual(b.tools.map((t) => [t.type, t.name]), [['function', 'Bash']]);
      assert.equal(up.seen[0].headers.authorization, 'Bearer k-off');
      assert.equal(ev.find((e) => e.type === 'message_start').message.model, 'gpt-6.3-astra', '任务卡按它认实际型号');
      const use = ev.find((e) => e.content_block?.type === 'tool_use').content_block;
      assert.deepEqual([use.id, use.name], ['call_1', 'Bash']);
      assert.equal(ev.filter((e) => e.delta?.type === 'input_json_delta').map((e) => e.delta.partial_json).join(''), '{"command":"ls"}');
      assert.equal(ev.filter((e) => e.delta?.type === 'thinking_delta').map((e) => e.delta.thinking).join(''), '先看目录');
      const end = ev.find((e) => e.type === 'message_delta');
      assert.equal(end.delta.stop_reason, 'tool_use');
      assert.deepEqual([end.usage.input_tokens, end.usage.cache_read_input_tokens, end.usage.output_tokens], [60, 40, 5]);

      // 下一步：不流式，照样改道，上一步的加密推理跟着调用回去
      const next = await askAs(p.id, 'high', { tools: [TOOL], messages: [
        { role: 'user', content: 'ls' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'a.txt' }] },
      ] });
      const msg = await next.json();
      assert.equal(msg.model, 'gpt-6.3-astra');
      assert.equal(msg.content.at(-1).type, 'tool_use');
      const input = up.seen[1].body.input;
      assert.ok(input.some((x) => x.type === 'reasoning' && x.encrypted_content === 'ENC-DIRECT'));
      assert.ok(input.some((x) => x.type === 'function_call_output' && x.call_id === 'call_1'));

      // 换一个服务（另一把 Key）：别的组织的密文不能带过去
      const other = officialSvc({ name: 'OpenAI 2', apiKey: 'k-two' });
      await (await askAs(other.id, 'high', { tools: [TOOL], messages: [
        { role: 'user', content: 'ls' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'ls' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'a.txt' }] },
      ] })).text();
      assert.ok(!up.seen[2].body.input.some((x) => x.type === 'reasoning'));
      P.deleteProvider(other.id);
    } finally { P.deleteProvider(p.id); }
  });
});

test('直接填官方 OpenAI：不带工具或关了思考的留在 Chat；上游报错照样转成人话', async () => {
  let refuse = false;
  await withFakeOpenAI((req, res) => {
    if (refuse) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } })); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
  }, async ({ up, sent }) => {
    const p = officialSvc();
    try {
      assert.equal((await askAs(p.id, 'high', {})).status, 200);
      assert.equal((await askAs(p.id, 'off', { tools: [TOOL] })).status, 200);
      assert.deepEqual(sent, ['api.openai.com/v1/chat/completions', 'api.openai.com/v1/chat/completions']);
      assert.equal(up.seen[0].body.reasoning_effort, 'high');
      refuse = true;
      const bad = await askAs(p.id, 'high', { stream: true, tools: [TOOL] });
      assert.equal(bad.status, 400);
      assert.match((await bad.json()).error.message, /API Key 被拒绝（401）：Incorrect API key provided/);
      assert.equal(sent.at(-1), 'api.openai.com/v1/responses');
    } finally { P.deleteProvider(p.id); }
  });
});

// 两条路各自的半句话：Chat Completions 与 Responses
const HALF = {
  chat: (n) => `data: ${JSON.stringify({ choices: [{ delta: { content: `半句${n}` } }] })}\n\n`,
  responses: (n) => { const e = { type: 'response.output_text.delta', output_index: 0, delta: `半句${n}` }; return `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`; },
};
const until = async (ok, ms = 3000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 10)); } return true; };

test('上游半路断流或报错：只发一条错误、不补正常结束，记成 502；Chat 与 Responses 一样', async () => {
  for (const [route, how, re] of [['responses', 'drop', /./], ['responses', 'error', /upstream exploded/], ['chat', 'drop', /./], ['chat', 'error', /upstream exploded/]]) {
    await withFakeOpenAI((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(HALF[route](1));
      setTimeout(() => {
        if (how === 'drop') { res.destroy(); return; }
        res.end(`data: ${JSON.stringify(route === 'chat' ? { error: { message: 'upstream exploded' } } : { type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'upstream exploded' } } })}\n\n`);
      }, 40);
    }, async ({ sent }) => {
      const p = officialSvc(), name = `${route}/${how}`;
      try {
        const r = await askAs(p.id, 'high', { stream: true, ...(route === 'responses' ? { tools: [TOOL] } : {}) });
        const ev = parseSse(await r.text());
        assert.match(sent.at(-1), route === 'chat' ? /chat\/completions$/ : /responses$/, name);
        assert.ok(ev.some((e) => e.delta?.text === '半句1'), name);
        assert.deepEqual(ev.filter((e) => ['error', 'message_delta', 'message_stop'].includes(e.type)).map((e) => e.type), ['error'], name);
        assert.match(ev.at(-1).error.message, re, name);
        const log = X.providerLog(p.id)[0];
        assert.equal(log.status, 502, name);
        assert.ok(log.error, name);
      } finally { P.deleteProvider(p.id); }
    });
  }
});

test('会话在出字途中停止：上游立刻断开，不在后台把整段读完；记成客户端中止', async () => {
  for (const route of ['chat', 'responses']) {
    let closed = false;
    // 说两句就不出声、也不断开：要等下一块才肯断的，这里就断不开
    await withFakeOpenAI((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(HALF[route](1) + HALF[route](2));
      res.on('close', () => { closed = true; });
    }, async () => {
      const p = officialSvc(), provider = P.getProvider(p.id);
      try {
        const env = await X.providerEngineEnv({}, { provider, model: provider.models[0], effort: 'high' });
        const ac = new AbortController();
        const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-6.3-astra', stream: true, max_tokens: 1000, messages: [{ role: 'user', content: 'ls' }], ...(route === 'responses' ? { tools: [TOOL] } : {}) }) });
        const rd = r.body.getReader(), dec = new TextDecoder();
        for (let text = ''; !text.includes('半句2');) text += dec.decode((await rd.read()).value, { stream: true });
        ac.abort();
        await rd.read().catch(() => {});
        assert.ok(await until(() => closed), `${route}：上游连接断开了`);
        assert.ok(await until(() => X.providerLog(p.id)[0]), route);
        assert.deepEqual([X.providerLog(p.id).length, X.providerLog(p.id)[0].status], [1, 499], route);
      } finally { P.deleteProvider(p.id); }
    });
  }
});

test('直接填 Azure OpenAI：先打 Chat，被拒了才改道，同一型号下次直接改道', async () => {
  await withFakeOpenAI((req, res) => {
    if (req.url.endsWith('/chat/completions')) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Function tools with reasoning_effort are not supported. Please use /v1/responses instead.' } })); return; }
    sseEnd(res, CALL_STREAM);
  }, async ({ sent }) => {
    const p = officialSvc({ baseUrl: 'https://demo.openai.azure.com/openai/v1' });
    try {
      for (let i = 0; i < 2; i++) { const r = await askAs(p.id, 'high', { stream: true, tools: [TOOL] }); assert.equal(r.status, 200); await r.text(); }
      const root = 'demo.openai.azure.com/openai/v1';
      assert.deepEqual(sent, [`${root}/chat/completions`, `${root}/responses`, `${root}/responses`]);
    } finally { P.deleteProvider(p.id); }
  });
});

test('别家的 OpenAI 兼容地址：同名型号、带工具带强度也照旧打 Chat，请求体不动', async () => {
  const up = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })); });
  try {
    const p = officialSvc({ baseUrl: up.url + '/v1', compat: { useProxy: false, maxTokensField: 'max_completion_tokens' } });
    for (const tier of ['high', 'max']) assert.equal((await askAs(p.id, tier, { tools: [TOOL] })).status, 200);
    assert.deepEqual(up.seen.map((s) => [s.url, s.body.reasoning_effort, s.body.tools.length]), [['/v1/chat/completions', 'high', 1], ['/v1/chat/completions', 'max', 1]]);
    assert.ok(up.seen.every((s) => s.body.messages && !s.body.input));
    P.deleteProvider(p.id);
  } finally { up.close(); }
});

test('测试连接与真实对话走同一个接口：官方 OpenAI 的 Max 档不在 Chat 上误报不支持', async () => {
  await withFakeOpenAI((req, res) => {
    if (req.url !== '/v1/responses') { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: "Invalid value: 'max'", param: 'reasoning_effort' } })); return; }
    sseEnd(res, [{ type: 'response.output_text.delta', output_index: 0, delta: 'OK' }, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 3, output_tokens: 1 } } }]);
  }, async ({ sent }) => {
    const p = officialSvc({ models: [{ ...ASTRA, effortDefault: 'max' }] });
    try {
      const r = await X.testProvider({ id: p.id });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(sent, ['api.openai.com/v1/responses']);
    } finally { P.deleteProvider(p.id); }
  });
});

test('代理：上游 503 先重试再成功；超限重试后如实报错', async () => {
  let n = 0;
  const up = await fakeUpstream((req, res) => {
    n++;
    if (n < 2) { res.writeHead(503); res.end('busy'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [], usage: {} }));
  });
  try {
    const p = P.createProvider({ name: 'R', baseUrl: up.url, compat: { useProxy: false }, retries: 2, models: [{ id: 'm' }] });
    const env = await X.providerEngineEnv({}, { provider: P.getProvider(p.id), model: P.getProvider(p.id).models[0], effort: '' });
    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', max_tokens: 10, messages: [] }) });
    assert.equal(r.status, 200);
    assert.equal(n, 2);
    P.deleteProvider(p.id);
  } finally { up.close(); }
});

test('代理：CLI 的 env 带真实上下文窗口、只补 1 次重试；档位 id 进地址', async () => {
  const p = P.createProvider({ name: 'E', baseUrl: 'https://e.example.com/anthropic', models: [{ id: 'mimo-v2.6-pro' }] });
  try {
    const prov = P.getProvider(p.id);
    const env = await X.providerEngineEnv({ CLAUDE_CODE_MAX_RETRIES: '10' }, { provider: prov, model: prov.models[0], effort: 'off' });
    assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '1000000');
    assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '131072');
    assert.equal(env.CLAUDE_CODE_MAX_RETRIES, '1');
    assert.ok(env.ANTHROPIC_BASE_URL.includes('/p/' + p.id + '/off/'));
  } finally { P.deleteProvider(p.id); }
});

test('代理：上游 404（地址 / 协议不对）与 401 改写成 400 + 人话，CLI 不再说「所选模型有问题」「登录失效」', async () => {
  const up = await fakeUpstream((req, res) => {
    if (req.url === '/v1/messages') { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html><body><center>404 Not Found</center><hr><center>openresty</center></body></html>'); return; }
    if (req.url === '/k/v1/messages') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Invalid API Key' } })); return; }
    res.writeHead(500); res.end();
  });
  try {
    const a = P.createProvider({ name: '小米', baseUrl: up.url + '/v1', compat: { useProxy: false }, retries: 0, models: [{ id: 'm' }] });
    const env = await X.providerEngineEnv({}, { provider: P.getProvider(a.id), model: P.getProvider(a.id).models[0], effort: '' });
    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', max_tokens: 10, messages: [] }) });
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.equal(j.error.type, 'invalid_request_error');
    assert.match(j.error.message, /接口地址错误/);
    // 不是实测过的站（小米 xiaomimimo.com）就只说「部分服务」——中转的 …/v1/messages 常常本来就是 Anthropic 接口
    assert.match(j.error.message, /部分服务的 …\/v1 仅提供 OpenAI 兼容接口/);
    const b = P.createProvider({ name: 'K', baseUrl: up.url + '/k', compat: { useProxy: false }, retries: 0, models: [{ id: 'm' }] });
    const env2 = await X.providerEngineEnv({}, { provider: P.getProvider(b.id), model: P.getProvider(b.id).models[0], effort: '' });
    const r2 = await fetch(env2.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', max_tokens: 10, messages: [] }) });
    assert.equal(r2.status, 400);
    const m2 = (await r2.json()).error.message;
    assert.match(m2, /API Key 被拒绝（401）：Invalid API Key/);
    assert.match(m2, /请在「设置 › 模型中心 › K」中检查 Key/);   // 服务名和后面的动词隔开
    assert.doesNotMatch(m2, /^模型服务「/);                            // 错误卡标题已带服务名，正文不再以它开头
    P.deleteProvider(a.id); P.deleteProvider(b.id);
  } finally { up.close(); }
});

test('设置页：Anthropic 端点下没有 /models 时去同站 /v1 拉；一键识别协议推荐能通的地址；草稿也能测', async () => {
  // 仿小米：/anthropic/v1/messages 与 /v1/chat/completions 通，/v1/messages 404，/anthropic/v1/models 404，/v1/models 有列表
  const up = await fakeUpstream((req, res) => {
    const ok = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/models') return ok({ data: [{ id: 'mimo-v2.5-asr', object: 'model' }, { id: 'mimo-v2.6-pro', object: 'model' }] });
    if (req.url === '/anthropic/v1/messages') return ok({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 3, output_tokens: 1 } });
    if (req.url === '/v1/chat/completions') return ok({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
    res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html>404</html>');
  });
  try {
    const draft = { protocol: 'anthropic', baseUrl: up.url + '/anthropic', authStyle: 'x-api-key', apiKey: 'k', compat: { useProxy: false }, headers: [], models: [] };
    const list = await X.fetchRemoteModels(draft);
    assert.deepEqual(list.map((m) => [m.id, m.kind]), [['mimo-v2.5-asr', 'other'], ['mimo-v2.6-pro', 'chat']]);
    assert.equal(list[1].contextWindow, 1_000_000);
    const d = await X.detectProtocol({ ...draft, baseUrl: up.url + '/v1', name: '小米' });
    assert.equal(d.ok, false);
    assert.equal(d.current.result, 'missing');
    assert.deepEqual([d.suggest.protocol, d.suggest.baseUrl], ['anthropic', up.url + '/anthropic']);
    assert.ok(d.results.some((r) => r.protocol === 'openai' && r.baseUrl === up.url + '/v1' && r.result === 'ok'));
    const norm = P.normalizeProvider({ ...draft, name: '草稿', models: [{ id: 'mimo-v2.6-pro' }] });
    const t = await X.testProvider({ draft: { ...norm, apiKey: 'k' } });
    assert.equal(t.ok, true);
    assert.equal(t.reply, 'OK');
    const bad = await X.testProvider({ draft: { ...norm, baseUrl: up.url + '/v1', apiKey: 'k' } });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /接口地址错误/);
  } finally { up.close(); }
});

test('探测能力逐档试时不被服务的「思考：始终关」改写；测试连接照策略发', async () => {
  const up = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: '2' }], usage: { input_tokens: 3, output_tokens: 1 } })); });
  try {
    const p = { ...P.normalizeProvider({ name: 'M', baseUrl: up.url + '/anthropic', compat: { useProxy: false }, params: { thinking: 'off' }, models: [{ id: 'mimo-v2.6-pro' }] }), apiKey: 'k' };
    const r = await X.probeModel(p, p.models[0]);
    assert.deepEqual(r.tiers.map((x) => [x.id, x.ok]), [['off', true], ['on', true]]);
    const sent = up.seen.map((s) => s.body && s.body.thinking && s.body.thinking.type).filter(Boolean);
    assert.ok(sent.includes('enabled'), '探测 on 档要真发 enabled：' + JSON.stringify(sent));
    up.seen.length = 0;
    await X.testProvider({ draft: p });
    assert.deepEqual(up.seen[0].body.thinking, { type: 'disabled' });   // 测试连接 = 真实对话没选档位时的样子（策略压到关闭档）
  } finally { up.close(); }
});

// —— 2026-10-21：型号知识和 dimensio 的自定义服务共用一份（src/model-knowledge/），以 dimensio catalog 的逐型号实测为准合表 ——
test('共用型号知识：claude-model-knowledge 只是转出；Sonnet 4.6 没有 xhigh；Haiku 4.5 的关闭档不开思考；中转省掉 claude- 前缀也认得', async () => {
  const S = await import('./model-knowledge/index.mjs');
  assert.equal(K.guessModel, S.guessModel);
  assert.equal(K.tableEntry, S.tableEntry);
  // 老配置迁移（没有档位表）按型号表补档位：Sonnet 4.6 只有四档（以前开了 xhigh，选了必 400）
  const p = P.normalizeProvider({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.example.com', models: [{ id: 'claude-sonnet-4-6', thinking: 'none' }, { id: 'claude-haiku-4-5', thinking: 'none' }, { id: 'opus-5-5', thinking: 'none' }] });
  const by = Object.fromEntries(p.models.map((m) => [m.id, m]));
  assert.deepEqual(by['claude-sonnet-4-6'].efforts.map((t) => t.id), ['low', 'medium', 'high', 'max']);
  assert.equal(by['opus-5-5'].contextWindow, 1_000_000);
  assert.equal(by['opus-5-5'].effortDefault, 'medium', 'Opus 5.5 的 API 默认档是 medium');
  const h = by['claude-haiku-4-5'];
  assert.deepEqual(h.efforts.map((t) => t.id), ['off', 'low', 'medium', 'high']);
  const send = (eff) => T.applyParams({ model: h.id, max_tokens: 1000, messages: [] }, p, h, eff).body;
  assert.equal(send('off').thinking, undefined, 'budget 方式的关闭档：不开思考');
  assert.equal(send('').thinking, undefined, '没选档位：什么都不发');
  assert.deepEqual(send('high').thinking, { type: 'enabled', budget_tokens: 12000 });
});

// —— 子 agent 调度：档位互换、跨服务路由（设置 › Claude › 对话 › 子 agent 调度偏好）——
test('子 agent 选档：官方五档 ⇄ 模型档位表，同名直取、其余按相对位置；Ultracode = 最高的开着的档', () => {
  const five = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map((id) => ({ id })) };
  const three = { efforts: [{ id: 'off' }, { id: 'minimal' }, { id: 'normal' }, { id: 'deep' }] };
  assert.equal(T.tierForLevel(five, 'xhigh'), 'xhigh');
  assert.equal(T.tierForLevel(three, 'low'), 'minimal');
  assert.equal(T.tierForLevel(three, 'medium'), 'normal');
  assert.equal(T.tierForLevel(three, 'max'), 'deep');
  assert.equal(T.tierForLevel({ efforts: [] }, 'high'), '');
  assert.equal(T.levelForTier(five, 'medium'), 'medium');
  assert.equal(T.levelForTier(three, 'deep'), 'max');
  assert.equal(T.levelForTier(three, 'off'), 'low');
  assert.equal(T.levelForTier(three, ''), 'high');            // 没选、也没默认档
  assert.equal(P.customTopTier(three), 'deep');
  assert.equal(P.customTopTier({ efforts: [{ id: 'off' }] }), '');
});

test('子 agent 选模型：主循环 / 继承档位的照用路径档；自己挑了档的换算；写了别的服务的模型名就跨服务', () => {
  const a = base();
  const big = a.models[0];   // budget 五档
  const other = { id: 'p-other0', models: [{ id: 'mimo-flash', enabled: true, efforts: [{ id: 'low' }, { id: 'high' }] }] };
  const lookup = (n) => (n === 'mimo-flash' ? { provider: other, model: other.models[0] } : null);
  const sess = T.levelForTier(big, 'xhigh');
  let r = T.pickTarget({ model: 'big-1', output_config: { effort: sess } }, a, big, 'xhigh', lookup);
  assert.deepEqual([r.model.id, r.effort, r.routed], ['big-1', 'xhigh', false]);
  r = T.pickTarget({ model: 'big-1', output_config: { effort: 'low' } }, a, big, 'xhigh', lookup);
  assert.equal(r.effort, 'low');
  r = T.pickTarget({ model: 'mimo-flash', output_config: { effort: 'medium' } }, a, big, 'xhigh', lookup);
  assert.deepEqual([r.provider.id, r.model.id, r.effort, r.routed], ['p-other0', 'mimo-flash', 'low', true]);
  r = T.pickTarget({ model: 'claude-haiku-4-5' }, a, big, 'xhigh', lookup);   // 后台小任务：小模型、它自己的默认档
  assert.deepEqual([r.model.id, r.effort], ['tiny-1', '']);
});

test('代理：子 agent 写了另一个服务的模型名 → 用那个服务的地址和 Key；重名型号要写 custom:<服务>:<型号>', async () => {
  const hit = (tag) => (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: tag }], usage: { input_tokens: 1, output_tokens: 1 } })); };
  const upA = await fakeUpstream(hit('A')), upB = await fakeUpstream(hit('B'));
  try {
    const a = P.createProvider({ name: 'A', baseUrl: upA.url, apiKey: 'k-a', compat: { useProxy: false }, models: [{ id: 'big-1', thinking: 'budget', maxOutput: 20000 }, { id: 'dup' }] });
    const b = P.createProvider({ name: 'B', baseUrl: upB.url, apiKey: 'k-b', compat: { useProxy: false }, models: [{ id: 'mimo-flash', thinking: 'budget', maxOutput: 8000 }, { id: 'dup' }] });
    const env = await X.providerEngineEnv({}, { provider: P.getProvider(a.id), model: P.getProvider(a.id).models[0], effort: 'max' });
    const post = (body) => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ max_tokens: 4000, messages: [{ role: 'user', content: 'hi' }], ...body }) });
    assert.equal((await post({ model: 'mimo-flash', output_config: { effort: 'low' } })).status, 200);
    assert.equal(upB.seen.length, 1);
    assert.equal(upB.seen[0].headers['x-api-key'], 'k-b');
    assert.equal(upB.seen[0].body.model, 'mimo-flash');
    assert.ok(upB.seen[0].body.max_tokens <= 8000);
    assert.equal((await post({ model: 'big-1', output_config: { effort: 'max' } })).status, 200);   // 主循环：路径档 max
    const hiBudget = upA.seen[0].body.thinking.budget_tokens;
    assert.equal((await post({ model: 'big-1', output_config: { effort: 'low' } })).status, 200);   // 同模型的子 agent 自己挑了 low
    assert.ok(upA.seen[1].body.thinking.budget_tokens < hiBudget);
    assert.equal(P.resolveSubagentModel('dup'), null);                                     // 重名：裸 id 不认
    assert.equal(P.resolveSubagentModel(`custom:${b.id}:dup`).provider.id, b.id);
    assert.ok(P.subagentModelCatalog().some((m) => m.name === `custom:${b.id}:dup`));
    assert.ok(P.subagentModelCatalog().some((m) => m.name === 'mimo-flash'));
    P.deleteProvider(a.id); P.deleteProvider(b.id);
  } finally { upA.close(); upB.close(); }
});

test('代理：点名的型号用不了 → 400 说清原因，一个上游都不打；没点名的与后台请求照旧', async () => {
  const hit = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } })); };
  const upA = await fakeUpstream(hit), upB = await fakeUpstream(hit);
  const made = [];
  try {
    const add = (name, url, over) => { const p = P.createProvider({ name, baseUrl: url, apiKey: 'k', compat: { useProxy: false }, ...over }); made.push(p.id); return p; };
    const a = add('A', upA.url, { fastModel: 'tiny-1', models: [{ id: 'big-1' }, { id: 'tiny-1' }, { id: 'Flash-X' }] });
    const b = add('B', upB.url, { models: [{ id: 'mimo-flash' }, { id: 'flash-x' }, { id: 'dup' }, { id: 'off', enabled: false }] });
    add('C', upB.url, { models: [{ id: 'dup' }] });
    const env = await X.providerEngineEnv({}, { provider: P.getProvider(a.id), model: P.getProvider(a.id).models[0], effort: '' });
    const post = async (model, { agent = 'agent-1', sub = '/v1/messages' } = {}) => {
      const r = await fetch(env.ANTHROPIC_BASE_URL + sub, { method: 'POST', headers: { 'content-type': 'application/json', ...(agent ? { 'x-claude-code-agent-id': agent } : {}) }, body: JSON.stringify({ model, max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
      return { status: r.status, body: await r.json() };
    };
    const sent = () => [upA.seen.length, upB.seen.length];
    const refused = async (model, re, opt) => {
      const before = sent();
      const r = await post(model, opt);
      assert.equal(r.status, 400, `${model} → ${r.status}`);
      assert.equal(r.body.error.type, 'invalid_request_error');
      assert.ok(r.body.error.message.includes(model), r.body.error.message);
      assert.match(r.body.error.message, re);
      assert.deepEqual(sent(), before, `${model} 不该打到上游`);
    };
    await refused('custom:h-12345678:mimo-flash', /格式无效/);
    await refused('custom:h-12345678:mimo-flash', /格式无效/, { agent: '' });
    await refused('custom:p-00000000:mimo-flash', /不存在/);
    await refused(P.customModelId(b.id, 'nope'), /不存在/);
    await refused(P.customModelId(b.id, 'off'), /已停用/);
    await refused('nope-model', /不存在.*可用模型包括/);
    await refused('zz-haiku-typo', /不存在/);
    await refused('dup', /多个服务/);
    await refused('off', /已停用/);
    await refused('auto:xyz', /不是有效的档位/);
    // CLI 先算 token 再发正文，算 token 被拒还会重试：只有正文那次进最近请求
    const names = () => X.providerLog(a.id).filter((x) => x.model === 'nope-model').map((x) => [x.status, /不存在/.test(x.error)]);
    assert.deepEqual(names(), [[400, true]]);
    for (let i = 0; i < 3; i++) await refused('nope-model', /不存在/, { sub: '/v1/messages/count_tokens' });
    assert.deepEqual(names(), [[400, true]]);

    const lands = async (model, want, opt) => {
      upA.seen.length = upB.seen.length = 0;
      assert.equal((await post(model, opt)).status, 200, String(model));
      assert.deepEqual([upA.seen.map((x) => x.body.model), upB.seen.map((x) => x.body.model)], want, String(model));
    };
    for (const name of ['', undefined, 'big-1', 'BIG-1[1m]', 'claude-fable-5', 'opus', 'default']) await lands(name, [['big-1'], []]);
    await lands('claude-haiku-4-5', [['tiny-1'], []]);
    await lands('mimo-flash', [[], ['mimo-flash']]);
    await lands('FLASH-X', [['Flash-X'], []]);   // 别的服务有只差大小写的同名型号：仍用本服务那个
    // 不带 agent 标识的是主循环与后台标题、摘要：陌生裸名字照旧由主模型接
    for (const name of ['nope-model', 'dup', 'off']) await lands(name, [['big-1'], []], { agent: '' });
    await lands('zz-haiku-typo', [['tiny-1'], []], { agent: '' });
    // 会话中途停用小任务型号：子 agent 里的后台请求仍带着环境变量里的旧名字，照旧由主模型接
    P.updateProvider(a.id, { models: [{ id: 'big-1' }, { id: 'tiny-1', enabled: false }, { id: 'Flash-X' }] });
    await lands('tiny-1', [['big-1'], []]);
    // 没配小任务型号时环境变量里写的就是主模型：它停用以后，别的会话再点它照样报错，不改用那个会话的主模型
    const d = add('D', upB.url, { models: [{ id: 'cheap' }, { id: 'pricey' }] });
    await X.providerEngineEnv({}, { provider: P.getProvider(d.id), model: P.getProvider(d.id).models[1], effort: '' });
    P.updateProvider(d.id, { models: [{ id: 'cheap' }, { id: 'pricey', enabled: false }] });
    const envD = await X.providerEngineEnv({}, { provider: P.getProvider(d.id), model: P.getProvider(d.id).models[0], effort: '' });
    env.ANTHROPIC_BASE_URL = envD.ANTHROPIC_BASE_URL;
    await refused('pricey', /已停用/);
  } finally { for (const id of made) P.deleteProvider(id); upA.close(); upB.close(); }
});

test('代理：环境变量与用户设置里配的型号不算点错名，照旧由主模型接；成员的会话不看服主的设置', async () => {
  const up = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } })); });
  const conf = mkdtempSync(path.join(os.tmpdir(), 'claude-conf-')), was = process.env.CLAUDE_CONFIG_DIR, member = 'u:env-member';
  writeFileSync(path.join(conf, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'gw-set[1m]', OTHER: 'not-a-model' } }));
  process.env.CLAUDE_CONFIG_DIR = conf;
  const p = P.createProvider({ name: 'EnvSvc', baseUrl: up.url, apiKey: 'k', compat: { useProxy: false }, models: [{ id: 'big-1' }] });
  const theirs = P.createProvider({ name: 'Theirs', baseUrl: 'https://api.example.com/anthropic', apiKey: 'k', models: [{ id: 'm-1' }] }, member);
  try {
    const envFor = (id, owner) => { const provider = P.getProvider(id, owner); return X.providerEngineEnv({ CLAUDE_CODE_SUBAGENT_MODEL: 'gw-sub[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'gw-replaced' }, { provider, model: provider.models[0], effort: '', owner }); };
    const post = async (env, model) => { const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-claude-code-agent-id': 'agent-1' }, body: JSON.stringify({ model, max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) }); return [r.status, await r.text()]; };
    const mine = await envFor(p.id);
    assert.equal(mine.CLAUDE_CODE_SUBAGENT_MODEL, 'gw-sub[1m]');
    for (const name of ['gw-sub', 'gw-sub[1m]', 'gw-set', 'gw-set[1m]']) assert.equal((await post(mine, name))[0], 200, name);
    assert.deepEqual(up.seen.map((s) => s.body.model), Array(4).fill('big-1'));
    // 被本服务的型号盖掉的变量、别的设置项：CLI 不会拿去发请求，照常报错
    for (const name of ['gw-replaced', 'not-a-model', 'gw-other']) { const [status, text] = await post(mine, name); assert.equal(status, 400, name); assert.match(text, /不存在/); }
    const [status, text] = await post(await envFor(theirs.id, member), 'gw-set');
    assert.equal(status, 400); assert.match(text, /不存在/);
    assert.equal(up.seen.length, 4);
  } finally {
    P.deleteProvider(p.id); P.deleteProvider(theirs.id, member); up.close(); rmSync(conf, { recursive: true, force: true });
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was;
  }
});

// —— 成员自带 Key（2026-10-27）：注册表按 owner 分开、代理令牌按 owner 派生、成员只许连公网 ——
const N = await import('./runtime/public-net.mjs');

test('公网守卫：内网 / 本机 / 保留地址一律拦，公网 IP 放行', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', 'not-an-ip']) assert.equal(N.isPrivateIp(ip), true, ip);
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111']) assert.equal(N.isPrivateIp(ip), false, ip);
  for (const u of ['http://127.0.0.1:11434/v1', 'http://localhost:8787', 'http://[::1]/x', 'http://router.lan', 'http://intranet', 'http://169.254.169.254/latest']) await assert.rejects(N.assertPublicUrl(u), /内网|本机/, u);
  await N.assertPublicUrl('https://1.1.1.1/v1');
});

test('成员：注册表各管各的，互相看不见、解析不到；预设里没有本机模型', () => {
  const alice = 'u:alice', bob = 'u:bob';
  assert.equal(P.customOwner({ kind: 'admin' }), 'admin');
  assert.equal(P.customOwner({ kind: 'user', key: alice, allowClaude: true }), alice);
  assert.equal(P.customOwner({ kind: 'user', key: alice, allowClaude: false }), null);
  assert.equal(P.customOwner({ kind: 'snap', snap: {} }), null);
  assert.equal(P.customOwner({ kind: 'share', key: 's:x' }), null);
  const a = P.createProvider({ name: 'Alice', baseUrl: 'https://api.example.com/anthropic', apiKey: 'k-alice', models: [{ id: 'm-1' }] }, alice);
  assert.equal(a.owner, undefined);   // 给前端的视图不带 owner
  assert.equal(P.listProviders(alice).length, 1);
  assert.equal(P.listProviders(bob).length, 0);
  assert.ok(!P.listProviders().some((p) => p.id === a.id));
  assert.equal(P.providerKey(a.id, alice), 'k-alice');
  assert.equal(P.providerKey(a.id), '');
  assert.equal(P.providerKey(a.id, bob), '');
  const mid = P.customModelId(a.id, 'm-1');
  assert.ok(P.resolveCustomModel(mid, alice));
  assert.equal(P.resolveCustomModel(mid, bob), null);
  assert.equal(P.resolveCustomModel(mid), null);
  assert.equal(P.customModelsView(alice).length, 1);
  assert.equal(P.customModelsView(bob).length, 0);
  assert.ok(!P.presetsFor(alice).some((x) => x.id === 'local'));
  assert.ok(P.presetsFor('admin').some((x) => x.id === 'local'));
  // 落盘位置：数据根下 claude-providers/users/<账号>/，不进成员的工作空间
  P._resetProvidersForTests();
  assert.equal(P.listProviders(alice).length, 1);
  assert.throws(() => P.updateProvider(a.id, { name: 'x' }, bob), /未找到该模型服务/);
  for (let i = 1; i < P.MEMBER_MAX_PROVIDERS; i++) P.createProvider({ name: 'A' + i, baseUrl: 'https://api.example.com/anthropic' }, alice);
  assert.throws(() => P.createProvider({ name: 'over', baseUrl: 'https://api.example.com/anthropic' }, alice), /最多 10 个/);
  for (const p of P.listProviders(alice)) P.deleteProvider(p.id, alice);
});

test('成员：代理令牌按 owner 分开，拿自己的令牌摸不到别人的服务；指向内网的地址代理拒发', async () => {
  const up = await fakeUpstream((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 } })); });
  try {
    const alice = 'u:alice';
    const adm = P.createProvider({ name: 'Host', baseUrl: up.url, apiKey: 'k-host', compat: { useProxy: false }, models: [{ id: 'big-1' }] });
    // 成员的服务直接写进注册表（绕过路由的地址检查），看代理这一道能不能拦住
    const mem = P.createProvider({ name: 'Mine', baseUrl: up.url, apiKey: 'k-alice', compat: { useProxy: false }, models: [{ id: 'big-1' }] }, alice);
    const envA = await X.providerEngineEnv({}, { provider: P.getProvider(mem.id, alice), model: P.getProvider(mem.id, alice).models[0], effort: '' });
    const envH = await X.providerEngineEnv({}, { provider: P.getProvider(adm.id), model: P.getProvider(adm.id).models[0], effort: '' });
    const tok = (u) => new URL(u).pathname.split('/')[1];
    assert.notEqual(tok(envA.ANTHROPIC_BASE_URL), tok(envH.ANTHROPIC_BASE_URL));
    const post = (u) => fetch(u + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'big-1', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
    // 成员令牌 + 主机的服务 id：解析不到
    const cross = await post(envA.ANTHROPIC_BASE_URL.replace('/p/' + mem.id + '/', '/p/' + adm.id + '/'));
    assert.equal(cross.status, 400);
    assert.match((await cross.json()).error.message, /已被删除/);
    // 成员自己的服务指向 127.0.0.1：代理拒发，上游一次都没收到
    const r = await post(envA.ANTHROPIC_BASE_URL);
    assert.notEqual(r.status, 200);
    assert.match((await r.json()).error.message, /内网|本机/);
    assert.equal(up.seen.length, 0);
    assert.ok(X.providerLog(mem.id, alice).length >= 1);
    assert.equal(X.providerLog(mem.id).length, 0);
    // 主机的照常通
    assert.equal((await post(envH.ANTHROPIC_BASE_URL)).status, 200);
    assert.equal(up.seen[0].headers['x-api-key'], 'k-host');
    // 随便编的令牌：404
    assert.equal((await post(envH.ANTHROPIC_BASE_URL.replace(tok(envH.ANTHROPIC_BASE_URL), '0'.repeat(32)))).status, 404);
    P.deleteProvider(adm.id); P.deleteProvider(mem.id, alice);
  } finally { up.close(); }
});

test('部署方强制走出站代理（BRIDGE_PROXY_FORCED / config.json proxyForced）：保存一律 useProxy:true，GET 带 proxyForced', async () => {
  assert.equal(P.providerProxyForced({ env: {}, cfg: {} }), false);
  assert.equal(P.providerProxyForced({ env: {}, cfg: { proxyForced: true } }), true);
  assert.equal(P.providerProxyForced({ env: { BRIDGE_PROXY_FORCED: '1' }, cfg: {} }), true);
  assert.equal(P.providerProxyForced({ env: { BRIDGE_PROXY_FORCED: '0' }, cfg: { proxyForced: true } }), false, '环境变量显式关压过 config');
  assert.equal(P.providerProxyForced({ env: {}, cfg: { proxyForced: 'yes' } }), false, 'config 只认 true');
  // 没声明：照旧尊重编辑器里的开关
  assert.equal(base({ compat: { useProxy: false } }).compat.useProxy, false);

  const { createRouter } = await import('./runtime/router.mjs');
  const { registerClaudeProviderRoutes } = await import('./routes/claude-providers.mjs');
  const router = createRouter();
  registerClaudeProviderRoutes(router, { identify: () => ({ kind: 'admin' }) });
  const server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  const get = async () => (await fetch(url + '/api/claude/providers')).json();
  try {
    assert.equal((await get()).proxyForced, false, '本体默认不强制');
    process.env.BRIDGE_PROXY_FORCED = '1';
    assert.equal((await get()).proxyForced, true);
    assert.equal(base({ compat: { useProxy: false } }).compat.useProxy, true, '强制时保存一律走代理');
    const r = await (await fetch(url + '/api/claude/providers/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Forced', baseUrl: 'https://api.example.com', compat: { useProxy: false }, models: [{ id: 'm' }] }) })).json();
    assert.equal(r.provider.compat.useProxy, true);
    P.deleteProvider(r.provider.id);
  } finally {
    delete process.env.BRIDGE_PROXY_FORCED;
    server.closeAllConnections?.(); server.close();
  }
});

// 管理员共享给成员（2026-10-28）：成员用得上、看不见地址和 Key、改不了；令牌按成员算；报错不带地址。
test('共享：管理员标了 shared 的成员才看得到；只有名字和模型，没有地址；改 / 删 / 拿 Key 都够不着；取消共享立刻没了', () => {
  const alice = 'u:alice-share';
  const sh = P.createProvider({ name: '团队网关', baseUrl: 'https://team.example.com/anthropic', apiKey: 'k-team', shared: true, models: [{ id: 'team-1' }] });
  const priv = P.createProvider({ name: '私用', baseUrl: 'https://priv.example.com/anthropic', apiKey: 'k-priv', models: [{ id: 'priv-1' }] });
  assert.equal(P.getProvider(sh.id).shared, true);
  assert.equal(P.listProviders().find((p) => p.id === sh.id).shared, true);
  // 成员：模型清单里有共享的（managed、不带地址），没有私用的
  const view = P.customModelsView(alice);
  assert.deepEqual(view.map((m) => m.id), [P.customModelId(sh.id, 'team-1')]);
  assert.equal(view[0].managed, true);
  assert.equal(view[0].baseUrl, '');
  assert.ok(!JSON.stringify(view).includes('team.example.com'));
  const sv = P.sharedProvidersView(alice);
  assert.deepEqual(sv.map((p) => p.id), [sh.id]);
  assert.ok(!JSON.stringify(sv).includes('team.example.com') && !JSON.stringify(sv).includes('k-team'));
  assert.deepEqual(P.sharedProvidersView('admin'), [], '管理员自己没有「共享过来的」');
  // 解析得到（拿到的是管理员那份：owner = admin，代理据此取管理员的 Key）；私用的解析不到
  const r = P.resolveCustomModel(P.customModelId(sh.id, 'team-1'), alice);
  assert.equal(r.provider.owner, 'admin');
  assert.equal(P.resolveCustomModel(P.customModelId(priv.id, 'priv-1'), alice), null);
  assert.equal(P.resolveSubagentModel('team-1', alice).provider.id, sh.id);
  // 成员自己的注册表里没有它：列表、改、删、Key 都够不着
  assert.equal(P.listProviders(alice).length, 0);
  assert.equal(P.getProvider(sh.id, alice), null);
  assert.equal(P.providerKey(sh.id, alice), '');
  assert.throws(() => P.updateProvider(sh.id, { baseUrl: 'https://evil.example.com' }, alice), /未找到该模型服务/);
  assert.equal(P.deleteProvider(sh.id, alice), false);
  assert.equal(P.getProvider(sh.id).baseUrl, 'https://team.example.com/anthropic');
  // 成员自己的服务标 shared 也不算
  const own = P.createProvider({ name: '我的', baseUrl: 'https://mine.example.com/anthropic', shared: true, models: [{ id: 'mine-1' }] }, alice);
  assert.equal(own.shared, false);
  assert.equal(P.updateProvider(own.id, { shared: true }, alice).shared, false);
  assert.ok(own.id !== sh.id);
  assert.deepEqual(P.customModelsView(alice).map((m) => m.provider), [own.id, sh.id], '自己的在前、共享的在后');
  assert.equal(P.customModelsView(alice).find((m) => m.provider === own.id).managed, undefined);
  // 没提 shared 的修改不动它；停用 / 取消共享，成员立刻没了
  P.updateProvider(sh.id, { name: '团队网关 2' });
  assert.equal(P.getProvider(sh.id).shared, true);
  P.updateProvider(sh.id, { enabled: false });
  assert.equal(P.resolveCustomModel(P.customModelId(sh.id, 'team-1'), alice), null);
  P.updateProvider(sh.id, { enabled: true, shared: false });
  assert.equal(P.findProvider(sh.id, alice), null);
  assert.deepEqual(P.sharedProvidersView(alice), []);
  P.deleteProvider(sh.id); P.deleteProvider(priv.id); P.deleteProvider(own.id, alice);
});

test('共享：成员 CLI 的令牌按成员算（不是管理员的）；代理用管理员的 Key 发、不查公网；摸不到没共享的；报错不带地址', async () => {
  let mode = 'ok';
  const up = await fakeUpstream((req, res) => {
    if (mode === '404') { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html>nope</html>'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  try {
    const alice = 'u:alice-share2';
    // 地址是本机：共享服务不过成员的公网限制（地址是管理员定的）
    const sh = P.createProvider({ name: 'Team', baseUrl: up.url, apiKey: 'k-team', shared: true, compat: { useProxy: false }, models: [{ id: 'big-1' }] });
    const priv = P.createProvider({ name: 'Priv', baseUrl: up.url, apiKey: 'k-priv', compat: { useProxy: false }, models: [{ id: 'big-1' }] });
    const r = P.resolveCustomModel(P.customModelId(sh.id, 'big-1'), alice);
    const envA = await X.providerEngineEnv({}, { provider: r.provider, model: r.model, effort: '', owner: alice });
    const envH = await X.providerEngineEnv({}, { provider: P.getProvider(sh.id), model: P.getProvider(sh.id).models[0], effort: '' });
    const tok = (u) => new URL(u).pathname.split('/')[1];
    assert.notEqual(tok(envA.ANTHROPIC_BASE_URL), tok(envH.ANTHROPIC_BASE_URL), '成员的 CLI 拿不到管理员的令牌');
    assert.ok(!JSON.stringify(envA).includes('k-team'));
    const post = (u) => fetch(u + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'big-1', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
    const ok = await post(envA.ANTHROPIC_BASE_URL);
    assert.equal(ok.status, 200);
    assert.equal(up.seen.at(-1).headers['x-api-key'], 'k-team');
    // 成员令牌换成管理员没共享的服务 id：解析不到
    const cross = await post(envA.ANTHROPIC_BASE_URL.replace('/p/' + sh.id + '/', '/p/' + priv.id + '/'));
    assert.equal(cross.status, 400);
    assert.equal(up.seen.length, 1);
    // 上游 404（地址不对）：给成员的话不带地址、不叫他去设置里改；管理员那边原话照旧
    mode = '404';
    const bad = await (await post(envA.ANTHROPIC_BASE_URL)).json();
    const host = new URL(up.url).host;
    assert.ok(!bad.error.message.includes(host) && !bad.error.message.includes('127.0.0.1'), bad.error.message);
    assert.match(bad.error.message, /联系管理员/);
    assert.doesNotMatch(bad.error.message, /去「设置|检测连接/);
    const adm = await (await post(envH.ANTHROPIC_BASE_URL)).json();
    assert.ok(adm.error.message.includes(host), '管理员自己看到的是完整原话');
    // 日志记在管理员那份（花的是他的 Key）
    assert.ok(X.providerLog(sh.id).length >= 2);
    assert.equal(X.providerLog(sh.id, alice).length, 0);
    // 取消共享：成员的令牌立刻解析不到
    P.updateProvider(sh.id, { shared: false });
    mode = 'ok';
    assert.equal((await post(envA.ANTHROPIC_BASE_URL)).status, 400);
    P.deleteProvider(sh.id); P.deleteProvider(priv.id);
  } finally { up.close(); }
});

test('插件服务（12-04 本机模型）：请求带 x-bridge-agent: claude；上游注释行 → 先补 message_start 再发 ping、首块不重发；local 模型放宽 CLI 流空闲上限；子 agent 目录照列本机模型、只翻 loaded 不让会话冷起', async () => {
  const S = await import('./runtime/model-services.mjs');
  const up = await fakeUpstream((req, res) => {
    if (req.url.endsWith('/v1/messages')) {   // anthropic 协议的插件服务：原样回一段
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': queued 0s\n\n');
    res.write(': loading 35%\n\n');
    setTimeout(() => {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }) + '\n\n');
      res.end('data: [DONE]\n\n');
    }, 20);
  });
  const svc = S.provideModelService('local-models', '本机模型', {
    protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'plug-key', authStyle: 'bearer', agents: ['claude'], timeoutSec: 1800,
    models: [{ id: 'qwen-a', contextWindow: 131072, maxOutput: 32768, local: true, loaded: true }, { id: 'qwen-b', local: true, loaded: false }, { id: 'remote-c' }],
  });
  const ant = S.provideModelService('local-models', '本机模型', { id: 'ant', protocol: 'anthropic', baseUrl: up.url, apiKey: 'k2', agents: ['claude'], models: ['ant-m'] });
  try {
    const pid = 'p-' + S.serviceHash('local-models', 'default', 10);
    const prov = P.findProvider(pid, P.HOST_OWNER);
    assert.ok(prov?.plugin, '插件服务进了 Claude 的服务表');
    const qa = prov.models.find((m) => m.id === 'qwen-a');
    assert.equal(qa.local, true);
    assert.equal(qa.loaded, true);
    const env = await X.providerEngineEnv({ CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1' }, { provider: prov, model: qa, effort: '' });
    assert.equal(env.CLAUDE_STREAM_IDLE_TIMEOUT_MS, '1800000', 'local 模型：按服务超时放宽');
    const envRemote = await X.providerEngineEnv({ CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1' }, { provider: prov, model: prov.models.find((m) => m.id === 'remote-c'), effort: '' });
    assert.equal(envRemote.CLAUDE_STREAM_IDLE_TIMEOUT_MS, '1', '不是 local 的不动（环境里原有的照旧）');

    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'qwen-a', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
    const ev = parseSse(await r.text());
    const types = ev.map((e) => e.type);
    assert.deepEqual(types.slice(0, 3), ['message_start', 'ping', 'ping'], '第一行注释先补 message_start，每行注释一个 ping');
    assert.equal(types.filter((t) => t === 'message_start').length, 1, '真正的首块不再重复发 message_start');
    // 12-06：message_start 带输入粗估（CLI 回复进行中的 token 数靠它），真实用量仍在 message_delta
    assert.ok(ev[0].message.usage.input_tokens > 0, 'message_start 填输入粗估');
    assert.equal(ev[0].message.usage.output_tokens, 0);
    assert.equal(ev.filter((e) => e.delta && e.delta.type === 'text_delta').map((e) => e.delta.text).join(''), '你好');
    assert.equal(types.at(-1), 'message_stop');
    assert.equal(up.seen.at(-1).headers['x-bridge-agent'], 'claude');
    assert.equal(up.seen.at(-1).headers.authorization, 'Bearer plug-key');

    // anthropic 协议的插件服务同样带
    const ap = P.findProvider('p-' + S.serviceHash('local-models', 'ant', 10), P.HOST_OWNER);
    const env2 = await X.providerEngineEnv({}, { provider: ap, model: ap.models[0], effort: '' });
    const r2 = await fetch(env2.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'ant-m', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r2.status, 200);
    assert.equal(up.seen.at(-1).url, '/v1/messages');
    assert.equal(up.seen.at(-1).headers['x-bridge-agent'], 'claude');

    // 用户自己配的服务不带
    const own = P.createProvider({ name: 'Own', protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'k-own', compat: { useProxy: false }, models: [{ id: 'own-m' }] });
    const env3 = await X.providerEngineEnv({}, { provider: P.getProvider(own.id), model: P.getProvider(own.id).models[0], effort: '' });
    await (await fetch(env3.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'own-m', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] }) })).text();
    assert.equal(up.seen.at(-1).headers['x-bridge-agent'], undefined);
    P.deleteProvider(own.id);

    // 子 agent 目录：本机模型不管加载没加载都列（这份清单进系统提示，按 loaded 筛会让加载 / 卸载一翻就改提示词）；列上的带 local
    const cat = P.subagentModelCatalog(P.HOST_OWNER).filter((m) => m.pid === pid);
    assert.deepEqual(cat.map((m) => m.name).sort(), ['qwen-a', 'qwen-b', 'remote-c']);
    assert.equal(cat.find((m) => m.name === 'qwen-a').local, true);
    assert.equal(cat.find((m) => m.name === 'qwen-b').local, true);
    assert.equal('local' in cat.find((m) => m.name === 'remote-c'), false);
    // 只翻 loaded：Claude 的会话签名（providersRev）不变 → 不冷起；内容一字未变的 update 连总版本号都不动
    const rev0 = P.providersRev(P.HOST_OWNER), all0 = S.modelServicesRev();
    svc.update({ models: [{ id: 'qwen-a', contextWindow: 131072, maxOutput: 32768, local: true, loaded: false }, { id: 'qwen-b', local: true, loaded: true }, { id: 'remote-c' }] });
    assert.equal(P.providersRev(P.HOST_OWNER), rev0, '只翻 loaded 不改 Claude 会话签名');
    assert.ok(S.modelServicesRev() > all0, 'dimensio 要知道加载状态：总版本号照加');
    const all1 = S.modelServicesRev();
    svc.update({ models: [{ id: 'qwen-a', contextWindow: 131072, maxOutput: 32768, local: true, loaded: false }, { id: 'qwen-b', local: true, loaded: true }, { id: 'remote-c' }] });
    assert.equal(S.modelServicesRev(), all1, '内容没变：不通知');
    svc.update({ models: [{ id: 'qwen-a', contextWindow: 65536, maxOutput: 32768, local: true, loaded: false }, { id: 'qwen-b', local: true, loaded: true }, { id: 'remote-c' }] });
    assert.notEqual(P.providersRev(P.HOST_OWNER), rev0, '规格变了（上下文）才改会话签名');
  } finally { svc.dispose(); ant.dispose(); up.close(); }
});

test('模型菜单（12-04 本机模型）：customModelsView 给本机型号带 local / loaded，云端型号不带；成员经 members 拿到的同样带；翻 loaded 菜单跟着变', async () => {
  const S = await import('./runtime/model-services.mjs');
  const spec = (aLoaded) => ({
    protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', authStyle: 'bearer', agents: ['claude'], members: true,
    models: [{ id: 'qwen-a', local: true, loaded: aLoaded }, { id: 'qwen-b', local: true, loaded: false }, { id: 'remote-c' }],
  });
  const svc = S.provideModelService('local-models', '本机模型', spec(true));
  try {
    const pid = 'p-' + S.serviceHash('local-models', 'default', 10);
    for (const owner of [P.HOST_OWNER, 'u:menu-member']) {
      const v = P.customModelsView(owner).filter((m) => m.provider === pid);
      const by = (id) => v.find((m) => m.id === P.customModelId(pid, id));
      assert.equal(by('qwen-a').local, true, owner);
      assert.equal(by('qwen-a').loaded, true, owner);
      assert.equal(by('qwen-b').local, true, owner);
      assert.equal(by('qwen-b').loaded, false, owner);
      assert.equal('local' in by('remote-c'), false, owner);
      assert.equal('loaded' in by('remote-c'), false, owner);
    }
    svc.update(spec(false));
    const a = P.customModelsView(P.HOST_OWNER).find((m) => m.id === P.customModelId(pid, 'qwen-a'));
    assert.equal(a.loaded, false, '卸载后菜单视图跟着变');
    // 子 agent 目录（进系统提示）照旧只带 local、不带 loaded
    const cat = P.subagentModelCatalog(P.HOST_OWNER).filter((m) => m.pid === pid);
    assert.ok(cat.every((m) => !('loaded' in m)));
  } finally { svc.dispose(); }
});

test('速度档（12-12）：模型中心官方 OpenAI 型号带 speeds 进菜单；代理按 .f / .u 把型号名拼成 @fast / @ultrafast，型号没有这一档 / 换到别的服务不拼；官方 Anthropic 的 .u 按 Fast', async () => {
  const S = await import('./runtime/model-services.mjs');
  const up = await fakeUpstream((req, res) => {
    if (req.url.endsWith('/v1/messages')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
  });
  const svc = S.provideModelService('speed-hub', '模型中心', {
    protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'k', authStyle: 'bearer', agents: ['claude'],
    models: [{ id: 'gpt-6.2-astra', speeds: ['fast', 'ultrafast'] }, { id: 'gpt-6.3-astra', speeds: ['fast'] }, { id: 'plain-m' }, { id: 'weird-m', speeds: ['ludicrous'] }],
  });
  const other = S.provideModelService('speed-hub', '模型中心', { id: 'two', protocol: 'openai', baseUrl: up.url + '/v1', apiKey: 'k2', agents: ['claude'], models: [{ id: 'gpt-6.1-sol', speeds: ['fast', 'ultrafast'] }] });
  P._fastHostForTests('127.0.0.1');
  X._resetFastForTests();
  try {
    const pid = 'p-' + S.serviceHash('speed-hub', 'default', 10);
    const view = P.customModelsView().filter((m) => m.provider === pid);
    assert.deepEqual(view.map((m) => [m.id.split(':').pop(), m.speeds]),
      [['gpt-6.2-astra', ['fast', 'ultrafast']], ['gpt-6.3-astra', ['fast']], ['plain-m', []], ['weird-m', []]]);
    assert.ok(view.every((m) => m.fast === false), 'OpenAI 型号不算 fast mode（那是 Anthropic 的 speed 头）');

    const prov = P.findProvider(pid, P.HOST_OWNER);
    const model = (id) => prov.models.find((m) => m.id === id);
    const ask = async (env, name) => {
      const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: name, max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
      assert.equal(r.status, 200);
      return up.seen.at(-1).body.model;
    };
    const envU = await X.providerEngineEnv({}, { provider: prov, model: model('gpt-6.2-astra'), effort: '', speed: 'ultrafast' });
    assert.ok(envU.ANTHROPIC_BASE_URL.includes(`/p/${pid}/-.u/gpt-6.2-astra`));
    assert.equal(await ask(envU, 'gpt-6.2-astra'), 'gpt-6.2-astra@ultrafast');
    // 同一服务里的别的型号（后台小任务 / 子 agent 点名）：它的 speeds 里没有 Ultrafast 就不拼
    assert.equal(await ask(envU, 'gpt-6.3-astra'), 'gpt-6.3-astra');
    // 换到别的服务（pick.routed）：哪怕那边有这一档也不拼
    assert.equal(await ask(envU, 'gpt-6.1-sol'), 'gpt-6.1-sol');

    const envF = await X.providerEngineEnv({}, { provider: prov, model: model('gpt-6.2-astra'), effort: '', speed: 'fast' });
    assert.ok(envF.ANTHROPIC_BASE_URL.includes('/-.f/'));
    assert.equal(await ask(envF, 'gpt-6.2-astra'), 'gpt-6.2-astra@fast');
    assert.equal(await ask(envF, 'gpt-6.3-astra'), 'gpt-6.3-astra@fast');

    const envP = await X.providerEngineEnv({}, { provider: prov, model: model('plain-m'), effort: '', speed: 'fast' });
    assert.equal(await ask(envP, 'plain-m'), 'plain-m', '没有速度档的型号不拼');
    const envS = await X.providerEngineEnv({}, { provider: prov, model: model('gpt-6.2-astra'), effort: '' });
    assert.ok(!/\.[fu]\//.test(envS.ANTHROPIC_BASE_URL));
    assert.equal(await ask(envS, 'gpt-6.2-astra'), 'gpt-6.2-astra', 'Standard 不拼');

    // 官方 Anthropic 服务只有 Fast：路径 .u 也按 Fast 带 speed 头
    const ap = P.createProvider({ name: 'Anth', baseUrl: up.url, apiKey: 'k', compat: { useProxy: false }, models: [{ id: 'claude-opus-5-5' }] });
    const aprov = P.getProvider(ap.id);
    assert.deepEqual(P.customSpeeds(aprov, aprov.models[0]), ['fast']);
    const envA = await X.providerEngineEnv({}, { provider: aprov, model: aprov.models[0], effort: '', speed: 'ultrafast' });
    await ask(envA, 'claude-opus-5-5');
    assert.equal(up.seen.at(-1).body.speed, 'fast');
    assert.match(up.seen.at(-1).headers['anthropic-beta'], /fast-mode-2026-02-01/);
    // 老写法 fast: true 照旧是 .f
    const envOld = await X.providerEngineEnv({}, { provider: aprov, model: aprov.models[0], effort: 'high', fast: true });
    assert.ok(envOld.ANTHROPIC_BASE_URL.includes('/high.f/'));
    P.deleteProvider(ap.id);
  } finally { svc.dispose(); other.dispose(); up.close(); X._resetFastForTests(); }
});
