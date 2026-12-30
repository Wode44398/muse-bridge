import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-byok-'));
process.env.BRIDGE_DATA_ROOT = tmp;

const S = await import('@bridge/core/runtime/model-services.mjs');
const sig = await import('./signature.mjs');
const reqMod = await import('./request.mjs');
const resMod = await import('./response.mjs');
const cat = await import('./catalog.mjs');
const callMod = await import('./call.mjs');
const watch = await import('./watch.mjs');
const accountsMod = await import('../pool/accounts.mjs');
const upstreamMod = await import('../pool/upstream.mjs');

const handles = [];
function provide(spec) {
  const h = S.provideModelService('test-plugin', '测试插件', spec);
  handles.push(h);
  cat._resetByokCatalogForTest();
  return h;
}
function clearServices() {
  while (handles.length) handles.pop().dispose();
  cat._resetByokCatalogForTest();
}

after(() => {
  clearServices();
  upstreamMod._resetUpstreamForTest();
  watch._resetByokWatchForTest();
  rmSync(tmp, { recursive: true, force: true });
});

// —— 签名 ——

test('签名：思考块装进 thoughtSignature（合法 base64）能原样解回；Google 的真签名不认；发给 Google 前换成占位', () => {
  const blocks = [{ type: 'thinking', thinking: '先读文件', signature: 'sig-abc' }, { type: 'redacted_thinking', data: 'ZW5j' }];
  const s = sig.encodeThinking(blocks);
  assert.ok(s.startsWith(sig.SIG_MARK));
  assert.match(s, /^[A-Za-z0-9+/]+=*$/);
  assert.deepEqual(sig.decodeThinking(s), blocks);
  assert.equal(sig.encodeThinking([]), '');
  assert.equal(sig.decodeThinking('Eo0NCooNAVjVB3uE/ndNinZ5l1m6SY8o32Ha8CRbZgupPmoG'), null);
  assert.equal(sig.decodeThinking(undefined), null);

  const body = { request: { contents: [{ role: 'model', parts: [
    { functionCall: { name: 'a', args: {} }, thoughtSignature: s },
    { functionCall: { name: 'b', args: {} }, thoughtSignature: 'Eo0NCooNAVjV' },
  ] }] } };
  const raw = Buffer.from(JSON.stringify(body));
  const out = sig.scrubForGoogle(raw, body);
  assert.ok(out);
  const parts = JSON.parse(out.toString()).request.contents[0].parts;
  assert.equal(parts[0].thoughtSignature, 'skip_thought_signature_validator');
  assert.equal(parts[1].thoughtSignature, 'Eo0NCooNAVjV', 'Google 自己的签名不动');
  const plain = { request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] } };
  assert.equal(sig.scrubForGoogle(Buffer.from(JSON.stringify(plain)), plain), null, '没带就不改写');
});

// —— 请求翻译 ——

const thinkSig = sig.encodeThinking([{ type: 'thinking', thinking: '想一下', signature: 'S1' }]);
const ccpa = () => ({
  project: 'p', model: 'byok-x', requestType: 'agent',
  request: {
    systemInstruction: { role: 'user', parts: [{ text: '你是 agy' }] },
    tools: [{ functionDeclarations: [
      { name: 'read_file', description: '读文件', parameters: { type: 'OBJECT', properties: {
        Path: { type: 'STRING', description: '路径' },
        type: { type: 'STRING', nullable: true },
        Lines: { type: 'ARRAY', items: { type: 'INTEGER' }, maxItems: '12', propertyOrdering: ['a'] },
      }, required: ['Path'] } },
      { name: 'no_params' },
    ] }],
    toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['read_file'] } },
    generationConfig: { maxOutputTokens: 4096, temperature: 0.3, thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } },
    contents: [
      { role: 'user', parts: [{ text: '读 a.png' }, { inlineData: { mimeType: 'image/jpg', data: 'QUJD' } }] },
      { role: 'model', parts: [{ thought: true, text: '历史里的思考摘要' }, { text: '我来读' }, { functionCall: { id: 'c1', name: 'read_file', args: { Path: 'a.png' } }, thoughtSignature: thinkSig }, { functionCall: { id: 'c2', name: 'read_file', args: { Path: 'b' } } }] },
      // agy 实际会把工具结果挂在 role:model 下
      { role: 'model', parts: [{ functionResponse: { id: 'c1', name: 'read_file', response: { output: '二进制图片' }, parts: [{ inlineData: { mimeType: 'image/png', data: 'UE5H' } }] } }] },
      { role: 'model', parts: [{ text: '是一张红色图片' }] },
      { role: 'user', parts: [{ text: '再读一次' }] },
    ],
  },
});

test('请求：Gemini Schema → JSON Schema；工具结果放进 user；思考块从签名还原到最前；缺的结果补「中断」；图片与参数', () => {
  const b = reqMod.toAnthropic(ccpa());
  assert.equal(b.stream, true);
  assert.equal(b.max_tokens, 4096);
  assert.equal(b.temperature, 0.3);
  assert.equal(b.system[0].text, '你是 agy');
  assert.deepEqual(b.tool_choice, { type: 'tool', name: 'read_file' });
  const rf = b.tools.find((t) => t.name === 'read_file').input_schema;
  assert.equal(rf.type, 'object');
  assert.equal(rf.properties.Path.type, 'string');
  assert.equal(rf.properties.type.type, 'string', '叫 type 的参数照样是参数');
  assert.ok(!('nullable' in rf.properties.type));
  assert.equal(rf.properties.Lines.maxItems, 12);
  assert.equal(rf.properties.Lines.items.type, 'integer');
  assert.ok(!('propertyOrdering' in rf.properties.Lines));
  assert.deepEqual(b.tools.find((t) => t.name === 'no_params').input_schema, { type: 'object', properties: {} });

  const roles = b.messages.map((m) => m.role);
  assert.deepEqual(roles, ['user', 'assistant', 'user', 'assistant', 'user']);
  const [u0, a1, u2, a3, u4] = b.messages;
  assert.equal(u0.content[1].type, 'image');
  assert.equal(u0.content[1].source.media_type, 'image/jpeg');
  assert.deepEqual(a1.content.map((x) => x.type), ['thinking', 'text', 'tool_use', 'tool_use']);
  assert.deepEqual(a1.content[0], { type: 'thinking', thinking: '想一下', signature: 'S1' });
  assert.ok(!a1.content.some((x) => x.type === 'text' && /摘要/.test(x.text)), '历史里的思考摘要不回放');
  assert.deepEqual(u2.content.map((x) => [x.type, x.tool_use_id]), [['tool_result', 'c1'], ['tool_result', 'c2']]);
  assert.deepEqual(u2.content[0].content.map((x) => x.type), ['text', 'image']);
  assert.equal(u2.content[1].is_error, true, 'agy 没给结果的调用补一条中断');
  assert.equal(a3.content[0].text, '是一张红色图片');
  assert.deepEqual(u4.content.at(-1).cache_control, { type: 'ephemeral' }, '最后一块打缓存断点');
});

test('请求：落单的工具结果改成文字；开头是 assistant 时补一条 user；没带 id 的结果按名字配对', () => {
  const b = reqMod.toAnthropic({ request: { contents: [
    { role: 'model', parts: [{ text: '你好' }] },
    { role: 'user', parts: [{ functionResponse: { id: 'ghost', name: 'x', response: { output: '孤儿' } } }, { text: '问题' }] },
    { role: 'model', parts: [{ functionCall: { name: 'grep', args: { q: 1 } } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'grep', response: { error: '没找到' } } }] },
  ] } });
  assert.deepEqual(b.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(b.messages[2].content[0].type, 'text');
  assert.match(b.messages[2].content[0].text, /孤儿/);
  const use = b.messages[3].content[0];
  const result = b.messages[4].content[0];
  assert.equal(result.tool_use_id, use.id);
  assert.equal(result.is_error, true);
  assert.equal(result.content, '没找到');
});

// —— 应答翻译 ——

const anthropicTurn = () => [
  { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 0, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先看' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '好的' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"Path":' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"a"}' } },
  { type: 'content_block_stop', index: 2 },
  { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_2', name: 'ls', input: {} } },
  { type: 'content_block_stop', index: 3 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } },
  { type: 'message_stop' },
];

test('应答：思考 / 正文 / 调用逐块翻成 CCPA；思考块跟第一个调用走签名；用量按 Gemini 口径；非流式拼成一份', () => {
  const tr = new resMod.CcpaStream({ model: 'm1' });
  const chunks = anthropicTurn().flatMap((ev) => tr.push(ev));
  chunks.push(...tr.end());
  const parts = chunks.map((c) => c.response.candidates[0].content.parts[0]);
  assert.deepEqual(parts[0], { thought: true, text: '先看' });
  assert.deepEqual(parts[1], { text: '好的' });
  assert.deepEqual(parts[2].functionCall, { name: 'read_file', args: { Path: 'a' }, id: 'toolu_1' });
  assert.deepEqual(sig.decodeThinking(parts[2].thoughtSignature), [{ type: 'thinking', thinking: '先看', signature: 'SIG' }]);
  assert.deepEqual(parts[3].functionCall, { name: 'ls', args: {}, id: 'toolu_2' });
  assert.ok(!parts[3].thoughtSignature, '签名只跟第一个调用');
  const last = chunks.at(-1).response;
  assert.equal(last.candidates[0].finishReason, 'STOP');
  assert.deepEqual(last.usageMetadata, { promptTokenCount: 1000, candidatesTokenCount: 42, totalTokenCount: 1042, cachedContentTokenCount: 900 });

  const one = resMod.aggregateChunks(chunks).response.candidates[0].content.parts;
  assert.deepEqual(one.map((p) => (p.functionCall ? 'call' : p.thought ? 'thought' : 'text')), ['thought', 'text', 'call', 'call']);
});

test('应答：输出上限截断回 MAX_TOKENS；中途出错写成最后一段正文（agy 不显示流里的 error）', () => {
  const tr = new resMod.CcpaStream({ model: 'm1' });
  tr.push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '一半' } });
  tr.push({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } });
  assert.equal(tr.end()[0].response.candidates[0].finishReason, 'MAX_TOKENS');
  const tr2 = new resMod.CcpaStream({ model: 'm1' });
  tr2.push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '一半' } });
  tr2.push({ type: 'error', error: { message: 'overloaded' } });
  assert.deepEqual(tr2.end()[0].response.candidates[0].content.parts, [{ text: '\n\n⚠ overloaded' }]);
});

// —— 目录 ——

const svc = (over = {}) => ({
  id: 'svc', name: '外接甲', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:9/anthropic', authStyle: 'none', agents: ['claude', 'agy'], logo: 'deepseek-color',
  models: [
    { id: 'deep-flash', label: 'Deep Flash', contextWindow: 200000, maxOutput: 64000, vision: true, thinking: 'effort', efforts: [{ id: 'off', name: 'Off', value: null }, { id: 'low', name: 'Low', value: 'low' }, { id: 'high', name: 'High', value: 'high' }], effortDefault: '', agents: ['agy'] },
    { id: 'plain/model', label: 'Plain', contextWindow: 64000, maxOutput: 8000, vision: false, agents: ['agy', 'claude'] },
    { id: 'claude-only', label: 'C', contextWindow: 64000, maxOutput: 8000, agents: ['claude'] },
  ],
  ...over,
});

const googleCatalog = () => JSON.stringify({
  models: {
    'gemini-4-neon-high': {
      displayName: 'Gemini 4 Neon (High)', model: 'MODEL_PLACEHOLDER_M532', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', modelProvider: 'MODEL_PROVIDER_GOOGLE',
      supportsThinking: true, supportsImages: true, supportsVideo: true, maxTokens: 1048576, maxOutputTokens: 262144, tagTitle: 'New', thinkingLevel: 3,
      supportedMimeTypes: { 'video/mp4': true, 'image/png': true }, modelExperimentIds: ['sonar'],
      modelExperiments: { experiments: {
        'allow-experimental-monitors': { boolValue: true },
        retry_model_capacity_exhausted: { boolValue: true },
        CASCADE_USE_EXPERIMENT_CHECKPOINTER: { stringValue: JSON.stringify({ max_token_limit: '512000', max_output_tokens: '32768', enabled: true }) },
      } },
    },
  },
  defaultAgentModelId: 'gemini-4-neon-high',
  agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-4-neon-high'] }] }],
  groupedModels: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon', supportedThinkingLevels: [{ thinkingSuffix: 'high', thinkingDisplayName: 'High' }] } },
});

test('目录：只收勾给 agy 的；id 稳定；agy 认的档位并成一组、默认档排最前，别的档单独成模型；成员只看共享的；条目过得了 agy 的校验', () => {
  clearServices();
  provide(svc());
  const list = cat.byokModels('host');
  assert.deepEqual(list.map((e) => e.model.id), ['deep-flash', 'plain/model']);
  const [deep, plain] = list;
  assert.equal(deep.id, cat.byokIdOf('test-plugin/svc', 'deep-flash'));
  assert.match(deep.id, /^byok-deep-flash-[0-9a-f]{6}$/);
  assert.match(plain.id, /^byok-plain-model-[0-9a-f]{6}$/);
  assert.deepEqual(deep.tiers.map((t) => t.id), ['off', 'low', 'high']);
  assert.deepEqual(deep.levels.map((t) => t.id), ['low', 'high'], 'off 不是 agy 认的档位后缀');
  assert.equal(deep.defaultLevel, 'high', '没配默认档时挑 high');
  assert.deepEqual(plain.tiers, []);
  assert.equal(cat.byokModels('member').length, 0, '没共享给成员');
  // 输出上限取窗口四分之一（模型报 6.4 万 → 5 万），压缩线 = min(八成, 窗口 − 输出上限)
  assert.equal(deep.maxOutput, 50000);
  assert.equal(deep.compactAt, 150000);

  const j = JSON.parse(cat.patchModelCatalog(googleCatalog(), 'host'));
  const ids = j.agentModelSorts[0].groups[0].modelIds;
  assert.deepEqual(ids, ['gemini-4-neon-high', `${deep.id}-high`, `${deep.id}-low`, `${deep.id}-off`, plain.id], 'agy 自己的在前，外接的默认档排最前');
  assert.deepEqual(j.groupedModels[deep.id].supportedThinkingLevels.map((x) => x.thinkingSuffix), ['low', 'high']);
  assert.equal(j.models[`${deep.id}-off`].displayName, 'Deep Flash (Off)', '单独成模型的档名字带档位');
  const e = j.models[`${deep.id}-low`];
  assert.equal(e.displayName, 'Deep Flash (Low)');
  assert.equal(e.maxTokens, 200000);
  assert.equal(e.maxOutputTokens, 50000);
  assert.equal(e.apiProvider, 'API_PROVIDER_GOOGLE_GEMINI');
  assert.deepEqual(e.quotaInfo, { remainingFraction: 1 });
  assert.ok(!e.modelExperimentIds && !e.tagTitle);
  assert.ok(!e.modelExperiments.experiments['allow-experimental-monitors'], '去掉 Google 的旁路监控');
  const ck = JSON.parse(e.modelExperiments.experiments.CASCADE_USE_EXPERIMENT_CHECKPOINTER.stringValue);
  assert.ok(Number(ck.max_token_limit) <= e.maxTokens - e.maxOutputTokens, 'agy 的校验：压缩线 ≤ 窗口 − 输出上限');
  assert.equal(ck.max_token_limit, '150000');
  assert.equal(e.supportsVideo, false);
  assert.deepEqual(Object.keys(e.supportedMimeTypes).sort(), ['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
  assert.deepEqual(j.models[plain.id].supportedMimeTypes, {}, '不认图的模型不收附件');
  // 枚举：agy 定义过的占位、各条不同、不撞 Google 自己的
  const enums = ids.slice(1).map((id) => j.models[id].model);
  for (const n of enums) assert.match(n, /^MODEL_PLACEHOLDER_M1[0-6]\d\d$/);
  assert.equal(new Set(enums).size, enums.length);
  assert.ok(!enums.includes('MODEL_PLACEHOLDER_M532'));
  assert.deepEqual(JSON.parse(cat.patchModelCatalog(googleCatalog(), 'host')).models[plain.id].model, j.models[plain.id].model, '每次拉目录分到的一样');
  assert.equal(j.models['gemini-4-neon-high'].tagTitle, 'New', 'agy 自己的条目不动');
  assert.equal(cat.patchModelCatalog(googleCatalog(), 'member'), null);
  assert.equal(cat.patchModelCatalog('{"models":["x"]}', 'host'), null, '不认得的形状原样转发');

  assert.equal(cat.resolveByok(`${deep.id}-low`, 'host').tier, 'low');
  assert.equal(cat.resolveByok(`${deep.id}-off`, 'host').tier, 'off');
  assert.equal(cat.resolveByok(deep.id, 'host').tier, 'high');
  assert.equal(cat.resolveByok(`${deep.id}-ultra`, 'host').tier, 'high', '认不出的档位按默认档');
  assert.equal(cat.resolveByok(plain.id, 'host').entry.model.id, 'plain/model');
  assert.equal(cat.resolveByok(plain.id, 'host').tier, '');
  assert.equal(cat.resolveByok(plain.id, 'member'), null);
  assert.equal(cat.resolveByok('gemini-4-neon-high', 'host'), null);

  // 共享给成员
  clearServices();
  provide(svc({ members: true }));
  assert.equal(cat.byokModels('member').length, 2);
  const fb = cat.byokFallbackModels('member');
  assert.deepEqual(fb.slice(0, 2), [
    { id: deep.id, name: 'Deep Flash', family: 'byok', series: '外接甲', logo: 'deepseek-color', efforts: ['low', 'high'], effortDefault: 'high' },
    { id: `${deep.id}-off`, name: 'Deep Flash (Off)', family: 'byok', series: '外接甲', logo: 'deepseek-color', efforts: [] },
  ]);
  clearServices();
});

test('目录：agy 认的档位不到两个时不分组，每档单独成模型（小米这类只有开 / 关）', () => {
  clearServices();
  provide(svc({ models: [{ id: 'mimo', label: 'MiMo', contextWindow: 100000, maxOutput: 8000, thinking: 'effort', efforts: [{ id: 'off', name: '关闭', value: null }, { id: 'on', name: '开启', value: null }], agents: ['agy'] }] }));
  const [e] = cat.byokModels('host');
  assert.deepEqual(e.levels, []);
  assert.deepEqual(cat.variantsOf(e).map((v) => [v.tier, v.name]), [['off', 'MiMo (Off)'], ['on', 'MiMo (On)']]);
  const j = JSON.parse(cat.patchModelCatalog(googleCatalog(), 'host'));
  assert.ok(!j.groupedModels[e.id]);
  assert.equal(cat.resolveByok(`${e.id}-on`, 'host').tier, 'on');
  clearServices();
});

test('目录：两家给了同名模型时带上服务名；指纹跟着目录里能看见的东西变', () => {
  clearServices();
  provide(svc());
  const sig1 = cat.byokSignature('host');
  provide({ ...svc(), id: 'svc2', name: '外接乙', models: [svc().models[1]] });
  const names = cat.byokModels('host').map((e) => e.displayName);
  assert.deepEqual(names, ['Deep Flash', 'Plain · 外接甲', 'Plain · 外接乙']);
  assert.notEqual(cat.byokSignature('host'), sig1);
  clearServices();
  assert.equal(cat.byokSignature('host'), '');
});

test('本机模型（12-04）：byokFallbackModels 给本机型号带 local / loaded（分组的、单独成模型的档都带），云端型号不带；只翻 loaded 不改 byokSignature', () => {
  clearServices();
  const spec = (loaded) => svc({ models: [
    { ...svc().models[0], local: true, loaded },
    { ...svc().models[1], local: true, loaded: false },
    { id: 'cloud', label: 'Cloud', contextWindow: 64000, maxOutput: 8000, agents: ['agy'] },
  ] });
  const h = provide(spec(true));
  const list = cat.byokFallbackModels('host');
  const deep = list.filter((m) => m.name.startsWith('Deep Flash'));
  assert.ok(deep.length >= 2, '分组条目 + 单独成模型的 off 档');
  assert.ok(deep.every((m) => m.local === true && m.loaded === true));
  const plain = list.find((m) => m.name === 'Plain');
  assert.equal(plain.local, true);
  assert.equal(plain.loaded, false);
  const cloud = list.find((m) => m.name === 'Cloud');
  assert.equal('local' in cloud, false);
  assert.equal('loaded' in cloud, false);
  const sig0 = cat.byokSignature('host');
  h.update(spec(false));   // 只翻 loaded：目录缓存按总版本号自己失效，不手动重置
  assert.ok(cat.byokFallbackModels('host').filter((m) => m.name.startsWith('Deep Flash')).every((m) => m.loaded === false), '卸载后清单跟着变');
  assert.equal(cat.byokSignature('host'), sig0, '只翻 loaded 不改指纹（不让 agy 进程重启）');
  clearServices();
});

test('目录变了：只对拉过目录的范围、起着的进程请求空闲重启', async () => {
  clearServices();
  watch._resetByokWatchForTest();
  const calls = [];
  const mk = (label, live) => ({ label, proc: live ? {} : null, starting: null, requestIdleRestart: async (o) => { calls.push([label, o]); } });
  const host = [mk('host', true), mk('desktop', false)];
  const member = [mk('tenant', true)];
  watch.startByokWatch({ clientsOf: (scope) => (scope === 'member' ? member : host) });
  watch.noteCatalogServed('host');
  provide(svc());
  watch._checkByokWatchForTest();
  assert.deepEqual(calls, [['host', { remountIdle: true }]], '成员范围没拉过目录、桌面版进程没起着：都不动');
  calls.length = 0;
  watch._checkByokWatchForTest();
  assert.equal(calls.length, 0, '没变就不再重启');
  clearServices();
  watch._resetByokWatchForTest();
});

// —— 经上游代理端到端（假的 Anthropic / OpenAI 上游）——

function fakeUpstream(handler) {
  return new Promise((resolve) => {
    const seen = [];
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      seen.push({ url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` }));
  });
}
const sseOf = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const parseSse = (text) => text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));

test('端到端：外接模型的推理不去 Google、翻成 Anthropic 发给服务并流式翻回；countTokens 本地估；成员用不了没共享的；模型目录里加上外接模型', async () => {
  clearServices();
  upstreamMod._resetUpstreamForTest();
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts-e2e.json'));
  const up = await fakeUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(sseOf(anthropicTurn()));
  });
  const google = [];
  upstreamMod._setUpstreamFetchForTest(async (url, init) => {
    google.push(String(url));
    if (String(url).includes('fetchAvailableModels')) return new Response(googleCatalog(), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200 });
  });
  try {
    provide(svc({ baseUrl: up.url + '/anthropic' }));
    const deep = cat.byokModels('host')[0];
    const base = await upstreamMod.ensureAgyUpstream();
    const memberBase = await upstreamMod.ensureAgyUpstream('member');
    assert.notEqual(base, memberBase);

    const r = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer host' },
      body: JSON.stringify({ ...ccpa(), model: `${deep.id}-low` }),
    });
    assert.equal(r.status, 200);
    const chunks = parseSse(await r.text());
    const parts = chunks.flatMap((c) => c.response.candidates[0].content.parts);
    assert.ok(parts.some((p) => p.functionCall?.name === 'read_file'));
    assert.equal(google.filter((u) => /generateContent/.test(u)).length, 0, '没去 Google');
    const sent = up.seen.at(-1);
    assert.equal(sent.url, '/anthropic/v1/messages');
    assert.equal(sent.body.model, 'deep-flash');
    assert.equal(sent.body.stream, true);
    assert.ok(sent.body.messages.length >= 4);
    assert.ok(!JSON.stringify(sent.body).includes('cache_control'), '服务没开提示缓存：断点被剥掉');

    const n = await fetch(`${base}/v1internal:countTokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ccpa(), model: deep.id }) });
    assert.ok((await n.json()).totalTokens > 10);

    const denied = await fetch(`${memberBase}/v1internal:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ccpa(), model: deep.id }) });
    assert.equal(denied.status, 400);
    assert.match((await denied.json()).error.message, /不在模型中心/);

    const m = await fetch(`${base}/v1internal:fetchAvailableModels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.ok(Object.keys((await m.json()).models).some((k) => k.startsWith(deep.id)));
    const mm = await fetch(`${memberBase}/v1internal:fetchAvailableModels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.ok(!Object.keys((await mm.json()).models).some((k) => k.startsWith('byok-')), '成员的目录里没有不共享的');
  } finally {
    up.srv.close();
    clearServices();
    upstreamMod._resetUpstreamForTest();
  }
});

test('端到端：OpenAI 协议的服务经 Claude 代理的翻译；上游 401 改写成 400 + 人话（agy 当场停）；429 照旧给 agy 重试', async () => {
  clearServices();
  upstreamMod._resetUpstreamForTest();
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts-e2e2.json'));
  let mode = 'ok';
  const up = await fakeUpstream((req, res) => {
    if (mode === '401') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"bad key"}}'); return; }
    if (mode === '429') { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":{"message":"slow down"}}'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const d = (o) => `data: ${JSON.stringify(o)}\n\n`;
    res.end(d({ choices: [{ delta: { reasoning_content: '想' } }] })
      + d({ choices: [{ delta: { content: '你好' } }] })
      + d({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9', function: { name: 'ls', arguments: '{"d":' } }] } }] })
      + d({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"."}' } }] }, finish_reason: 'tool_calls' }] })
      + d({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 20 } } })
      + 'data: [DONE]\n\n');
  });
  upstreamMod._setUpstreamFetchForTest(async () => new Response('{}', { status: 200 }));
  try {
    provide(svc({ protocol: 'openai', baseUrl: up.url + '/v1', retries: 0, models: [{ id: 'gpt-z', label: 'GPT Z', contextWindow: 128000, maxOutput: 16000, agents: ['agy'] }] }));
    const e = cat.byokModels('host')[0];
    const base = await upstreamMod.ensureAgyUpstream();
    const call = () => fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ccpa(), model: e.id }) });
    const r = await call();
    assert.equal(r.status, 200);
    const chunks = parseSse(await r.text());
    const parts = chunks.flatMap((c) => c.response.candidates[0].content.parts);
    assert.deepEqual(parts.filter((p) => p.thought).map((p) => p.text), ['想']);
    const fc = parts.find((p) => p.functionCall);
    assert.deepEqual(fc.functionCall.args, { d: '.' });
    assert.ok(sig.decodeThinking(fc.thoughtSignature), '推理原文跟着调用走，下一轮能回传');
    assert.equal(chunks.at(-1).response.usageMetadata.promptTokenCount, 50);
    assert.equal(chunks.at(-1).response.usageMetadata.cachedContentTokenCount, 20);
    const sent = up.seen.at(-1);
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.body.model, 'gpt-z');
    assert.ok(sent.body.messages.some((m) => m.role === 'tool'));

    mode = '401';
    const bad = await call();
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.message, /Key/);
    mode = '429';
    const slow = await call();
    assert.equal(slow.status, 429);
  } finally {
    up.srv.close();
    clearServices();
    upstreamMod._resetUpstreamForTest();
  }
});

test('端到端：服务直接填官方 OpenAI 时，带工具又要推理的走 Responses 再翻回来', async () => {
  clearServices();
  upstreamMod._resetUpstreamForTest();
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts-e2e3.json'));
  const up = await fakeUpstream((req, res) => {
    if (req.url !== '/v1/responses') { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"Function tools with reasoning_effort are not supported. Please use /v1/responses instead."}}'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end([
      { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: '想' },
      { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_9', name: 'ls', arguments: '' } },
      { type: 'response.function_call_arguments.delta', item_id: 'fc1', output_index: 1, delta: '{"d":"."}' },
      { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_9', name: 'ls', arguments: '{"d":"."}' } },
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 50, input_tokens_details: { cached_tokens: 20 }, output_tokens: 7 } } },
    ].map((o) => `data: ${JSON.stringify(o)}\n\n`).join(''));
  });
  upstreamMod._setUpstreamFetchForTest(async () => new Response('{}', { status: 200 }));
  // 真地址一个请求都不许发出去：改打本机假上游
  const real = globalThis.fetch;
  globalThis.fetch = (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname !== 'api.openai.com') return real(url, init);
    const { dispatcher: _d, ...rest } = init;
    return real(up.url + u.pathname, rest);
  };
  try {
    provide(svc({ protocol: 'openai', baseUrl: 'https://api.openai.com/v1', retries: 0, models: [{ id: 'gpt-6.3-astra', label: 'Astra', contextWindow: 128000, maxOutput: 16000, thinking: 'effort', efforts: [{ id: 'high', name: 'High', value: 'high' }], effortDefault: 'high', agents: ['agy'] }] }));
    const base = await upstreamMod.ensureAgyUpstream();
    const r = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ccpa(), model: cat.byokModels('host')[0].id }) });
    assert.equal(r.status, 200);
    const chunks = parseSse(await r.text());
    const parts = chunks.flatMap((c) => c.response.candidates[0].content.parts);
    assert.deepEqual(parts.filter((p) => p.thought).map((p) => p.text), ['想']);
    assert.deepEqual(parts.find((p) => p.functionCall).functionCall.args, { d: '.' });
    assert.equal(chunks.at(-1).response.usageMetadata.cachedContentTokenCount, 20);
    assert.deepEqual(up.seen.map((s) => s.url), ['/v1/responses']);
    assert.equal(up.seen[0].body.model, 'gpt-6.3-astra');
    assert.ok(up.seen[0].body.tools.length && up.seen[0].body.input.some((x) => x.type === 'function_call_output'));
  } finally {
    globalThis.fetch = real;
    up.srv.close();
    clearServices();
    upstreamMod._resetUpstreamForTest();
  }
});

// —— 速度档（12-12）：有 speeds 的模型每档一份隐藏别名，请求落在别名上时型号名拼 @fast / @ultrafast ——

test('速度档：别名 id 与本体同一简写、不以本体 id 开头；进目录、排进模型列表、分组照抄；resolveByok 认出档与速度；fallback 带 speeds / speedIds', () => {
  clearServices();
  provide(svc({ protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', contextWindow: 400000, maxOutput: 128000, thinking: 'effort', speeds: ['fast', 'ultrafast', 'warp'],
      efforts: [{ id: 'none', name: 'None', value: 'none' }, { id: 'low', name: 'Low', value: 'low' }, { id: 'high', name: 'High', value: 'high' }], effortDefault: 'high', agents: ['agy'] },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', contextWindow: 400000, maxOutput: 128000, thinking: 'none', efforts: [], speeds: ['fast'], agents: ['agy'] },
    { id: 'plain', label: 'Plain', contextWindow: 64000, maxOutput: 8000, agents: ['agy'] },
  ] }));
  const [sol, astra, plain] = cat.byokModels('host');
  assert.deepEqual(sol.speeds, ['fast', 'ultrafast'], '只留认得的档');
  assert.deepEqual(astra.speeds, ['fast']);
  assert.deepEqual(plain.speeds, []);
  assert.deepEqual(plain.speedIds, {});
  const solFast = sol.speedIds.fast, solUltra = sol.speedIds.ultrafast, astraFast = astra.speedIds.fast;
  assert.equal(solFast, cat.byokSpeedIdOf('test-plugin/svc', 'gpt-6.2-sol', 'fast'));
  for (const id of [solFast, solUltra]) {
    assert.match(id, /^byok-gpt-6\.2-sol-[0-9a-f]{6}$/, '和本体一样的形状（agy 认过的）');
    assert.notEqual(id, sol.id);
    assert.ok(!id.startsWith(sol.id + '-'), '不会被当成本体的某一档');
  }
  assert.notEqual(solFast, solUltra);

  const j = JSON.parse(cat.patchModelCatalog(googleCatalog(), 'host'));
  const ids = j.agentModelSorts[0].groups[0].modelIds;
  for (const id of [`${solFast}-high`, `${solFast}-low`, `${solFast}-none`, `${solUltra}-high`, astraFast]) assert.ok(ids.includes(id), `排进模型列表：${id}`);
  assert.ok(!ids.includes(plain.speedIds.fast));
  assert.deepEqual(j.groupedModels[solFast], j.groupedModels[sol.id], '别名分组的档位和本体一样');
  assert.equal(j.models[`${solFast}-high`].displayName, j.models[`${sol.id}-high`].displayName, '名字和本体一样');
  assert.equal(j.models[astraFast].maxTokens, 400000);
  const enums = ids.slice(1).map((id) => j.models[id].model);
  assert.equal(new Set(enums).size, enums.length, '别名也各占一个枚举');

  assert.deepEqual({ ...cat.resolveByok(`${solFast}-low`, 'host'), entry: undefined }, { entry: undefined, tier: 'low', speed: 'fast' });
  assert.equal(cat.resolveByok(solUltra, 'host').speed, 'ultrafast');
  assert.equal(cat.resolveByok(solUltra, 'host').tier, 'high', '分组 id 按默认档');
  assert.equal(cat.resolveByok(`${solUltra}-none`, 'host').tier, 'none');
  assert.equal(cat.resolveByok(`${sol.id}-low`, 'host').speed, '', '本体是 Standard');
  assert.equal(cat.resolveByok(astraFast, 'host').entry.model.id, 'gpt-6.3-astra');
  assert.equal(cat.resolveByok(astraFast, 'host').speed, 'fast');

  const fb = cat.byokFallbackModels('host');
  const row = (id) => fb.find((m) => m.id === id);
  assert.deepEqual(row(sol.id).speeds, ['fast', 'ultrafast']);
  assert.deepEqual(row(sol.id).speedIds, { fast: solFast, ultrafast: solUltra });
  assert.deepEqual(row(`${sol.id}-none`).speedIds, { fast: `${solFast}-none`, ultrafast: `${solUltra}-none` }, '单独成模型的档对应别名的同一档');
  assert.deepEqual(row(astra.id).speedIds, { fast: astraFast });
  assert.ok(!('speeds' in row(plain.id)), '没有速度档的不带字段');
  assert.ok(!fb.some((m) => [solFast, solUltra, astraFast].includes(m.id) || m.id.startsWith(solFast)), '别名不单列');

  // speeds 变了指纹跟着变（agy 进程要重新拉目录）
  const before = cat.byokSignature('host');
  clearServices();
  provide(svc({ protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', contextWindow: 400000, maxOutput: 128000, thinking: 'effort', speeds: ['fast'],
      efforts: [{ id: 'none', name: 'None', value: 'none' }, { id: 'low', name: 'Low', value: 'low' }, { id: 'high', name: 'High', value: 'high' }], effortDefault: 'high', agents: ['agy'] },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', contextWindow: 400000, maxOutput: 128000, thinking: 'none', efforts: [], speeds: ['fast'], agents: ['agy'] },
    { id: 'plain', label: 'Plain', contextWindow: 64000, maxOutput: 8000, agents: ['agy'] },
  ] }));
  assert.notEqual(cat.byokSignature('host'), before);
  const stale = cat.resolveByok(solUltra, 'host');
  assert.equal(stale.entry.model.id, 'gpt-6.2-sol', '撤掉的档：旧别名照样认得出是哪个模型');
  assert.equal(callMod.speedWireModel('gpt-6.2-sol', stale.speed, stale.entry), 'gpt-6.2-sol', '按 Standard 发，不拼网关不认的后缀');
  assert.equal(callMod.speedWireModel('gpt-6.2-sol', 'fast', stale.entry), 'gpt-6.2-sol@fast');
  assert.ok(!JSON.parse(cat.patchModelCatalog(googleCatalog(), 'host')).agentModelSorts[0].groups[0].modelIds.some((id) => id.startsWith(solUltra)), '目录里不再登记这一档');
  clearServices();
});

test('速度档端到端：请求落在别名上，发往网关的型号名是 <型号>@fast / @ultrafast；本体照旧不带后缀', async () => {
  clearServices();
  upstreamMod._resetUpstreamForTest();
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts-e2e-speed.json'));
  const up = await fakeUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const d = (o) => `data: ${JSON.stringify(o)}\n\n`;
    res.end(d({ choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
  });
  upstreamMod._setUpstreamFetchForTest(async () => new Response('{}', { status: 200 }));
  try {
    provide(svc({ protocol: 'openai', baseUrl: up.url + '/v1', retries: 0, models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', contextWindow: 400000, maxOutput: 128000, thinking: 'none', efforts: [], speeds: ['fast', 'ultrafast'], agents: ['agy'] },
    ] }));
    const e = cat.byokModels('host')[0];
    const base = await upstreamMod.ensureAgyUpstream();
    const call = async (model) => {
      const r = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ccpa(), model }) });
      assert.equal(r.status, 200);
      await r.text();
      return up.seen.at(-1).body.model;
    };
    assert.equal(await call(e.id), 'gpt-6.2-sol');
    assert.equal(await call(e.speedIds.fast), 'gpt-6.2-sol@fast');
    assert.equal(await call(e.speedIds.ultrafast), 'gpt-6.2-sol@ultrafast');
  } finally {
    up.srv.close();
    clearServices();
    upstreamMod._resetUpstreamForTest();
  }
});
