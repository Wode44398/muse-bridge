// studio_config.* 操作（ops/studio-config.mjs）：模型中心的开关关着时整组 forbidden；开着时看 / 写 / 预演 / 试跑走真的 /api/studio/* 路由；
// 托管服务还没有的模型先在模型中心加好再写配置。上游一律 mock 全局 fetch。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-cfg-ops-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio';
mkdirSync(path.join(tmp, 'vault'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 18995, token: 'test-token-not-real', vaultPath: path.join(tmp, 'vault'), usersRoot: path.join(tmp, 'users'), features: { multiUser: true } }, null, 2));

await (await import('../modules/registry.mjs')).loadModules();
const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { setInternalRouter } = await import('./internal.mjs');
const { callOp, getOp, catalog, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');
const S = await import('./ops/studio.mjs');
const { registerStudioApi } = await import('../../modules/studio/server/routes/api.mjs');
const P = await import('../../modules/studio/server/providers.mjs');
const H = await import('../runtime/model-hub/registry.mjs');
const { RECIPE_EXAMPLES } = await import('../../modules/studio/server/recipe/examples.mjs');

const identify = (req) => req[INTERNAL_IDENTITY] || { kind: 'none' };
const router = createRouter();
registerStudioApi(router, { identify });
setInternalRouter(router);
H._resetHubForTests(path.join(tmp, 'model-hub'));

const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
const env = { via: 'http', identity: adminId, origin: 'https://bridge.test' };
const run = (op, args = {}) => callOp(admin, op, args, env);
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e && e.stack)); return e.code + ':' + e.message; } };
S.studioPoll.ms = 10;

const KEY = 'sk-relay-ops-0123456789';
const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => handler(String(url), init);
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const prov = P.createProvider({ name: '中转', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://relay.example/v1', apiKey: KEY, autoSync: false, models: [{ id: 'gpt-image-2', kind: 'image' }] }, 'admin');
const NAMES = ['studio_config.get', 'studio_config.set', 'studio_config.preview', 'studio_config.trial'];

test('登记：四个操作在、都要 agent:studio；写入与试跑是 danger，看与预演只读', () => {
  for (const n of NAMES) assert.ok(getOp(n)?.need.includes('agent:studio'), n);
  assert.deepEqual(NAMES.map((n) => getOp(n).access), ['read', 'danger', 'read', 'danger']);
  assert.equal(getOp('studio_config.trial').slow, true);
});

test('开关 12-13 起默认开；用户关掉后整组 forbidden，并告诉 agent 去模型中心 / 经 api.call 打开；目录里标不可用', async () => {
  assert.equal(H.hubPrefs().agentMediaConfig, true, '默认开');
  H.setHubPrefs({ agentMediaConfig: false });
  try {
    for (const n of NAMES) assert.match(await code(run(n, { model: `${prov.id}/gpt-image-2`, over: null })), /^forbidden:.*模型中心.*api\.call/);
    assert.ok(catalog(admin).filter((o) => o.group === 'studio_config').every((o) => !o.available));
  } finally { H.setHubPrefs({ agentMediaConfig: true }); }
  assert.throws(() => H.setHubPrefs({ nope: true }), /没有这个开关/);
});

test('开着：看配置（没配方时带示例）→ 预演 → 写覆盖与配方 → 试跑带 trace，记录里没有 Key', async () => {
  H.setHubPrefs({ agentMediaConfig: true });
  const key = `${prov.id}/gpt-image-2`;
  const g = await run('studio_config.get', { model: key });
  assert.equal(g.config.exists, true);
  assert.ok(g.config.examples.length >= 3);
  assert.match(await code(run('studio_config.set', { model: key })), /^bad_args/);
  const recipe = RECIPE_EXAMPLES.find((x) => x.id === 'sync-image').recipe;
  const pv = await run('studio_config.preview', { model: key, recipe, prompt: '猫', params: { quality: 'low' } });
  assert.equal(pv.request.submit.url, 'https://relay.example/v1/images/generations');
  assert.equal(pv.params.quality, 'low');
  assert.ok(!JSON.stringify(pv).includes(KEY));
  const s = await run('studio_config.set', { model: key, recipe, over: { defaults: { quality: 'medium' } } });
  assert.equal(s.config.effective.paramSource, 'recipe');
  assert.equal(s.config.examples, undefined, '写入的回执不带示例');
  await withFetch(() => jsonRes({ data: [{ b64_json: PNG.toString('base64') }], echo: KEY }), async () => {
    const t = await run('studio_config.trial', { model: key, prompt: '猫' });
    assert.equal(t.state, 'done', t.error);
    assert.equal(t.trace[0].step, '提交');
    assert.equal(JSON.parse(t.trace[0].request.body).quality, 'medium');
    assert.equal(t.results.length, 1);
    assert.ok(!JSON.stringify(t).includes(KEY));
  });
});

test('满载时试跑：报 busy 并带重试秒数，与 studio.generate 一样；不报成次数用完', async () => {
  const { setStudioHostSettings } = await import('../runtime/studio-settings.mjs');
  const jobs = await import('../../modules/studio/server/jobs.mjs');
  const model = `${prov.id}/gpt-image-2`;
  setStudioHostSettings({ maxActive: 1 });
  try {
    await withFetch(() => new Promise(() => {}), async () => {
      const { job } = jobs.startJob(admin, { kind: 'image', key: model, prompt: '占位' });
      const e = await run('studio_config.trial', { model, prompt: '试跑' }).catch((x) => x);
      assert.deepEqual([e.code, e.data?.accepted], ['busy', false]);
      assert.ok(e.data.retryAfter > 0);
      assert.match(e.hint, /未受理.*秒后可重试/);
      jobs.cancelJob('admin', job.id);
    });
  } finally { setStudioHostSettings({ maxActive: null }); }
});

test('托管服务还没有这个模型：set 走模型中心去加，不绕过它直接往 Studio 里加', async () => {
  H.setHubPrefs({ agentMediaConfig: true });
  // 直接在 Studio 注册表里打托管标（真的托管要整套模型中心同步）
  const hubbed = P.createProvider({ name: '托管', preset: 'openai-compat', dialect: 'openai', baseUrl: 'https://hub.example/v1', models: [] }, 'admin');
  const rec = P.getProvider(hubbed.id, 'admin');
  rec.managedBy = 'hub'; rec.hubRef = 'h-0000beef';
  const r = await code(run('studio_config.set', { model: `${hubbed.id}/vid-x`, kind: 'video', recipe: RECIPE_EXAMPLES[0].recipe }));
  // 模型中心里没有 h-0000beef 这个服务：照实报「在模型中心添加没成」，不会绕过去直接在 Studio 加
  assert.match(r, /^failed:在模型中心添加这个模型没成/);
  assert.equal(P.getProvider(hubbed.id, 'admin').models.length, 0);
});

// GitHub #8：模型中心里加的自定义媒体网关（接口类型选 Gemini，地址认不出 = OpenAI 兼容），「音乐」栏的 lyria 以前「暂不支持」，
// studio_config.preview 能通、set 却报「这个服务的媒体接口做不了音乐」。现在网关收得下音乐、照配方调。
test('自定义媒体网关的音乐模型（#8）：模型中心视图能加音乐；set 带配方加进去、Studio 音乐目录列得出', async () => {
  H.setHubPrefs({ agentMediaConfig: true });
  const { service } = H.createHubFromDetect({
    kind: 'gemini', baseUrl: 'http://127.0.0.1:8317', key: 'gw-ops-key-0123456789',
    catalog: [{ id: 'img-gw', kind: 'image' }, { id: 'lyria-3.5', kind: 'music' }, { id: 'lyria-3-pro', kind: 'music' }],
    assign: [{ id: 'img-gw', agents: ['studio'] }],
  });
  assert.ok(service.media?.kinds.includes('music'), '服务视图的媒体种类带音乐（前端「音乐」栏据此能勾）');
  const sp = P.hostProviders().find((x) => x.hubRef === service.id);
  assert.equal(sp.dialect, 'openai'); assert.equal(sp.preset, 'openai-compat');
  const MUSIC = { submit: { method: 'POST', path: '/v1beta/models/{{model}}:generateContent', body: { contents: [{ parts: [{ text: '{{prompt}}' }] }] } }, result: { binary: true, mime: 'audio/mpeg' } };
  const pv = await run('studio_config.preview', { model: `${sp.id}/lyria-3.5`, kind: 'music', recipe: MUSIC, prompt: '钢琴' });
  assert.equal(pv.request.submit.url, 'http://127.0.0.1:8317/v1beta/models/lyria-3.5:generateContent');
  const r = await run('studio_config.set', { model: `${sp.id}/lyria-3.5`, kind: 'music', recipe: MUSIC });
  assert.equal(r.added, true);
  assert.equal(r.config.kind, 'music');
  assert.ok(P.getProvider(sp.id, 'admin').models.some((m) => m.id === 'lyria-3.5' && m.kind === 'music'));
  // Studio 的音乐目录（agent 的 studio.models）列得出
  const g = await run('studio.models', { kind: 'music' });
  assert.ok(JSON.stringify(g).includes(`${sp.id}/lyria-3.5`), 'Studio 音乐目录列得出');
  // 没配方的音乐模型也能在模型中心勾给 Media Studio（真调时才要配方）
  const a = H.assignHubModels(service.id, [{ id: 'lyria-3-pro', agents: ['studio'] }]);
  assert.deepEqual(a.warnings, []);
  assert.ok(P.getProvider(sp.id, 'admin').models.some((m) => m.id === 'lyria-3-pro'));
});

test('成员：托管服务在他自己那份模型中心里，set 加的模型也进他那一份，主机的不动', async () => {
  const users = await import('../users.mjs'), { userIdentity } = await import('../runtime/identity.mjs'), { memberHub } = await import('../runtime/model-hub/members.mjs');
  const { _forceBoxForTest } = await import('../runtime/member-box.mjs');
  await users.createUser('alice', 'pw-alice-123', 'user'); users.setAgents('alice', ['claude', 'studio']);
  const id = userIdentity('alice'), ctx = contextFor(id), hub = memberHub(ctx.key), host = H.listHubServices().map((s) => s.models.length);
  _forceBoxForTest(true);
  try {
    const { service } = hub.createHubFromDetect({ kind: 'openai', baseUrl: 'http://8.8.8.8/v1', key: 'k-alice-0001', catalog: [{ id: 'img-a', kind: 'image' }], assign: [{ id: 'img-a', agents: ['studio'] }] });
    const r = await callOp(ctx, 'studio_config.set', { model: `${service.media.providerId}/img-b`, kind: 'image', over: { extra: { watermark: false } } }, { ...env, identity: id });
    assert.equal(r.added, true);
    assert.deepEqual(hub.getHubService(service.id).models.map((m) => m.id).sort(), ['img-a', 'img-b']);
    assert.deepEqual(H.listHubServices().map((s) => s.models.length), host);
  } finally { _forceBoxForTest(false); }
});
