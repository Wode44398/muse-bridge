// 并发上限、等待队列、扣退、重启恢复。盯住三件事：不重复下单、不退没扣过的次数、不丢已计费的结果。
// 上游一律是假的：适配器把请求挂起，由用例决定什么时候出结果。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'studio-queue-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_NO_AUTH = '';
process.env.BRIDGE_VERTEX_RELAY = '';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio,agy';
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), vaultPath: path.join(root, 'vault'), usersRoot: path.join(root, 'users'), features: { multiUser: true } }));

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
const P = await import('../providers.mjs');
const jobs = await import('../jobs.mjs');
const { adapterFor } = await import('../adapters/index.mjs');
const { makeAdapter } = await import('../mcp/media-phone.mjs');
const { RECIPE_EXAMPLES } = await import('../recipe/examples.mjs');
const { normalizeRecipe } = await import('../recipe/normalize.mjs');
const { resumeState } = await import('../recipe/resume.mjs');
const MC = await import('../model-config/index.mjs');
const { registerStudioApi } = await import('../routes/api.mjs');
const { registerMediaRoutes } = await import('../routes/legacy.mjs');
const settings = await import('@bridge/core/runtime/studio-settings.mjs');
const media = await import('@bridge/core/vertex-media.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const { busSubscribe } = await import('@bridge/core/runtime/bus.mjs');
const users = await import('@bridge/core/users.mjs');
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sent = [];   // 真正到了上游的请求
adapterFor('openai').run = (req, provider, actx) => new Promise((resolve, reject) => {
  sent.push({ prompt: req.prompt, kind: req.kind, req, provider, actx, fail: reject, ok: () => resolve({ assets: [{ bytes: PNG, mime: 'image/png' }] }) });
});
const prompts = () => sent.map((x) => x.prompt);
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(ok, what, ms = 4000) {
  const t = Date.now();
  while (!ok()) { if (Date.now() - t > ms) assert.fail('等不到：' + what); await wait(5); }
}
const finish = async (prompt) => { const c = sent.find((x) => x.prompt === prompt); assert.ok(c, prompt + ' 没有开跑'); c.ok(); await wait(); };

const A = 'admin', admin = contextFor({ kind: 'admin' });
async function member(name) {
  await users.createUser(name, 'password123', 'user'); users.setAgents(name, ['claude', 'studio']);
  const uid = users.accountId(users.getUser(name));
  return { name, uid, owner: 'u:' + uid, ctx: () => contextFor(userIdentity(uid)), byAdmin: () => contextFor({ ...userIdentity(uid), actor: 'admin' }), used: () => users.usageWindow(uid).today };
}
const bob = await member('bob'), amy = await member('amy');
const service = (owner, shared) => P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '假上游', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-test-0001', shared, retries: 0,
  models: [{ id: 'img', kind: 'image' }, { id: 'vid', kind: 'video' }] }, owner).id;
const host = service(A, true);
const IMG = host + '/img', VID = host + '/vid';
setPolicy({ member: { media: true, video: true } });

const start = (ctx, prompt, extra = {}, opts) => jobs.startJob(ctx, { kind: 'image', key: IMG, prompt, ...extra }, opts);
const video = (ctx, prompt) => start(ctx, prompt, { kind: 'video', key: VID });
const state = (owner, r) => jobs.getJob(owner, r.job.id).state;
const limits = (patch) => { const r = settings.setStudioHostSettings(patch); assert.ok(r.ok, r.error); };
const fileOf = (owner) => path.join(settings.studioOwnerDir(owner), 'jobs.json');
const onDisk = (owner) => JSON.parse(readFileSync(fileOf(owner), 'utf8')).jobs;
const caught = (fn) => { try { fn(); } catch (e) { return e; } assert.fail('应当报错'); };
const restart = () => jobs._resetJobsForTests();
// 目标成了目录，改名覆盖不上去：同「文件被别的程序占着」一个结果
function breakDisk(owner) {
  const f = fileOf(owner), raw = existsSync(f) ? readFileSync(f) : null;
  rmSync(f, { force: true }); mkdirSync(f, { recursive: true });
  return () => { rmdirSync(f); if (raw) writeFileSync(f, raw); };
}
// 让某个 fs 调用在指定文件上失败几次：when(路径, 第几次) 为真就报占用。复原后照常
function occupy(name, when) {
  const real = fs[name];
  let n = 0;
  fs[name] = (...a) => { const p = String(a.find((x) => typeof x === 'string' && when(x)) || ''); if (p && when(p, ++n)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(...a); };
  syncBuiltinESMExports();
  return () => { fs[name] = real; syncBuiltinESMExports(); };
}
const quietly = async (fn) => { const { error } = console; console.error = () => {}; try { return await fn(); } finally { console.error = error; } };

beforeEach(async () => {
  for (const c of sent.splice(0)) c.fail(new Error('收场'));
  for (const o of [A, bob.owner, amy.owner]) for (const j of jobs.listJobs(o, { active: true }).active) jobs.cancelJob(o, j.id);
  await wait(10);
  restart();
  for (const o of [A, bob.owner, amy.owner]) rmSync(fileOf(o), { recursive: true, force: true });
  sent.length = 0;
  limits({ maxActive: null, memberMaxActive: null, maxImage: null, maxVideo: null, maxSpeech: null, maxMusic: null, maxQueued: 20 });
  setPolicy({ quota: {} });
});

test('种类满了就排队：不调上游，标出位置；前一个结束后自动开跑', async () => {
  limits({ maxImage: 1 });
  const a = start(admin, 'a'), b = start(admin, 'b'), c = start(admin, 'c');
  await wait();
  assert.deepEqual(prompts(), ['a']);
  assert.equal(a.job.queue, null);
  assert.deepEqual([b.job.state, b.job.queue], ['queued', { position: 1 }]);
  assert.deepEqual(c.job.queue, { position: 2 });
  await finish('a');
  assert.deepEqual(prompts(), ['a', 'b']);
  assert.equal(jobs.getJob(A, b.job.id).queue, null, '开跑以后不再带位置');
  assert.deepEqual(jobs.getJob(A, c.job.id).queue, { position: 1 });
  await finish('b'); await finish('c');
  assert.equal((await c.done).state, 'done');
});

test('默认设置：第 9 个当场拒绝，不排队、不建任务、不扣次数，写明多久后再试；空出位置就照常受理', async () => {
  limits({ maxQueued: null });
  const routes = table(registerStudioApi, () => userIdentity(bob.uid));
  const post = (prompt) => call(routes, 'POST', '/api/studio/jobs', { kind: 'image', key: IMG, prompt });
  for (let i = 0; i < 8; i++) assert.equal((await post('n' + i)).j.job.queue, null);
  await wait();
  const used = bob.used().media, r = await post('n8');
  assert.deepEqual([r.status, r.j.code, r.j.accepted, r.j.capacity.queue], [429, 'busy', false, { limit: 0, queued: 0, available: 0 }]);
  assert.ok(r.j.retryAfter >= 5);
  assert.equal(r.headers['Retry-After'], String(r.j.retryAfter));
  // 换哪个接口都排不上，旧接口不再指去 studio.generate
  const old = await call(table(registerMediaRoutes, () => userIdentity(bob.uid)), 'POST', '/api/vertex/image', { model: IMG, prompt: 'old' });
  assert.match(old.j.error, /未受理、未扣费，约 \d+ 秒后可重试$/);
  assert.equal(bob.used().media, used);
  const list = jobs.listJobs(bob.owner).jobs;
  assert.deepEqual([list.length, list.filter((j) => j.queue).length], [8, 0]);
  await finish('n0');
  assert.equal((await post('n9')).status, 200);
  await wait();
  assert.equal(sent.length, 9);
});

test('默认总上限 8：开了等待队列，第 9 个入队', async () => {
  const all = Array.from({ length: 9 }, (_, i) => start(admin, 'n' + i));
  await wait();
  assert.equal(sent.length, 8);
  assert.deepEqual([all[8].job.state, all[8].job.queue], ['queued', { position: 1 }]);
});

test('图像占满时视频照跑；队首被挡住的种类不堵后面的', async () => {
  limits({ maxImage: 1, maxVideo: 1 });
  start(admin, 'i1'); video(admin, 'v1'); start(admin, 'i2');
  await wait();
  assert.deepEqual(prompts(), ['i1', 'v1']);
  await finish('i1');
  limits({ maxImage: 1 });
  const v2 = video(admin, 'v2'), i3 = start(admin, 'i3');
  await finish('i2');
  assert.deepEqual(prompts(), ['i1', 'v1', 'i2', 'i3']);
  assert.deepEqual([state(A, v2), state(A, i3)], ['queued', 'running']);
});

test('调高上限立即补位；调低不影响正在生成的', async () => {
  limits({ maxImage: 1 });
  const all = ['a', 'b', 'c', 'd'].map((p) => start(admin, p));
  await wait();
  limits({ maxImage: 3 });
  await wait();
  assert.deepEqual(prompts(), ['a', 'b', 'c']);
  limits({ maxImage: 1 });
  await finish('a');
  assert.deepEqual(all.map((x) => state(A, x)), ['done', 'running', 'running', 'queued']);
  assert.equal(jobs.studioCapacity(A).kinds.image.available, 0);
});

test('有同种类在等时，新请求不插队', async () => {
  limits({ maxImage: 1 });
  const a = start(admin, 'a'), b = start(admin, 'b');
  await wait();
  jobs.cancelJob(A, a.job.id);
  const c = start(admin, 'c');   // 名额刚空出来、补位还没轮到的那一瞬间
  await wait();
  assert.deepEqual(prompts(), ['a', 'b']);
  assert.deepEqual([state(A, b), state(A, c)], ['running', 'queued']);
  assert.deepEqual(jobs.getJob(A, c.job.id).queue, { position: 1 });
});

test('上限按账号算：互不占用，成员的上限不跟着管理员变，容量只含本人', async () => {
  limits({ maxActive: 1, memberMaxActive: 2, maxVideo: 9 });
  start(admin, 'a1'); start(admin, 'a2');
  start(bob.ctx(), 'b1');
  await wait();
  assert.deepEqual(prompts(), ['a1', 'b1']);
  assert.deepEqual(jobs.studioCapacity(bob.owner), {
    total: { limit: 2, running: 1, available: 1 }, queue: { limit: 20, queued: 0, available: 20 },
    kinds: {
      image: { limit: 2, running: 1, queued: 0, available: 1 }, video: { limit: 2, running: 0, queued: 0, available: 1 },
      speech: { limit: 2, running: 0, queued: 0, available: 1 }, music: { limit: 2, running: 0, queued: 0, available: 1 },
    },
  });
  assert.deepEqual(jobs.studioCapacity(A).kinds.image, { limit: 1, running: 1, queued: 1, available: 0 });
});

test('拒绝分得清：队列满、额度用完、不排队的调用方；都没留下记录，也没扣次数', async () => {
  limits({ maxImage: 1, maxQueued: 1 });
  start(bob.ctx(), 'a'); start(bob.ctx(), 'b');
  const used = bob.used().media, count = () => jobs.listJobs(bob.owner).jobs.length;
  const full = caught(() => start(bob.ctx(), 'c'));
  assert.deepEqual([full.status, full.code, full.accepted], [429, 'queue_full', false]);
  assert.match(full.message, /等待队列已满（上限 1 项）/);
  assert.ok(full.retryAfter >= 5 && full.retryAfter <= 300);
  assert.equal(full.capacity.queue.available, 0);
  const busy = caught(() => start(bob.ctx(), 'd', {}, { queue: false }));
  assert.deepEqual([busy.status, busy.code, busy.accepted], [429, 'busy', false]);
  assert.match(busy.message, /图像任务.*上限（1 项）/);
  limits({ maxQueued: 0 });
  assert.equal(caught(() => start(bob.ctx(), 'e')).code, 'busy', '0 = 不排队');
  assert.equal(bob.used().media, used);
  setPolicy({ quota: { dayMedia: used } });
  limits({ maxImage: 0, maxQueued: 20 });
  const quota = caught(() => start(bob.ctx(), 'f'));
  assert.deepEqual([quota.status, quota.code, quota.accepted, quota.retryAfter], [429, 'quota', false, undefined]);
  assert.ok(quota.title);
  assert.equal(count(), 2);
});

test('受理返回时记录已经在盘上；存不下就不受理，扣的次数退回', async () => {
  limits({ maxImage: 1 });
  const a = start(bob.ctx(), 'a');
  assert.deepEqual(onDisk(bob.owner).map((j) => j.id), [a.job.id]);
  const b = start(bob.ctx(), 'b');
  assert.equal(onDisk(bob.owner).find((j) => j.id === b.job.id).state, 'queued');
  await wait();
  const used = bob.used().media, fix = breakDisk(bob.owner);
  const e = await quietly(() => caught(() => start(bob.ctx(), 'c')));
  fix();
  assert.deepEqual([e.status, e.code, e.accepted, e.retryAfter], [503, 'unavailable', false, 5]);
  assert.equal(bob.used().media, used);
  assert.equal(jobs.listJobs(bob.owner).jobs.length, 2);
  await finish('a'); await finish('b');
  assert.deepEqual(prompts(), ['a', 'b']);
});

test('立即开跑的任务落盘失败照常出结果', async () => {
  jobs.listJobs(A);   // 先读进来：这里要的是写不进，不是读不出
  const fix = breakDisk(A);
  await quietly(async () => {
    const a = start(admin, 'a');
    await until(() => sent.length, '开跑');
    sent[0].ok();
    assert.equal((await a.done).state, 'done');
  });
  fix();
});

test('排过队的任务记不下「已开跑」就不发请求，次数退回；下一条继续', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b'), used = bob.used().media;
  await wait();
  const fix = breakDisk(bob.owner);
  await quietly(async () => {
    sent[0].ok();
    await until(() => state(bob.owner, b) === 'error', '任务报错');
  });
  assert.deepEqual(prompts(), ['a']);
  assert.match((await b.done).error, /任务未开始/);
  assert.equal(bob.used().media, used, '终态还没落盘：重启会接着跑它，这时不能退');
  fix();
  const c = start(bob.ctx(), 'c');
  await wait();
  assert.equal(bob.used().media, used, '记下终态后退回 b 的一次，c 又扣了一次');
  assert.deepEqual([prompts(), state(bob.owner, c)], [['a', 'c'], 'running']);
  assert.equal(onDisk(bob.owner).find((j) => j.id === b.job.id).state, 'error');
});

test('取消等待中的任务：上游没收到过，次数退一次，重复取消不多退；已开跑的不退', async () => {
  limits({ maxImage: 1 });
  const before = bob.used().media || 0;
  const a = start(bob.ctx(), 'a'), b = start(bob.ctx(), 'b');
  await wait();
  assert.equal(bob.used().media, before + 2);
  const done = jobs.cancelJob(bob.owner, b.job.id);
  assert.deepEqual([done.state, done.note, done.queue], ['canceled', '已取消', null]);
  assert.equal((await b.done).state, 'canceled');
  jobs.cancelJob(bob.owner, b.job.id);
  assert.equal(bob.used().media, before + 1);
  jobs.cancelJob(bob.owner, a.job.id);
  await wait();
  assert.equal(bob.used().media, before + 1);
  assert.deepEqual(prompts(), ['a']);
});

test('取消记不下来：不说已取消，任务照旧排着、不退次数；能写了再取消才退', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b');
  await wait();
  const used = bob.used().media;
  let free = occupy('renameSync', (p) => p === fileOf(bob.owner));
  const e = await quietly(() => caught(() => jobs.cancelJob(bob.owner, b.job.id)));
  assert.equal(e.status, 503);
  assert.match(e.message, /任务未取消/);
  free();
  const j = jobs.getJob(bob.owner, b.job.id);
  assert.deepEqual([j.state, j.queue, j.note, j.finishedAt], ['queued', { position: 1 }, undefined, null]);
  assert.equal(bob.used().media, used);
  // 只占住一瞬间的，就地重试就过去了
  free = occupy('renameSync', (p, n) => p === fileOf(bob.owner) && n <= 2);
  await quietly(() => jobs.cancelJob(bob.owner, b.job.id));
  free();
  assert.equal(onDisk(bob.owner).find((x) => x.id === b.job.id).state, 'canceled');
  assert.equal(bob.used().media, used - 1);
  restart(); sent.length = 0;
  jobs.listJobs(bob.owner);
  await wait();
  assert.deepEqual(prompts(), []);
});

test('写盘失败后每隔一秒重试，不越隔越久', async () => {
  start(admin, 'a');
  await wait();
  const free = occupy('renameSync', (p) => p === fileOf(A));
  await quietly(async () => { for (let i = 0; i < 4; i++) start(admin, 'x' + i); await wait(); });
  free();
  await until(() => onDisk(A).length === 5, '补写', 1300);
});

test('退次数时用量文件被占：凭据留着，过后补退，只退一次', { timeout: 15_000 }, async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b');
  await wait();
  const used = bob.used().media;
  const free = occupy('renameSync', (p) => path.basename(p) === 'usage.json');
  await quietly(() => jobs.cancelJob(bob.owner, b.job.id));
  assert.equal(bob.used().media, used);
  free();
  start(bob.byAdmin(), '别的变动也会落盘');
  assert.equal(bob.used().media, used - 1);
  start(bob.byAdmin(), '再落一次');
  assert.equal(bob.used().media, used - 1);
});

test('立即开跑的任务盘上没有可以重新开跑的记录：没记下「已开跑」就重启也不会再下一单', async () => {
  const a = start(admin, 'a', { idempotencyKey: 'instant-0001' }), rec = onDisk(A)[0];
  assert.deepEqual([rec.state, rec.spec, rec.charge], ['queued', undefined, undefined]);
  await wait();
  restart(); sent.length = 0;
  writeFileSync(fileOf(A), JSON.stringify({ jobs: [rec] }));
  jobs.resumeInterrupted();
  await wait();
  assert.equal(jobs.getJob(A, a.job.id).error, '服务重启，任务中断');
  assert.deepEqual(prompts(), []);
});

test('占过提交权、没来得及记下「已开跑」就退出的：报中断，不再提交', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b');
  await wait();
  const rec = onDisk(bob.owner).find((x) => x.id === b.job.id);
  await finish('a');
  assert.deepEqual(prompts(), ['a', 'b']);
  const used = bob.used().media;
  restart(); sent.length = 0;
  writeFileSync(fileOf(bob.owner), JSON.stringify({ jobs: [rec] }));
  jobs.listJobs(bob.owner);
  await wait();
  assert.equal(jobs.getJob(bob.owner, b.job.id).error, '服务重启，任务中断');
  assert.deepEqual([prompts(), bob.used().media], [[], used]);
});

test('隔天取消退到扣费那天的账上，不动今天的', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b');
  await wait();
  const list = onDisk(bob.owner), rec = list.find((j) => j.id === b.job.id);
  assert.equal(rec.charge.n, 1);
  rec.charge.day = '2000-01-01';
  // 只留等着的那条，另放一条接着查的占住名额
  limits({ maxImage: 1, memberMaxActive: 1 });
  restart();
  writeFileSync(fileOf(bob.owner), JSON.stringify({ jobs: [rec] }));
  const used = bob.used().media;
  jobs.listJobs(bob.owner);
  assert.equal(jobs.cancelJob(bob.owner, b.job.id).state, 'canceled');
  assert.equal(bob.used().media, used);
});

test('管理员代成员发起并排队：没扣过次数，取消也不退', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'own');
  await wait();
  const used = bob.used().media;
  const b = start(bob.byAdmin(), 'lent');
  assert.equal(b.job.state, 'queued');
  assert.equal(onDisk(bob.owner).find((j) => j.id === b.job.id).charge, undefined);
  jobs.cancelJob(bob.owner, b.job.id);
  assert.equal(bob.used().media, used);
});

test('重启：排队的保持原 id 接着排，只提交一次；没现场的在跑任务报中断，不重发', async () => {
  limits({ maxImage: 1 });
  const a = start(bob.ctx(), 'a', { params: {} }), b = start(bob.ctx(), 'b');
  await wait();
  const used = bob.used().media;
  restart(); sent.length = 0;
  const back = jobs.listJobs(bob.owner).jobs;
  assert.deepEqual(back.map((j) => [j.id, j.state]), [[b.job.id, 'queued'], [a.job.id, 'error']]);
  assert.match(back[1].error, /服务重启，任务中断/);
  await wait();
  assert.deepEqual(prompts(), ['b']);
  sent[0].ok();
  assert.equal((await jobs._jobDoneForTests(b.job.id)).state, 'done');
  restart(); sent.length = 0;
  jobs.listJobs(bob.owner);
  await wait();
  assert.deepEqual(prompts(), []);
  assert.equal(bob.used().media, used);
});

test('重启：数据目录对不上的排队任务不提交，也不退次数——原来那边可能已经提交过', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a'); const b = start(bob.ctx(), 'b');
  await wait();
  const used = bob.used().media, list = onDisk(bob.owner);
  restart(); sent.length = 0;
  for (const j of list) if (j.spec) j.spec.home = '0123456789abcdef';
  writeFileSync(fileOf(bob.owner), JSON.stringify({ jobs: list }));
  assert.match(jobs.getJob(bob.owner, b.job.id).error, /数据目录已移动或复制/);
  await wait();
  assert.deepEqual([prompts(), bob.used().media], [[], used]);
});

test('数据目录的记号：按原样的路径取编号，区分大小写的目录也取得到', { skip: process.platform !== 'win32' && '只有 Windows 会改大小写' }, async () => {
  const { homeOf } = await import('./instance.mjs');
  const want = homeOf(), real = fs.statSync;
  assert.match(want, /^[0-9a-f]{16}$/);
  fs.statSync = (p, ...r) => { if (String(p) === String(p).toLowerCase()) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return real(p, ...r); };
  syncBuiltinESMExports();
  try { assert.equal(homeOf(), want); } finally { fs.statSync = real; syncBuiltinESMExports(); }
});

test('重启：Claude 发起的排队任务没人等结果了，取消并退次数；很快再重启也只退一次', async () => {
  limits({ maxImage: 1 });
  start(bob.ctx(), 'a');
  const b = start(bob.ctx(), 'b', {}, { source: 'claude' });
  await wait();
  const used = bob.used().media;
  for (let i = 0; i < 2; i++) {
    restart(); sent.length = 0;
    const j = jobs.getJob(bob.owner, b.job.id);
    assert.deepEqual([j.state, j.note], ['canceled', '服务重启，等待结果的对话已结束']);
    assert.equal(bob.used().media, used - 1);
  }
  await wait();
  assert.deepEqual(prompts(), []);
});

test('重启：账号停用的排队任务报错、退次数', async () => {
  limits({ maxImage: 1 });
  start(amy.ctx(), 'a');
  const b = start(amy.ctx(), 'b');
  await wait();
  const used = amy.used().media;
  restart(); sent.length = 0;
  users.setAgents('amy', ['claude']);
  try {
    jobs.resumeInterrupted();
    await wait();
    const j = jobs.getJob(amy.owner, b.job.id);
    assert.equal(j.state, 'error');
    assert.match(j.error, /任务未开始/);
    assert.equal(amy.used().media, used - 1);
    assert.deepEqual(prompts(), []);
  } finally { users.setAgents('amy', ['claude', 'studio']); }
});

test('管理员代发的排队任务重启后仍只用共享的服务', async () => {
  limits({ maxImage: 1 });
  const mine = service(bob.owner, false) + '/img';
  start(bob.byAdmin(), 'a');
  const b = start(bob.byAdmin(), 'b');
  await wait();
  const list = onDisk(bob.owner), rec = list.find((j) => j.id === b.job.id);
  assert.equal(rec.spec.lent, true);
  restart(); sent.length = 0;
  writeFileSync(fileOf(bob.owner), JSON.stringify({ jobs: [rec, { ...rec, id: randomUUID(), key: mine }] }));
  jobs.listJobs(bob.owner);
  await wait();
  assert.deepEqual(jobs.listJobs(bob.owner).jobs.map((j) => j.state), ['running', 'error']);
  assert.deepEqual(sent.map((x) => x.provider.id), [host]);
  P.deleteProvider(mine.split('/')[0], bob.owner);
});

// —— 有上游任务号的：配方任务 ——
const KEY = 'k-recipe-0001';
const relay = P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '中转', baseUrl: 'https://relay.example/v1', apiKey: KEY, retries: 0, models: [{ id: 'kling-v2', kind: 'video' }] }, A).id;
const RECIPE = RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe;
MC.writeConfig(A, { key: `${relay}/kling-v2`, recipe: RECIPE });
const jsonRes = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
const resumable = (st) => ({
  id: randomUUID(), kind: 'video', key: `${relay}/kling-v2`, prompt: 'r', params: {}, inputs: [], state: st, createdAt: Date.now(), result: [], error: null, source: 'api', upstreamId: 'up-1', uncancelable: true,
  resume: resumeState(normalizeRecipe(RECIPE), { kind: 'video', model: 'kling-v2', params: {} }, { id: 'up-1' }, KEY),
});
async function withFetch(fn, run) {
  const real = globalThis.fetch, urls = [];
  globalThis.fetch = async (u) => { urls.push(String(u?.url || u)); return fn(String(u?.url || u)); };
  jobs._setJobPollForTests({ pollMs: 1 });
  try { return await run(urls); } finally { globalThis.fetch = real; jobs._setJobPollForTests(null); }
}

test('重启：盘上写着排队、但已有上游任务号的继续查询，不报中断也不重新提交', async () => {
  const rec = { ...resumable('queued'), spec: { v: 1, autoSave: false } };
  mkdirSync(path.dirname(fileOf(A)), { recursive: true });
  writeFileSync(fileOf(A), JSON.stringify({ jobs: [rec] }));
  await withFetch((u) => (u.includes('/video/query') ? jsonRes({ status: 'completed', video_url: 'https://cdn.example/c.mp4' }) : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async (urls) => {
    jobs.resumeInterrupted();
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'done', fin.error);
    assert.ok(!urls.some((u) => u.endsWith('/video/create')));
  });
});

test('接着查的任务占在跑名额，等着的不会把它再派一遍', async () => {
  limits({ maxActive: 1 });
  start(admin, 'x');
  const b = start(admin, 'b');
  await wait();
  const waiting = onDisk(A).find((j) => j.id === b.job.id), rec = resumable('running');
  restart(); sent.length = 0;
  writeFileSync(fileOf(A), JSON.stringify({ jobs: [waiting, rec] }));
  let ready = false;
  await withFetch((u) => (u.includes('/video/query') ? jsonRes(ready ? { status: 'completed', video_url: 'https://cdn.example/c.mp4' } : { status: 'running' }) : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async (urls) => {
    jobs.resumeInterrupted();
    await wait(60);
    assert.equal(jobs.studioCapacity(A).total.running, 1);
    assert.deepEqual([jobs.getJob(A, rec.id).state, jobs.getJob(A, rec.id).queue, jobs.getJob(A, b.job.id).queue], ['running', null, { position: 1 }]);
    assert.deepEqual(prompts(), []);
    ready = true;
    assert.equal((await jobs._jobDoneForTests(rec.id)).state, 'done');
    await wait();
    assert.deepEqual(prompts(), ['b']);
    assert.ok(!urls.some((u) => u.endsWith('/video/create')));
  });
});

test('手动继续查询不等名额、不排在队列后面：结果只留一小段时间，而且不下单', async () => {
  limits({ maxActive: 1 });
  const rec = { ...resumable('error'), resumable: true, error: '超时', finishedAt: Date.now() };
  mkdirSync(path.dirname(fileOf(A)), { recursive: true });
  writeFileSync(fileOf(A), JSON.stringify({ jobs: [rec] }));
  start(admin, 'a'); start(admin, 'b'); video(admin, 'c');
  await withFetch((u) => (u.includes('/video/query') ? jsonRes({ status: 'completed', video_url: 'https://cdn.example/c.mp4' }) : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } })), async () => {
    assert.equal(jobs.resumeJob(admin, rec.id).state, 'queued');
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'done', fin.error);
  });
  assert.deepEqual(prompts(), ['a'], '排着的不因此多跑');
});

test('按裸 id 发起、服务里没列的内置模型也能继续查询', async () => {
  const pid = P.createProvider({ dialect: 'gemini', name: '假 Gemini', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'k-test-0002', retries: 0, models: [{ id: 'gemini-3-pro-image', kind: 'image' }] }, A).id;
  const rec = { ...resumable('error'), key: pid + '/gemini-omni-1.2-flash', resumable: true, error: '超时', finishedAt: Date.now(), resume: { via: 'gemini', id: 'omni-1', engine: 'omni', task: 't2v' } };
  mkdirSync(path.dirname(fileOf(A)), { recursive: true });
  writeFileSync(fileOf(A), JSON.stringify({ jobs: [rec] }));
  await withFetch(() => jsonRes({ id: 'omni-1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: Buffer.from('MP4').toString('base64') }] }] }), async () => {
    jobs.resumeJob(admin, rec.id);
    const fin = await jobs._jobDoneForTests(rec.id);
    assert.equal(fin.state, 'done', fin.error);
  });
  P.deleteProvider(pid, A);
});

test('排队期间服务、素材、权限变了：报错、退次数，下一条继续', async () => {
  limits({ maxImage: 1 });
  const other = service(A, true), up = path.join(bob.ctx().uploads, 'ref.png');
  mkdirSync(path.dirname(up), { recursive: true }); writeFileSync(up, PNG);
  start(bob.ctx(), 'a');
  const gone = start(bob.ctx(), 'gone', { key: other + '/img' });
  const noFile = start(bob.ctx(), 'noFile', { inputs: [{ role: 'ref', upload: 'ref.png' }] });
  const next = start(bob.ctx(), 'next'), last = start(bob.ctx(), 'last');
  await wait();
  const used = bob.used().media;
  P.deleteProvider(other, A); rmSync(up);
  await finish('a');
  assert.deepEqual([gone, noFile, next, last].map((x) => state(bob.owner, x)), ['error', 'error', 'running', 'queued']);
  assert.match((await gone.done).error, /排队期间服务或素材已变更，任务未开始/);
  assert.equal(bob.used().media, used - 2);
  users.setAgents('bob', ['claude']);
  try {
    await finish('next');
    assert.equal((await last.done).state, 'error');
    assert.equal(bob.used().media, used - 3);
  } finally { users.setAgents('bob', ['claude', 'studio']); }
  assert.deepEqual(prompts(), ['a', 'next']);
});

test('排队期间工作空间的素材被同名文件盖掉：用受理时的内容，重启后也是；跑完不留副本', async () => {
  limits({ maxImage: 1 });
  const f = path.join(admin.cwd, 'frames', 'ref.png'), pins = path.join(settings.studioOwnerDir(A), 'queued-inputs');
  mkdirSync(path.dirname(f), { recursive: true });
  start(admin, '占位');
  const put = (x) => { writeFileSync(f, x); return start(admin, x, { inputs: [{ role: 'ref', path: 'frames/ref.png' }] }); };
  const one = put('第 1 帧'); put('第 2 帧');
  rmSync(f);
  await wait();
  await finish('占位');
  const got = () => { const r = sent.at(-1).req.inputs[0]; return [r.data.toString(), r.name]; };
  assert.deepEqual(got(), ['第 1 帧', 'ref.png']);
  assert.deepEqual(one.job.inputs, [{ role: 'ref', path: 'frames/ref.png' }], '记录里仍是原来的路径');
  restart(); sent.length = 0;
  jobs.listJobs(A);
  await wait();
  assert.deepEqual(got(), ['第 2 帧', 'ref.png']);
  await finish('第 2 帧');
  assert.deepEqual(fs.readdirSync(pins), []);
  // 副本没了就不开跑，不退回去读原处
  start(admin, '占位二');
  const lost = put('第 3 帧');
  await wait();
  rmSync(pins, { recursive: true, force: true });
  await finish('占位二');
  assert.match((await lost.done).error, /排队期间服务或素材已变更，任务未开始/);
  assert.ok(!prompts().includes('第 3 帧'));
});

test('排队的「改这首」：旁边的编辑签名一起留住；没有签名的照样排；有签名却复制不下来就不受理', async () => {
  limits({ maxMusic: 1 });
  const svc = P.createProvider({ dialect: 'gemini', preset: 'gemini', name: '假音乐', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'k-test-0002', retries: 0, models: [{ id: 'lyria-4', kind: 'music' }] }, A).id;
  const real = adapterFor('gemini').run, got = [];
  adapterFor('gemini').run = (req) => new Promise((ok) => { got.push({ prompt: req.prompt, song: req.inputs[0], ok: () => ok({ assets: [{ bytes: Buffer.from('ID3-x'), mime: 'audio/mpeg' }] }) }); });
  const dir = path.join(admin.cwd, 'songs'), pins = path.join(settings.studioOwnerDir(A), 'queued-inputs');
  mkdirSync(dir, { recursive: true });
  for (const n of ['demo', 'plain']) writeFileSync(path.join(dir, n + '.mp3'), 'ID3-' + n);
  writeFileSync(path.join(dir, 'demo.sig'), 'SIG-1');
  const song = (prompt, name) => jobs.startJob(admin, { kind: 'music', key: svc + '/lyria-4', prompt, params: { edit: 'extend' }, inputs: [{ role: 'song', path: `songs/${name}.mp3` }] });
  try {
    song('先跑', 'demo'); song('排队', 'demo'); song('没有签名', 'plain');
    writeFileSync(path.join(dir, 'demo.sig'), 'SIG-2');   // 换了内容，用的仍是受理时的
    await wait();
    const release = occupy('copyFileSync', (p) => p.endsWith('demo.sig'));
    const e = await quietly(() => caught(() => song('签名被占', 'demo')));
    release();
    assert.deepEqual([e.status, e.accepted], [503, false]);
    for (let i = 0; i < 3; i++) { await until(() => got[i], '第 ' + (i + 1) + ' 首开跑'); got[i].ok(); await wait(); }
    assert.deepEqual(got.map((x) => [x.prompt, x.song.data.toString(), x.song.signature]), [['先跑', 'ID3-demo', 'SIG-2'], ['排队', 'ID3-demo', 'SIG-1'], ['没有签名', 'ID3-plain', '']]);
    assert.deepEqual(fs.readdirSync(pins), []);
  } finally { adapterFor('gemini').run = real; P.deleteProvider(svc, A); }
});

test('磁盘不支持刷盘：照常受理；刷盘报磁盘满才算没记下', async () => {
  limits({ maxImage: 1 });
  start(admin, 'a');
  const real = fs.fsyncSync;
  const fsyncFails = (code) => { fs.fsyncSync = () => { throw Object.assign(new Error(code), { code }); }; syncBuiltinESMExports(); };
  try {
    for (const code of ['EINVAL', 'EISDIR']) {   // 后一个是 Windows 上报的
      fsyncFails(code);
      const b = await quietly(() => start(admin, code));
      assert.equal(onDisk(A).find((j) => j.id === b.job.id).state, 'queued');
    }
    fsyncFails('ENOSPC');
    assert.equal((await quietly(() => caught(() => start(admin, 'c')))).status, 503);
  } finally { fs.fsyncSync = real; syncBuiltinESMExports(); }
});

test('排队期间管理员关掉了成员的视频生成：不再开跑，退次数', async () => {
  limits({ maxVideo: 1 });
  video(bob.ctx(), 'a');
  const b = video(bob.ctx(), 'b');
  await wait();
  const used = bob.used().video;
  setPolicy({ member: { media: true, video: false } });
  try {
    await finish('a');
    assert.match((await b.done).error, /使用权限已变更，任务未开始/);
    assert.equal(bob.used().video, used - 1);
    assert.deepEqual(prompts(), ['a']);
  } finally { setPolicy({ member: { media: true, video: true } }); }
});

test('服务里没列、按内置模型认出来的，排队以后照样认得', async () => {
  const pid = P.createProvider({ dialect: 'gemini', name: '假 Gemini', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'k-test-0002', retries: 0, models: [{ id: 'gemini-3-pro-image', kind: 'image' }] }, A).id;
  const got = [], LYRIA = 'lyria-3-pro-preview';
  adapterFor('gemini').run = async (req) => { got.push(req.model); return { assets: [{ bytes: Buffer.from('ID3'), mime: 'audio/mpeg' }] }; };
  limits({ maxActive: 1 });
  start(admin, 'a');
  const b = start(admin, 'b', { kind: 'music', key: LYRIA });
  assert.deepEqual([b.job.key, b.job.state], [pid + '/' + LYRIA, 'queued']);
  await wait();
  await finish('a');
  const fin = await b.done;
  assert.deepEqual([fin.state, fin.error, got], ['done', null, [LYRIA]]);
  P.deleteProvider(pid, A);
});

test('排队的续改认准入队那一刻的最后一张，不被排队期间新出的图带走', async () => {
  limits({ maxImage: 1 });
  const thread = media.newId();
  media.save(thread, PNG, 'png', { kind: 'image', prompt: '原图' }, admin.media);
  start(admin, 'a');
  const b = start(admin, 'b', { thread });
  assert.equal(b.job.parent, thread);
  media.save(media.newId(), PNG, 'png', { kind: 'image', prompt: '后来的', sessionId: thread, parents: [thread] }, admin.media);
  await wait();
  await finish('a');
  await until(() => sent.length === 2, 'b 开跑');
  const req = sent[1].req;
  assert.ok(req.thread.turns.every((t) => t.imageId === thread), '历史里只有原图');
});

test('60 条等着的：列表全给，重启后一条不少', async () => {
  limits({ maxImage: 1, maxQueued: 200 });
  const ids = Array.from({ length: 61 }, (_, i) => start(admin, 'q' + i).job.id);
  await wait();
  const queued = () => jobs.listJobs(A).jobs.filter((j) => j.state === 'queued').map((j) => j.id);
  assert.deepEqual(queued(), ids.slice(1).reverse());
  restart(); sent.length = 0;
  assert.deepEqual(queued(), ids.slice(1).reverse());
  await wait();
  assert.deepEqual(prompts(), ['q1']);
});

test('删号：等着的不再开跑，目录不被重新建出来', async () => {
  limits({ maxImage: 1 });
  const cat = await member('cat');
  start(cat.ctx(), 'a'); start(cat.ctx(), 'b');
  await wait();
  const dir = settings.studioOwnerDir(cat.owner);
  rmSync(dir, { recursive: true, force: true });
  jobs.forgetOwner(cat.owner);
  sent[0].ok();
  await wait(700);
  assert.deepEqual(prompts(), ['a']);
  assert.equal(existsSync(dir), false);
});

test('删号：在跑和在排的都发结束事件，托管平台不会一直以为实例在忙', async () => {
  // 忙闲探针（routes/fleet/activity.mjs）就是这么数的：没收到结束事件的都算在跑
  const { busTap } = await import('@bridge/core/runtime/bus.mjs');
  const dan = await member('dan'), busy = new Set();
  const off = busTap((owner, ev) => { if (owner === dan.owner && ev.type === 'studio.job') busy[['done', 'error', 'canceled'].includes(ev.state) ? 'delete' : 'add'](ev.id); });
  limits({ maxImage: 1 });
  start(dan.ctx(), 'a'); start(dan.ctx(), 'b');
  await wait();
  assert.equal(busy.size, 2);
  jobs.forgetOwner(dan.owner);
  assert.equal(busy.size, 0);
  off();
});

test('事件：开跑后每条都带开始时间，并显式清掉排队位置', async () => {
  const got = [];
  const res = { on() {}, once() {}, writableEnded: false, destroyed: false, write(s) { const m = /^data: (.*)$/m.exec(String(s)); if (m) try { got.push(JSON.parse(m[1])); } catch {} return true; } };
  busSubscribe(A, res);
  limits({ maxImage: 1 });
  start(admin, 'a');
  const b = start(admin, 'b');
  await wait();
  const of = (id) => got.filter((e) => e.type === 'studio.job' && e.id === id);
  assert.deepEqual(of(b.job.id).map((e) => [e.state, e.queue]), [['queued', { position: 1 }]]);
  await finish('a'); await wait();
  const run = of(b.job.id).find((e) => e.state === 'running');
  assert.equal(run.queue, null);
  assert.equal(run.startedAt, jobs.getJob(A, b.job.id).startedAt);
});

// —— 各入口 ——
function call(routes, method, url, body) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url, headers: {} });
  return new Promise((resolve) => {
    let status = 0, headers = {}, raw = '';
    const res = { writableEnded: false, headersSent: false, on() {}, once() {}, writeHead(c, h) { status = c; headers = h || {}; this.headersSent = true; }, write(s) { raw += s; return true; },
      end(s = '') { raw += s; this.writableEnded = true; let j = null; try { j = JSON.parse(raw); } catch {} resolve({ status, headers, j, raw }); } };
    const u = new URL(url, 'http://x');
    const fn = routes.get(method + ' ' + u.pathname);
    assert.ok(fn, '没有路由 ' + method + ' ' + u.pathname);
    fn(req, res, u);
  });
}
const table = (register, identify) => { const m = new Map(); register({ on: (k, p, fn) => m.set(k + ' ' + p, fn), prefix() {} }, { identify }); return m; };

test('接口：受理带 accepted，拒绝带 code / retryAfter / 容量和 Retry-After 头', async () => {
  limits({ maxImage: 1, maxQueued: 1 });
  const routes = table(registerStudioApi, () => ({ kind: 'admin' }));
  const post = (prompt) => call(routes, 'POST', '/api/studio/jobs', { kind: 'image', key: IMG, prompt });
  const a = await post('a'), b = await post('b'), c = await post('c');
  assert.deepEqual([a.j.ok, a.j.accepted, a.j.job.queue], [true, true, null]);
  assert.deepEqual([b.j.accepted, b.j.job.queue], [true, { position: 1 }]);
  assert.deepEqual([c.status, c.j.code, c.j.accepted], [429, 'queue_full', false]);
  assert.equal(c.headers['Retry-After'], String(c.j.retryAfter));
  assert.equal(c.j.capacity.kinds.image.queued, 1);
  const cap = await call(routes, 'GET', '/api/studio/capacity');
  assert.deepEqual([cap.j.ok, cap.j.queue], [true, { limit: 1, queued: 1, available: 0 }]);
  const bad = await call(routes, 'POST', '/api/studio/jobs', { kind: 'nope' });
  assert.deepEqual([bad.status, bad.j.code], [400, undefined]);
});

test('旧接口、试跑、Claude 工具：前两个不排队并说清没受理；Claude 工具会排队', async () => {
  limits({ maxImage: 1 });
  const routes = table(registerMediaRoutes, () => ({ kind: 'admin' }));
  start(admin, 'a');
  await wait();
  const r = await call(routes, 'POST', '/api/vertex/image', { model: IMG, prompt: 'old' });
  assert.deepEqual([r.status, r.j.code, r.j.accepted], [429, 'busy', false]);
  assert.match(r.j.error, /未受理、未扣费，约 \d+ 秒后可重试；如需排队，请使用 studio\.generate/);
  assert.equal(r.headers['Retry-After'], String(r.j.retryAfter));
  assert.equal(caught(() => MC.trial(admin, A, { key: IMG, prompt: 't' })).code, 'busy');
  const tool = makeAdapter({ ctx: admin, genKey: 'k', getGen: () => null });
  const made = tool.generate('image', { kind: 'image', key: IMG, prompt: 'tool' }, { id: media.newId(), onProgress() {} });
  await wait();
  assert.deepEqual(prompts(), ['a']);
  await finish('a'); await finish('tool');
  assert.ok((await made).file);
  limits({ maxQueued: 0 });
  start(admin, 'z');
  await assert.rejects(tool.generate('image', { kind: 'image', key: IMG, prompt: 'no' }, { id: media.newId(), onProgress() {} }), /未受理、未扣费，约 \d+ 秒后可重试/);
});
