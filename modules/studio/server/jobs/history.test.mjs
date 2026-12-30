// 幂等键、历史分页、保留。盯住一件事：同一个请求发几遍，上游只收到一次；说不准就不提交。
// 上游一律是假的：适配器把请求挂起，由用例决定什么时候出结果。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'studio-history-'));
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
const { RECIPE_EXAMPLES } = await import('../recipe/examples.mjs');
const { normalizeRecipe } = await import('../recipe/normalize.mjs');
const { resumeState } = await import('../recipe/resume.mjs');
const MC = await import('../model-config/index.mjs');
const { registerStudioApi } = await import('../routes/api.mjs');
const settings = await import('@bridge/core/runtime/studio-settings.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const { busSubscribe } = await import('@bridge/core/runtime/bus.mjs');
const users = await import('@bridge/core/users.mjs');
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sent = [];   // 真正到了上游的请求
adapterFor('openai').run = (req) => new Promise((resolve, reject) => {
  sent.push({ prompt: req.prompt, fail: reject, ok: () => resolve({ assets: [{ bytes: PNG, mime: 'image/png' }] }) });
});
const prompts = () => sent.map((x) => x.prompt);
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function until(ok, what, ms = 4000) {
  const t = Date.now();
  while (!ok()) { if (Date.now() - t > ms) assert.fail('等不到：' + what); await wait(5); }
}

const A = 'admin', admin = contextFor({ kind: 'admin' });
await users.createUser('bob', 'password123', 'user'); users.setAgents('bob', ['claude', 'studio']);
const uid = users.accountId(users.getUser('bob'));
const bob = { owner: 'u:' + uid, ctx: () => contextFor(userIdentity(uid)), used: () => users.usageWindow(uid).today.media || 0 };
const host = P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '假上游', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-test-0001', shared: true, retries: 0,
  models: [{ id: 'img', kind: 'image' }, { id: 'vid', kind: 'video' }] }, A).id;
const IMG = host + '/img', VID = host + '/vid';
setPolicy({ member: { media: true, video: true } });

const start = (ctx, prompt, extra = {}, opts) => jobs.startJob(ctx, { kind: 'image', key: IMG, prompt, ...extra }, opts);
const limits = (patch) => { const r = settings.setStudioHostSettings(patch); assert.ok(r.ok, r.error); };
const fileOf = (owner) => path.join(settings.studioOwnerDir(owner), 'jobs.json');
const onDisk = (owner) => JSON.parse(readFileSync(fileOf(owner), 'utf8')).jobs;
const seed = (owner, list) => { restart(); mkdirSync(path.dirname(fileOf(owner)), { recursive: true }); writeFileSync(fileOf(owner), JSON.stringify({ jobs: list })); };
const caught = (fn) => { try { fn(); } catch (e) { return e; } assert.fail('应当报错'); };
const restart = () => jobs._resetJobsForTests();
// 目标成了目录：读不出来，改名也覆盖不上去，同「文件被别的程序占着」一个结果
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
const ended = (i, extra = {}) => ({ id: randomUUID(), kind: 'image', key: IMG, prompt: 'old' + i, params: {}, inputs: [], state: 'done', createdAt: 1000 + i, finishedAt: 2000 + i, result: [], error: null, source: 'studio', ...extra });

function call(routes, method, url, body) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url, headers: {} });
  return new Promise((resolve, reject) => {
    let status = 0, headers = {}, raw = '';
    const res = { writableEnded: false, headersSent: false, on() {}, once() {}, writeHead(c, h) { status = c; headers = h || {}; this.headersSent = true; }, write(s) { raw += s; return true; },
      end(s = '') { raw += s; this.writableEnded = true; let j = null; try { j = JSON.parse(raw); } catch {} resolve({ status, headers, j }); } };
    const u = new URL(url, 'http://x');
    const fn = routes.get(method + ' ' + u.pathname) || [...routes].find(([k]) => k.endsWith('/') && (method + ' ' + u.pathname).startsWith(k))?.[1];
    assert.ok(fn, '没有路由 ' + method + ' ' + u.pathname);
    Promise.resolve(fn(req, res, u)).catch(reject);
  });
}
const table = (identify) => { const m = new Map(); registerStudioApi({ on: (k, p, fn) => m.set(k + ' ' + p, fn), prefix: (k, p, fn) => m.set(k + ' ' + p, fn) }, { identify }); return m; };
const routes = table(() => ({ kind: 'admin' }));
const get = (qs = '') => call(routes, 'GET', '/api/studio/jobs' + qs);

beforeEach(async () => {
  for (const c of sent.splice(0)) c.fail(new Error('收场'));
  for (const o of [A, bob.owner]) for (const j of jobs.listJobs(o, { active: true }).active) jobs.cancelJob(o, j.id);
  await wait(10);
  restart();
  for (const o of [A, bob.owner]) rmSync(fileOf(o), { recursive: true, force: true });
  sent.length = 0;
  limits({ maxActive: null, memberMaxActive: null, maxImage: null, maxVideo: null, maxQueued: 20 });
  setPolicy({ quota: {} });
});

// —— 幂等键 ——
const K = 'order:2026-0001', keyed = (extra = {}) => ({ idempotencyKey: K, ...extra });

test('同一个键发两次：只建一个任务、只扣一次、上游只收到一次；第二次回原任务', async () => {
  const before = bob.used();
  const a = start(bob.ctx(), 'a', keyed()), b = start(bob.ctx(), 'a', keyed());
  await wait();
  assert.equal(b.job.id, a.job.id);
  assert.deepEqual([a.replayed, b.replayed], [undefined, true]);
  assert.deepEqual([prompts(), bob.used(), jobs.listJobs(bob.owner).jobs.length], [['a'], before + 1, 1]);
  sent[0].ok();
  assert.equal((await b.done).state, 'done', '重发的那次也等得到结果');
  const c = start(bob.ctx(), 'a', keyed());
  assert.deepEqual([c.job.id, c.job.state, c.job.result.length, (await c.done).state], [a.job.id, 'done', 1, 'done']);
  assert.deepEqual([prompts(), bob.used()], [['a'], before + 1]);
});

test('同一个键、不同的请求：409，明说没受理；原任务不受影响', async () => {
  const a = start(admin, 'a', keyed({ params: { size: '1024x1024' } }));
  for (const other of [{ prompt: 'b' }, { params: { size: '512x512' } }, { kind: 'video', key: VID }, { negative: '雨' }, { inputs: [{ role: 'ref', upload: 'x.png' }] }, { thread: randomUUID() }, { parent: randomUUID() }]) {
    const e = caught(() => start(admin, 'a', keyed({ params: { size: '1024x1024' }, ...other })));
    assert.deepEqual([e.status, e.code, e.accepted, e.retryAfter], [409, 'idempotency_conflict', false, undefined], JSON.stringify(other));
  }
  await wait();
  assert.deepEqual([prompts(), jobs.listJobs(A).jobs.length, jobs.getJob(A, a.job.id).state], [['a'], 1, 'running']);
});

test('参数的先后顺序不算不同；按发来的原文比，不受后来的默认模型影响', async () => {
  const a = start(admin, 'a', keyed({ params: { size: '1024x1024', extra: { x: 1, y: [1, 2] } } }));
  const b = start(admin, 'a', keyed({ params: { extra: { y: [1, 2], x: 1 }, size: '1024x1024' } }));
  assert.equal(b.job.id, a.job.id);
  assert.equal(caught(() => start(admin, 'a', keyed({ params: { size: '1024x1024', extra: { x: 1, y: [2, 1] } } }))).code, 'idempotency_conflict');
});

test('键按账号分开', async () => {
  const a = start(admin, 'a', keyed()), b = start(bob.ctx(), 'b', keyed());
  await wait();
  assert.notEqual(a.job.id, b.job.id);
  assert.deepEqual(prompts(), ['a', 'b']);
});

test('没受理的不占键：腾出位置后同一个键照常受理', async () => {
  limits({ maxImage: 1, maxQueued: 0 });
  const x = start(admin, 'x');
  await wait();
  assert.equal(caught(() => start(admin, 'a', keyed())).code, 'busy');
  assert.equal(caught(() => start(admin, '', keyed())).status, 400);
  jobs.cancelJob(A, x.job.id);
  const a = start(admin, 'a', keyed());
  await wait();
  assert.equal(a.replayed, undefined);
  assert.deepEqual(prompts(), ['x', 'a']);
});

test('重发原请求不看名额、额度和服务在不在', async () => {
  limits({ maxImage: 1, maxQueued: 0 });
  const own = P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '临时', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-test-0003', shared: true, retries: 0, models: [{ id: 'img', kind: 'image' }] }, A).id;
  const a = start(bob.ctx(), 'a', keyed({ key: own + '/img' }));
  await wait();
  setPolicy({ quota: { dayMedia: bob.used() } });
  P.deleteProvider(own, A);
  assert.equal(start(bob.ctx(), 'a', keyed({ key: own + '/img' })).job.id, a.job.id);
});

test('失败、取消的任务也按原样回，不会借重发再提交一次', async () => {
  const a = start(admin, 'a', keyed());
  await wait();
  sent[0].fail(new Error('上游出错'));
  await a.done;
  const again = start(admin, 'a', keyed());
  assert.deepEqual([again.job.id, again.job.state, again.replayed], [a.job.id, 'error', true]);
  const b = start(admin, 'b', { idempotencyKey: K + ':b' });
  jobs.cancelJob(A, b.job.id);
  assert.equal(start(admin, 'b', { idempotencyKey: K + ':b' }).job.state, 'canceled');
  await wait();
  assert.deepEqual(prompts(), ['a']);
});

test('重启后键还认：在跑的回中断的原任务，排队的回原任务，都不重新提交', async () => {
  limits({ maxImage: 1 });
  const a = start(admin, 'a', keyed()), b = start(admin, 'b', { idempotencyKey: K + ':b' });
  await wait();
  restart(); sent.length = 0;
  const a2 = start(admin, 'a', keyed()), b2 = start(admin, 'b', { idempotencyKey: K + ':b' });
  assert.deepEqual([a2.job.id, a2.job.state, (await Promise.race([a2.done, wait(500)]))?.state], [a.job.id, 'error', 'error']);
  assert.match(a2.job.error, /服务重启/);
  assert.equal(b2.job.id, b.job.id);
  await wait();
  assert.deepEqual(prompts(), ['b'], '排着的接着跑，只提交一次');
});

test('键的写法不对回 400；不给键照旧每次都是新任务', async () => {
  for (const k of ['', 'short', 'x'.repeat(129), '有中文的键一二三', 'a b c d e f', 12345678, {}]) {
    const e = caught(() => start(admin, 'a', { idempotencyKey: k }));
    assert.deepEqual([e.status, e.code], [400, undefined], JSON.stringify(k));
  }
  assert.notEqual(start(admin, 'a').job.id, start(admin, 'a', { idempotencyKey: null }).job.id);
});

test('带键的写不进盘：明说没受理，不提交、退次数；恢复后同一个键能用', async () => {
  start(bob.ctx(), 'warm');
  await wait();
  const used = bob.used(), fix = breakDisk(bob.owner);
  const e = await quietly(() => caught(() => start(bob.ctx(), 'a', keyed())));
  await wait();
  assert.deepEqual([e.status, e.code, e.accepted, e.retryAfter], [503, 'unavailable', false, 5]);
  assert.deepEqual([prompts(), bob.used(), jobs.listJobs(bob.owner).jobs.length], [['warm'], used, 1]);
  fix();
  const a = start(bob.ctx(), 'a', keyed());
  await wait();
  assert.equal(a.replayed, undefined);
  assert.deepEqual([prompts(), bob.used()], [['warm', 'a'], used + 1]);
});

test('任务记录读不出来：不当成空的，不受理也不覆盖；读得出来以后键照样认', async () => {
  const a = start(admin, 'a', keyed());
  await wait();
  restart(); sent.length = 0;
  const fix = breakDisk(A);
  const e = caught(() => start(admin, 'a', keyed()));
  assert.deepEqual([e.status, e.code, e.accepted], [503, 'unavailable', false]);
  assert.equal(caught(() => start(admin, 'z')).code, 'unavailable', '不带键的也不受理：一落盘就把原来的记录盖掉了');
  // 查询类只说读不出来，不能说成「没受理」：原来那次可能早就受理了
  for (const url of ['?idempotencyKey=' + K, '', '?limit=5']) {
    const r = await get(url);
    assert.deepEqual([r.status, 'accepted' in r.j], [503, false], url);
  }
  assert.equal((await call(routes, 'GET', '/api/studio/jobs/' + a.job.id)).status, 503);
  assert.equal((await call(routes, 'POST', `/api/studio/jobs/${a.job.id}/cancel`)).status, 503);
  await wait();
  assert.deepEqual(prompts(), []);
  fix();
  assert.equal(start(admin, 'a', keyed()).job.id, a.job.id);
});

test('只读一遍：第一遍读成功、之后被占住，也不会当成空的', async () => {
  const a = start(admin, 'a', keyed()), b = start(admin, 'b');
  await wait();
  restart(); sent.length = 0;
  const free = occupy('readFileSync', (p, n) => p === fileOf(A) && !(n === 1));
  let again;
  try { again = start(admin, 'a', keyed()); } finally { free(); }
  assert.deepEqual([again.replayed, again.job.id], [true, a.job.id]);
  await wait();
  assert.deepEqual(prompts(), []);
  assert.deepEqual(new Set(onDisk(A).map((j) => j.id)), new Set([a.job.id, b.job.id]));
});

test('任务记录内容损坏：不受理、不覆盖，说清要管理员处理；换回好的以后键照样认', async () => {
  const a = start(bob.ctx(), 'a', keyed());
  await wait();
  const good = readFileSync(fileOf(bob.owner)), used = bob.used();
  for (const bad of [Buffer.alloc(0), Buffer.alloc(good.length), good.subarray(0, good.length >> 1), Buffer.from('{}')]) {
    restart(); sent.length = 0;
    writeFileSync(fileOf(bob.owner), bad);
    const e = await quietly(() => caught(() => start(bob.ctx(), 'a', keyed())));
    assert.deepEqual([e.status, e.code, e.accepted, e.retryAfter], [503, 'unavailable', false, undefined]);
    assert.match(e.message, /已损坏.*管理员/);
    assert.equal((await quietly(() => caught(() => jobs.listJobs(bob.owner)))).status, 503);
    assert.deepEqual(readFileSync(fileOf(bob.owner)), bad, '坏文件原样留着');
  }
  await wait();
  assert.deepEqual([prompts(), bob.used()], [[], used]);
  writeFileSync(fileOf(bob.owner), good);
  assert.equal(start(bob.ctx(), 'a', keyed()).job.id, a.job.id);
});

test('旧版留下的坏记录：升级后头一次运行改名留底、照常受理；受理过任务以后再坏，仍然停下', async () => {
  const running = path.join(settings.studioOwnerDir(A), 'running'), dir = path.dirname(fileOf(bob.owner));
  const kept = () => readdirSync(dir).filter((n) => n.startsWith('jobs.json.corrupt-'));
  for (const bad of [Buffer.alloc(0), Buffer.alloc(64), Buffer.from('{"jobs":[{"id":"x"')]) {
    rmSync(running, { recursive: true, force: true });
    restart(); sent.length = 0;
    mkdirSync(dir, { recursive: true });
    for (const n of kept()) rmSync(path.join(dir, n));
    writeFileSync(fileOf(bob.owner), bad);
    await quietly(() => assert.deepEqual(jobs.listJobs(bob.owner).jobs, []));
    start(bob.ctx(), '新的');
    await wait();
    assert.deepEqual(prompts(), ['新的']);
    assert.deepEqual(kept().map((n) => readFileSync(path.join(dir, n))), [bad], '原文件留底');
  }
  assert.ok(existsSync(running), '受理过任务就有进程标记了');
  restart(); sent.length = 0;
  writeFileSync(fileOf(bob.owner), Buffer.alloc(64));
  assert.equal((await quietly(() => caught(() => start(bob.ctx(), '再来')))).code, 'unavailable');
  await wait();
  assert.deepEqual(prompts(), []);
  rmSync(fileOf(bob.owner), { force: true });
  for (const n of kept()) rmSync(path.join(dir, n));
});

test('启动那一刻读不出来：隔几秒自己再试，排着的照常开跑，不用等人打开创作页', { timeout: 15_000 }, async () => {
  limits({ maxImage: 1 });
  start(admin, 'a'); start(admin, 'b');
  await wait();
  restart(); sent.length = 0;
  const free = occupy('readFileSync', (p) => p === fileOf(A));
  await quietly(() => jobs.resumeInterrupted());
  free();
  await wait();
  assert.deepEqual(prompts(), []);
  await until(() => sent.length, '重试后开跑', 5000);
  assert.deepEqual(prompts(), ['b']);
});

test('接口：重发带 replayed；回执丢了按键查；键不进公开形状与事件', async () => {
  const got = [];
  busSubscribe(A, { on() {}, once() {}, writableEnded: false, destroyed: false, write(s) { got.push(String(s)); return true; } });
  assert.deepEqual((await get('?idempotencyKey=' + K)).j, { ok: true, job: null });
  const body = { kind: 'image', key: IMG, prompt: 'a', idempotencyKey: K };
  const a = await call(routes, 'POST', '/api/studio/jobs', body), b = await call(routes, 'POST', '/api/studio/jobs', body);
  assert.deepEqual([a.j.accepted, a.j.replayed, b.j.accepted, b.j.replayed, b.j.job.id], [true, undefined, true, true, a.j.job.id]);
  assert.equal((await get('?idempotencyKey=' + encodeURIComponent(K))).j.job.id, a.j.job.id);
  const c = await call(routes, 'POST', '/api/studio/jobs', { ...body, prompt: 'c' });
  assert.deepEqual([c.status, c.j.code, c.j.accepted, c.headers['Retry-After']], [409, 'idempotency_conflict', false, undefined]);
  assert.equal((await get('?idempotencyKey=bad')).status, 400);
  await wait();
  assert.equal(onDisk(A)[0].idem.key, K);
  for (const s of [JSON.stringify([a.j, b.j, (await get()).j]), got.join('')]) assert.ok(!s.includes(K) && !s.includes('"idem"'));
  const mate = table(() => userIdentity(uid));
  assert.equal((await call(mate, 'GET', '/api/studio/jobs?idempotencyKey=' + K)).j.job, null, '别人的键查不到');
});

// —— 历史 ——
test('分页：不重不漏，同一毫秒建的也分得开；翻页途中来了新任务不受影响', async () => {
  const list = Array.from({ length: 95 }, (_, i) => ended(i, { createdAt: 1000 + Math.floor(i / 7) }));
  seed(A, list);
  const seen = [];
  let cursor = '';
  for (let n = 0; n < 10; n++) {
    const { status, j } = await get(`?limit=20${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(j).sort(), ['cursor', 'items', 'ok']);
    seen.push(...j.items);
    if (n === 1) start(admin, 'new');
    if (!(cursor = j.cursor)) break;
  }
  assert.equal(seen.length, 95);
  assert.deepEqual(new Set(seen.map((j) => j.id)), new Set(list.map((j) => j.id)));
  assert.ok(seen.every((j, i) => !i || seen[i - 1].createdAt >= j.createdAt), '新的在前');
  assert.equal((await get('?limit=1')).j.items[0].prompt, 'new');
});

test('分页：默认 30 条；正好翻完时不给游标；游标指的那条已被裁掉也接得上', async () => {
  const list = Array.from({ length: 60 }, (_, i) => ended(i));
  seed(A, list);
  const p1 = (await get('?cursor=')).j;
  assert.equal(p1.items.length, 30);
  seed(A, list.filter((j) => j.id !== p1.items.at(-1).id));
  const p2 = (await get('?limit=30&cursor=' + p1.cursor)).j;
  assert.deepEqual(p2.items.map((j) => j.prompt), Array.from({ length: 30 }, (_, i) => 'old' + (29 - i)));
  assert.equal(p2.cursor, null);
});

test('按种类、状态筛选；写错的条件回 400，不悄悄当成没给', async () => {
  seed(A, [ended(1), ended(2, { kind: 'video', key: VID }), ended(3, { state: 'error', error: 'x' }), ended(4, { kind: 'video', key: VID, state: 'canceled' })]);
  limits({ maxImage: 1 });
  start(admin, 'run'); start(admin, 'wait');
  await wait();
  const names = async (qs) => (await get(qs)).j.items.map((j) => j.prompt);
  assert.deepEqual(await names('?kind=video'), ['old4', 'old2']);
  assert.deepEqual(await names('?state=error'), ['old3']);
  assert.deepEqual(await names('?kind=video&state=done'), ['old2']);
  assert.deepEqual([await names('?state=queued'), await names('?state=running')], [['wait'], ['run']]);
  for (const qs of ['?kind=text', '?state=finished', '?limit=0', '?limit=101', '?limit=abc', '?cursor=xyz']) assert.equal((await get(qs)).status, 400, qs);
});

test('不带分页参数的照旧：没结束的全部 + 最近结束的 50 条', async () => {
  seed(A, Array.from({ length: 120 }, (_, i) => ended(i)).reverse());
  limits({ maxImage: 1, maxQueued: 200 });
  for (let i = 0; i < 60; i++) start(admin, 'q' + i);
  await wait();
  const all = (await get()).j, act = (await get('?active=1')).j;
  assert.deepEqual(Object.keys(all).sort(), ['jobs', 'ok']);
  assert.deepEqual(Object.keys(act).sort(), ['active', 'jobs', 'ok']);
  assert.equal(act.active.length, 60);
  for (const r of [all, act]) {
    assert.equal(r.jobs.length, 110);
    assert.deepEqual([r.jobs[0].prompt, r.jobs[60].prompt, r.jobs.at(-1).prompt], ['q59', 'old119', 'old70']);
  }
});

test('保留最近结束的 300 条，键随任务过期；没结束的不裁', async () => {
  const old = Array.from({ length: 305 }, (_, i) => ended(i));
  seed(A, old);
  // 最早建、排了很久才结束的不算旧
  const late = start(admin, 'late', keyed());
  await wait();
  sent[0].ok();
  await late.done;
  const kept = () => new Set(onDisk(A).map((j) => j.prompt));
  assert.equal(kept().size, 300);
  assert.ok(kept().has('late') && kept().has('old6') && !kept().has('old5'));
  assert.equal(start(admin, 'late', keyed()).replayed, true);
  seed(A, [...Array.from({ length: 300 }, (_, i) => ended(i, { finishedAt: Date.now() + 1000 + i })), ...onDisk(A).filter((j) => j.idem)]);
  jobs.listJobs(A);
  sent.length = 0;
  const again = start(admin, 'late', keyed());
  await wait();
  assert.deepEqual([again.replayed, prompts()], [undefined, ['late']]);
});

test('作品删掉以后，翻出来的旧任务里也不再带它', async () => {
  seed(A, [ended(1, { result: [{ id: randomUUID(), kind: 'image' }] })]);
  assert.deepEqual((await get('?limit=5')).j.items[0].result, []);
});

// —— 继续查询的现场 ——
const KEY = 'k-recipe-0001';
const relay = P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '中转', baseUrl: 'https://relay.example/v1', apiKey: KEY, retries: 0, models: [{ id: 'kling-v2', kind: 'video' }] }, A).id;
const RECIPE = RECIPE_EXAMPLES.find((x) => x.id === 'async-video').recipe;
MC.writeConfig(A, { key: `${relay}/kling-v2`, recipe: RECIPE });
const HINT = '；上游可能仍在生成，可以继续查询（只查结果，不重新提交）';
const resumable = (i, state, extra = {}) => ended(i, {
  kind: 'video', key: `${relay}/kling-v2`, prompt: 'r' + i, state, upstreamId: 'up-' + i, uncancelable: true, error: state === 'error' ? '超时' + HINT : null, ...(state === 'error' ? { resumable: true } : { finishedAt: null }),
  resume: resumeState(normalizeRecipe(RECIPE), { kind: 'video', model: 'kling-v2', params: {} }, { id: 'up-' + i }, KEY), ...extra,
});

test('继续查询的现场只留最近 50 条失败的；更早的不再提示可以继续查询', async () => {
  const DONE = '；上游已完成，但没有取到可用的结果，可以继续查询以重新取回（不重新提交）';
  seed(A, Array.from({ length: 53 }, (_, i) => resumable(i, 'error', i === 1 ? { error: '超时' + DONE } : {})));
  jobs.listJobs(A);
  start(admin, 'x');
  const disk = onDisk(A).filter((j) => j.state === 'error').sort((a, b) => a.finishedAt - b.finishedAt);
  assert.equal(disk.length, 53);
  assert.deepEqual(disk.map((j) => !!j.resume), disk.map((_, i) => i >= 3));
  const old = jobs.getJob(A, disk[0].id), kept = jobs.getJob(A, disk[3].id);
  assert.deepEqual([old.resumable, old.error, old.upstreamId], [undefined, '超时', 'up-0']);
  assert.equal(jobs.getJob(A, disk[1].id).error, '超时');
  assert.deepEqual([kept.resumable, kept.error], [true, '超时' + HINT]);
  assert.equal(caught(() => jobs.resumeJob(admin, old.id)).status, 409);
});

test('重启时有很多在查的：每一条都接着查，一条都不重新提交', async () => {
  const list = Array.from({ length: 60 }, (_, i) => resumable(i, 'running'));
  seed(A, list);
  const real = globalThis.fetch, urls = [];
  globalThis.fetch = async (u) => {
    const s = String(u?.url || u); urls.push(s);
    return s.includes('/video/query') ? new Response(JSON.stringify({ status: 'completed', video_url: 'https://cdn.example/c.mp4' }), { headers: { 'content-type': 'application/json' } })
      : new Response(Buffer.from('MP4'), { headers: { 'content-type': 'video/mp4' } });
  };
  jobs._setJobPollForTests({ pollMs: 1 });
  try {
    jobs.resumeInterrupted();
    await until(() => list.every((j) => jobs.getJob(A, j.id)?.finishedAt), '全部查完', 15_000);
    assert.deepEqual(list.map((j) => jobs.getJob(A, j.id).state), list.map(() => 'done'));
    assert.deepEqual(urls.filter((u) => u.endsWith('/video/create')), []);
    assert.deepEqual(prompts(), []);
  } finally { globalThis.fetch = real; jobs._setJobPollForTests(null); }
});
