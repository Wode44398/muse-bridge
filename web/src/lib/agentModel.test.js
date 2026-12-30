// 子 agent 点名的型号与实际答话的型号：
//   · agentModelMismatch：同一个型号的不同写法不算不一致；只是名字有包含关系的（gpt-5 / gpt-5-mini）算
//   · agentModelName / agentModelMix：任务卡上写谁、构成行按谁数
//   · applyTaskSpec / makeTask：直播帧与历史缓存怎么把 servedModel 记到任务上
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { agentModelMismatch } from './agentModel.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const svelteRoot = dirname(require.resolve('svelte/package.json'));
const SV = {
  'svelte': pathToFileURL(join(svelteRoot, 'src', 'index-client.js')).href,
  'svelte/internal/client': pathToFileURL(join(svelteRoot, 'src', 'internal', 'client', 'index.js')).href,
  'svelte/internal/disclose-version': pathToFileURL(join(svelteRoot, 'src', 'internal', 'disclose-version.js')).href,
  'svelte/internal/flags/legacy': pathToFileURL(join(svelteRoot, 'src', 'internal', 'flags', 'legacy.js')).href,
};
const { compileModule } = await import(pathToFileURL(join(svelteRoot, 'src', 'compiler', 'index.js')).href);
const dir = mkdtempSync(join(tmpdir(), 'agentmodel-test-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'chat'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
const real = (f) => `export * from ${JSON.stringify(pathToFileURL(join(here, f)).href)};`;
for (const f of ['toolVerbs.js', 'taskModel.js', 'agentModel.js', 'latestRead.js']) writeFileSync(join(dir, f), real(f));
writeFileSync(join(dir, 'api.js'), 'export const api = {};');
writeFileSync(join(dir, 'bus.js'), 'export const busOn = () => () => {};');
writeFileSync(join(dir, 'state.svelte.js'), 'export const me = {};');
writeFileSync(join(dir, 'whoChange.svelte.js'), 'export const onWhoChange = () => {};');
writeFileSync(join(dir, 'i18n.js'), 'export const t = (s, p) => s.replace(/\\{(\\w+)\\}/g, (m, k) => (p && k in p ? p[k] : m)); export const tr = (s) => s;');
writeFileSync(join(dir, 'dock.svelte.js'), 'export const forgetTaskTool = () => {};');
writeFileSync(join(dir, 'retract.js'), 'export const retractSegments = () => {};');
writeFileSync(join(dir, 'toolCard.js'), 'export const cardOf = () => null;');
writeFileSync(join(dir, 'chat', 'store.svelte.js'), 'export const chat = { messages: [] };');
writeFileSync(join(dir, 'chat', 'runHint.js'), 'export const pendingTools = new Set();');
writeFileSync(join(dir, 'claudeProviders.svelte.js'), compileModule(readFileSync(join(here, 'claudeProviders.svelte.js'), 'utf8'), { filename: 'claudeProviders.svelte.js', generate: 'client' })
  .js.code.replace(/from\s+['"](svelte(?:\/[\w/-]+)?)['"]/g, (m, s) => (SV[s] ? `from '${SV[s]}'` : m)));
writeFileSync(join(dir, 'chat', 'turn.js'), readFileSync(join(here, 'chat', 'turn.js'), 'utf8'));
const P = await import(pathToFileURL(join(dir, 'claudeProviders.svelte.js')).href);
const T = await import(pathToFileURL(join(dir, 'chat', 'turn.js')).href);

const DS = 'custom:p-ds01:deepseek-v4.1-flash';
const GPT = 'custom:p-oa01:gpt-6.3-astra';
P.cp.models = [
  { id: DS, name: 'DeepSeek V4.1 Flash' },
  { id: GPT, name: 'GPT-6.3 Astra' },
  { id: 'custom:p-oa01:gpt-6.3-mini', name: 'GPT-6.3 Mini' },
  { id: 'custom:p-one1:shared-x', name: '甲家的 X' },
  { id: 'custom:p-two2:shared-x', name: '乙家的 X' },
  { id: 'custom:p-two2:twin-a', name: '同名' },
  { id: 'custom:p-two2:twin-b', name: '同名' },
];

test('同一个型号的不同写法不算不一致', () => {
  for (const [id, served] of [
    [GPT, 'gpt-6.3-astra'], [GPT, GPT], ['gpt-6.3-astra', 'GPT-6.3-Astra'],
    ['custom:p-x:openai/gpt-6.3-astra', 'gpt-6.3-astra'], ['custom:p-x:gpt-6.3-astra@ultrafast', 'gpt-6.3-astra'],
    ['custom:p-x:gpt-6.3-astra', 'gpt-6.3-astra-2026-05-01'], ['claude-sonnet-5-5', 'claude-sonnet-5-5-20261001'],
    ['claude-opus-5-5[1m]', 'claude-opus-5-5'], ['claude-opus-5-5', 'claude-opus-5-5@20261001'],
    ['custom:p-x:qwen/qwen4-32b:free', 'qwen/qwen4-32b'],
  ]) assert.equal(agentModelMismatch(id, served), null, `${id} / ${served}`);
});

test('名字有包含关系的不同型号算不一致', () => {
  for (const [id, served] of [
    [DS, 'gpt-6.3-astra'], ['custom:p-x:gpt-5', 'gpt-5-mini'], ['custom:p-x:gpt-5-mini', 'gpt-5'],
    ['custom:p-x:deepseek-v4', 'deepseek-v4-pro'], ['custom:p-x:qwen4:8b', 'qwen4:32b'],
    ['claude-opus-5-5', 'claude-opus-5'], ['claude-opus-5-5', 'gpt-6.3-astra'], ['gpt-6.3-astra', 'claude-opus-5-5'],
  ]) assert.deepEqual(agentModelMismatch(id, served), { requested: id, served }, `${id} / ${served}`);
});

test('没点名、没有实际记录、或点的是由系统选型号的名字：无从比对', () => {
  for (const [id, served] of [
    ['', 'gpt-5'], [undefined, 'gpt-5'], [GPT, ''], [GPT, undefined], [GPT, '<synthetic>'],
    ['opus', 'claude-opus-5-5'], ['sonnet[1m]', 'gpt-6.3-astra'], ['default', 'gpt-5'], ['inherit', 'gpt-5'], ['auto:hard', 'gpt-5'],
  ]) assert.equal(agentModelMismatch(id, served), null, `${id} / ${served}`);
});

test('agentModelParts：一致时只有一个名字，不一致时两个都给；界面上不出现服务标识', () => {
  assert.deepEqual(P.agentModelParts(DS, 'deepseek-v4.1-flash'), { name: 'DeepSeek V4.1 Flash', actual: '' });
  assert.deepEqual(P.agentModelParts(DS, 'gpt-6.3-astra'), { name: 'DeepSeek V4.1 Flash', actual: 'GPT-6.3 Astra' });
  assert.deepEqual(P.agentModelParts('claude-opus-5-5', 'gpt-6.3-astra'), { name: 'Opus 5.5', actual: 'GPT-6.3 Astra' });
  // 别名、auto 档没有点名具体型号：直接写实际的
  assert.deepEqual(P.agentModelParts('opus', 'gpt-6.3-astra'), { name: 'GPT-6.3 Astra', actual: '' });
  assert.deepEqual(P.agentModelParts('auto:hard', 'gpt-6.3-astra'), { name: 'GPT-6.3 Astra', actual: '' });
  assert.deepEqual(P.agentModelParts('auto:hard', ''), { name: '自动·难', actual: '' });
  // 清单里没有的型号只留型号段
  assert.deepEqual(P.agentModelParts('custom:p-gone:foo-1', 'custom:p-gone:bar-2'), { name: 'foo-1', actual: 'bar-2' });
  assert.deepEqual(P.agentModelParts('', 'gpt-5'), { name: '', actual: '' });
});

test('实际型号的名字先在点名的那个服务里找；两个型号重名时写原始型号', () => {
  assert.equal(P.agentModelParts('custom:p-two2:twin-a', 'shared-x').actual, '乙家的 X');
  assert.equal(P.agentModelParts('custom:p-two2:twin-a', 'twin-b').actual, 'twin-b');
});

test('agentModelMix：不一致的单独成组、排在最前，不混进点名的那个型号', () => {
  assert.deepEqual(P.agentModelMix([
    { model: DS, servedModel: 'deepseek-v4.1-flash' }, { model: DS, servedModel: 'gpt-6.3-astra' }, { model: DS }, { model: GPT }, { model: '' },
  ]), [
    { name: 'DeepSeek V4.1 Flash', actual: 'GPT-6.3 Astra', count: 1 },
    { name: 'DeepSeek V4.1 Flash', actual: '', count: 2 },
    { name: 'GPT-6.3 Astra', actual: '', count: 1 },
  ]);
});

test('agentModelTip：悬停说明', () => {
  assert.equal(P.agentModelTip(DS, 'gpt-6.3-astra'), '请求的模型：DeepSeek V4.1 Flash；实际使用的模型：GPT-6.3 Astra');
  assert.equal(P.agentModelTip(DS, '', { failed: true }), '请求的模型：DeepSeek V4.1 Flash；请求未完成');
  assert.equal(P.agentModelTip(DS, ''), '请求的模型：DeepSeek V4.1 Flash');
  assert.equal(P.agentModelTip(DS, 'deepseek-v4.1-flash'), 'DeepSeek V4.1 Flash');
  // 官方会话里点 Claude 名字的本来就不带实际型号，失败时不能断言「请求未完成」
  assert.equal(P.agentModelTip('claude-opus-5-5', '', { failed: true }), 'Opus 5.5');
});

test('makeTool：历史与本地缓存里的 servedModel 留得住；没有就不多一个键', () => {
  assert.equal(T.makeTool({ task: { model: DS, servedModel: 'gpt-6.3-astra' } }).task.servedModel, 'gpt-6.3-astra');
  assert.equal('servedModel' in T.makeTool({ task: { model: DS } }).task, false);
});

test('applyTaskSpec：先到的实际型号留着，占位的不收，点名的型号不动', () => {
  const t = { model: DS, effort: '' };
  T.applyTaskSpec(t, DS, '', { servedModel: '<synthetic>' });
  assert.equal('servedModel' in t, false);
  T.applyTaskSpec(t, '', '', { servedModel: 'gpt-6.3-astra' });
  T.applyTaskSpec(t, '', '', { servedModel: 'gpt-6.3-mini' });
  assert.deepEqual([t.model, t.servedModel], [DS, 'gpt-6.3-astra']);
  const s = { model: '' };
  T.applyTaskSpec(s, '<synthetic>', '');
  assert.equal(s.model, '');
});

test('子 agent 的直播消息：message.model 记作实际型号；官方会话里点 Claude 名字的不记，与重载后一致', () => {
  const run = (model, ...served) => {
    const t = { model, effort: '', entries: [], toolCount: 0 };
    for (const m of served) T.appendAgentEntry(t, { kind: 'text', text: 'x', model: m });
    return [t.model, t.servedModel || ''];
  };
  assert.deepEqual(run(DS, 'gpt-6.3-astra'), [DS, 'gpt-6.3-astra']);
  assert.deepEqual(run(DS, '<synthetic>', 'deepseek-v4.1-flash'), [DS, 'deepseek-v4.1-flash']);
  assert.deepEqual(run('claude-opus-5-5', 'gpt-6.3-astra'), ['claude-opus-5-5', 'gpt-6.3-astra']);
  assert.deepEqual(run('claude-opus-5-5', 'claude-opus-5-5'), ['claude-opus-5-5', '']);
  assert.deepEqual(run('opus', 'claude-opus-5-5'), ['claude-opus-5-5', '']);
  assert.deepEqual(run('', 'gpt-6.3-astra', 'gpt-6.3-mini'), ['gpt-6.3-astra', 'gpt-6.3-astra']);
});
