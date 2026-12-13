// 模型配置层：参数覆盖叠到卡上、配方换掉适配器、托管服务也能配、预演 / 试跑、删服务连带清配置、成员改不了共享服务。
// 数据根改道到临时目录（核心 config 导入时就读数据根，先设环境变量再动态 import）。上游一律 mock 全局 fetch。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-modelcfg-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio';
mkdirSync(path.join(tmp, 'vault'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 18996, token: 'test-token-not-real', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true } }, null, 2));

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
const P = await import('../providers.mjs');
const { cardFor } = await import('../cards/index.mjs');
const catalogMod = await import('../catalog.mjs');
const jobs = await import('../jobs.mjs');
const MC = await import('./index.mjs');
const { getModelConfig } = await import('./store.mjs');
const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { RECIPE_EXAMPLES } = await import('../recipe/examples.mjs');

const admin = contextFor({ kind: 'admin' });
const KEY = 'sk-relay-0123456789abcdef';
const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
async function withFetch(handler, fn) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), method: init.method || 'GET', init }); return handler(String(url), init, calls); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const relay = P.createProvider({ name: '中转站', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://relay.example/v1', apiKey: KEY,
  models: [{ id: 'gpt-image-2', kind: 'image' }, { id: 'kling-v2', kind: 'video' }] }, 'admin');
const pid = relay.id;
const entryOf = (mid) => P.getProvider(pid, 'admin').models.find((m) => m.id === mid);

test('参数覆盖：补选项、改默认、垫额外请求体；键不在卡上 / 不是选项型都拒', () => {
  const base = cardFor(P.getProvider(pid, 'admin'), entryOf('gpt-image-2'));
  assert.ok(base.params.some((s) => s.key === 'outputFormat'));
  assert.throws(() => MC.writeConfig('admin', { key: `${pid}/gpt-image-2`, over: { options: { nope: ['x'] } } }), /没有参数「nope」/);
  assert.throws(() => MC.writeConfig('admin', { key: `${pid}/gpt-image-2`, over: { options: { extra: ['x'] } } }), /不是选项型/);
  const { view } = MC.writeConfig('admin', { key: `${pid}/gpt-image-2`, over: { options: { outputFormat: ['svg'] }, defaults: { quality: 'high' }, extra: { moderation: 'low' } } });
  const fmt = view.effective.params.find((s) => s.key === 'outputFormat');
  assert.ok(fmt.options.some((o) => o.value === 'svg' && o.custom), '补的选项标 custom');
  assert.equal(view.effective.params.find((s) => s.key === 'quality').default, 'high');
  assert.ok(!view.base.params.find((s) => s.key === 'outputFormat').options.some((o) => o.value === 'svg'), '基础卡不变');
  const card = cardFor(P.getProvider(pid, 'admin'), entryOf('gpt-image-2'));
  assert.equal(card.extraBase.moderation, 'low');
  const m = catalogMod.catalog('admin').kinds.image.groups.flatMap((g) => g.models).find((x) => x.key === `${pid}/gpt-image-2`);
  assert.deepEqual(m.custom, { over: true });
});

test('覆盖在生成里生效：选了补的选项照原样发、默认值垫底、额外请求体叠在调用方的下面', async () => {
  await withFetch(() => jsonRes({ data: [{ b64_json: PNG.toString('base64') }] }), async (calls) => {
    const { job, done } = jobs.startJob(admin, { kind: 'image', key: `${pid}/gpt-image-2`, prompt: '图标', params: { outputFormat: 'svg', extra: { user: 'me' } } });
    assert.equal(job.params.outputFormat, 'svg');
    assert.equal(job.params.quality, 'high');
    assert.deepEqual(job.params.extra, { moderation: 'low', user: 'me' });
    const fin = await done;
    assert.equal(fin.state, 'done', fin.error);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.output_format, 'svg');
    assert.equal(body.moderation, 'low');
  });
});

test('配方：给已有模型写配方后改走配方适配器（不再按 OpenAI 方言拼），目录标 recipe', async () => {
  const recipe = RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe;
  const { view } = MC.writeConfig('admin', { key: `${pid}/kling-v2`, recipe });
  assert.equal(view.effective.paramSource, 'recipe');
  assert.ok(view.effective.params.some((s) => s.key === 'duration'));
  const m = catalogMod.catalog('admin').kinds.video.groups.flatMap((g) => g.models).find((x) => x.key === `${pid}/kling-v2`);
  assert.deepEqual(m.custom, { recipe: true });
  await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 'j1' }) : url.includes('/video/query') ? jsonRes({ status: 'completed', video_url: 'https://cdn.example/a.mp4' })
    : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async (calls) => {
    const { done } = jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: '海浪', params: { duration: 10 } });
    const fin = await done;
    assert.equal(fin.state, 'done', fin.error);
    assert.equal(calls[0].url, 'https://relay.example/v1/video/create');
    assert.equal(JSON.parse(calls[0].init.body).duration, 10);
  });
});

test('新建模型条目 + 配方；换配方时对不上的覆盖自动清掉并说明；null 删掉', () => {
  assert.throws(() => MC.writeConfig('admin', { key: `${pid}/new-tts`, recipe: RECIPE_EXAMPLES.find((x) => x.id === 'binary-speech').recipe }), /create/);
  const { view } = MC.writeConfig('admin', { key: `${pid}/new-tts`, create: { kind: 'speech', label: '新配音' }, recipe: RECIPE_EXAMPLES.find((x) => x.id === 'binary-speech').recipe, over: { defaults: { voice: 'nova' } } });
  assert.equal(view.exists, true);
  assert.equal(view.label, '新配音');
  assert.equal(entryOf('new-tts').source, 'manual');
  const r2 = MC.writeConfig('admin', { key: `${pid}/new-tts`, recipe: { submit: { path: '/tts', body: { t: '{{prompt}}' } }, result: { binary: true } } });
  assert.equal(r2.view.over, null);
  assert.match(r2.warnings[0], /对不上/);
  MC.writeConfig('admin', { key: `${pid}/new-tts`, recipe: null });
  assert.equal(getModelConfig('admin', pid, 'new-tts'), null);
});

test('预演：只拼请求不发，Key 只剩尾号；没配方的模型说明要真跑；草稿配方给没加进服务的模型也能预演', async () => {
  await withFetch(() => { throw new Error('预演不该联网'); }, async () => {
    const r = MC.trial(admin, 'admin', { key: `${pid}/kling-v2`, dry: true, prompt: 'p', params: { duration: 5 }, inputs: [{ role: 'first' }] });
    assert.equal(r.request.submit.url, 'https://relay.example/v1/video/create');
    assert.ok(!JSON.stringify(r).includes(KEY));
    assert.match(r.request.submit.headers.Authorization, /…/);
    const n = MC.trial(admin, 'admin', { key: `${pid}/gpt-image-2`, dry: true, prompt: 'p' });
    assert.equal(n.request, null);
    assert.match(n.note, /真跑/);
    const d = MC.trial(admin, 'admin', { key: `${pid}/brand-new`, dry: true, kind: 'image', prompt: 'p', recipe: RECIPE_EXAMPLES.find((x) => x.id === 'sync-image').recipe });
    assert.equal(d.request.submit.url, 'https://relay.example/v1/images/generations');
    assert.equal(entryOf('brand-new'), undefined, '预演不会把模型加进服务');
  });
});

test('试跑：真发一次，记录每一步的请求与响应，记录里没有 Key', async () => {
  await withFetch(() => jsonRes({ data: [{ b64_json: PNG.toString('base64') }], echo: KEY }), async () => {
    const { job } = MC.trial(admin, 'admin', { key: `${pid}/draft-img`, kind: 'image', prompt: 'p', recipe: RECIPE_EXAMPLES.find((x) => x.id === 'sync-image').recipe });
    for (let i = 0; i < 100 && !MC.trialResult('admin', job.id)?.done; i++) await new Promise((r) => setTimeout(r, 10));
    const r = MC.trialResult('admin', job.id);
    assert.equal(r.done, true);
    assert.equal(r.job.state, 'done', r.job.error);
    assert.equal(r.trace.length, 1);
    assert.equal(r.trace[0].response.status, 200);
    assert.ok(!JSON.stringify(r).includes(KEY));
    assert.equal(MC.trialResult('u:bob', job.id), null, '别人的试跑看不到');
    assert.equal(r.job.result[0].wsPath, undefined, '试跑不自动存进工作空间');
  });
});

test('托管服务：不能在这里新建模型（去模型中心加），已有模型的覆盖与配方照样能写', () => {
  const hub = P.createProvider({ name: '托管', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://hub.example/v1', models: [{ id: 'img-a', kind: 'image' }] }, 'admin');
  P.updateProvider(hub.id, {}, 'admin');
  const d = P.getProvider(hub.id, 'admin');
  d.managedBy = 'hub'; d.hubRef = 'h-0000abcd';   // 直接打标：模型中心托管服务的 managed 只有 hub-bridge 能写
  assert.throws(() => MC.writeConfig('admin', { key: `${hub.id}/img-b`, create: { kind: 'image' }, over: null }), /模型中心/);
  const { view } = MC.writeConfig('admin', { key: `${hub.id}/img-a`, over: { options: { outputFormat: ['svg'] } } });
  assert.equal(view.provider.managed, true);
  assert.ok(view.effective.params.find((s) => s.key === 'outputFormat').options.some((o) => o.value === 'svg'));
});

test('成员改不了管理员共享的服务的配置；删服务连带清掉它的配置', () => {
  const shared = P.createProvider({ name: '共享', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://s.example/v1', shared: true, models: [{ id: 'm', kind: 'image' }] }, 'admin');
  assert.throws(() => MC.writeConfig('u:bob', { key: `${shared.id}/m`, over: { defaults: { quality: 'low' } } }), (e) => e.status === 403);
  MC.writeConfig('admin', { key: `${shared.id}/m`, over: { defaults: { quality: 'low' } } });
  assert.ok(getModelConfig('admin', shared.id, 'm'));
  P.deleteProvider(shared.id, 'admin');
  assert.equal(getModelConfig('admin', shared.id, 'm'), null);
  const f = path.join(tmp, 'studio-providers', 'model-config.json');
  assert.ok(existsSync(f) && !readFileSync(f, 'utf8').includes(shared.id));
});

// GitHub #8：「OpenAI 兼容 / 自定义」网关的音乐模型。方言自带的适配器做不了音乐，但配方适配器做得了——
// 以前服务记录、托管同步、目录、新建条目一律按方言白名单挡掉，预演能通、写入被拒。
test('OpenAI 兼容网关的音乐模型（#8）：条目收得下、目录列得出；没配方提交报「调用配方」，有配方走配方适配器打网关自己的地址', async () => {
  const gw = P.createProvider({ name: '媒体网关', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://gw.example/v1', apiKey: KEY,
    models: [{ id: 'lyria-3-pro', kind: 'music' }] }, 'admin');
  const MUSIC = { submit: { method: 'POST', path: '/music/generate', body: { model: '{{model}}', prompt: '{{prompt}}' } }, result: { binary: true, mime: 'audio/mpeg' } };
  const { view } = MC.writeConfig('admin', { key: `${gw.id}/lyria-3.5`, create: { kind: 'music' }, recipe: MUSIC });
  assert.equal(view.exists, true);
  assert.equal(view.kind, 'music');
  assert.ok(view.provider.kinds.includes('music'), 'studio_config.get 的 provider.kinds 带上音乐');
  assert.deepEqual(view.provider.needRecipe, ['music'], '哪几类要靠配方');
  const listed = catalogMod.catalog('admin').kinds.music.groups.find((g) => g.provider.id === gw.id);
  assert.deepEqual(listed?.models.map((m) => m.id).sort(), ['lyria-3-pro', 'lyria-3.5'], '音乐目录列得出');
  // 没配方的：提交就报人话，不去连上游
  await withFetch(() => { throw new Error('不该联网'); }, async () => {
    assert.throws(() => jobs.startJob(admin, { kind: 'music', key: `${gw.id}/lyria-3-pro`, prompt: '钢琴' }), (e) => e.status === 409 && /调用配方/.test(e.message));
  });
  // 有配方的：照配方组装请求，发到网关自己的地址
  await withFetch(() => new Response(Buffer.from('ID3MP3'), { headers: { 'content-type': 'audio/mpeg' } }), async (calls) => {
    const { done } = jobs.startJob(admin, { kind: 'music', key: `${gw.id}/lyria-3.5`, prompt: '钢琴小品' });
    const fin = await done;
    assert.equal(fin.state, 'done', fin.error);
    assert.equal(calls[0].url, 'https://gw.example/v1/music/generate');
    assert.deepEqual(JSON.parse(calls[0].init.body), { model: 'lyria-3.5', prompt: '钢琴小品' });
    assert.equal(fin.result[0].kind, 'music');
  });
  // OpenAI 官方的接口是定死的：照旧不收音乐
  assert.throws(() => P.createProvider({ name: 'OpenAI', preset: 'openai', dialect: 'openai', baseUrl: 'https://api.openai.com/v1', models: [{ id: 'x-music', kind: 'music' }] }, 'admin'), /不能做/);
});

// GitHub #16：异步配方任务提交以后，轮询超时 / 服务重启不该把钱白花掉——记下上游任务号，只查结果不重新提交
test('继续查询：轮询超时的配方任务标可继续查询、带上游任务号；继续查询只轮询不重新提交，结果照常入库', async () => {
  MC.writeConfig('admin', { key: `${pid}/kling-v2`, recipe: RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe });
  jobs._setJobPollForTests({ pollMs: 1, pollTimeoutMs: 0 });
  try {
    let id;
    await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 'up-7' }) : jsonRes({ status: 'running' })), async () => {
      const { job, done } = jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: '海浪', params: { duration: 5 } });
      id = job.id;
      const fin = await done;
      assert.equal(fin.state, 'error');
      assert.equal(fin.resumable, true);
      assert.equal(fin.upstreamId, 'up-7');
      assert.match(fin.error, /超过 0 分钟还没完成；上游可能仍在生成，可以继续查询/);
      assert.equal(fin.resume, undefined, '现场不出公开形状');
    });
    jobs._setJobPollForTests({ pollMs: 1 });
    await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 'dup' })
      : url.includes('/video/query') ? jsonRes({ status: 'completed', video_url: 'https://cdn.example/b.mp4' })
      : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async (calls) => {
      const j = jobs.resumeJob(admin, id);
      assert.notEqual(j.state, 'error');
      assert.equal(j.resumable, undefined);
      const fin = await jobs._jobDoneForTests(id);
      assert.equal(fin.state, 'done', fin.error);
      assert.equal(fin.upstreamId, 'up-7');
      assert.equal(fin.result.length, 1);
      assert.ok(!calls.some((c) => c.url.endsWith('/video/create')), '不重新提交');
      assert.equal(calls[0].url, 'https://relay.example/v1/video/query?id=up-7');
    });
    assert.throws(() => jobs.resumeJob(admin, id), (e) => e.status === 409, '已完成的不能再继续查询');
    assert.equal(jobs.resumeJob(admin, '00000000-0000-4000-8000-000000000000'), null);
  } finally { jobs._setJobPollForTests(null); }
});

test('继续查询：上游明确失败的不能继续查询；服务重启时有现场的自动接着查，旧记录照旧标中断、不出继续查询', async () => {
  jobs._setJobPollForTests({ pollMs: 1 });
  try {
    await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 'up-f' }) : jsonRes({ status: 'failed', error: '内容违规' })), async () => {
      const { job, done } = jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: '海浪' });
      const fin = await done;
      assert.equal(fin.state, 'error');
      assert.match(fin.error, /内容违规/);
      assert.equal(fin.resumable, undefined);
      assert.equal(fin.upstreamId, 'up-f');
      assert.throws(() => jobs.resumeJob(admin, job.id), (e) => e.status === 409);
    });
    await new Promise((r) => setTimeout(r, 700));   // 等防抖落盘写完，免得盖掉下面手写的记录
    const { normalizeRecipe } = await import('../recipe/normalize.mjs');
    const { resumeState } = await import('../recipe/resume.mjs');
    const { randomUUID } = await import('node:crypto');
    const recipe = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
    const base = { kind: 'video', key: `${pid}/kling-v2`, prompt: 'x', params: {}, inputs: [], progress: 0.3, elapsed: 30, createdAt: Date.now(), finishedAt: null, result: [], error: null, source: 'api' };
    const A = { ...base, id: randomUUID(), state: 'running', uncancelable: true, upstreamId: 'up-8', resume: resumeState(recipe, { kind: 'video', model: 'kling-v2', params: {} }, { id: 'up-8' }, KEY) };
    const B = { ...base, id: randomUUID(), state: 'running' };
    const C = { ...base, id: randomUUID(), state: 'error', error: '生成任务超过 30 分钟还没完成', resumable: true };
    assert.ok(A.resume);
    writeFileSync(path.join(tmp, 'studio-providers', 'jobs.json'), JSON.stringify({ jobs: [A, B, C] }));
    jobs._resetJobsForTests();
    await withFetch((url) => (url.endsWith('/video/create') ? jsonRes({ id: 'dup' })
      : url.includes('/video/query') ? jsonRes({ status: 'completed', video_url: 'https://cdn.example/c.mp4' })
      : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async (calls) => {
      jobs.resumeInterrupted();
      const fin = await jobs._jobDoneForTests(A.id);
      assert.equal(fin.state, 'done', fin.error);
      assert.ok(!calls.some((c) => c.url.endsWith('/video/create')), '不重新提交');
      assert.equal(calls[0].url, 'https://relay.example/v1/video/query?id=up-8');
    });
    const b = jobs.getJob('admin', B.id), c = jobs.getJob('admin', C.id);
    assert.equal(b.state, 'error');
    assert.equal(b.error, '服务重启，任务中断');
    assert.equal(b.resumable, undefined, '没有现场的旧记录不出继续查询');
    assert.equal(c.resumable, undefined);
    assert.throws(() => jobs.resumeJob(admin, B.id), (e) => e.status === 409);
  } finally { jobs._setJobPollForTests(null); }
});

test('继续查询：服务启动时成员的中断任务也接上，账号 id 以 h- 开头的成员不被当成哈希目录跳过', async () => {
  const users = await import('@bridge/core/users.mjs');
  const { studioOwnerDir } = await import('@bridge/core/runtime/studio-settings.mjs');
  const { ownerKey } = await import('@bridge/core/runtime/identity.mjs');
  const { normalizeRecipe } = await import('../recipe/normalize.mjs');
  const { resumeState } = await import('../recipe/resume.mjs');
  const { randomUUID } = await import('node:crypto');
  const u = await users.createUser('h-member', 'pw-12345678', 'normal');
  assert.ok(u.ok, u.error);
  const owner = ownerKey('user', u.id);
  const dir = studioOwnerDir(owner);
  assert.ok(path.basename(dir).startsWith('h-'));
  mkdirSync(dir, { recursive: true });
  const recipe = normalizeRecipe(RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe);
  const J = { id: randomUUID(), kind: 'video', key: `${pid}/kling-v2`, prompt: 'x', params: {}, inputs: [], state: 'running', createdAt: Date.now(), result: [], error: null, source: 'api',
    upstreamId: 'up-m', resume: resumeState(recipe, { kind: 'video', model: 'kling-v2', params: {} }, { id: 'up-m' }, KEY) };
  writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ jobs: [J] }));
  jobs._resetJobsForTests();
  jobs._setJobPollForTests({ pollMs: 1, pollTimeoutMs: 0 });
  try {
    await withFetch(() => jsonRes({ status: 'running' }), async () => {
      jobs.resumeInterrupted();
      await jobs._jobDoneForTests(J.id);
      await new Promise((r) => setTimeout(r, 900));   // 等防抖落盘
    });
  } finally { jobs._setJobPollForTests(null); }
  const saved = JSON.parse(readFileSync(path.join(dir, 'jobs.json'), 'utf8')).jobs.find((x) => x.id === J.id);
  assert.notEqual(saved.state, 'running', '启动时就读到了这个成员的记录，没等本人打开创作页');
});

// GitHub #15：多参考视频模型（Happywan 这类）一次收 50 张参考图 + 10 段音频，整条链路（配方上限 → 件数 / 总量 → 请求体）都要放得下
test('素材上限：配方设 50 张参考图 / 10 段音频，真能一次提交 50 + 10；超过卡上的 max 照样拒', async () => {
  const recipe = {
    submit: { method: 'POST', path: '/video/multi', body: { model: '{{model}}', prompt: '{{prompt}}', images: '{{inputs.ref[*].dataUrl}}', audios: '{{inputs.audio[*].dataUrl}}' } },
    result: { binary: true, mime: 'video/mp4' },
    inputs: { images: { max: 50, roles: ['ref'] }, audio: { max: 10 } },
  };
  MC.writeConfig('admin', { key: `${pid}/kling-v2`, recipe });
  const dir = path.join(admin.uploads, 'multi-ref');
  mkdirSync(dir, { recursive: true });
  const ins = [];
  for (let i = 0; i < 51; i++) { writeFileSync(path.join(dir, `r${i}.png`), PNG); ins.push({ role: 'ref', upload: `multi-ref/r${i}.png` }); }
  for (let i = 0; i < 11; i++) { writeFileSync(path.join(dir, `a${i}.mp3`), Buffer.from('ID3' + i)); ins.push({ role: 'audio', upload: `multi-ref/a${i}.mp3` }); }
  const refs = ins.filter((x) => x.role === 'ref'), auds = ins.filter((x) => x.role === 'audio');
  await withFetch(() => new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } }), async (calls) => {
    const { done } = jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: '多参考', inputs: [...refs.slice(0, 50), ...auds.slice(0, 10)] });
    const fin = await done;
    assert.equal(fin.state, 'done', fin.error);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.images.length, 50);
    assert.equal(body.audios.length, 10);
  });
  assert.throws(() => jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: 'x', inputs: refs }), /最多收 50 张参考图/);
  assert.throws(() => jobs.startJob(admin, { kind: 'video', key: `${pid}/kling-v2`, prompt: 'x', inputs: auds }), /最多收 10 个参考音频/);
});
