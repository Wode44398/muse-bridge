// 官方 OpenAI 的 Pro 推理模式：型号规则、目录派生、网关改道（假上游池，不联网）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { proCapable, proBaseOf, withProVariants, isOfficialOpenAI, withOfficialOpenAI, speedTiersOf, splitSpeed, proVariantOf, proProbeCandidates, proGuess } from './pro-mode.mjs';
import { setCatalogRoot, setCatalogDecorator, writeCatalog, readCatalog, mergeCatalog, patchCatalogPro } from './catalog.mjs';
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
  assert.equal(b.instructions, '你是助手');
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
  setCatalogRoot(() => tmp);
  setCatalogDecorator((_sid, models) => withProVariants(models));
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
    const svc = { id: sid };
    assert.equal(proVariantOf(svc, 'gpt-6.3-astra-pro'), 'gpt-6.3-astra', '探出支持：网关改写');
    assert.equal(proVariantOf(svc, 'gpt-6.2-sol-pro'), '', '探出不支持：不改写，原样交给上游');
    assert.equal(proVariantOf(svc, 'gpt-6.3-astra'), '');
  } finally {
    setCatalogDecorator(null); setCatalogRoot(() => '');
    rmSync(tmp, { recursive: true, force: true });
  }
});
