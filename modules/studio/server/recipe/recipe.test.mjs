// 配方引擎单测：校验、模板、取值路径、跑一遍（mock 全局 fetch，不联网）、试跑记录不漏 Key。
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecipe } from './normalize.mjs';
import { renderValue, renderString, DROP, parseExpr } from './template.mjs';
import { getPath } from './path.mjs';
import { recipeCard } from './card.mjs';
import { runRecipe, resumeRecipe, previewRecipe, recipeAdapter } from './run.mjs';
import { RECIPE_EXAMPLES } from './examples.mjs';
import { upstreamIdOf, resumeState } from './resume.mjs';
import { withTrace } from '../adapters/http.mjs';
import { applySpecs } from '../cards/spec.mjs';

const BASE = 'https://relay.test.example/v1';
const KEY = 'sk-secret-abcdef123456';
const PROVIDER = (over = {}) => ({ id: 'p-test0001', owner: 'admin', dialect: 'openai', name: '中转', baseUrl: BASE, authStyle: 'bearer', headers: {}, timeoutSec: 60, models: [], ...over });
const CTX = (over = {}) => ({ secret: { key: KEY }, signal: new AbortController().signal, progress() {}, submitted() {}, pollMs: 1, ...over });

async function withFetch(handler, fn) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), method: init.method || 'GET', init }); return handler(String(url), init, calls); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const binRes = (bytes, type) => new Response(bytes, { status: 200, headers: { 'content-type': type } });

test('示例配方都能通过校验，生成的卡参数合法', () => {
  for (const ex of RECIPE_EXAMPLES) {
    const r = normalizeRecipe(ex.recipe);
    const card = recipeCard(r, { id: 'm', kind: ex.kind });
    assert.equal(card.paramSource, 'recipe');
    assert.equal(card.async, !!r.poll, ex.id);
    for (const s of card.params.filter((x) => x.type === 'enum')) assert.ok(s.options.some((o) => o.value === s.default), `${ex.id} 的 ${s.key}`);
  }
});

test('校验：常见写错都给人话', () => {
  const ok = { submit: { path: '/x', body: {} }, result: { url: '$.u' } };
  assert.equal(normalizeRecipe(null), null);
  assert.throws(() => normalizeRecipe({ result: { url: '$.u' } }), /缺 submit/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: 'https://evil.example/x' } }), /要以 \/ 开头/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: '/a/../b' } }), /不能写别的地址/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: '/x', headers: { Authorization: 'Bearer x' } } }), /鉴权/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: '/x', body: { a: '{{secret}}' } } }), /不认识的占位符/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: '/{{prompt}}' } }), /这里不能用/);
  assert.throws(() => normalizeRecipe({ ...ok, result: { url: '$.u', b64: '$.b' } }), /恰好写一个/);
  assert.throws(() => normalizeRecipe({ ...ok, result: { url: 'data.url' } }), /以 \$ 开头/);
  assert.throws(() => normalizeRecipe({ ...ok, poll: { path: '/q', status: '$.s' } }), /done/);
  assert.throws(() => normalizeRecipe({ ...ok, params: [{ key: 'a', type: 'enum', options: [1], default: 2 }] }), /不在 options/);
  assert.throws(() => normalizeRecipe({ ...ok, weird: 1 }), /不认识「weird」/);
  assert.throws(() => normalizeRecipe({ ...ok, submit: { path: '/x', body: { __proto__x: 1, ['__proto__']: 1 } } }), /不允许/);
  const r = normalizeRecipe(ok);
  assert.equal(r.submit.method, 'POST');
  assert.equal(r.result.from, 'submit');
});

test('模板：整串占位符保留类型、取不到就不发；混排拼字符串；缺省值与过滤器', () => {
  const ctx = { prompt: '猫', model: 'm1', params: { n: 2, size: '', o: { a: 1 } }, inputs: [{ role: 'ref', data: Buffer.from('ab'), mime: 'image/png' }, { role: 'ref', data: Buffer.from('cd'), mime: 'image/png' }] };
  const out = renderValue({
    n: '{{params.n}}', size: '{{params.size}}', d: '{{params.size ?? "1024x1024"}}', s: 'x-{{params.n}}-{{params.miss}}', o: '{{params.o}}',
    imgs: '{{inputs.ref[*].b64}}', first: '{{inputs.ref.b64}}', second: '{{inputs.ref[1].mime}}', cnt: '{{inputs.ref.count}}', none: '{{inputs.edit.dataUrl}}',
    arr: ['{{params.miss}}', '{{prompt}}'], str: '{{params.n | string}}',
  }, ctx);
  assert.deepEqual(out, { n: 2, d: '1024x1024', s: 'x-2-', o: { a: 1 }, imgs: ['YWI=', 'Y2Q='], first: 'YWI=', second: 'image/png', cnt: 2, arr: ['猫'], str: '2' });
  assert.equal(renderString('{{params.miss}}', ctx), DROP);
  assert.equal(renderString('/v/{{prompt}}', ctx, { enc: encodeURIComponent }), '/v/%E7%8C%AB');
  assert.throws(() => parseExpr('params.a | nope'), /不认识的过滤器/);
  assert.throws(() => parseExpr('inputs.foo.b64'), /角色/);
});

test('取值路径：键、下标、负下标、展开、带引号的键；原型链上的键当没有', () => {
  const j = { data: [{ url: 'a' }, { url: 'b' }], 'x y': { z: 1 } };
  assert.equal(getPath(j, '$.data[0].url'), 'a');
  assert.equal(getPath(j, '$.data[-1].url'), 'b');
  assert.deepEqual(getPath(j, '$.data[*].url'), ['a', 'b']);
  assert.equal(getPath(j, "$['x y'].z"), 1);
  assert.equal(getPath(j, '$.constructor'), undefined);
  assert.throws(() => getPath(j, 'data'), /\$ 开头/);
});

test('异步视频：提交 → 轮询到完成 → 下载结果地址；CDN 地址不带 Key', async () => {
  const r = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  const card = recipeCard(r, { id: 'vid-1', kind: 'video' });
  const params = applySpecs(card.params, { duration: 10 });
  let polls = 0;
  await withFetch((url) => {
    if (url.endsWith('/video/create')) return jsonRes({ id: 't1' });
    if (url.includes('/video/query')) { polls++; return jsonRes(polls < 2 ? { status: 'running', progress: 40 } : { status: 'completed', video_url: 'https://cdn.example/v.mp4' }); }
    if (url === 'https://cdn.example/v.mp4') return binRes(Buffer.from('MP4'), 'video/mp4');
    return jsonRes({ error: 'no' }, 404);
  }, async (calls) => {
    const ticks = [];
    const out = await runRecipe(r, { kind: 'video', model: 'vid-1', prompt: '海浪', params, inputs: [{ role: 'first', data: Buffer.from('img'), mime: 'image/png' }] }, PROVIDER(), CTX({ progress: (x) => ticks.push(x) }));
    assert.equal(out.assets.length, 1);
    assert.equal(out.assets[0].mime, 'video/mp4');
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body, { model: 'vid-1', prompt: '海浪', image: 'data:image/png;base64,aW1n', duration: 10, aspect_ratio: '16:9' });
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(calls[1].url, `${BASE}/video/query?id=t1`);
    assert.equal(calls.at(-1).init.headers.Authorization, undefined, 'CDN 不带 Key');
    assert.ok(ticks.some((t) => t.progress === 0.4));
  });
});

test('轮询失败：报上游给的原因；同步 b64 多张；响应本身是文件', async () => {
  const v = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 't' }) : jsonRes({ status: 'failed', error: '内容违规' })), async () => {
    await assert.rejects(runRecipe(v, { kind: 'video', model: 'm', prompt: 'x', params: {}, inputs: [] }, PROVIDER(), CTX()), /内容违规/);
  });
  const img = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'sync-image').recipe);
  await withFetch(() => jsonRes({ data: [{ b64_json: Buffer.from('A').toString('base64') }, { b64_json: Buffer.from('B').toString('base64') }] }), async () => {
    const out = await runRecipe(img, { kind: 'image', model: 'm', prompt: 'x', params: { n: 2 }, inputs: [] }, PROVIDER(), CTX());
    assert.deepEqual(out.assets.map((a) => a.bytes.toString()), ['A', 'B']);
  });
  const sp = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'binary-speech').recipe);
  await withFetch(() => binRes(Buffer.from('ID3'), 'audio/mpeg'), async () => {
    const out = await runRecipe(sp, { kind: 'speech', model: 'tts', prompt: '你好', params: {}, inputs: [] }, PROVIDER(), CTX());
    assert.equal(out.assets[0].mime, 'audio/mpeg');
  });
  await withFetch(() => jsonRes({ error: 'x' }), async () => {
    await assert.rejects(runRecipe(sp, { kind: 'speech', model: 'tts', prompt: '你好', params: {}, inputs: [] }, PROVIDER(), CTX()), /不是文件/);
  });
});

test('只发到服务自己的域名：拼出别的域名的轮询地址直接报错，Key 不出门', async () => {
  const r = normalizeRecipe({ submit: { path: '/gen', body: { p: '{{prompt}}' } }, poll: { url: '{{submit.$.status_url}}', status: '$.s', done: ['ok'] }, result: { url: '$.u' } });
  await withFetch(() => jsonRes({ status_url: 'https://evil.example/steal' }), async (calls) => {
    await assert.rejects(runRecipe(r, { kind: 'image', model: 'm', prompt: 'x', params: {}, inputs: [] }, PROVIDER(), CTX()), /不在服务的域名下/);
    assert.ok(calls.every((c) => !c.url.startsWith('https://evil.example')));
  });
});

test('auth 覆盖：自定义请求头 / 查询参数；multipart 带文件；extra 并进 JSON 体', async () => {
  const h = normalizeRecipe({ submit: { path: '/gen', body: { p: '{{prompt}}' } }, result: { b64: '$.b' }, auth: { header: 'X-Token', prefix: 'T ' } });
  const q = normalizeRecipe({ submit: { path: '/gen', body: { p: '{{prompt}}' } }, result: { b64: '$.b' }, auth: { query: 'key' } });
  const mp = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'openai-video').recipe);
  await withFetch((url) => (url.endsWith('/content') ? binRes(Buffer.from('V'), 'video/mp4') : url.includes('/videos/') ? jsonRes({ status: 'completed' }) : jsonRes({ id: 'v9', b: 'QQ==' })), async (calls) => {
    await runRecipe(h, { kind: 'image', model: 'm', prompt: 'x', params: { extra: { seed: 3 } }, inputs: [] }, PROVIDER(), CTX());
    assert.equal(calls[0].init.headers['X-Token'], `T ${KEY}`);
    assert.equal(calls[0].init.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(calls[0].init.body), { p: 'x', seed: 3 });
    await runRecipe(q, { kind: 'image', model: 'm', prompt: 'x', params: {}, inputs: [] }, PROVIDER(), CTX());
    assert.equal(new URL(calls[1].url).searchParams.get('key'), KEY);
    const out = await runRecipe(mp, { kind: 'video', model: 'sora', prompt: 'x', params: { seconds: '8' }, inputs: [{ role: 'first', data: Buffer.from('img'), mime: 'image/png', name: 'a.png' }] }, PROVIDER(), CTX());
    const fd = calls[2].init.body;
    assert.ok(fd instanceof FormData);
    assert.equal(fd.get('seconds'), '8');
    assert.equal(fd.get('input_reference').type, 'image/png');
    assert.equal(calls[3].url, `${BASE}/videos/v9`);
    assert.equal(calls[4].url, `${BASE}/videos/v9/content`);
    assert.equal(calls[4].init.headers.Authorization, `Bearer ${KEY}`, '同源的下载接口带 Key');
    assert.equal(out.assets[0].bytes.toString(), 'V');
  });
});

test('预演只拼不发、Key 抹掉；试跑记录里没有 Key、素材 base64 只留大小', async () => {
  const r = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  const big = Buffer.alloc(30_000, 7);
  const req = { kind: 'video', model: 'm', prompt: 'p', params: { duration: 5 }, inputs: [{ role: 'first', data: big, mime: 'image/png' }] };
  await withFetch(() => { throw new Error('预演不该发请求'); }, async () => {
    const pv = previewRecipe(r, req, PROVIDER(), KEY);
    assert.equal(pv.submit.url, `${BASE}/video/create`);
    assert.ok(!JSON.stringify(pv).includes(KEY));
    assert.match(pv.submit.body, /base64 约/);
    assert.equal(pv.poll.status, '$.status');
  });
  const sink = { entries: [], secrets: [KEY] };
  await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 't', echo: KEY }) : url.includes('query') ? jsonRes({ status: 'completed', video_url: `${BASE}/files/v.mp4` }) : binRes(Buffer.from('M'), 'video/mp4')), async () => {
    await withTrace(sink, () => recipeAdapter.run({ ...req, card: { recipe: r } }, PROVIDER(), CTX()));
  });
  assert.equal(sink.entries.length, 3);
  assert.deepEqual(sink.entries.map((e) => e.step), ['提交', '查询进度', '下载结果']);
  assert.ok(!JSON.stringify(sink.entries).includes(KEY), '记录里不许出现 Key');
  assert.match(sink.entries[0].request.body, /base64 约/);
  assert.equal(sink.entries[0].response.status, 200);
  assert.match(sink.entries[2].response.body, /文件 video\/mp4/);
});

test('素材上限：配方 inputs 收得下 50 张参考图 + 10 段音频，超过 64 / 16 报错', () => {
  const ok = { submit: { path: '/x', body: {} }, result: { url: '$.u' } };
  const r = normalizeRecipe({ ...ok, inputs: { images: { max: 50, roles: ['ref'] }, audio: { max: 10 }, video: { max: 16 } } });
  assert.equal(r.inputs.images.max, 50);
  assert.equal(r.inputs.audio.max, 10);
  assert.equal(r.inputs.video.max, 16);
  assert.throws(() => normalizeRecipe({ ...ok, inputs: { images: { max: 65 } } }), /1–64/);
  assert.throws(() => normalizeRecipe({ ...ok, inputs: { audio: { max: 17 } } }), /1–16/);
});

test('继续查询：提交后交出上游任务号与现场（不含 Key）；按现场只轮询 + 取结果，不重新提交', async () => {
  const r = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  const marks = [];
  await withFetch((url) => {
    if (url.endsWith('/video/create')) return jsonRes({ id: 't-42' });
    if (url.includes('/video/query')) return jsonRes({ status: 'running' });
    return jsonRes({ error: 'no' }, 404);
  }, async () => {
    await assert.rejects(
      runRecipe(r, { kind: 'video', model: 'vid-1', prompt: '海浪', params: { duration: 5 }, inputs: [] }, PROVIDER(), CTX({ checkpoint: (x) => marks.push(x), pollTimeoutMs: 0 })),
      (e) => e.code === 'timeout',
    );
  });
  assert.equal(marks.length, 1);
  assert.equal(marks[0].upstreamId, 't-42');
  const state = JSON.parse(JSON.stringify(marks[0].state));   // 落盘再读回来的样子
  assert.equal(state.via, 'recipe');
  assert.deepEqual(state.submit, { id: 't-42' });
  assert.ok(!JSON.stringify(state).includes(KEY), '现场里不许有 Key');
  assert.equal(state.recipe.submit, undefined, '现场不带提交模板');

  await withFetch((url) => {
    if (url.includes('/video/query')) return jsonRes({ status: 'completed', video_url: 'https://cdn.example/v.mp4' });
    if (url === 'https://cdn.example/v.mp4') return binRes(Buffer.from('MP4'), 'video/mp4');
    return jsonRes({ error: 'no' }, 404);
  }, async (calls) => {
    const out = await recipeAdapter.resume(state, PROVIDER(), CTX({ secret: { key: 'sk-new-key-999' } }));
    assert.equal(out.assets[0].bytes.toString(), 'MP4');
    assert.ok(!calls.some((c) => c.url.endsWith('/video/create')), '不重新提交');
    assert.equal(calls[0].url, `${BASE}/video/query?id=t-42`);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-new-key-999', 'Key 用服务现在的');
  });
});

test('继续查询：上游明确失败标 upstream_failed；没有现场直接报错；同步配方不交现场', async () => {
  const r = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 't' }) : jsonRes({ status: 'failed', error: '内容违规' })), async () => {
    await assert.rejects(runRecipe(r, { kind: 'video', model: 'm', prompt: 'x', params: {}, inputs: [] }, PROVIDER(), CTX()), (e) => e.code === 'upstream_failed' && /内容违规/.test(e.message));
  });
  await assert.rejects(recipeAdapter.resume(null, PROVIDER(), CTX()), /继续查询所需的信息/);
  const img = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'sync-image').recipe);
  const marks = [];
  await withFetch(() => jsonRes({ data: [{ b64_json: Buffer.from('A').toString('base64') }] }), async () => {
    await runRecipe(img, { kind: 'image', model: 'm', prompt: 'x', params: {}, inputs: [] }, PROVIDER(), CTX({ checkpoint: (x) => marks.push(x) }));
  });
  assert.equal(marks.length, 0);
});

// was = 提交时那份，now = 之后保存的那份；want = 照哪个地址取到的结果（null = 报错，任务留着现场）
const Q = { path: '/q/{{submit.$.id}}', status: '$.s', done: ['ok'] };
const BY_ID = { download: { path: '/f/{{submit.$.id}}' } };
const PICKS = [
  // 查进度的请求没变：先用现在的
  ['都合适', { url: '$.cover' }, { url: '$.file' }, 'https://cdn.example/file'],
  ['b64 取不到', BY_ID, { b64: '$.none' }, `${BASE}/f/t1`],
  ['b64 取得到', { url: '$.cover' }, { b64: '$.data' }, 'B64'],
  ['路径里的编号答复里没有', BY_ID, { download: { path: '/files/{{poll.$.file_id}}' } }, `${BASE}/f/t1`],
  ['路径里的编号是空串', BY_ID, { download: { path: '/files/{{poll.$.blank}}' } }, `${BASE}/f/t1`],
  ['路径里的编号是 null', BY_ID, { download: { path: '/files/{{poll.$.nil}}' } }, `${BASE}/f/t1`],
  ['query 里的编号答复里没有', BY_ID, { download: { path: '/files', query: { id: '{{poll.$.file_id}}', v: '{{poll.$.v ?? 1}}' } } }, `${BASE}/f/t1`],
  ['请求头里的编号答复里没有', BY_ID, { download: { path: '/files', headers: { 'X-File': '{{submit.$.file_id}}' } } }, `${BASE}/f/t1`],
  ['请求体里的编号答复里没有', BY_ID, { download: { method: 'POST', path: '/files', body: { file: [{ id: '{{poll.$.file_id}}' }] } } }, `${BASE}/f/t1`],
  // 只缺一个可有可无的字段，不能因此退回去拿封面
  ['编号有、另一个字段没有', { url: '$.cover' }, { download: { path: '/files', query: { id: '{{submit.$.id}}', variant: '{{poll.$.variant}}' } } }, `${BASE}/files?id=t1`],
  ['地址写死、只有缺省值', { url: '$.cover' }, { download: { path: '/latest', query: { v: '{{poll.$.v ?? 1}}' } } }, `${BASE}/latest?v=1`],
  // 换了接口：先用提交时的，它取不到才用现在的
  ['换了接口，提交时的取得到', { url: '$.file' }, BY_ID, 'https://cdn.example/file', { path: '/v2/{{submit.$.id}}' }],
  ['换了接口，提交时的写错了', { url: '$.nope' }, { url: '$.file' }, 'https://cdn.example/file', { path: '/v2/{{submit.$.id}}' }],
  ['换成同步接口', BY_ID, { binary: true }, `${BASE}/f/t1`, null],
  ['换成同步接口，提交时的写错了', { url: '$.nope' }, { binary: true }, null, null],
];
for (const [name, was, now, want, poll = {}] of PICKS) test(`继续查询照哪份配方取结果：${name}`, async () => {
  const make = (result, p) => normalizeRecipe({ submit: { path: '/s' }, ...(p ? { poll: { ...Q, ...p } } : {}), result });
  const at = make(was, {});
  const state = resumeState(at, { model: 'm', kind: 'video' }, { id: 't1' }, KEY);
  await withFetch((url) => (url === `${BASE}/q/t1` ? jsonRes({ s: 'ok', cover: 'https://cdn.example/cover', file: 'https://cdn.example/file', data: Buffer.from('B64').toString('base64'), blank: '', nil: null }) : binRes(Buffer.from(url), 'video/mp4')), async (calls) => {
    const go = resumeRecipe(state, PROVIDER(), CTX({ recipe: make(now, poll) }));
    if (want === null) await assert.rejects(go, /结果里没找到 \$\.nope/);
    else assert.equal((await go).assets[0].bytes.toString(), want);
    assert.equal(calls.length, want === null || want === 'B64' ? 1 : 2, '只查一次、取一次');
    assert.equal(calls[0].url, `${BASE}/q/t1`);
  });
});

test('上游任务号：轮询模板里取的提交响应值优先，地址类跳过，再按常见键名找', () => {
  const rec = (poll) => ({ poll: { method: 'GET', status: '$.s', done: ['ok'], ...poll } });
  assert.equal(upstreamIdOf(rec({ path: '/q/{{submit.$.data.task_id}}' }), { data: { task_id: 'abc' } }), 'abc');
  assert.equal(upstreamIdOf(rec({ url: '{{submit.$.polling_url}}' }), { polling_url: 'https://relay.test.example/v1/q/1', request_id: 'r-9' }), 'r-9');
  assert.equal(upstreamIdOf(rec({ path: '/q' }), { data: { id: 7 } }), '7');
  assert.equal(upstreamIdOf(rec({ path: '/q' }), { nothing: true }), '');
  assert.equal(resumeState({ poll: { path: '/q' }, result: {} }, { kind: 'video', model: 'm' }, { token: KEY }, KEY), null, '响应里带 Key 的不存');
  assert.equal(resumeState({ poll: { path: '/q' }, result: {} }, { kind: 'video', model: 'm' }, { big: 'x'.repeat(70_000) }, KEY), null, '太大的不存');
});
