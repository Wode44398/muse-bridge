// 内置方言按上游任务号继续查询。每个方言走同一组用例，盯住三件事：
// 重启后只查询不再提交、上游说查无此号按普通失败处理（不退次数）、拿不到任务号就报中断不猜。
// 上游全部是假的：替换 fetch，用例决定上游此刻处于什么阶段。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import dns from 'node:dns';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'studio-resume-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_NO_AUTH = '';
process.env.BRIDGE_VERTEX_RELAY = 'https://relay.example/v1/vertex';   // 中继模式：Google SDK 用占位令牌，不去换真的
process.env.BRIDGE_GEMINI_RELAY = '';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio,agy';
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), vaultPath: path.join(root, 'vault'), usersRoot: path.join(root, 'users'), features: { multiUser: true } }));

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
const P = await import('../providers.mjs');
const jobs = await import('../jobs.mjs');
const settings = await import('@bridge/core/runtime/studio-settings.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const { publicAsset } = await import('../assets.mjs');
const users = await import('@bridge/core/users.mjs');
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

const SECRET = 'k-secret-resume-0001';
await users.createUser('bob', 'password123', 'user'); users.setAgents('bob', ['claude', 'studio']);
const uid = users.accountId(users.getUser('bob')), OWNER = 'u:' + uid;
const ctx = () => contextFor(userIdentity(uid));
const used = () => { const t = users.usageWindow(uid).today; return t.media + t.video; };
setPolicy({ member: { media: true, video: true }, quota: {} });

const fileOf = path.join(settings.studioOwnerDir(OWNER), 'jobs.json');
const disk = () => JSON.parse(readFileSync(fileOf, 'utf8')).jobs;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(ok, what, ms = 4000) {
  const t = Date.now();
  while (!ok()) { if (Date.now() - t > ms) assert.fail('等不到：' + what); await wait(5); }
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const file = (text, type = 'video/mp4') => new Response(Buffer.from(text), { headers: { 'content-type': type } });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');   // 图片会真的去做缩略图，得是能解的
const VERTEX_SA = JSON.stringify({ type: 'service_account', project_id: 'proj-test', client_email: 'studio@proj-test.iam.gserviceaccount.com', private_key: SECRET });
const vertexService = { google: { credMode: 'json', project: 'proj-test', location: 'global', mediaLocation: 'us-central1' }, serviceAccount: VERTEX_SA };
const VEO_OP = 'projects/proj-test/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/op-1';
const HOLD = 3_600_000;   // 查一次就睡住：代表服务重启前还在等结果的那一轮

// —— 各方言的假上游 ——
// answered：提交的返回就算第一次查询，之后睡住，不会马上再问一次
// reply(c, phase)：c 是 { method, url, path, body }，phase 是 running / done / failed / missing；认不出的请求回 undefined（算用例失败）
const CASES = [
  {
    name: 'ark', dialect: 'ark', kind: 'video', model: 'doubao-seedance-2-5-260628', baseUrl: 'https://ark.example/api/v3', id: 'cgt-1',
    params: { returnLastFrame: true, outputFormat: 'mov' },
    submit: (c) => c.method === 'POST' && c.path === '/api/v3/contents/generations/tasks',
    cancel: (c) => c.method === 'DELETE',
    accepted: () => json({ id: 'cgt-1' }), noId: () => json({ message: 'ok' }),
    reply(c, phase) {
      if (c.path === '/v.mov') return file('RESULT', 'application/octet-stream');
      if (c.path === '/last.jpg') return file(PNG, 'image/jpeg');
      if (c.method !== 'GET' || c.path !== '/api/v3/contents/generations/tasks/cgt-1') return undefined;
      if (phase === 'missing') return json({ error: { code: 'ResourceNotFound', message: 'task not found' } }, 404);
      if (phase === 'failed') return json({ id: 'cgt-1', status: 'failed', error: { message: '内容违规' } });
      return json(phase === 'done' ? { id: 'cgt-1', status: 'succeeded', content: { video_url: 'https://cdn.example/v.mov', last_frame_url: 'https://cdn.example/last.jpg' } } : { id: 'cgt-1', status: 'running' });
    },
    result: (assets) => assert.deepEqual(assets.map((a) => a.mime), ['video/quicktime', 'image/jpeg'], '格式与尾帧这两个选项重启后仍按原样取'),
  },
  {
    name: 'minimax', dialect: 'minimax', kind: 'video', model: 'MiniMax-Hailuo-02', baseUrl: 'https://minimax.example/v1', id: '1766',
    params: { durationSeconds: 6 },
    submit: (c) => c.method === 'POST' && c.path === '/v1/video_generation',
    accepted: () => json({ task_id: '1766', base_resp: { status_code: 0 } }), noId: () => json({ base_resp: { status_code: 0 } }),
    reply(c, phase) {
      if (c.path === '/v.mp4') return file('RESULT');
      if (c.path === '/v1/files/retrieve' && c.search === '?file_id=f-1') return json({ file: { download_url: 'https://cdn.example/v.mp4' }, base_resp: { status_code: 0 } });
      if (c.path !== '/v1/query/video_generation' || c.search !== '?task_id=1766') return undefined;
      if (phase === 'missing') return json({ base_resp: { status_code: 2013, status_msg: 'invalid params, task_id not found' } });
      if (phase === 'failed') return json({ status: 'Fail', base_resp: { status_code: 1027, status_msg: 'sensitive' } });
      return json(phase === 'done' ? { status: 'Success', file_id: 'f-1', base_resp: { status_code: 0 } } : { status: 'Processing', base_resp: { status_code: 0 } });
    },
    result: (assets) => assert.equal(assets[0].duration, 6),
  },
  {
    name: 'openai', dialect: 'openai', kind: 'video', model: 'sora-2', baseUrl: 'https://openai.example/v1', id: 'video_1',
    submit: (c) => c.method === 'POST' && c.path === '/v1/videos',
    accepted: () => json({ id: 'video_1', status: 'queued' }), noId: () => json({ status: 'queued' }),
    reply(c, phase) {
      if (c.path === '/v1/videos/video_1/content') return file('RESULT');
      if (c.path !== '/v1/videos/video_1') return undefined;
      if (phase === 'missing') return json({ error: { message: 'video not found' } }, 404);
      return json({ id: 'video_1', ...(phase === 'failed' ? { status: 'failed', error: { message: 'moderation' } } : { status: phase === 'done' ? 'completed' : 'in_progress' }) });
    },
  },
  {
    name: 'openrouter', dialect: 'openrouter', kind: 'video', model: 'google/veo-3.1', baseUrl: 'https://openrouter.example/api/v1', id: 'gen-1',
    submit: (c) => c.method === 'POST' && c.path === '/api/v1/videos',
    accepted: () => json({ id: 'gen-1', polling_url: '/api/v1/poll/gen-1', status: 'pending' }), noId: () => json({ status: 'pending' }),
    reply(c, phase) {
      if (c.path === '/api/v1/videos/gen-1/content') return file('RESULT');
      if (c.path !== '/api/v1/poll/gen-1') return undefined;   // 重启后仍问服务方给的那个地址
      if (phase === 'missing') return json({ error: { message: 'Generation not found' } }, 404);
      return json({ id: 'gen-1', ...(phase === 'failed' ? { status: 'failed', error: 'moderation' } : { status: phase === 'done' ? 'completed' : 'in_progress', unsigned_urls: ['https://x.example/0'] }) });
    },
  },
  ...[['fal', 'video', { video: { url: 'https://cdn.example/r' } }, 'video/mp4'], ['fal 图像', 'image', { images: [{ url: 'https://cdn.example/r' }], seed: 7 }, 'image/png'], ['fal 配音', 'speech', { audio: { url: 'https://cdn.example/r' } }, 'audio/mpeg']].map(([name, kind, out, mime]) => ({
    name, dialect: 'fal', kind, model: `acme/${kind}/v2`, baseUrl: 'https://queue.example', id: 'rid-1',
    submit: (c) => c.method === 'POST' && c.path === `/acme/${kind}/v2`,
    cancel: (c) => c.method === 'PUT',
    accepted: () => json({ request_id: 'rid-1', status_url: 'https://queue.example/given/status', response_url: 'https://queue.example/given/result', cancel_url: 'https://queue.example/given/cancel' }), noId: () => json({ status: 'IN_QUEUE' }),
    reply(c, phase) {
      if (c.path === '/r') return file(kind === 'image' ? PNG : 'RESULT', mime);
      if (c.path === '/given/result') return json(out);
      if (c.path !== '/given/status') return undefined;   // 子路径模型的地址拼不出来，重启后仍要问提交时给的那个
      if (phase === 'missing') return json({ detail: 'Request not found' }, 404);
      return json(phase === 'failed' ? { status: 'COMPLETED', error: 'content policy' } : { status: phase === 'done' ? 'COMPLETED' : 'IN_PROGRESS' });
    },
    result: (assets) => assert.equal(assets[0].mime, mime),
  })),
  ...[['replicate', 'video', 'https://cdn.example/v.mp4', 'video/mp4'], ['replicate 图像', 'image', ['https://cdn.example/a.png'], 'image/png']].map(([name, kind, output, mime]) => ({
    name, dialect: 'replicate', kind, model: `acme/${kind}`, baseUrl: 'https://replicate.example/v1', id: 'pred1', answered: true,
    submit: (c) => c.method === 'POST' && c.path === `/v1/models/acme/${kind}/predictions`,
    cancel: (c) => c.method === 'POST' && c.path === '/v1/predictions/pred1/cancel',
    accepted: () => json({ id: 'pred1', status: phase === 'failed' ? 'failed' : 'starting', error: 'NSFW', urls: { get: 'https://replicate.example/v1/predictions/pred1' } }, 201), noId: () => json({ status: 'starting' }, 201),
    reply(c, phase) {
      if (c.path === '/v.mp4' || c.path === '/a.png') return file(kind === 'image' ? PNG : 'RESULT', mime);
      if (c.method !== 'GET' || c.path !== '/v1/predictions/pred1') return undefined;
      if (phase === 'missing') return json({ detail: 'The requested resource could not be found.', status: 404 }, 404);
      return json({ id: 'pred1', status: phase === 'done' ? 'succeeded' : 'processing', output: phase === 'done' ? output : null });
    },
    result: (assets) => assert.equal(assets[0].mime, mime),
  })),
  ...[['gemini', 'https://generativelanguage.googleapis.com', '/v1beta/interactions', {}],
    ['vertex', '', '/v1/vertex/global/v1beta1/projects/proj-test/locations/global/interactions', { provider: vertexService, keyless: { serviceAccount: '' }, keyed: { serviceAccount: VERTEX_SA } }]].map(([dialect, baseUrl, base, extra]) => ({
    name: `${dialect} Omni`, dialect, preset: dialect, kind: 'video', model: 'gemini-omni-1.2-flash', baseUrl, id: 'omni-1', answered: true, ...extra,
    submit: (c) => c.method === 'POST' && c.path === base,
    accepted: () => json({ id: 'omni-1', status: 'in_progress' }), noId: () => json({ status: 'in_progress' }),
    reply(c, phase) {
      if (c.method !== 'GET' || c.path !== `${base}/omni-1`) return undefined;
      if (phase === 'missing') return json({ error: { code: 404, message: 'Interaction not found' } }, 404);
      if (phase === 'failed') return json({ id: 'omni-1', status: 'failed' });
      return json(phase === 'done' ? { id: 'omni-1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: Buffer.from('RESULT').toString('base64') }] }] } : { id: 'omni-1', status: 'in_progress' });
    },
  })),
  {
    name: 'vertex Veo', dialect: 'vertex', preset: 'vertex', kind: 'video', model: 'veo-3.1-fast-generate-001', baseUrl: '', id: 'op-1', answered: true,
    provider: vertexService, keyless: { serviceAccount: '' }, keyed: { serviceAccount: VERTEX_SA },
    submit: (c) => c.path.endsWith(':predictLongRunning'),
    accepted: () => json({ name: VEO_OP }), noId: () => json({}),
    reply(c, phase) {
      if (c.path !== '/v1/vertex/us-central1/v1beta1/' + VEO_OP.split('/operations/')[0] + ':fetchPredictOperation') return undefined;
      if (phase === 'missing') return json({ error: { code: 404, message: 'Operation not found' } }, 404);
      if (phase === 'failed') return json({ name: VEO_OP, done: true, error: { code: 3, message: 'safety' } });
      return json(phase === 'done' ? { name: VEO_OP, done: true, response: { videos: ['A', 'B'].map((x) => ({ bytesBase64Encoded: Buffer.from(x).toString('base64'), mimeType: 'video/mp4' })) } } : { name: VEO_OP });
    },
    result: (assets) => assert.equal(assets.length, 2, '一次出几条就取回几条'),
  },
];

let phase = 'running', calls = [], stray = [], noId = false, current = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url || input), u = new URL(url), method = String(init.method || input?.method || 'GET').toUpperCase();
  const c = { method, url, path: decodeURIComponent(u.pathname), search: u.search };
  calls.push(c);
  if (current.submit(c)) return noId ? current.noId() : current.accepted();
  if (current.cancel?.(c)) return json({});
  const r = current.reply(c, phase);
  if (r) return r;
  stray.push(`${method} ${url}`);
  return json({ error: { message: 'unexpected' } }, 400);
};
after(() => { globalThis.fetch = realFetch; });

const submits = () => calls.filter((c) => current.submit(c)).length;
const cancels = () => calls.filter((c) => current.cancel?.(c)).length;
const poll = (ms, limitMs) => jobs._setJobPollForTests({ pollMs: ms, ...(limitMs === undefined ? {} : { pollTimeoutMs: limitMs }) });
const restart = () => { jobs._resetJobsForTests(); calls = []; };
beforeEach(() => { restart(); rmSync(fileOf, { force: true }); phase = 'running'; stray = []; noId = false; });

for (const C of CASES) {
  const provider = P.createProvider({ dialect: C.dialect, preset: C.preset || 'custom', name: C.name, baseUrl: C.baseUrl, apiKey: SECRET, ...(C.provider || {}), shared: true, retries: 0, models: [{ id: C.model, kind: C.kind }] }, 'admin');
  const key = `${provider.id}/${C.model}`;
  const start = () => jobs.startJob(ctx(), { kind: C.kind, key, prompt: 'x', params: C.params || {} });
  const it = (name, fn) => test(`${C.name}：${name}`, { timeout: 15_000 }, async () => { current = C; await fn(); assert.deepEqual(stray, [], '有认不出的请求'); });
  const submitted = async () => {
    poll(HOLD);
    const { job } = start();
    // 盘上什么时候有的，按上游应答后的第一个空档算：拖着写的话，这期间服务被杀就没有任务号可查
    await until(() => jobs.getJob(OWNER, job.id).state === 'error' || jobs.getJob(OWNER, job.id).upstreamId, '拿到上游任务号');
    const rec = disk().find((x) => x.id === job.id);
    assert.equal(rec.upstreamId, C.id, rec.error);
    if (!C.answered) await until(() => calls.length > 1, '开始查询');
    return rec;
  };

  it('提交成功后任务号与现场立即落盘；重启只查询、不再提交，结果照常入库', async () => {
    const before = used(), rec = await submitted();
    assert.equal(submits(), 1);
    assert.equal(rec.resume.via, C.dialect);
    assert.ok(!readFileSync(fileOf, 'utf8').includes(SECRET), '记录里不能有 Key');
    assert.ok(!JSON.stringify(jobs.getJob(OWNER, rec.id)).includes('proj-test'), '管理员的 Google 项目号不给成员看');
    assert.equal(jobs.getJob(OWNER, rec.id).resume, undefined, '现场不进公开形状');
    restart(); phase = 'done'; poll(1);
    jobs.resumeInterrupted();
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'done', fin.error);
    assert.equal(submits(), 0, '不能再提交一次');
    assert.equal(cancels(), 0);
    assert.ok(fin.result.length);
    C.result?.(fin.result);
    assert.equal(fin.startedAt, rec.startedAt, '开始时间仍是当初提交的时候');
    assert.equal(used(), before + 1, '继续查询不再计次数');
    assert.equal(disk().find((x) => x.id === rec.id).resume, undefined);
  });

  it('重启后上游说查无此号：报错、不能再继续，次数与普通失败一样不退', async () => {
    const before = used(), rec = await submitted();
    restart(); phase = 'missing'; poll(1);
    jobs.resumeInterrupted();
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'error');
    assert.ok(!fin.resumable, fin.error);
    assert.equal(submits(), 0);
    assert.throws(() => jobs.resumeJob(ctx(), rec.id), (e) => e.status === 409);
    const lost = used() - before;
    phase = 'failed';
    const plain = await start().done;
    assert.equal(plain.state, 'error');
    assert.ok(!plain.resumable, '上游明说失败的不能继续查询');
    assert.equal(used() - before - lost, lost, '两种失败扣得一样');
    assert.equal(lost, 1);
  });

  it('提交后没拿到任务号：报错，不记现场；重启报中断，不碰上游', async () => {
    noId = true; poll(1);
    const fin = await start().done;
    assert.equal(fin.state, 'error');
    assert.ok(!fin.resumable && !fin.upstreamId);
    assert.equal(calls.length, 1, '没有任务号就没有可查的');
    const base = { kind: C.kind, key, prompt: 'x', params: {}, inputs: [], state: 'running', createdAt: Date.now(), result: [], error: null, source: 'api', uncancelable: true };
    const rec = { ...base, id: randomUUID() }, half = { ...base, id: randomUUID(), upstreamId: C.id };
    writeFileSync(fileOf, JSON.stringify({ jobs: [rec, half] }));
    restart();
    jobs.resumeInterrupted();
    await wait(40);
    for (const r of [rec, half]) assert.equal(jobs.getJob(OWNER, r.id).error, '服务重启，任务中断');
    assert.deepEqual(calls, []);
  });

  it('等到超时：不取消上游、可以继续查询，继续后拿到结果且不再提交', async () => {
    const before = used();
    poll(1, 0);
    const { job, done } = start();
    const out = await done;
    assert.equal(out.state, 'error');
    assert.equal(out.resumable, true, out.error);
    assert.equal(cancels(), 0, '取消了就拿不回已经计费的结果');
    phase = 'done'; poll(1);
    assert.equal(jobs.resumeJob(ctx(), job.id).state, 'queued');
    const fin = await jobs._jobDoneForTests(job.id);
    assert.equal(fin.state, 'done', fin.error);
    assert.equal(submits(), 1);
    assert.equal(used(), before + 1);
  });

  it('重启时服务的 Key 被清掉了：任务留着，补回 Key 后可以继续查询', async () => {
    const rec = await submitted();
    restart(); phase = 'done'; poll(1);
    P.updateProvider(provider.id, C.keyless || { apiKey: '' }, 'admin');
    jobs.resumeInterrupted();
    const lost = await jobs._jobDoneForTests(rec.id);
    assert.equal(lost.state, 'error');
    assert.equal(lost.resumable, true, lost.error);
    P.updateProvider(provider.id, C.keyed || { apiKey: SECRET }, 'admin');
    jobs.resumeJob(ctx(), rec.id);
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'done', fin.error);
    assert.equal(submits(), 0);
  });

  it('服务改成了别的协议：不拿这个任务号去问，任务保持原样', async () => {
    poll(1, 0);
    const { job, done } = start();
    await done;
    P.updateProvider(provider.id, { dialect: C.dialect === 'openai' ? 'openrouter' : 'openai', baseUrl: C.baseUrl || 'https://other.example/v1' }, 'admin');
    try {
      calls = [];
      assert.throws(() => jobs.resumeJob(ctx(), job.id), (e) => e.status === 409);
      assert.equal(jobs.getJob(OWNER, job.id).resumable, true);
      assert.deepEqual(calls, []);
    } finally { P.updateProvider(provider.id, { dialect: C.dialect, baseUrl: C.baseUrl, ...(C.provider || {}) }, 'admin'); }
  });
}

// —— 钱已经花了，之后哪一步出错都要能再取 ——
// 用 OpenAI 方言走一遍：别的方言查询与取片用的是同一套 http / poll
const sora = CASES.find((c) => c.name === 'openai');
const svc = (owner, baseUrl = 'https://openai.example/v1') => P.createProvider({ dialect: 'openai', preset: 'custom', name: '取片', baseUrl, apiKey: SECRET, shared: owner === 'admin', retries: 0, models: [{ id: 'sora-2', kind: 'video' }] }, owner);
const run = (id) => jobs.startJob(ctx(), { kind: 'video', key: id + '/sora-2', prompt: 'x', params: {} });
const quietly = async (fn) => { const { error } = console; console.error = () => {}; try { return await fn(); } finally { console.error = error; } };
// 查询或取片时插一脚：override(c) 回了东西就用它
async function withReply(override, fn) {
  const real = sora.reply;
  current = { ...sora, reply: (c, ph) => override(c) || real(c, ph) };
  try { return await fn(); } finally { current = sora; }
}
async function again(id) {
  jobs.resumeJob(ctx(), id);
  const fin = await jobs._jobDoneForTests(id);
  assert.equal(fin.state, 'done', fin.error);
  assert.equal(submits(), 1, '总共只提交一次');
  return fin;
}

test('查询或取片出错：除了上游明说失败、查无此任务，一律留着现场，恢复后取得回来', { timeout: 30_000 }, async () => {
  current = sora; phase = 'done'; poll(1);
  const p = svc('admin'), isPoll = (c) => c.path === '/v1/videos/video_1', isContent = (c) => c.path.endsWith('/content');
  const err = (n) => () => json({ error: { message: 'x' } }, n);
  const cases = [
    ...[400, 401, 402, 403, 409].map((n) => ['查询 ' + n, isPoll, err(n)]),
    ...[400, 402, 404, 409, 410, 503].map((n) => ['取片 ' + n, isContent, err(n)]),
    ['取片断网', isContent, () => { throw new TypeError('fetch failed'); }],
    ['取片回空文件', isContent, () => file('')],
    ['取片回网页', isContent, () => file('<!doctype html><title>x</title>', 'text/html')],
  ];
  for (const [name, at, reply] of cases) {
    calls = [];
    const { job, done } = run(p.id);
    const bad = await withReply((c) => (at(c) ? reply() : null), () => done);
    assert.deepEqual([bad.state, bad.resumable], ['error', true], name + '：' + bad.error);
    assert.match(bad.error, at === isPoll ? /；上游可能仍在生成/ : /；上游已完成，但没有取到可用的结果/, name);
    await again(job.id);
  }
  P.deleteProvider(p.id, 'admin');
});

// 地址过期、文件被删这类：查询已经答过「完成」，不能再说可能仍在生成，否则照着提示会一直查下去
const isFile = (c) => /^\/(v\.mov|v\.mp4|a\.png|r|o\.mp4)$|\/content$/.test(c.path);
const UNFETCHED = [
  ...['ark', 'minimax', 'openai', 'openrouter', 'fal', 'replicate'].map((name) => [name, isFile, 403]),
  ['fal', (c) => c.path === '/given/result', 422],
  ['gemini Omni', isFile, 404, (c, ph) => (isFile(c) ? file('RESULT') : ph === 'done' ? vid({ steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', uri: 'https://generativelanguage.googleapis.com/o.mp4' }] }] }) : null)],
];
for (const [name, at, status, reply] of UNFETCHED) test(`${name}：上游已完成，成片回 ${status}：留着现场，不说可能仍在生成`, { timeout: 15_000 }, async () => {
  const C = CASES.find((c) => c.name === name);
  const whole = { ...C, reply: (c, ph) => reply?.(c, ph) || C.reply(c, ph) };
  poll(1); phase = 'done'; calls = [];
  current = { ...whole, reply: (c, ph) => (at(c) ? json({ error: { message: 'expired' } }, status) : whole.reply(c, ph)) };
  const p = P.createProvider({ dialect: C.dialect, preset: C.preset || 'custom', name, baseUrl: C.baseUrl, apiKey: SECRET, shared: true, retries: 0, models: [{ id: C.model, kind: C.kind }] }, 'admin');
  const { job, done } = jobs.startJob(ctx(), { kind: C.kind, key: `${p.id}/${C.model}`, prompt: 'x', params: C.params || {} });
  const bad = await done;
  assert.ok(calls.some(at), '真的去取过');
  assert.deepEqual([bad.state, bad.resumable], ['error', true], bad.error);
  assert.match(bad.error, /；上游已完成，但没有取到可用的结果/);
  current = whole;
  await again(job.id);
  P.deleteProvider(p.id, 'admin');
});
test('Omni 回了不认识的状态：不当成已完成，现场留着', async () => {
  const C = CASES.find((c) => c.name === 'gemini Omni');
  poll(1); calls = [];
  current = { ...C, reply: () => json({ id: 'omni-1', status: 'requires_action' }) };
  const p = P.createProvider({ dialect: 'gemini', preset: 'gemini', name: 'o', baseUrl: C.baseUrl, apiKey: SECRET, shared: true, retries: 0, models: [{ id: C.model, kind: 'video' }] }, 'admin');
  const bad = await jobs.startJob(ctx(), { kind: 'video', key: p.id + '/' + C.model, prompt: 'x' }).done;
  assert.equal(bad.resumable, true, bad.error);
  assert.match(bad.error, /requires_action.*；上游可能仍在生成/);
  P.deleteProvider(p.id, 'admin');
});

// 每个方言「完成了却没有成片」的答复 → 任务还能不能继续查询
const vid = (o) => json({ id: 'omni-1', status: 'completed', ...o });
const minimaxFile = (last) => (c) => (c.path === '/v1/query/video_generation' ? json({ status: 'Success', file_id: 'f-1', base_resp: { status_code: 0 } }) : c.path === '/v1/files/retrieve' ? json({ file: {}, base_resp: { status_code: 0 } }) : last());
const EMPTY = {
  ark: [() => json({ id: 'cgt-1', status: 'succeeded', content: {} }), true],
  minimax: [() => json({ status: 'Success', base_resp: { status_code: 0 } }), true],
  openrouter: [(c) => (c.path.endsWith('/content') ? file('') : json({ id: 'gen-1', status: 'completed' })), true],
  fal: [(c) => json(c.path === '/given/status' ? { status: 'COMPLETED' } : { timings: {} }), true],
  replicate: [() => json({ id: 'pred1', status: 'succeeded', output: null }), true],
  'vertex Veo': [() => json({ name: VEO_OP, done: true, response: {} }), true],
  // 只回文字、被拦下：是最终答复，再查多少次都一样
  'gemini Omni': [() => vid({ steps: [{ type: 'model_output', content: [{ type: 'text', text: '无法生成' }] }] }), false],
  'vertex Omni': [() => vid({ steps: [] }), false],
};
const EMPTIES = [...Object.entries(EMPTY).map(([name, v]) => [name, name, ...v]),
  ['minimax', 'minimax 文件接口回文字', minimaxFile(() => file('not ready', 'text/plain')), true],
  ['minimax', 'minimax 文件接口没给地址', minimaxFile(() => json({ base_resp: { status_code: 0 } })), true],
  ['vertex Veo', 'vertex Veo 有条目没内容', () => json({ name: VEO_OP, done: true, response: { videos: [{ mimeType: 'video/mp4' }] } }), true]];
for (const [name, label, empty, resumable] of EMPTIES) test(`${label}：上游完成了却没有成片，${resumable ? '留着现场，不说可能仍在生成' : '不能继续查询'}`, { timeout: 15_000 }, async () => {
  const C = CASES.find((c) => c.name === name);
  poll(1); phase = 'done'; calls = [];
  current = { ...C, reply: empty };
  const p = P.createProvider({ dialect: C.dialect, preset: C.preset || 'custom', name, baseUrl: C.baseUrl, apiKey: SECRET, ...(C.provider || {}), shared: true, retries: 0, models: [{ id: C.model, kind: C.kind }] }, 'admin');
  const { job, done } = jobs.startJob(ctx(), { kind: C.kind, key: `${p.id}/${C.model}`, prompt: 'x', params: C.params || {} });
  const bad = await done;
  assert.deepEqual([bad.state, !!bad.resumable], ['error', resumable], bad.error);
  assert.doesNotMatch(bad.error, /可能仍在生成/);
  if (resumable) { assert.match(bad.error, /；上游已完成，但没有取到可用的结果/); current = C; await again(job.id); }
  else assert.throws(() => jobs.resumeJob(ctx(), job.id), (e) => e.status === 409);
  P.deleteProvider(p.id, 'admin');
});
test('Omni 给了成片却没给数据和地址：不当成最终答复，现场留着', async () => {
  const C = CASES.find((c) => c.name === 'gemini Omni');
  poll(1); calls = [];
  current = { ...C, reply: () => vid({ steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4' }] }] }) };
  const p = P.createProvider({ dialect: 'gemini', preset: 'gemini', name: 'o', baseUrl: C.baseUrl, apiKey: SECRET, shared: true, retries: 0, models: [{ id: C.model, kind: 'video' }] }, 'admin');
  const bad = await jobs.startJob(ctx(), { kind: 'video', key: p.id + '/' + C.model, prompt: 'x' }).done;
  assert.equal(bad.resumable, true, bad.error);
  assert.match(bad.error, /上游已完成/);
  P.deleteProvider(p.id, 'admin');
});

test('成片已下载、存不进作品库：留着现场，恢复后取回；不提媒体目录在哪', { timeout: 30_000 }, async () => {
  current = sora; phase = 'done'; poll(1);
  const p = svc('admin'), dir = ctx().media;
  for (const how of ['目录写不了', '侧车写不进']) {
    calls = [];
    let undo;
    if (how === '目录写不了') {
      mkdirSync(dir, { recursive: true });
      // 前面几条用例的缩略图、量宽高还在后台读这个目录时，Windows 不让改名
      await until(() => { try { renameSync(dir, dir + '-away'); return true; } catch { return false; } }, '目录空下来', 10_000);
      writeFileSync(dir, '');
      undo = () => { rmSync(dir); renameSync(dir + '-away', dir); };
    } else {
      const real = fs.renameSync;
      fs.renameSync = (a, b) => { if (path.dirname(String(b)) === dir) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(a, b); };
      syncBuiltinESMExports();
      undo = () => { fs.renameSync = real; syncBuiltinESMExports(); };
    }
    const { job, done } = run(p.id);
    const bad = await quietly(() => done);
    undo();
    assert.deepEqual([bad.state, bad.resumable, bad.result], ['error', true, []], how + '：' + bad.error);
    assert.match(bad.error, /^作品保存失败；/);
    assert.ok(!bad.error.includes(root));
    if (how === '侧车写不进') {
      // 一直写不进、连着查几次，盘上也只留一份本体；存成以后就是那一份
      const left = () => readdirSync(dir).filter((n) => n.endsWith('.mp4') && !existsSync(path.join(dir, n.replace(/mp4$/, 'json')))).length;
      const real = fs.renameSync;
      fs.renameSync = (a, b) => { if (path.dirname(String(b)) === dir) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(a, b); };
      syncBuiltinESMExports();
      for (let i = 0; i < 2; i++) await quietly(async () => { jobs.resumeJob(ctx(), job.id); await jobs._jobDoneForTests(job.id); });
      fs.renameSync = real; syncBuiltinESMExports();
      assert.equal(left(), 1);
      await again(job.id);
      assert.equal(left(), 0);
      continue;
    }
    const fin = await again(job.id);
    assert.ok(existsSync(path.join(dir, fin.result[0].id + '.mp4')));
    assert.ok(publicAsset(JSON.parse(readFileSync(path.join(dir, fin.result[0].id + '.json'), 'utf8'))).id);
  }
  P.deleteProvider(p.id, 'admin');
});

test('一次出几件、存到一半失败：先存下的拿掉，重新取回后不出现两份', async () => {
  current = CASES.find((c) => c.name === 'ark'); phase = 'done'; poll(1); calls = [];
  const p = P.createProvider({ dialect: 'ark', preset: 'custom', name: '两件', baseUrl: current.baseUrl, apiKey: SECRET, shared: true, retries: 0, models: [{ id: current.model, kind: 'video' }] }, 'admin');
  const dir = ctx().media, real = fs.writeFileSync, count = () => readdirSync(dir).filter((n) => n.endsWith('.json')).length;
  mkdirSync(dir, { recursive: true });
  const before = count();
  fs.writeFileSync = (f, ...r) => { if (path.dirname(String(f)) === dir && /\.jpg$/.test(String(f))) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return real(f, ...r); };
  syncBuiltinESMExports();
  const { job, done } = jobs.startJob(ctx(), { kind: 'video', key: p.id + '/' + current.model, prompt: 'x', params: current.params });
  const bad = await quietly(() => done);
  fs.writeFileSync = real; syncBuiltinESMExports();
  assert.equal(bad.resumable, true, bad.error);
  assert.equal(count(), before);
  jobs.resumeJob(ctx(), job.id);
  assert.equal((await jobs._jobDoneForTests(job.id)).result.length, 2);
  assert.equal(count(), before + 2);
  P.deleteProvider(p.id, 'admin');
});

test('还没问到上游就出错（成员自己的服务，重启时域名解析不了）：现场留着', async () => {
  current = sora; phase = 'running'; poll(HOLD); calls = [];
  const real = dns.promises.lookup;
  dns.promises.lookup = async () => [{ address: '8.8.8.8', family: 4 }];
  syncBuiltinESMExports();
  try {
    const p = svc(OWNER);
    const { job } = run(p.id);
    await until(() => jobs.getJob(OWNER, job.id).upstreamId || jobs.getJob(OWNER, job.id).state === 'error', '提交');
    assert.ok(jobs.getJob(OWNER, job.id).upstreamId, jobs.getJob(OWNER, job.id).error);
    const sent = calls;
    restart(); phase = 'done'; poll(1);
    dns.promises.lookup = async () => { throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }); };
    syncBuiltinESMExports();
    jobs.resumeInterrupted();
    const lost = await jobs._jobDoneForTests(job.id);
    assert.deepEqual([lost.state, lost.resumable, calls.length], ['error', true, 0], lost.error);
    dns.promises.lookup = async () => [{ address: '8.8.8.8', family: 4 }];
    syncBuiltinESMExports();
    calls = sent;
    await again(job.id);
    P.deleteProvider(p.id, OWNER);
  } finally { dns.promises.lookup = real; syncBuiltinESMExports(); }
});

test('提交后改了接口地址：新地址说查无此号不算数，改回去照样取得回来；新地址查得到就直接用', async () => {
  current = sora; phase = 'running'; poll(1, 0); calls = [];
  const p = svc('admin'), one = run(p.id), two = run(p.id);
  await one.done; await two.done;
  const first = submits();
  P.updateProvider(p.id, { baseUrl: 'https://moved.example/v1' }, 'admin');
  poll(1); phase = 'missing';
  jobs.resumeJob(ctx(), one.job.id);
  const lost = await jobs._jobDoneForTests(one.job.id);
  assert.deepEqual([lost.state, lost.resumable], ['error', true]);
  assert.match(lost.error, /接口地址在提交后更改过/);
  phase = 'done';
  jobs.resumeJob(ctx(), two.job.id);
  assert.equal((await jobs._jobDoneForTests(two.job.id)).state, 'done');
  P.updateProvider(p.id, { baseUrl: 'https://openai.example/v1' }, 'admin');
  jobs.resumeJob(ctx(), one.job.id);
  assert.equal((await jobs._jobDoneForTests(one.job.id)).state, 'done');
  assert.equal(submits(), first);
  assert.ok(!readFileSync(fileOf, 'utf8').includes('openai.example'), '现场里只存地址的摘要');
  P.deleteProvider(p.id, 'admin');
});

test('记上游任务号时文件被占了一瞬间：就地重试，不留空档', async () => {
  current = sora; phase = 'running'; poll(HOLD); calls = [];
  const p = svc('admin'), real = fs.renameSync;
  let n = -1;
  fs.renameSync = (a, b) => { if (String(b) === fileOf && n >= 0 && n++ < 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(a, b); };
  syncBuiltinESMExports();
  try {
    await quietly(async () => {
      const { job } = run(p.id);
      const accepted = current.accepted;
      current = { ...sora, accepted: () => { n = 0; return accepted(); } };   // 从上游应答的那一刻开始占
      await until(() => jobs.getJob(OWNER, job.id).upstreamId, '拿到上游任务号');
      assert.equal(n, 3);
      assert.equal(disk().find((x) => x.id === job.id).upstreamId, 'video_1');
    });
  } finally { fs.renameSync = real; syncBuiltinESMExports(); current = sora; }
});
