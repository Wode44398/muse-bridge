// studio.* 操作（ops/studio.mjs）：登记齐全、参数校验、studio.models 的紧凑化、studio.generate 的 source / 自动存储处理、
// 服务的密钥不外泄、同机实例与 设置 › Media Studio 的放行。经进程内请求走真的 /api/studio/* 路由；上游一律不打（适配器的 run 换成假的）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-ops-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_NO_AUTH = '';
process.env.BRIDGE_VERTEX_RELAY = '';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio';
// 本机图像模型：目录指到临时目录、端口指一个没人听的（studio.local_image 不碰真的模型目录与 8190）
process.env.BRIDGE_LOCAL_IMAGE_HOME = path.join(tmp, 'local-image-home');
process.env.BRIDGE_LOCAL_IMAGE_PORT = '1';
mkdirSync(path.join(tmp, 'vault'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
  port: 18996, token: 'test-token-not-real', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true },
}, null, 2));

await (await import('../modules/registry.mjs')).loadModules();
const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { setInternalRouter } = await import('./internal.mjs');
const { callOp, allOps, getOp, catalog, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');
const S = await import('./ops/studio.mjs');
const { registerStudioApi } = await import('../../modules/studio/server/routes/api.mjs');
const { registerMediaRoutes } = await import('../../modules/studio/server/routes/legacy.mjs');
const { registerAgentApiRoutes } = await import('./http.mjs');
const { registerLocalImageRoutes } = await import('../../modules/studio/server/routes/local-image.mjs');
const P = await import('../../modules/studio/server/providers.mjs');
const { adapterFor } = await import('../../modules/studio/server/adapters/index.mjs');
const media = await import('../vertex-media.mjs');
const settings = await import('../runtime/studio-settings.mjs');

// 进程内请求认 Symbol 上的身份；带 x-test-admin 头的假「网络请求」也当管理员（用来验证外面带 source:'api' 不起作用）
const identify = (req) => req[INTERNAL_IDENTITY] || (req.headers?.['x-test-admin'] ? { kind: 'admin', user: null } : { kind: 'none' });
const router = createRouter();
registerStudioApi(router, { identify });
registerLocalImageRoutes(router, { identify });
registerMediaRoutes(router, { identify });
registerAgentApiRoutes(router, { identify });
setInternalRouter(router);

const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
const env = { via: 'http', identity: adminId, origin: 'https://bridge.test' };
const run = (op, args = {}, ctx = admin) => callOp(ctx, op, args, env);
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e && e.stack)); return e.code; } };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const OR = adapterFor('openrouter');
const realRun = OR.run;
let runs = 0;
OR.run = async () => { runs++; return { assets: [{ bytes: PNG, mime: 'image/png' }] }; };
test.after(() => { OR.run = realRun; });
S.studioPoll.ms = 20;

const SECRET = 'sk-or-secret-abcdef-7788';
const HEADER_SECRET = 'tok-header-secret-999';
const prov = P.createProvider({
  preset: 'openrouter', dialect: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: SECRET, autoSync: false,
  headers: { 'X-Relay-Token': HEADER_SECRET }, params: { relay_secret: HEADER_SECRET },
  models: [{ id: 'openai/gpt-image-2.5-sunburst', kind: 'image', source: 'builtin' }],
}, 'admin');
const KEY = prov.id + '/openai/gpt-image-2.5-sunburst';

const NAMES = ['studio.models', 'studio.capacity', 'studio.jobs', 'studio.job', 'studio.assets', 'studio.asset', 'studio.providers', 'studio.provider_log', 'studio.my_settings',
  'studio.generate', 'studio.job_cancel', 'studio.job_resume', 'studio.asset_save', 'studio.asset_delete', 'studio.my_settings_set',
  'studio.provider_create', 'studio.provider_update', 'studio.provider_delete', 'studio.provider_test', 'studio.provider_models', 'studio.provider_sync', 'studio.import_vertex', 'studio.local_image'];

test('登记：全部操作都在、都要 agent:studio、权限档对、排在 media 组后面；参数类型都是注册表认的', () => {
  for (const n of NAMES) {
    const op = getOp(n);
    assert.ok(op, n);
    assert.equal(op.group, 'studio');
    assert.ok(op.need.includes('agent:studio'), n);
    for (const [k, s] of Object.entries(op.params)) assert.ok(['string', 'integer', 'number', 'boolean', 'object', 'array', 'any'].includes(s.type), `${n}.${k}`);
  }
  for (const n of ['studio.models', 'studio.capacity', 'studio.jobs', 'studio.job', 'studio.assets', 'studio.asset', 'studio.providers', 'studio.provider_log', 'studio.my_settings', 'studio.local_image']) assert.equal(getOp(n).access, 'read', n);
  assert.ok(getOp('studio.local_image').need.includes('server.manage'));
  for (const n of ['studio.provider_delete', 'studio.asset_delete']) assert.equal(getOp(n).access, 'danger', n);
  assert.equal(getOp('studio.generate').access, 'write');
  assert.equal(getOp('studio.job_resume').access, 'write');
  assert.equal(getOp('studio.generate').slow, true);
  assert.ok(getOp('studio.import_vertex').need.includes('server.manage'));
  const groups = allOps().map((o) => o.group);
  assert.ok(groups.lastIndexOf('media') < groups.indexOf('studio'));
  assert.equal(allOps().filter((o) => o.group === 'studio').length, NAMES.length);
  assert.ok(catalog(admin).filter((o) => o.group === 'studio').every((o) => o.available), '管理员全部可用');
});

test('参数校验：缺 kind、kind 不认识、不认识的参数、素材形状不对、id 不是 uuid 都报 bad_args', async () => {
  assert.equal(await code(run('studio.generate', { prompt: 'x' })), 'bad_args');
  assert.equal(await code(run('studio.generate', { kind: 'sound', prompt: 'x' })), 'bad_args');
  assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x', size: '1K' })), 'bad_args');
  assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x', inputs: ['a.png'] })), 'bad_args');
  assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x', params: 'nope' })), 'bad_args');
  assert.equal(await code(run('studio.job', { id: '../../etc' })), 'bad_args');
  assert.equal(await code(run('studio.asset_delete', { id: 'abc' })), 'bad_args');
  assert.equal(await code(run('studio.provider_test', {})), 'bad_args');
  assert.equal(await code(run('studio.my_settings_set', { values: { claudeMedia: false } })), 'bad_args', '主机级项不从这里改');
  assert.equal(await code(run('studio.models', { kind: 'pic' })), 'bad_args');
  assert.equal(runs, 0, '参数不对的没发出去');
});

test('studio.models：紧凑目录（服务名、默认、素材角色、精简参数），q 过滤，给 key 返回完整条目', async () => {
  const r = await run('studio.models', { kind: 'image' });
  assert.deepEqual(Object.keys(r.kinds), ['image']);
  const c = r.kinds.image;
  assert.equal(c.default, KEY);
  const m = c.models.find((x) => x.key === KEY);
  assert.equal(m.provider, prov.name);
  assert.equal(m.default, true);
  assert.equal(m.label, 'GPT Image 2.5 Sunburst');
  assert.ok(m.inputs.images.roles.includes('edit'));
  assert.ok(m.inputs.images.max >= 1);
  const quality = m.params.find((s) => s.key === 'quality');
  assert.ok(quality && Array.isArray(quality.options) && quality.options.every((v) => typeof v !== 'object'), '选项只给取值');
  for (const s of m.params) for (const k of Object.keys(s)) assert.ok(['key', 'type', 'label', 'options', 'moreOptions', 'min', 'max', 'default', 'when', 'unit', 'custom'].includes(k), '多出字段 ' + k);
  assert.ok(JSON.stringify(r).length < JSON.stringify((await callOp(admin, 'studio.models', { key: KEY }, env)).model).length * 4);
  assert.equal((await run('studio.models', { kind: 'image', q: 'no-such-model' })).kinds.image.models.length, 0);
  assert.equal((await run('studio.models', { q: 'SUNBURST' })).kinds.image.models.length, 1, '不分大小写');
  const full = await run('studio.models', { key: KEY });
  assert.equal(full.model.key, KEY);
  assert.ok(full.model.params.some((s) => s.group), '完整条目原样');
  assert.equal(await code(run('studio.models', { key: 'p-00000000/x' })), 'not_found');
});

test('紧凑化：被上游拒收过的选项去掉、渲染字段去掉、when / 自定义尺寸留着；备选只给 key + label', () => {
  const p = S.compactParam({ key: 'format', label: '格式', type: 'enum', group: 'advanced', format: 'x', options: [{ value: 'png', label: 'PNG' }, { value: 'svg', label: 'SVG', rejected: true }], default: 'png', when: { $edit: false } });
  assert.deepEqual(p, { key: 'format', label: '格式', type: 'enum', options: ['png'], default: 'png', when: { $edit: false } });
  assert.equal(S.compactParam({ key: 'size', type: 'size', options: [{ value: '1K' }], custom: { min: 256 } }).custom, true);
  const cat = S.compactCatalog({ image: { defaults: null, groups: [{ provider: { name: 'OR' }, models: [], shelf: [{ key: 'p/a', id: 'a', label: 'A', vendor: 'v', kind: 'image', shelf: true }] }] } });
  assert.deepEqual(cat.image.shelf, [{ key: 'p/a', label: 'A' }]);
  assert.deepEqual(S.compactInputs({ text: true, images: { max: 3, roles: ['ref'] }, negative: true }), { images: { roles: ['ref'], max: 3 }, negative: true });
});

test('studio.generate：source 标 api、不自动存进工作空间；等到出结果返回作品与 serverPath；saveTo 复制', async () => {
  assert.equal(settings.effectiveStudioSettings('admin').autoSave, true, '自动存储开着（Studio 自己发起的会存）');
  const r = await run('studio.generate', { kind: 'image', model: KEY, prompt: '一只纸船', params: { quality: 'low' }, saveTo: 'out/' });
  assert.equal(r.job.state, 'done');
  assert.equal(r.job.source, 'api');
  assert.equal(r.job.params.quality, 'low');
  const a = r.results[0];
  assert.match(a.url, /^https:\/\/bridge\.test\/api\/vertex\/media\?id=/);
  assert.ok(existsSync(a.serverPath));
  assert.match(a.savedTo, /^out\/.+\.png$/);
  assert.equal(media.get(a.id).source, 'api');
  assert.equal(media.get(a.id).wsPath, undefined, 'agent 发起的不自动存');
  assert.equal(r.job.result[0].wsPath, undefined);
  // 续改：thread / parent 带进任务
  const w = await run('studio.generate', { kind: 'image', model: KEY, prompt: '改成蓝色', thread: a.id, parent: a.id, inputs: [{ role: 'edit', asset: a.id }], wait: false });
  assert.notEqual(w.job.state, 'done');
  assert.equal(w.job.thread, a.id); assert.equal(w.job.parent, a.id);
  let j;
  for (let i = 0; i < 100; i++) { j = (await run('studio.job', { id: w.job.id })).job; if (j.state === 'done') break; await new Promise((x) => setTimeout(x, 20)); }
  assert.equal(j.state, 'done');
  assert.ok((await run('studio.jobs')).jobs.some((x) => x.id === w.job.id));
  const asset = (await run('studio.asset', { id: j.result[0].id })).asset;
  assert.deepEqual(asset.parents, [a.id]);
  assert.ok(existsSync(asset.serverPath));
  assert.ok((await run('studio.assets', { thread: a.id })).items.length >= 1);
});

test('网络请求带 source:api 不起作用：照旧按 Studio 发起（自动存进工作空间）', async () => {
  const body = JSON.stringify({ kind: 'image', key: KEY, prompt: '外面来的', source: 'api' });
  const req = Readable.from([Buffer.from(body)]);
  Object.assign(req, { method: 'POST', url: '/api/studio/jobs', headers: { 'x-test-admin': '1', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } });
  const out = await new Promise((resolve) => {
    let s = '';
    router.dispatch(req, { headersSent: false, writableEnded: false, statusCode: 200, setHeader() {}, writeHead(c) { this.statusCode = c; this.headersSent = true; }, write(c) { s += c; return true }, end(c) { if (c) s += c; this.writableEnded = true; resolve(JSON.parse(s)); }, on() {}, once() {} });
  });
  assert.equal(out.job.source, 'studio');
  let j;
  for (let i = 0; i < 100; i++) { j = (await run('studio.job', { id: out.job.id })).job; if (j.state === 'done') break; await new Promise((x) => setTimeout(x, 20)); }
  assert.ok(j.result[0].wsPath, 'Studio 发起的照常自动存');
});

test('放行：外部 agent 被关、种类被关时拒；同机实例 12-13 起能查也能管服务与设置，生成照旧按放行', async () => {
  settings.setStudioHostSettings({ apiMedia: false });
  try {
    assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x' })), 'forbidden');
    assert.equal(catalog(admin).find((o) => o.name === 'studio.generate').available, false);
    assert.equal(await code(run('studio.models', { kind: 'image' })), 'ok', '只读的不受影响');
  } finally { settings.setStudioHostSettings({ apiMedia: null }); }
  settings.setStudioHostSettings({ agentImage: false });
  try {
    assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x' })), 'forbidden');
  } finally { settings.setStudioHostSettings({ agentImage: null }); }
  const inst = { ...contextFor(adminId), agentCaller: 'dimensio' };
  assert.equal(await code(run('studio.providers', {}, inst)), 'ok');
  assert.notEqual(await code(run('studio.provider_create', { preset: 'openrouter' }, inst)), 'forbidden');
  assert.notEqual(await code(run('studio.my_settings_set', { values: { autoSave: false } }, inst)), 'forbidden');
  await run('studio.my_settings_set', { values: { autoSave: null } }, inst);   // 还原，别影响后面「个人设置」那条
  assert.equal(await code(run('studio.generate', { kind: 'image', prompt: 'x' }, inst)), 'forbidden', 'dimensio 默认没放行');
});

test('服务：列表、单个、新建、修改的返回里都没有密钥（Key 只有末 4 位，请求头与额外请求体只给键名）', async () => {
  const list = await run('studio.providers');
  const p = list.providers.find((x) => x.id === prov.id);
  assert.equal(p.hasKey, true); assert.equal(p.keyTail, '7788');
  assert.deepEqual(p.headerNames, ['X-Relay-Token']);
  assert.deepEqual(p.extraBodyKeys, ['relay_secret']);
  assert.ok(list.presets.some((x) => x.id === 'openrouter'));
  const one = await run('studio.providers', { id: prov.id });
  assert.equal(one.provider.models[0].id, 'openai/gpt-image-2.5-sunburst');
  const created = await run('studio.provider_create', { preset: 'openai', apiKey: 'sk-new-secret-4321', headers: { 'X-A': HEADER_SECRET }, autoSync: false });
  assert.ok(created.provider.models.length > 0, '官方预设没给模型时用预设自带的');
  assert.equal(created.provider.baseUrl, 'https://api.openai.com/v1');
  const upd = await run('studio.provider_update', { id: created.provider.id, patch: { apiKey: 'sk-rotated-secret-0000', name: '改名了' } });
  assert.equal(upd.provider.name, '改名了'); assert.equal(upd.provider.keyTail, '0000');
  const all = JSON.stringify([list, one, created, upd, await run('studio.providers')]);
  for (const s of [SECRET, HEADER_SECRET, 'sk-new-secret', 'sk-rotated-secret']) assert.ok(!all.includes(s), '泄露了 ' + s);
  assert.equal(await code(run('studio.provider_delete', { id: created.provider.id })), 'ok');
  assert.equal(await code(run('studio.provider_update', { id: created.provider.id, patch: { name: 'x' } })), 'not_found');
});

test('个人设置：看、改、null 恢复', async () => {
  const s = await run('studio.my_settings');
  assert.equal(s.values.autoSave, true);
  assert.ok(s.items.some((x) => x.key === 'saveDir'));
  const r = await run('studio.my_settings_set', { values: { autoSave: false } });
  assert.deepEqual(r.changed, [{ key: 'autoSave', from: true, to: false }]);
  assert.equal((await run('studio.my_settings')).values.autoSave, false);
  await run('studio.my_settings_set', { values: { autoSave: null } });
  assert.equal((await run('studio.my_settings')).values.autoSave, true);
  assert.equal(await code(run('studio.my_settings_set', { values: { defaults: { image: { provider: 'p-00000000', model: 'x' } } } })), 'bad_args');
});

test('studio.local_image（12-04 第二轮）：只读、只有主机；回 installed / home / port / settings / state；被插件接管时带 managedBy、installed 仍看真实文件；插件经 ctx.ops.call 也能读', async () => {
  const r = await run('studio.local_image');
  assert.deepEqual(Object.keys(r).sort(), ['home', 'installed', 'port', 'settings', 'state']);
  assert.equal(r.installed, false);
  assert.equal(r.home, path.join(tmp, 'local-image-home'));
  assert.equal(r.port, 1);
  assert.equal(r.settings.dtype, 'bfloat16');
  assert.equal(r.state, 'off');
  const member = contextFor({ kind: 'user', user: 'u-local-image' });
  assert.equal(await code(run('studio.local_image', {}, member)), 'forbidden');

  const MS = await import('../runtime/model-services.mjs');
  const svc = MS.provideModelService('local-models', '本机模型', {
    id: 'image', protocol: 'openai', baseUrl: 'http://127.0.0.1:1/image/qwen-image-2.1-local', apiKey: 'k', agents: [],
    takeover: { studio: 'local' }, models: [{ id: 'qwen-image-2.1-local' }],
  });
  try {
    const m = await run('studio.local_image');
    assert.deepEqual(m.managedBy, { pluginId: 'local-models', pluginName: '本机模型' });
    assert.equal(m.installed, false, '接管时 status 的 installed 恒真，这里仍按真实文件');
    assert.equal(m.state, 'error', '插件没应答');
    const { pluginOpsCall } = await import('../plugins/ops-call.mjs');
    const viaPlugin = await pluginOpsCall('local-models', 'studio.local_image');
    assert.equal(viaPlugin.home, r.home);
    assert.deepEqual(viaPlugin.managedBy, m.managedBy);
  } finally { svc.dispose(); }
});

// —— 上限、排队、幂等键、翻页 ——
const caught = async (p) => { try { await p; } catch (e) { assert.ok(e instanceof OpError, String(e && e.stack)); return e; } assert.fail('应当报错'); };
const gen = (prompt, extra = {}) => run('studio.generate', { kind: 'image', model: KEY, prompt, wait: false, ...extra });
const jobOf = async (id) => (await run('studio.job', { id })).job;
async function until(ok, what) { for (let i = 0; i < 300; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('等不到：' + what); }
/** 用例期间上游把请求挂起，由用例放行；收尾时全部放行并还原上限。 */
async function held(limits, fn) {
  const instant = OR.run, waiting = [];
  let open = false;
  OR.run = (req) => new Promise((resolve) => { const ok = () => resolve({ assets: [{ bytes: PNG, mime: 'image/png' }] }); if (open) ok(); else waiting.push({ prompt: req.prompt, ok }); });
  assert.ok(settings.setStudioHostSettings(limits).ok);
  try { await fn(waiting); } finally {
    open = true; for (const w of waiting) w.ok();
    settings.setStudioHostSettings(Object.fromEntries(Object.keys(limits).map((k) => [k, null])));
    await until(async () => !(await run('studio.jobs', { active: true })).jobs.length, '任务全部结束');
    OR.run = instant;
  }
}

test('studio.capacity：总数、等待队列与每个种类的 limit / running / queued / available；没有单独限制的种类 limit 等于总上限', async () => {
  await held({ maxActive: 3, maxImage: 1, maxQueued: 5 }, async () => {
    await gen('占位'); await gen('等待');
    const c = await run('studio.capacity');
    assert.deepEqual(Object.keys(c).sort(), ['kinds', 'queue', 'total']);
    assert.deepEqual(c.total, { limit: 3, running: 1, available: 2 });
    assert.deepEqual(c.queue, { limit: 5, queued: 1, available: 4 });
    assert.deepEqual(c.kinds.image, { limit: 1, running: 1, queued: 1, available: 0 });
    assert.deepEqual(Object.keys(c.kinds).sort(), ['image', 'music', 'speech', 'video']);
    for (const k of Object.values(c.kinds)) assert.deepEqual(Object.keys(k).sort(), ['available', 'limit', 'queued', 'running']);
    assert.deepEqual([c.kinds.video.limit, c.kinds.video.available], [3, 2], '没有单独限制的种类受总数约束');
  });
});

test('排队：wait:false 说明前方几项，任务带 queue 与 startedAt；等到时限仍在排队的照实说明', async () => {
  await held({ maxActive: 1, maxQueued: 20 }, async (waiting) => {
    const first = await gen('先来');
    assert.equal('queue' in first.job, false);
    assert.match(first.note, /studio\.job /);
    assert.doesNotMatch(first.note, /等待队列/);
    await until(() => waiting.length === 1, '第一个开跑');
    assert.equal(typeof (await jobOf(first.job.id)).startedAt, 'number');
    const second = await gen('后到');
    assert.equal(second.job.state, 'queued');
    assert.equal(second.job.queue.position, 1);
    assert.match(second.note, /等待队列，前方 0 项/);
    assert.match((await gen('第三')).note, /等待队列，前方 1 项/);
    const total = S.studioPoll.totalMs;
    S.studioPoll.totalMs = 50;
    try {
      const r = await gen('第四', { wait: true });
      assert.equal(r.timedOut, true);
      assert.match(r.note, /等待队列，前方 2 项/);
      assert.match(r.note, /不要重新提交/);
    } finally { S.studioPoll.totalMs = total; }
  });
});

test('没受理：busy / queue_full / quota / unavailable / 幂等冲突各有机器码，hint 与 data 说清是否受理、多久后重试', async () => {
  await held({ maxActive: 1 }, async (waiting) => {   // 等待队列默认不开
    await gen('占位'); await until(() => waiting.length === 1, '开跑');
    const busy = await caught(gen('不排队'));
    assert.equal(busy.code, 'busy'); assert.equal(busy.status, 429);
    assert.equal(busy.data.accepted, false);
    assert.ok(busy.data.retryAfter > 0);
    assert.equal(busy.data.capacity.total.limit, 1);
    assert.match(busy.hint, new RegExp(`未受理.*未扣费.*${busy.data.retryAfter} 秒`));

    // 旧接口的说明里已经写全，hint 不再重复一遍
    const old = await caught(run('media.image', { prompt: '旧接口', model: KEY }));
    assert.equal(old.code, 'busy');
    assert.equal(old.data.accepted, false);
    assert.match(old.message, /未受理、未扣费.*秒后可重试/);
    assert.doesNotMatch(old.message, /排队/, '没开等待队列，换哪个接口都排不上');
    assert.equal(old.hint, '');
    assert.equal(waiting.length, 1, '没有请求上游');
  });
  await held({ maxActive: 1, maxQueued: 1 }, async () => {
    await gen('占位'); await gen('排队');
    assert.match((await caught(run('media.image', { prompt: '旧接口', model: KEY }))).message, /秒后可重试；如需排队，请使用 studio\.generate/);
    const full = await caught(gen('队列已满'));
    assert.equal(full.code, 'queue_full'); assert.equal(full.status, 429);
    assert.ok(full.data.retryAfter > 0);
  });
  const fake = (status, json) => { try { M.httpFail({ status, json: { error: '原话', ...json } }, '发起生成'); } catch (e) { return e; } };
  const M = await import('./ops/media.mjs');
  const quota = fake(429, { code: 'quota', accepted: false });
  assert.equal(quota.code, 'quota');
  assert.equal(quota.data.retryAfter, undefined);
  assert.match(quota.hint, /未受理/); assert.doesNotMatch(quota.hint, /秒/);
  assert.equal(fake(429, {}).code, 'quota', '没有 code 的 429 照旧');
  assert.equal(fake(429, {}).data, null);
  const down = fake(503, { code: 'unavailable', accepted: false, retryAfter: 5 });
  assert.equal(down.code, 'unavailable'); assert.equal(down.data.retryAfter, 5);
  const read = fake(503, {});
  assert.equal(read.code, 'unavailable');
  assert.doesNotMatch(read.message + read.hint, /未受理/, '查询失败不等于没受理');
  assert.equal(read.data, null);
});

test('HTTP：满载回 429 与 Retry-After，正文带同样的秒数', async () => {
  const server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await held({ maxActive: 1, maxQueued: 0 }, async () => {
      await gen('占位');
      const r = await fetch(`http://127.0.0.1:${server.address().port}/agent/v1/studio.generate`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x', 'x-test-admin': '1' },
        body: JSON.stringify({ kind: 'image', model: KEY, prompt: '满了', wait: false }),
      });
      const { error } = await r.json();
      assert.equal(r.status, 429); assert.equal(error.code, 'busy');
      assert.equal(r.headers.get('retry-after'), String(error.data.retryAfter));
      assert.match(r.headers.get('access-control-expose-headers') || '', /Retry-After/i);
    });
  } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});

test('幂等键：重发拿回原任务、上游只收到一次；换内容报 conflict；按键查，查不到回 null', async () => {
  const before = runs, idempotencyKey = 'agent-order-0001';
  const a = await gen('一次', { idempotencyKey, wait: true });
  assert.equal(a.job.state, 'done'); assert.equal('replayed' in a, false);
  const b = await gen('一次', { idempotencyKey });
  assert.equal(b.job.id, a.job.id); assert.equal(b.replayed, true);
  assert.match(b.note, /原任务/);
  const w = await gen('一次', { idempotencyKey, wait: true });
  assert.equal(w.replayed, true); assert.equal(w.results[0].id, a.results[0].id);
  assert.equal(runs, before + 1);
  const other = await caught(gen('换了内容', { idempotencyKey }));
  assert.equal(other.code, 'conflict'); assert.equal(other.data.reason, 'idempotency_conflict'); assert.equal(other.data.accepted, false);
  assert.match(other.message, /新的幂等键/);
  for (const bad of ['短', '']) assert.equal(await code(gen('x', { idempotencyKey: bad })), 'bad_args', '空串也不能当成没给');
  assert.equal((await run('studio.job', { idempotencyKey })).job.id, a.job.id);
  const none = await run('studio.job', { idempotencyKey: 'never-used-key' });
  assert.equal(none.job, null); assert.ok(none.note);
  assert.equal(await code(run('studio.job', {})), 'bad_args');
  assert.equal(await code(run('studio.job', { id: a.job.id, idempotencyKey })), 'bad_args');
  assert.equal(runs, before + 1, '被拒的与查询都没有请求上游');
});

test('幂等键命中已失败的原任务：报错写明要重新生成须换键，不会再次提交', async () => {
  const instant = OR.run; let n = 0;
  OR.run = async () => { n++; throw new Error('上游拒绝'); };
  try {
    const idempotencyKey = 'agent-order-0002';
    await caught(gen('会失败', { idempotencyKey, wait: true }));
    const e = await caught(gen('会失败', { idempotencyKey, wait: true }));
    assert.equal(e.data.replayed, true); assert.match(e.hint, /新的幂等键/);
    assert.match((await gen('会失败', { idempotencyKey })).note, /新的幂等键/);
    assert.equal(n, 1);
  } finally { OR.run = instant; }
});

test('studio.jobs 翻页：limit / cursor 接着取、不重复；按种类与状态过滤；与 active 同用报 bad_args', async () => {
  const p1 = await run('studio.jobs', { limit: 2 });
  assert.equal(p1.jobs.length, 2); assert.ok(p1.cursor);
  const p2 = await run('studio.jobs', { limit: 2, cursor: p1.cursor });
  assert.ok(p2.jobs.length && !p2.jobs.some((j) => p1.jobs.some((x) => x.id === j.id)));
  const failed = await run('studio.jobs', { state: 'error', kind: 'image' });
  assert.ok(failed.jobs.length && failed.jobs.every((j) => j.state === 'error'));
  assert.equal(failed.cursor, null);
  assert.equal('cursor' in await run('studio.jobs'), false, '不带参数的形状不变');
  assert.equal(await code(run('studio.jobs', { active: true, limit: 2 })), 'bad_args');
  assert.equal(await code(run('studio.jobs', { state: 'waiting' })), 'bad_args');
});

test('media.settings：并发与排队各项带取值范围，说明里写明三者关系', async () => {
  const { settings: list } = await run('media.settings');
  for (const [key, min, max] of [['maxActive', 1, 64], ['memberMaxActive', 1, 64], ['maxImage', 0, 64], ['maxVideo', 0, 64], ['maxSpeech', 0, 64], ['maxMusic', 0, 64], ['maxQueued', 0, 200]]) {
    const it = list.find((x) => x.key === key);
    assert.deepEqual([it.type, it.min, it.max], ['int', min, max], key);
    assert.ok(getOp('media.settings').desc.includes(key), key);
  }
});

test('studio.models：语音模型的音色读不到时仍返回模型卡，并说明原因', async () => {
  const p = P.createProvider({
    preset: 'openai', dialect: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: SECRET, autoSync: false,
    models: [{ id: 'demo/tts', kind: 'speech', source: 'manual' }],
  }, 'admin');
  const AI = adapterFor('openai'), had = AI.voices;
  AI.voices = async () => { throw new Error('音色接口不可用'); };
  try {
    const r = await run('studio.models', { key: p.id + '/demo/tts' });
    assert.equal(r.model.kind, 'speech');
    assert.equal('voices' in r, false);
    assert.match(r.voicesError, /音色接口不可用/);
  } finally {
    AI.voices = had;
    P.deleteProvider(p.id, 'admin');
  }
});
