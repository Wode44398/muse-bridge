// 公开模型目录层（public.mjs）+ 知识层的同系列继承与分层取值。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { publicKey, recordsFromOpenRouter, recordsFromModelsDev, aggregateRecords, buildPublicIndex, setPublicSource, publicLookup } from './public.mjs';
import { guessModel, inheritEntry, replayOf } from './knowledge.mjs';

afterEach(() => setPublicSource(null));

const OR = { data: [
  { id: 'z-ai/glm-9.1', context_length: 1048576, top_provider: { max_completion_tokens: 943718 },
    architecture: { input_modalities: ['text', 'image', 'video'], output_modalities: ['text'] },
    reasoning: { mandatory: true, supported_efforts: ['max', 'high', 'low'], default_effort: 'max' } },
  { id: 'acme/think-1:free', context_length: 65536, top_provider: { max_completion_tokens: 8192 },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    reasoning: { mandatory: false, supported_efforts: ['high', 'none', 'low'], default_effort: 'high' } },
  { id: 'acme/painter', context_length: 4096, architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
] };
const MD = {
  zhipuai: { models: { 'glm-9.1': { id: 'glm-9.1', limit: { context: 1000000, output: 131072 }, modalities: { input: ['text', 'image', 'video'], output: ['text'] }, reasoning: true } } },
  someproxy: { models: { 'zai/glm-9.1': { id: 'zai/glm-9.1', limit: { context: 200000, output: 262144 }, modalities: { input: ['text'], output: ['text'] }, reasoning: true } } },
  other: { models: { 'acme/think-1': { id: 'acme/think-1', limit: { context: 65536, output: 16384 }, modalities: { input: ['text', 'image'], output: ['text'] } } } },
};

test('publicKey：去 vendor 前缀、:free 后缀、~ 前缀', () => {
  assert.equal(publicKey('z-ai/glm-5.4'), 'glm-5.4');
  assert.equal(publicKey('~deepseek/deepseek-v4-flash-latest'), 'deepseek-v4-flash-latest');
  assert.equal(publicKey('acme/think-1:free'), 'think-1');
  assert.equal(publicKey('GLM-5.4'), 'glm-5.4');
});

test('解析：不出文字的模型不要；档位按强度排、none 记成能关', () => {
  const or = recordsFromOpenRouter(OR);
  assert.deepEqual(or.map(([k]) => k), ['glm-9.1', 'think-1']);
  const t = or[1][1];
  assert.deepEqual(t.efforts, ['low', 'high']);
  assert.equal(t.effortOff, true);
  assert.equal(or[0][1].alwaysThinks, true);
  const md = recordsFromModelsDev(MD);
  assert.equal(md.find(([k, r]) => k === 'glm-9.1' && r.first)[1].src, 'models.dev:zhipuai');
});

test('聚合：有第一方就只用第一方；输出上限丢掉「窗口减输入」式的大数', () => {
  const idx = buildPublicIndex(OR, MD);
  const g = idx['glm-9.1'];
  assert.equal(g.first, true);
  assert.equal(g.ctx, 1_000_000);            // 只看 zhipuai，不被聚合站的 200K 拉偏
  assert.equal(g.out, 131_072);
  assert.equal(g.vision, true);
  assert.equal(g.video, true);
  assert.deepEqual(g.efforts, ['low', 'high', 'max']);   // 档位只有 OpenRouter 给
  assert.equal(g.alwaysThinks, true);
  assert.equal(g.effortDefault, 'max');
  // 没有第一方：全体记录，取中位数（偶数个取偏小）、多数票
  const t = idx['think-1'];
  assert.equal(t.first, false);
  assert.equal(t.ctx, 65_536);
  assert.equal(t.out, 8192);
  assert.equal(t.vision, false);              // 1 票对 1 票，不过半
  assert.equal(aggregateRecords([]), null);
  // 输出值都不像真的（接近或等于窗口）：不给，交给后面的层
  assert.equal(aggregateRecords([{ ctx: 1000, out: 990 }, { ctx: 1000, out: 800 }]).out, undefined);
});

test('没挂来源时 publicLookup 回 null，guessModel 照旧', () => {
  assert.equal(publicLookup('glm-9.1'), null);
  const g = guessModel('acme-brand-new-model', { protocol: 'openai' });
  assert.equal(g.source.contextWindow, 'default');
});

test('带日期的快照查不到时退回本体（只剥 -YYYY-MM-DD）', () => {
  const idx = { 'gpt-9': { ctx: 400_000, out: 128_000, vision: true }, 'qwen9-235b': { ctx: 1 } };
  setPublicSource({ lookup: (k) => idx[k] || null });
  assert.equal(publicLookup('gpt-9-2026-08-07').ctx, 400_000);
  assert.equal(publicLookup('openai/gpt-9-2026-08-07').ctx, 400_000);
  assert.equal(publicLookup('qwen9-235b-2507'), null);   // 四位数后缀常是另一个型号，不剥
  assert.equal(publicLookup('gpt-10-2026-08-07'), null);
});

test('挂上来源后：型号表没有的模型按公开目录取窗口 / 识图 / 档位；碰到没收录的会通知来源', () => {
  const idx = buildPublicIndex(OR, MD);
  const missed = [];
  setPublicSource({ lookup: (k) => idx[k] || null, miss: (k) => missed.push(k) });
  const g = guessModel('glm-9.1', { protocol: 'openai' });
  assert.equal(g.contextWindow, 1_000_000);
  assert.equal(g.source.contextWindow, 'public');
  assert.equal(g.vision, true);
  assert.equal(g.video, true);
  assert.deepEqual(g.efforts.map((t) => t.id), ['low', 'high', 'max']);
  assert.equal(g.effortField, 'reasoning_effort');
  assert.equal(g.effortDefault, 'max');
  assert.equal(g.alwaysThinks, true);
  assert.equal(g.source.thinking, 'public');
  // Gemini 协议：档位写成大写 thinkingLevel
  const gg = guessModel('glm-9.1', { protocol: 'gemini' });
  assert.deepEqual(gg.efforts.map((t) => t.value), ['LOW', 'HIGH', 'MAX']);
  assert.equal(gg.effortField, 'generationConfig.thinkingConfig.thinkingLevel');
  // Anthropic 协议：公开目录的 reasoning_effort 口径不套（各家 Anthropic 端点写法不一），只记「会思考」
  const ga = guessModel('glm-9.1', { protocol: 'anthropic' });
  assert.deepEqual([ga.thinking, ga.efforts.length, ga.alwaysThinks, ga.source.thinking], ['none', 0, true, 'public']);
  // 能关的：OpenAI 协议多一档「关闭」
  assert.deepEqual(guessModel('think-1', { protocol: 'openai' }).efforts.map((t) => t.id), ['off', 'low', 'high']);
  // 型号表认得的不查也不通知；都没有的通知一次
  guessModel('claude-opus-5-5');
  guessModel('totally-unknown-7b', { protocol: 'openai' });
  guessModel('whisper-large-v3');          // 非对话模型不通知
  assert.deepEqual(missed, ['totally-unknown-7b']);
});

test('型号表优先于公开目录；表写了输入模态就不从公开目录补视频', () => {
  setPublicSource({ lookup: (k) => (k === 'gemini-4-neon' ? { n: 2, first: true, ctx: 999_999, out: 1234, vision: true, video: true, audio: true } : null) });
  const g = guessModel('gemini-4-neon', { protocol: 'gemini' });
  assert.equal(g.contextWindow, 1_048_576);
  assert.equal(g.source.contextWindow, 'table');
  assert.equal(g.video, false);
  assert.equal(g.audio, false);
});

test('同系列继承：小版本往上跳就照最近的旧版本猜（标 inherit），公开目录收录了以公开目录为准', () => {
  assert.equal(inheritEntry('glm-5.4'), null);                 // 表里有，不继承
  assert.equal(inheritEntry('glm-5.9').from, 'glm-5.4');
  assert.equal(inheritEntry('z-ai/glm-5.7-flash').from, 'glm-5.4-flash');   // 带后缀先找带后缀的（命中 glm-5.4 那条）
  assert.equal(inheritEntry('qwen3.9-max').from, 'qwen3.8-max');
  assert.equal(inheritEntry('mimo-v2.8-pro').from, 'mimo-v2.6-pro');           // ^mimo- 家族兜底不写窗口，照样继承
  assert.equal(inheritEntry('deepseek-v4.3-flash'), null);                     // 表里的具体条目已经认得
  assert.equal(inheritEntry('deepseek-v3.2'), null);                           // 旧版本只命中家族兜底：不算
  assert.equal(inheritEntry('foo-9.9'), null);
  assert.equal(inheritEntry('glm-7.1'), null);                 // 不跨大版本
  const g = guessModel('glm-5.9', { protocol: 'openai' });
  assert.equal(g.contextWindow, 1_000_000);
  assert.equal(g.source.contextWindow, 'inherit');
  assert.equal(g.vision, true);
  assert.equal(g.source.vision, 'inherit');
  assert.deepEqual(g.efforts.map((t) => t.id), ['low', 'high', 'max']);
  assert.equal(g.source.thinking, 'inherit');
  assert.ok(replayOf('glm-5.9'), '回传思考也跟着继承');
  assert.equal(replayOf('deepseek-chat'), null);                               // 家族兜底照旧不回传
  const q = guessModel('qwen3.9-max', { protocol: 'openai' });
  assert.deepEqual([q.contextWindow, q.source.contextWindow, q.vision, q.source.thinking], [1_000_000, 'inherit', true, 'table']);
  setPublicSource({ lookup: (k) => (k === 'glm-5.9' ? { n: 1, first: true, ctx: 2_000_000, out: 65_536, vision: false, video: false, audio: false } : null) });
  const p = guessModel('glm-5.9', { protocol: 'openai' });
  assert.equal(p.contextWindow, 2_000_000);
  assert.equal(p.vision, false);
  assert.equal(p.source.vision, 'public');
  assert.equal(p.source.thinking, 'inherit');                  // 公开目录没给档位：写法仍照旧版本
});

test('型号表补齐：GLM-5.4 / 5.1 / 5V、Gemini 4 Hydrogen / Neon、Qwen3.7 Flash、HY4 Preview、DeepSeek V4 Flash 0731', () => {
  const glm = guessModel('glm-5.4', { protocol: 'openai' });
  assert.deepEqual([glm.contextWindow, glm.maxOutput, glm.vision, glm.video, glm.alwaysThinks], [1_000_000, 131_072, true, true, true]);
  assert.deepEqual(glm.efforts.map((t) => t.id), ['low', 'high', 'max']);
  assert.ok(replayOf('z-ai/glm-5.4'));
  // 智谱的 Anthropic 入口认 output_config.effort（实测）；百炼的 Anthropic 入口没测，照旧不给档位
  const ga = guessModel('glm-5.4', { protocol: 'anthropic' });
  assert.deepEqual([ga.efforts.map((t) => t.id), ga.effortField, ga.alwaysThinks], [['low', 'high', 'max'], 'output_config.effort', true]);
  assert.equal(guessModel('glm-5.3', { protocol: 'anthropic', route: 'dashscope' }).efforts.length, 0);
  assert.equal(guessModel('glm-5.1').contextWindow, 202_752);
  assert.equal(guessModel('glm-5v-turbo').vision, true);
  assert.equal(guessModel('glm-5-turbo').vision, false);
  assert.equal(guessModel('glm-5').contextWindow, 200_000);
  for (const id of ['gemini-4-hydrogen', 'google/gemini-4-neon']) {
    const g = guessModel(id, { protocol: 'gemini' });
    assert.equal(g.maxOutput, 65_536, id);
    assert.deepEqual(g.efforts.map((t) => t.value.generationConfig.thinkingConfig.thinkingLevel), ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'], id);
  }
  for (const id of ['gemini-helium', 'google/gemini-helium', 'gemini-helium-latest', 'gemini-4-helium']) {
    const g = guessModel(id, { protocol: 'gemini' });
    assert.deepEqual([g.contextWindow, g.maxOutput, g.vision, g.video, g.audio, g.effortDefault, g.alwaysThinks], [1_048_576, 65_536, true, true, true, 'medium', true], id);
    assert.deepEqual(g.efforts.map((t) => t.value.generationConfig.thinkingConfig.thinkingLevel), ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'], id);
    const go = guessModel(id, { protocol: 'openai' });
    assert.deepEqual([go.efforts.map((t) => t.id), go.effortField, go.effortDefault, go.alwaysThinks], [['minimal', 'low', 'medium', 'high', 'xhigh'], 'reasoning_effort', 'medium', true], id);
  }
  const argon = guessModel('gemini-4-argon', { protocol: 'gemini' });
  assert.equal(argon.maxOutput, 32_768);
  assert.deepEqual(argon.efforts.map((t) => t.id), ['low', 'medium', 'high']);
  assert.equal(guessModel('gemini-omni-1.2-flash').contextWindow, 131_072);
  assert.deepEqual([guessModel('qwen3.7-flash').vision, guessModel('qwen3.7-flash').maxOutput], [true, 131_072]);
  assert.equal(guessModel('qwen3.7-max').vision, false);
  assert.equal(guessModel('hy4-preview').vision, false);
  assert.equal(guessModel('tencent/hy4').vision, true);
  assert.equal(guessModel('deepseek-v4-flash-0731').vision, false);
  assert.equal(guessModel('deepseek-v4-flash').vision, true);
});
