// 官方 OpenAI 的 Pro 推理模式：型号规则、目录派生、网关改道（假上游池，不联网）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { proCapable, proBaseOf, withProVariants, isOfficialOpenAI, withOfficialOpenAI, speedTiersOf, splitSpeed, proVariantOf, proProbeCandidates, proGuess } from './pro-mode.mjs';
import { createCatalog } from './catalog.mjs';
import { probeProMode } from './probe.mjs';

test('能开 Pro 的型号：5.6 起带系列名的，快照与已是 -pro 的不算', () => {
  for (const id of ['gpt-6.2-astra', 'gpt-6.2-astra-healthcare', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-7-astra', 'gpt-10.1-sol']) assert.equal(proCapable(id), true, id);
  for (const id of ['gpt-5.5', 'gpt-5.4-pro', 'gpt-5', 'chat-latest', 'gpt-6.2-astra-2026-11-17', 'gpt-6.2-astra-pro', 'gpt-4o', 'o3', 'gpt-image-2',
    'gpt-6.3-astra', 'gpt-6.3-astra-healthcare']) assert.equal(proCapable(id), false, id);
  assert.equal(proBaseOf('gpt-6.3-astra-pro'), 'gpt-6.3-astra', 'proBaseOf 只看名字形状；支不支持看探测 / proGuess');
  assert.equal(proGuess('gpt-6.3-astra'), false, '没探过时 6.3 Astra 按已知结论猜不支持');
  assert.equal(proBaseOf('gpt-6.2-astra-pro'), 'gpt-6.2-astra');
  assert.equal(proBaseOf('gpt-6.2-astra-healthcare-pro'), 'gpt-6.2-astra-healthcare');
  assert.equal(proBaseOf('gpt-5.5-pro'), '', '5.5 的 -pro 是上游真型号（只走 Responses），不是派生的');
  assert.equal(proBaseOf('gpt-6.2-astra'), '');
});

test('目录派生：紧跟本体、带上本体的能力；上游已有同名型号、非文本、已派生的不重复', () => {
  const src = [
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', kind: 'text', vendor: 'openai', contextWindow: 1_050_000, maxOutput: 128_000, vision: true, source: 'api' },
    { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol', kind: 'text', vendor: 'openai', source: 'api' },
    { id: 'gpt-6.2-sol-pro', label: 'gpt-6.2-sol-pro', kind: 'text', vendor: 'openai', source: 'api' },
    { id: 'gpt-5.5', label: 'gpt-5.5', kind: 'text', vendor: 'openai', source: 'api' },
    { id: 'gpt-image-2', label: 'gpt-image-2', kind: 'image', vendor: 'openai', source: 'catalog' },
  ];
  const out = withProVariants(src);
  assert.deepEqual(out.map((m) => m.id), ['gpt-6.2-astra', 'gpt-6.2-astra-pro', 'gpt-6.2-sol', 'gpt-6.2-sol-pro', 'gpt-5.5', 'gpt-image-2']);
  const v = out[1];
  assert.deepEqual(v, { id: 'gpt-6.2-astra-pro', label: 'GPT-6.2 Astra Pro', kind: 'text', vendor: 'openai', contextWindow: 1_050_000, maxOutput: 128_000, vision: true, source: 'variant', variantOf: 'gpt-6.2-astra' });
  assert.equal(out[3].source, 'api', '上游自己列了 -pro 的照旧');
  assert.deepEqual(withProVariants(out).map((m) => m.id), out.map((m) => m.id), '再派生一遍不变');
});

test('只认所有启用线路都打官方 OpenAI（含 Azure）的 OpenAI 协议服务', () => {
  const svc = (baseUrl, lines = [{ enabled: true }], kind = 'openai') => ({ kind, baseUrl, lines });
  assert.equal(isOfficialOpenAI(svc('https://api.openai.com/v1')), true);
  assert.equal(isOfficialOpenAI(svc('https://acme.openai.azure.com/openai/v1')), true);
  assert.equal(isOfficialOpenAI(svc('https://openrouter.ai/api/v1')), false);
  assert.equal(isOfficialOpenAI(svc('https://api.openai.com/v1', [{ enabled: true }, { enabled: true, baseUrl: 'https://relay.example.com/v1' }])), false, '混挂中转站');
  assert.equal(isOfficialOpenAI(svc('https://api.openai.com/v1', [{ enabled: true }, { enabled: false, baseUrl: 'https://relay.example.com/v1' }])), true, '停用的线路不算');
  assert.equal(isOfficialOpenAI(svc('https://api.openai.com/v1', [], 'anthropic')), false);
});

// —— 网关改道 ——
const OFFICIAL = { id: 'h-0000abcd', kind: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', lines: [{ id: 'l1', enabled: true }] };
const RELAY = { ...OFFICIAL, baseUrl: 'https://relay.example.com/v1' };
const sse = (events) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const EVENTS = [
  { type: 'response.created', response: { id: 'r1' } },
  { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs1' } },
  { type: 'response.reasoning_summary_part.added', output_index: 0 },
  { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: '想一想' },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs1', summary: [{ type: 'summary_text', text: '想一想' }], encrypted_content: 'ENC1' } },
  { type: 'response.output_item.added', output_index: 1, item: { type: 'message', id: 'm1' } },
  { type: 'response.output_text.delta', output_index: 1, delta: '391' },
  { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 30, output_tokens_details: { reasoning_tokens: 25 } } } },
];
function fakePool(reply = () => sse(EVENTS)) {
  const calls = [];
  const pool = async (args) => {
    calls.push({ ...args, json: args.body ? JSON.parse(Buffer.from(args.body).toString('utf8')) : null });
    return reply(calls.length, calls[calls.length - 1]);
  };
  return { pool, calls };
}
const req = (service, rest, body) => ({ service, proto: 'openai', rest, search: '', method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) });
async function chunksOf(res) {
  const text = await res.text();
  return text.split('\n\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]').map((l) => JSON.parse(l.slice(6)));
}

test('Codex 的 Responses 请求：Pro 型号换回本体、开 reasoning.mode=pro，none 档落到 low；普通型号原样', async () => {
  const { pool, calls } = fakePool(() => new Response('{}', { status: 200 }));
  const h = withOfficialOpenAI(pool);
  await h(req(OFFICIAL, '/responses', { model: 'gpt-6.2-astra-pro', input: 'hi', reasoning: { effort: 'none', summary: 'auto' }, stream: true }));
  assert.equal(calls[0].rest, '/responses');
  assert.equal(calls[0].json.model, 'gpt-6.2-astra');
  assert.deepEqual(calls[0].json.reasoning, { effort: 'low', summary: 'auto', mode: 'pro' });
  const plain = req(OFFICIAL, '/responses', { model: 'gpt-6.2-astra', input: 'hi' });
  await h(plain);
  assert.equal(calls[1].body, plain.body, '普通型号的请求体一个字节都不动');
});

test('Chat 请求的 Pro 型号：翻成 Responses（本体 + pro + 输出上限），流式翻回 Chat，型号名照请求的回', async () => {
  const { pool, calls } = fakePool();
  const h = withOfficialOpenAI(pool);
  const res = await h(req(OFFICIAL, '/chat/completions', {
    model: 'gpt-6.2-astra-pro', stream: true, max_completion_tokens: 32000, reasoning_effort: 'high',
    messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '17*23=?' }],
  }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].rest, '/responses');
  const b = calls[0].json;
  assert.equal(b.model, 'gpt-6.2-astra');
  assert.equal(b.reasoning.mode, 'pro');
  assert.equal(b.reasoning.effort, 'high');
  assert.equal(b.max_output_tokens, 32000);
  // 系统提示放第一条 developer 消息：顶层 instructions 不在可复用的缓存前缀里
  assert.deepEqual(b.input[0], { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '你是助手' }] });
  assert.ok(!('instructions' in b));
  assert.equal(b.stream, true);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const chunks = await chunksOf(res);
  assert.ok(chunks.every((c) => !c.model || c.model === 'gpt-6.2-astra-pro'));
  assert.equal(chunks.map((c) => c.choices?.[0]?.delta?.content || '').join(''), '391');
  assert.equal(chunks.map((c) => c.choices?.[0]?.delta?.reasoning_content || '').join(''), '想一想');
  assert.equal(chunks.find((c) => c.choices?.[0]?.finish_reason)?.choices[0].finish_reason, 'stop');
  assert.equal(chunks.find((c) => c.usage)?.usage.completion_tokens_details.reasoning_tokens, 25);
});

test('Chat 非流式：整段应答', async () => {
  const { pool } = fakePool();
  const res = await withOfficialOpenAI(pool)(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra-pro', messages: [{ role: 'user', content: 'hi' }] }));
  const j = await res.json();
  assert.equal(j.object, 'chat.completion');
  assert.equal(j.model, 'gpt-6.2-astra-pro');
  assert.equal(j.choices[0].message.content, '391');
  assert.equal(j.choices[0].message.reasoning_content, '想一想');
});

test('普通型号：Max 档改道 Responses（不开 pro），别的档位与中转站原样交给池', async () => {
  const { pool, calls } = fakePool();
  const h = withOfficialOpenAI(pool);
  await (await h(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra', reasoning_effort: 'max', messages: [{ role: 'user', content: 'hi' }] }))).text();
  assert.equal(calls[0].rest, '/responses');
  assert.equal(calls[0].json.model, 'gpt-6.2-astra');
  assert.equal(calls[0].json.reasoning.effort, 'max');
  assert.equal(calls[0].json.reasoning.mode, undefined);
  await h(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra', reasoning_effort: 'high', messages: [] }));
  assert.equal(calls[1].rest, '/chat/completions');
  await h(req(RELAY, '/chat/completions', { model: 'gpt-6.2-astra-pro', messages: [] }));
  assert.equal(calls[2].rest, '/chat/completions', '中转站上的 -pro 是它自己的型号');
  assert.equal(calls[2].json.model, 'gpt-6.2-astra-pro');
});

test('多轮：上一步的加密推理按回复正文回放；回放被拒（400 encrypted）就不回放重发一次', async () => {
  let n = 0;
  const { pool, calls } = fakePool((i) => {
    n = i;
    if (i === 3) return new Response(JSON.stringify({ error: { message: 'The encrypted content for item rs1 could not be verified.', code: 'invalid_encrypted_content' } }), { status: 400 });
    return sse(EVENTS);
  });
  const h = withOfficialOpenAI(pool);
  const svc = { ...OFFICIAL, id: 'h-0000abce' };
  await (await h(req(svc, '/chat/completions', { model: 'gpt-6.2-astra-pro', stream: true, messages: [{ role: 'user', content: '17*23=?' }] }))).text();
  const turn2 = { model: 'gpt-6.2-astra-pro', stream: true, messages: [{ role: 'user', content: '17*23=?' }, { role: 'assistant', content: '391' }, { role: 'user', content: '再乘 2' }] };
  await (await h(req(svc, '/chat/completions', turn2))).text();
  assert.ok(calls[1].json.input.some((x) => x.type === 'reasoning' && x.encrypted_content === 'ENC1'), '第二轮带回了上一步的推理');
  await (await h(req(svc, '/chat/completions', turn2))).text();
  assert.equal(n, 4);
  assert.ok(!calls[3].json.input.some((x) => x.type === 'reasoning'), '被拒之后不回放');
});

test('上游别的报错原样回给 agent', async () => {
  const { pool } = fakePool(() => new Response(JSON.stringify({ error: { message: 'Rate limit', code: 'rate_limit_exceeded' } }), { status: 429, headers: { 'content-type': 'application/json' } }));
  const res = await withOfficialOpenAI(pool)(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra-pro', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'rate_limit_exceeded');
});

test('速度档：表与后缀', () => {
  assert.deepEqual(speedTiersOf('gpt-6.2-astra'), ['fast', 'ultrafast']);
  assert.deepEqual(speedTiersOf('gpt-6.2-astra-pro'), ['fast', 'ultrafast'], 'Pro 派生跟本体');
  assert.deepEqual(speedTiersOf('gpt-6.3-astra'), ['fast'], '6.3 Astra 官方不给 Ultrafast');
  assert.deepEqual(speedTiersOf('gpt-6-luna'), ['fast']);
  for (const id of ['chat-latest', 'gpt-image-2', 'gpt-live-1', 'gpt-4o', 'o3']) assert.deepEqual(speedTiersOf(id), [], id);
  assert.deepEqual(splitSpeed('gpt-6.2-astra-pro@ultrafast'), { model: 'gpt-6.2-astra-pro', tier: 'ultrafast' });
  assert.deepEqual(splitSpeed('gpt-6.2-astra'), { model: 'gpt-6.2-astra', tier: '' });
});

test('速度档：网关去掉后缀带上 service_tier；Ultrafast 的 Chat 翻成 Responses；中转站不动', async () => {
  const { pool, calls } = fakePool();
  const h = withOfficialOpenAI(pool);
  await h(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.3-astra@fast', reasoning_effort: 'high', messages: [{ role: 'user', content: 'hi' }] }));
  assert.equal(calls[0].rest, '/chat/completions');
  assert.equal(calls[0].json.model, 'gpt-6.3-astra');
  assert.equal(calls[0].json.service_tier, 'fast');
  await (await h(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra@ultrafast', messages: [{ role: 'user', content: 'hi' }] }))).text();
  assert.equal(calls[1].rest, '/responses');
  assert.equal(calls[1].json.model, 'gpt-6.2-astra');
  assert.equal(calls[1].json.service_tier, 'ultrafast');
  await (await h(req(OFFICIAL, '/chat/completions', { model: 'gpt-6.2-astra-pro@ultrafast', messages: [{ role: 'user', content: 'hi' }] }))).text();
  assert.equal(calls[2].json.model, 'gpt-6.2-astra');
  assert.equal(calls[2].json.reasoning.mode, 'pro');
  assert.equal(calls[2].json.service_tier, 'ultrafast', 'Pro 与 Ultrafast 叠加');
  await h(req(OFFICIAL, '/responses', { model: 'gpt-6.1-sol@ultrafast', input: 'hi' }));
  assert.deepEqual([calls[3].rest, calls[3].json.model, calls[3].json.service_tier], ['/responses', 'gpt-6.1-sol', 'ultrafast']);
  await h(req(OFFICIAL, '/responses', { model: 'gpt-6.2-sol', input: 'hi', service_tier: 'priority' }));
  assert.equal(calls[4].json.service_tier, 'priority', 'Codex 自己带的 priority 原样过');
  await h(req(RELAY, '/chat/completions', { model: 'gpt-6.2-astra@fast', messages: [] }));
  assert.equal(calls[5].json.model, 'gpt-6.2-astra@fast', '中转站上不认后缀');
});

// —— 带工具的请求：Chat Completions 上工具与推理强度不能同时用 ——
const TOOLS = [{ type: 'function', function: { name: 'exec', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } } }];
const AZURE = { ...OFFICIAL, baseUrl: 'https://acme.openai.azure.com/openai/v1' };
const CONFLICT = "On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. For reasoning across tool turns, check whether /v1/responses supports your model and settings.";
const fail = (status, message, code = 'invalid_request_error') => new Response(JSON.stringify({ error: { message, code } }), { status, headers: { 'content-type': 'application/json' } });
const CALL_EVENTS = [
  { type: 'response.created', response: { id: 'r1' } },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs1', summary: [], encrypted_content: 'ENC-CALL' } },
  { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_1', name: 'exec', arguments: '' } },
  { type: 'response.function_call_arguments.delta', item_id: 'fc1', output_index: 1, delta: '{"cmd":"ls"}' },
  { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', id: 'fc1', call_id: 'call_1', name: 'exec', arguments: '{"cmd":"ls"}' } },
  { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40, cache_write_tokens: 30 }, output_tokens: 5 } } },
];
const CHAT_OK = () => new Response('{"object":"chat.completion","choices":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
const ask = (model, over = {}) => ({ model, messages: [{ role: 'user', content: '列一下文件' }], tools: TOOLS, ...over });
let svcSeq = 0;
// 进程内记忆按服务分：每个用例用自己的服务 id，互不影响
const fresh = (s = OFFICIAL) => ({ ...s, id: `h-tools-${++svcSeq}` });
const CHAT = '/chat/completions', RESP = '/responses';
const rests = (calls) => calls.map((c) => c.rest);

test('工具 + 推理强度：直接走 Responses，只打一次上游，工具调用翻回 Chat（流式与整段）', async () => {
  const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
  const h = withOfficialOpenAI(pool), svc = fresh();
  const chunks = await chunksOf(await h(req(svc, CHAT, ask('gpt-6.3-astra', { stream: true, reasoning_effort: 'high', tool_choice: 'auto' }))));
  assert.deepEqual(rests(calls), [RESP]);
  assert.equal(calls[0].json.model, 'gpt-6.3-astra');
  assert.equal(calls[0].json.reasoning.effort, 'high');
  assert.equal(calls[0].json.reasoning.mode, undefined);
  assert.deepEqual(calls[0].json.tools, [{ type: 'function', name: 'exec', description: 'run', parameters: TOOLS[0].function.parameters, strict: false }]);
  assert.equal(calls[0].json.tool_choice, 'auto');
  const tc = chunks.flatMap((c) => c.choices?.[0]?.delta?.tool_calls || []);
  assert.equal(tc[0].id, 'call_1');
  assert.equal(tc[0].function.name, 'exec');
  assert.equal(tc.map((t) => t.function?.arguments || '').join(''), '{"cmd":"ls"}');
  assert.equal(chunks.find((c) => c.choices?.[0]?.finish_reason)?.choices[0].finish_reason, 'tool_calls');
  assert.deepEqual(chunks.find((c) => c.usage)?.usage.prompt_tokens_details, { cached_tokens: 40, cache_write_tokens: 30 }, '缓存写入量不能丢，丢了会按普通输入记账');
  const j = await (await h(req(svc, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })))).json();
  assert.deepEqual(rests(calls), [RESP, RESP]);
  assert.equal(j.choices[0].message.tool_calls[0].function.arguments, '{"cmd":"ls"}');
  assert.equal(j.choices[0].finish_reason, 'tool_calls');
});

test('工具 + 没写强度：型号默认就在推理，同样走 Responses，不替用户编一个强度', async () => {
  const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
  await (await withOfficialOpenAI(pool)(req(fresh(), CHAT, ask('gpt-6.3-astra')))).text();
  assert.deepEqual(rests(calls), [RESP]);
  assert.deepEqual(calls[0].json.reasoning, { summary: 'auto' });
});

test('工具 + 没写强度但调了采样参数：先打 Chat、参数原样带过去；Chat 不收才改道并记住', async () => {
  const tuned = [{ temperature: 0.2 }, { top_p: 0.5 }, { stop: ['END'] }, { seed: 7 }, { frequency_penalty: 0.3 }, { logit_bias: { 50256: -100 } }];
  for (const over of tuned) {
    const { pool, calls } = fakePool(CHAT_OK), r = req(fresh(), CHAT, ask('gpt-5.4', over));
    await withOfficialOpenAI(pool)(r);
    assert.deepEqual(rests(calls), [CHAT], JSON.stringify(over));
    assert.equal(calls[0].body, r.body);
  }
  // 写的就是默认值、空的：等于没调；写了强度的在 Chat 上必被拒，不为参数去撞
  for (const over of [{ temperature: 1, top_p: 1, stop: null, seed: null, presence_penalty: 0 }, { stop: [] }, { reasoning_effort: 'high', temperature: 0.2 }]) {
    const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
    await (await withOfficialOpenAI(pool)(req(fresh(), CHAT, ask('gpt-5.4', over)))).text();
    assert.deepEqual(rests(calls), [RESP], JSON.stringify(over));
  }
  for (const message of [CONFLICT, "Unsupported parameter: 'temperature' is not supported with this model.", "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported."]) {
    const { pool, calls } = fakePool((_n, c) => (c.rest === CHAT ? fail(400, message) : sse(CALL_EVENTS)));
    const h = withOfficialOpenAI(pool), svc = fresh();
    for (let i = 0; i < 2; i++) assert.equal((await h(req(svc, CHAT, ask('gpt-6.3-astra', { temperature: 0.2 })))).status, 200, message);
    assert.deepEqual(rests(calls), [CHAT, RESP, RESP], message);
  }
  // 参数本身写错了：不重发，原样报
  const bad = fakePool(() => fail(400, "Invalid 'temperature': decimal above maximum value. Expected a value <= 2, but got 9."));
  const res = await withOfficialOpenAI(bad.pool)(req(fresh(), CHAT, ask('gpt-5.4', { temperature: 9 })));
  assert.equal(res.status, 400);
  assert.deepEqual(rests(bad.calls), [CHAT]);
});

test('工具改道的型号范围：5.4 起的文本型号；大小写与空白只影响判断，发出去的型号名不变', async () => {
  for (const [model, rest, sent = model] of [
    ['gpt-5.4', RESP], ['gpt-5.4-mini', RESP], ['gpt-6-luna', RESP], ['gpt-6.2-sol', RESP], ['gpt-6.3-astra-2026-12-01', RESP], ['gpt-10.1', RESP],
    ['GPT-6.3-Astra', RESP], ['gpt-6.3-astra@fast', RESP, 'gpt-6.3-astra'],
    ['gpt-5.1', CHAT], ['gpt-5', CHAT], ['gpt-5.3-codex', CHAT], ['gpt-4.1', CHAT], ['gpt-4o', CHAT], ['o3', CHAT], ['gpt-6-audio', CHAT], ['gpt-6-search', CHAT],
  ]) {
    const { pool, calls } = fakePool((_n, c) => (c.rest === RESP ? sse(CALL_EVENTS) : CHAT_OK()));
    await (await withOfficialOpenAI(pool)(req(fresh(), CHAT, ask(model, { reasoning_effort: ' High ' })))).text();
    assert.deepEqual(rests(calls), [rest], model);
    assert.equal(calls[0].json.model, sent, model);
    assert.equal(calls[0].json.service_tier, model.endsWith('@fast') ? 'fast' : undefined, model);
  }
});

test('没有工具、工具是空数组、强度是 none、带自定义工具或老式 functions：留在 Chat，请求体一个字节都不动', async () => {
  const { pool, calls } = fakePool(CHAT_OK);
  const h = withOfficialOpenAI(pool), svc = fresh();
  const custom = { type: 'custom', custom: { name: 'patch' } };
  for (const body of [
    ask('gpt-6.3-astra', { tools: undefined, reasoning_effort: 'high' }), ask('gpt-6.3-astra', { tools: [], reasoning_effort: 'high' }),
    ask('gpt-6.3-astra', { reasoning_effort: 'none' }), ask('gpt-6.3-astra', { reasoning_effort: 'NONE' }),
    ask('gpt-6.3-astra', { tools: [custom], reasoning_effort: 'high' }), ask('gpt-6.3-astra', { tools: [...TOOLS, custom], reasoning_effort: 'high' }),
    ask('gpt-6.3-astra', { tools: undefined, functions: [{ name: 'exec' }], reasoning_effort: 'high' }),
  ]) {
    const r = req(svc, CHAT, body);
    await h(r);
    assert.equal(calls.at(-1).rest, CHAT, JSON.stringify(body));
    assert.equal(calls.at(-1).body, r.body);
  }
  assert.equal(calls.length, 7);
});

test('中转站、OpenRouter 不改道，回的 400 也不重发', async () => {
  for (const baseUrl of ['https://relay.example.com/v1', 'https://openrouter.ai/api/v1']) {
    const { pool, calls } = fakePool(() => fail(400, CONFLICT));
    const res = await withOfficialOpenAI(pool)(req(fresh({ ...OFFICIAL, baseUrl }), CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })));
    assert.equal(res.status, 400);
    assert.deepEqual(rests(calls), [CHAT]);
  }
});

test('没主动改道的请求被 Chat 以「工具要走 Responses」拒绝：重发一次并记住，下一个直接走 Responses', async () => {
  for (const [model, effort, message] of [
    ['gpt-6.2-astra', 'none', CONFLICT], ['gpt-5.2', 'high', CONFLICT],
    ['gpt-6.2-sol@fast', 'none', 'This model requires the Responses API.'], ['gpt-6-luna', 'none', 'Tool calls with this model are only available in the Responses API.'],
  ]) {
    const { pool, calls } = fakePool((_n, c) => (c.rest === CHAT ? fail(400, message) : sse(CALL_EVENTS)));
    const h = withOfficialOpenAI(pool), svc = fresh();
    const send = async (e = effort) => (await h(req(svc, CHAT, ask(model, { reasoning_effort: e })))).json();
    assert.equal((await send()).choices[0].message.tool_calls[0].id, 'call_1', model);
    assert.deepEqual(rests(calls), [CHAT, RESP], model);
    assert.equal(calls[1].json.service_tier, model.endsWith('@fast') ? 'fast' : undefined);
    await send();
    assert.deepEqual(rests(calls), [CHAT, RESP, RESP], `${model}：第二个请求不再先撞一次 400`);
  }
});

test('兜底的记忆分开「不推理」与「推理」：一边被拒不连累另一边', async () => {
  const { pool, calls } = fakePool((_n, c) => (c.rest === RESP ? sse(CALL_EVENTS) : c.json.reasoning_effort === 'none' ? CHAT_OK() : fail(400, CONFLICT)));
  const h = withOfficialOpenAI(pool), svc = fresh();
  await (await h(req(svc, CHAT, ask('gpt-5.2', { reasoning_effort: 'high' })))).text();
  await h(req(svc, CHAT, ask('gpt-5.2', { reasoning_effort: 'none' })));
  assert.deepEqual(rests(calls), [CHAT, RESP, CHAT]);
});

test('别的 400 不重发，状态、正文、类型原样回给 agent；没带工具的更不碰', async () => {
  const { pool, calls } = fakePool(() => fail(400, "Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model."));
  const h = withOfficialOpenAI(pool), svc = fresh();
  const res = await h(req(svc, CHAT, ask('gpt-5.1', { reasoning_effort: 'xhigh' })));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.match((await res.json()).error.message, /does not support 'xhigh'/);
  await h(req(svc, CHAT, ask('gpt-5.1', { reasoning_effort: 'xhigh' })));
  assert.deepEqual(rests(calls), [CHAT, CHAT]);
});

test('Azure：先打 Chat，能用就不动；被拒才带着地址参数重发；那边没开 Responses 就回原来的 400，以后不再试', async () => {
  const body = ask('gpt-6.3-astra', { reasoning_effort: 'high' });
  const at = (svc) => ({ ...req(svc, CHAT, body), search: '?api-version=2026-01-01' });
  const ok = fakePool(CHAT_OK);
  const r0 = at(fresh(AZURE));
  await withOfficialOpenAI(ok.pool)(r0);
  assert.deepEqual(rests(ok.calls), [CHAT]);
  assert.equal(ok.calls[0].body, r0.body);

  const re = fakePool((_n, c) => (c.rest === CHAT ? fail(400, CONFLICT) : sse(CALL_EVENTS)));
  const h1 = withOfficialOpenAI(re.pool), s1 = fresh(AZURE);
  assert.equal((await h1(at(s1))).status, 200);
  assert.equal((await h1(at(s1))).status, 200);
  assert.deepEqual(rests(re.calls), [CHAT, RESP, RESP]);
  assert.deepEqual(re.calls.map((c) => c.search), Array(3).fill('?api-version=2026-01-01'));

  const no = fakePool((_n, c) => (c.rest === CHAT ? fail(400, CONFLICT) : fail(404, 'Resource not found', '404')));
  const h2 = withOfficialOpenAI(no.pool), s2 = fresh(AZURE);
  for (let i = 0; i < 2; i++) {
    const res = await h2(at(s2));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.message, CONFLICT);
  }
  assert.deepEqual(rests(no.calls), [CHAT, RESP, CHAT], '第二个请求不再重发');
});

test('重发得到 404 以外的错误：回重发的那条；记住走 Responses 之后那边没了，退回 Chat', async () => {
  const bad = fakePool((_n, c) => (c.rest === CHAT ? fail(400, CONFLICT) : fail(429, 'Rate limit', 'rate_limit_exceeded')));
  const res = await withOfficialOpenAI(bad.pool)(req(fresh(AZURE), CHAT, ask('gpt-6.3-astra')));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, 'rate_limit_exceeded');

  let gone = false;
  const p = fakePool((_n, c) => (c.rest === RESP ? (gone ? fail(404, 'Resource not found') : sse(CALL_EVENTS)) : gone ? CHAT_OK() : fail(400, CONFLICT)));
  const h = withOfficialOpenAI(p.pool), svc = fresh(AZURE);
  await (await h(req(svc, CHAT, ask('gpt-6.3-astra')))).text();
  gone = true;
  assert.equal((await h(req(svc, CHAT, ask('gpt-6.3-astra')))).status, 200);
  assert.deepEqual(rests(p.calls), [CHAT, RESP, RESP, CHAT]);
});

test('官方与 Azure 混挂的服务不主动改道', async () => {
  const { pool, calls } = fakePool(CHAT_OK);
  const lines = [{ id: 'l1', enabled: true }, { id: 'l2', enabled: true, baseUrl: AZURE.baseUrl }];
  await withOfficialOpenAI(pool)(req(fresh({ ...OFFICIAL, lines }), CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })));
  assert.deepEqual(rests(calls), [CHAT]);
});

test('改道后用户配置的字段还在：计费档、元数据、用户标识、缓存保留；@fast 后缀压过自带的计费档', async () => {
  const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
  const h = withOfficialOpenAI(pool), svc = fresh();
  const own = { service_tier: 'flex', metadata: { job: 'nightly' }, safety_identifier: 'u-hash', user: 'u-1', prompt_cache_retention: '24h', prompt_cache_options: { ttl: '12h' }, prompt_cache_key: 'conv-1' };
  await (await h(req(svc, CHAT, ask('gpt-6.3-astra', own)))).text();
  for (const [k, v] of Object.entries(own)) assert.deepEqual(calls[0].json[k], v, k);
  await (await h(req(svc, CHAT, ask('gpt-6.3-astra@fast', own)))).text();
  assert.equal(calls[1].json.service_tier, 'fast');
  await (await h(req(svc, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high', service_tier: null, stop: ['x'], seed: 1, temperature: 0.2 })))).text();
  for (const k of ['service_tier', 'metadata', 'user', 'stop', 'seed', 'temperature']) assert.ok(!(k in calls[2].json), k);
});

test('音频：6.3 Astra 改写成 Responses 的 data URL 形状、不带 format；别的型号直接说不支持，不打上游', async () => {
  const audio = (a) => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '听一下' }, { type: 'input_audio', input_audio: a }] }] });
  const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
  const h = withOfficialOpenAI(pool), svc = fresh();
  for (const [a, url] of [[{ data: 'AAAA', format: 'wav' }, 'data:audio/wav;base64,AAAA'], [{ data: 'BBBB', format: 'mp3' }, 'data:audio/mpeg;base64,BBBB'], [{ data: 'data:audio/mp3;base64,CCCC' }, 'data:audio/mpeg;base64,CCCC'],
    // 自带格式的 data URL、网址：原样放进去，不再套一层
    ...['data:audio/ogg;base64,DDDD', 'data:audio/flac;base64,EEEE', 'data:audio/mp4;base64,FFFF', 'https://files.example.com/a.wav'].map((u) => [{ data: u }, u])]) {
    await (await h(req(svc, CHAT, ask('gpt-6.3-astra', audio(a))))).text();
    assert.deepEqual(calls.at(-1).json.input[0].content, [{ type: 'input_text', text: '听一下' }, { type: 'input_audio', audio_url: url }]);
  }
  const n = calls.length;
  const res = await h(req(svc, CHAT, ask('gpt-6.2-sol', audio({ data: 'AAAA', format: 'wav' }))));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error.message, /不支持音频输入/);
  assert.equal(calls.length, n);
  // 兜底那条路：原请求已经被拒，带不过去的就回原来的错误，不悄悄丢掉音频再发
  const az = fakePool(() => fail(400, CONFLICT));
  const r2 = await withOfficialOpenAI(az.pool)(req(fresh(AZURE), CHAT, ask('gpt-6.2-sol', audio({ data: 'AAAA', format: 'wav' }))));
  assert.equal((await r2.json()).error.message, CONFLICT);
  assert.deepEqual(rests(az.calls), [CHAT]);
});

test('多步工具调用：上一步的加密推理按调用 id 回放在调用前面', async () => {
  const { pool, calls } = fakePool(() => sse(CALL_EVENTS));
  const h = withOfficialOpenAI(pool), svc = fresh();
  const first = await (await h(req(svc, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })))).json();
  const { tool_calls } = first.choices[0].message;
  await (await h(req(svc, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high',
    messages: [{ role: 'user', content: '列一下文件' }, { role: 'assistant', content: null, tool_calls }, { role: 'tool', tool_call_id: 'call_1', content: 'a.txt' }] })))).text();
  assert.deepEqual(calls[1].json.input.map((x) => x.type), ['message', 'reasoning', 'function_call', 'function_call_output']);
  assert.equal(calls[1].json.input[1].encrypted_content, 'ENC-CALL');
  assert.deepEqual(calls[1].json.input[3], { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' });
  assert.equal(calls[0].json.prompt_cache_key, calls[1].json.prompt_cache_key);
});

test('组织未验证、不给推理摘要：撞一次就记住，之后的请求不再先吃 400；只跟型号有关的不连累别的型号', async () => {
  const VERIFY = 'Your organization must be verified to generate reasoning summaries.';
  const org = fakePool((_n, c) => (c.json.reasoning.summary ? fail(400, VERIFY) : sse(CALL_EVENTS)));
  const h = withOfficialOpenAI(org.pool), svc = fresh();
  const send = async (handler, s, model) => assert.equal((await handler(req(s, CHAT, ask(model, { reasoning_effort: 'high' })))).status, 200);
  await send(h, svc, 'gpt-6.3-astra');
  assert.equal(org.calls.length, 2);
  await send(h, svc, 'gpt-6.2-sol');
  assert.equal(org.calls.length, 3, '换个型号也直接不要摘要');
  assert.deepEqual(org.calls[2].json.reasoning, { effort: 'high' });
  await send(h, fresh(), 'gpt-6.3-astra');
  assert.equal(org.calls.length, 5, '别的服务是另一把 Key，照常先要摘要');

  const one = fakePool((_n, c) => (c.json.reasoning.summary && c.json.model === 'gpt-6-luna' ? fail(400, "Unsupported parameter: 'reasoning.summary' is not supported with this model.") : sse(CALL_EVENTS)));
  const h2 = withOfficialOpenAI(one.pool), s2 = fresh();
  await send(h2, s2, 'gpt-6-luna');
  await send(h2, s2, 'gpt-6-luna');
  await send(h2, s2, 'gpt-6.3-astra');
  assert.equal(one.calls.length, 4);
  assert.equal(one.calls[3].json.reasoning.summary, 'auto');
});

test('试出来的结论一小时后重新试：开通 Responses、完成组织验证之后不用重启', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const HOUR = 3600_000;
  let open = false;
  const az = fakePool((_n, c) => (c.rest === CHAT ? fail(400, CONFLICT) : open ? sse(CALL_EVENTS) : fail(404, 'Resource not found', '404')));
  const h = withOfficialOpenAI(az.pool), svc = fresh(AZURE);
  const send = async () => (await h(req(svc, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })))).status;
  assert.equal(await send(), 400);
  open = true;
  t.mock.timers.tick(HOUR - 1000);
  assert.equal(await send(), 400, '还没到时候，不每次都多撞一下');
  t.mock.timers.tick(2000);
  assert.equal(await send(), 200);
  assert.deepEqual(rests(az.calls), [CHAT, RESP, CHAT, CHAT, RESP]);

  let verified = false;
  const org = fakePool((_n, c) => (c.json.reasoning.summary && !verified ? fail(400, 'Your organization must be verified to generate reasoning summaries.') : sse(CALL_EVENTS)));
  const h2 = withOfficialOpenAI(org.pool), s2 = fresh();
  const step = async () => { await (await h2(req(s2, CHAT, ask('gpt-6.3-astra', { reasoning_effort: 'high' })))).text(); return org.calls.at(-1).json.reasoning.summary; };
  assert.equal(await step(), undefined);
  verified = true;
  assert.equal(await step(), undefined);
  t.mock.timers.tick(HOUR + 1000);
  assert.equal(await step(), 'auto');
});

// —— 自动探测（2026-12-15）——
test('探测结论压过名字规则：探出支持就派生、探出不支持就不派生', () => {
  assert.equal(proCapable('gpt-6.3-astra', { pro: { at: 1, ok: true } }), true, '官方以后给 6.3 开了 Pro');
  assert.equal(proCapable('gpt-6.2-astra', { pro: { at: 1, ok: false } }), false);
  assert.equal(proCapable('gpt-5.5', { pro: { at: 1, ok: true } }), false, '名字形状不对的不派生（5.5 的 -pro 是上游真型号）');
  const src = [
    { id: 'gpt-6.3-astra', kind: 'text', source: 'api', pro: { at: 1, ok: true } },
    { id: 'gpt-6.2-sol', kind: 'text', source: 'api', pro: { at: 1, ok: false } },
    { id: 'gpt-6.2-astra', kind: 'text', source: 'api' },
  ];
  assert.deepEqual(withProVariants(src).map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.3-astra-pro', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.2-astra-pro']);
  assert.deepEqual(proProbeCandidates([...withProVariants(src), { id: 'gpt-5.5', kind: 'text' }, { id: 'gpt-image-2', kind: 'image' }, { id: 'gpt-6.2-astra-2026-11-17', kind: 'text' }]).map((m) => m.id),
    ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'], '派生的、快照、5.5、非文本不探');
});

test('探测请求与结论判读：param 区分支持 / 不支持，别的错误不下结论', async () => {
  const real = globalThis.fetch;
  const sent = [];
  const reply = { 'gpt-6.3-astra': [400, 'reasoning.mode'], 'gpt-6.2-astra': [400, 'reasoning.effort'], 'gpt-6-luna': [200, ''], 'gpt-9-x': [404, ''], 'gpt-6.2-sol': [400, 'model'],
    'gpt-6.1-terra': [429, '', 'credit_balance_exhausted'], 'gpt-6-sol': [429, '', 'rate_limit_exceeded'] };
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    sent.push({ url: String(url), b });
    const [status, param, code = 'unsupported_value'] = reply[b.model];
    return new Response(JSON.stringify(status === 200 ? { id: 'r' } : { error: { message: 'x', param: param || null, code } }), { status });
  };
  try {
    const svc = { kind: 'openai', baseUrl: 'https://api.openai.com/v1', authStyle: 'bearer', headers: [] };
    const line = { id: 'l1', baseUrl: '', enabled: true };
    const got = {};
    for (const id of Object.keys(reply)) got[id] = await probeProMode(svc, line, 'sk-test', id);
    assert.deepEqual(got, { 'gpt-6.3-astra': false, 'gpt-6.2-astra': true, 'gpt-6-luna': true, 'gpt-9-x': null, 'gpt-6.2-sol': null,
      'gpt-6.1-terra': true, 'gpt-6-sol': null }, '余额不足 = 参数校验已过；普通限流不下结论');
    assert.match(sent[0].url, /\/responses$/);
    assert.deepEqual(sent[0].b.reasoning, { mode: 'pro', effort: 'none' });
    assert.equal(sent[0].b.max_output_tokens, 16);
  } finally { globalThis.fetch = real; }
});

test('目录：探测结论落盘、重识别沿用、派生与网关照结论走', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'pro-probe-'));
  const { readCatalog, writeCatalog, mergeCatalog, patchCatalogPro } = createCatalog({ root: () => tmp, decorate: (_sid, models) => withProVariants(models) });
  try {
    const sid = 'h-0000beef';
    writeCatalog(sid, { models: [{ id: 'gpt-6.3-astra', kind: 'text' }, { id: 'gpt-6.2-astra', kind: 'text' }, { id: 'gpt-6.2-sol', kind: 'text' }] });
    assert.deepEqual(readCatalog(sid).models.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-astra-pro', 'gpt-6.2-sol', 'gpt-6.2-sol-pro'], '没探过：按名字猜');
    const flipped = patchCatalogPro(sid, [['gpt-6.3-astra', true], ['gpt-6.2-astra', true], ['gpt-6.2-sol', false], ['nope', true]], { at: 5, guess: proGuess });
    assert.deepEqual(flipped, ['gpt-6.3-astra', 'gpt-6.2-sol'], '和原来认定的不同的才算变了');
    assert.deepEqual(readCatalog(sid).models.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.3-astra-pro', 'gpt-6.2-astra', 'gpt-6.2-astra-pro', 'gpt-6.2-sol']);
    mergeCatalog(sid, [{ id: 'gpt-6.3-astra', kind: 'text' }, { id: 'gpt-6.2-sol', kind: 'text' }, { id: 'gpt-7-astra', kind: 'text' }]);
    const after = readCatalog(sid).models;
    assert.deepEqual(after.find((m) => m.id === 'gpt-6.3-astra').pro, { at: 5, ok: true }, '重识别沿用旧结论');
    assert.equal(after.find((m) => m.id === 'gpt-7-astra').pro, undefined);
    const svc = { id: sid, catalog: () => readCatalog(sid).models };
    assert.equal(proVariantOf(svc, 'gpt-6.3-astra-pro'), 'gpt-6.3-astra', '探出支持：网关改写');
    assert.equal(proVariantOf(svc, 'gpt-6.2-sol-pro'), '', '探出不支持：不改写，原样交给上游');
    assert.equal(proVariantOf(svc, 'gpt-6.3-astra'), '');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
