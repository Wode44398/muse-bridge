import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHubCatalog, codexEfforts } from './catalog.mjs';

const official = new Map([
  ['gpt-6-luna', { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', context_window: 272000, default_reasoning_level: 'medium',
    supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }], service_tiers: [{ id: 'priority' }], additional_speed_tiers: ['fast'], shell_type: 'unified_exec' }],
  ['gpt-6.2-sol', { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', context_window: 500000, default_reasoning_level: 'medium',
    supported_reasoning_levels: [{ effort: 'medium' }], service_tiers: [], shell_type: 'unified_exec', marker: 'sol' }],
]);

test('订阅模型使用实际窗口、输入类型和账号默认档，不受模板影响', () => {
  const models = ['low', 'medium'].map((effortDefault, i) => ({ tag: 'h' + i, models: [{
    id: 'gpt-6.3-astra', contextWindow: i ? 872000 : 272000, maxContextWindow: 872000,
    inputModalities: ['text', 'image', 'audio'], efforts: ['low', 'medium', 'persistent'], effortDefault,
  }] }));
  const catalog = buildHubCatalog(models, official).models;
  assert.deepEqual(catalog.map((m) => [m.context_window, m.max_context_window, m.default_reasoning_level]),
    [[272000, 872000, 'low'], [872000, 872000, 'medium']]);
  assert.deepEqual(catalog[0].input_modalities, ['text', 'image', 'audio']);
  assert.equal(catalog[0].supported_reasoning_levels.at(-1).effort, 'persistent');
});

test('按「<服务>/<模型>」登记：同型号抄官方条目，其余拿 GPT 条目当模板并填上上下文与强度', () => {
  const data = buildHubCatalog([
    { tag: 'h1', models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }, { id: 'deepseek-chat', label: 'DeepSeek Chat', contextWindow: 128000, efforts: ['high', 'low'] }] },
  ], official);
  const [sol, ds] = data.models;
  assert.equal(sol.slug, 'h1/gpt-6.2-sol');
  assert.equal(sol.marker, 'sol');
  assert.equal(sol.context_window, 500000);
  assert.equal(ds.slug, 'h1/deepseek-chat');
  assert.equal(ds.display_name, 'DeepSeek Chat');
  assert.equal(ds.context_window, 128000);
  assert.deepEqual(ds.supported_reasoning_levels.map((x) => x.effort), ['high', 'low']);
  assert.equal(ds.default_reasoning_level, 'high');
  // 这条通道不收 Fast
  assert.deepEqual([ds.service_tiers, ds.additional_speed_tiers], [[], []]);
  // 没改到官方表本身
  assert.equal(official.get('gpt-6-luna').slug, 'gpt-6-luna');
});

test('这台机器上一条官方条目都没有：不写资料表', () => {
  assert.equal(buildHubCatalog([{ tag: 'h1', models: [{ id: 'x' }] }], new Map()), null);
});

test('强度名只给 Codex 认得的（12-04）：off / disabled → none，on → high（网关换回开档），其余枚举外的丢掉（填了整张资料表都解析不了）', () => {
  assert.deepEqual(codexEfforts([{ id: 'off' }, { id: 'low' }, { id: 'medium' }, { id: 'xhigh' }]), ['none', 'low', 'medium', 'xhigh']);
  assert.deepEqual(codexEfforts(['off', 'on', 'none', 'MAX', { value: 'ultra' }, 'turbo']), ['none', 'high', 'max', 'ultra']);
  assert.deepEqual(codexEfforts(null), []);
  const data = buildHubCatalog([{ tag: 'h2', models: [
    { id: 'qwen3.8-27b', efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }, { id: 'xhigh' }], effortDefault: 'xhigh' },
    { id: 'onoff', efforts: [{ id: 'off' }, { id: 'on' }] },
    { id: 'nodef', efforts: [{ id: 'off' }, { id: 'xhigh' }] },
  ] }], official);
  assert.deepEqual(data.models[0].supported_reasoning_levels.map((x) => x.effort), ['none', 'low', 'medium', 'xhigh']);
  assert.equal(data.models[0].default_reasoning_level, 'xhigh', '默认档照服务给的');
  assert.deepEqual(data.models[1].supported_reasoning_levels.map((x) => x.effort), ['none', 'high'], '只有开关两档的仍能打开思考');
  assert.equal(data.models[2].default_reasoning_level, 'xhigh', '没给默认档、也没有 medium：取第一个能思考的，不默认关');
});

test('速度档（12-12）：有 speeds 的型号每档加一条隐藏别名「…@fast / …@ultrafast」，内容同本体；本体与别名都不带 service_tiers', () => {
  const data = buildHubCatalog([{ tag: 'h3', models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', contextWindow: 640000, speeds: ['fast', 'ultrafast'] },
    { id: 'gpt-6-luna', speeds: ['fast', 'turbo'] },
    { id: 'deepseek-chat' },
  ] }], official);
  const by = new Map(data.models.map((m) => [m.slug, m]));
  assert.deepEqual(data.models.map((m) => m.slug), [
    'h3/gpt-6.2-sol', 'h3/gpt-6.2-sol@fast', 'h3/gpt-6.2-sol@ultrafast',
    'h3/gpt-6-luna', 'h3/gpt-6-luna@fast',
    'h3/deepseek-chat',
  ]);
  const base = by.get('h3/gpt-6.2-sol'), uf = by.get('h3/gpt-6.2-sol@ultrafast');
  assert.equal(base.visibility, 'list');
  assert.equal(uf.visibility, 'hide', '别名不进选择器');
  assert.equal(uf.display_name, 'GPT-6.2 Sol');
  assert.equal(uf.context_window, 640000);
  assert.equal(uf.marker, 'sol', '资料抄的是本体那份');
  for (const m of data.models) assert.deepEqual([m.service_tiers, m.additional_speed_tiers], [[], []], m.slug);
  assert.equal(new Set(data.models.map((m) => m.priority)).size, data.models.length, '优先级不重号');
});
