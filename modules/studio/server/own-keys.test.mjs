// 成员自己填的媒体服务（核心 runtime/own-keys.mjs）：花自己 Key 的不占服主的额度、作品记着花的是谁的；
// 服主停用后哪条路都取不到 Key，重新打开就恢复；管理员代他发的用不了。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'studio-own-keys-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'codex,dimensio,agy';
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), vaultPath: path.join(root, 'vault'), usersRoot: path.join(root, 'users'), features: { multiUser: true } }));

await (await import('@bridge/core/modules/registry.mjs')).loadModules();
const P = await import('./providers.mjs');
const jobs = await import('./jobs.mjs');
const studio = await import('./index.mjs');
const { catalog } = await import('./catalog.mjs');
const { adapterFor } = await import('./adapters/index.mjs');
const { makeAdapter } = await import('./mcp/media-phone.mjs');
const { trial, writeConfig } = await import('./model-config/index.mjs');
const media = await import('@bridge/core/vertex-media.mjs');
const { summarizeSidecar } = await import('@bridge/core/runtime/usage-stats/studio.mjs');
const { contextFor, userIdentity } = await import('@bridge/core/runtime/identity.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
const users = await import('@bridge/core/users.mjs');
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const used = [];
adapterFor('openai').run = async (_req, _provider, ctx) => { used.push(ctx.secret.key); return { assets: [{ bytes: PNG, mime: 'image/png' }] }; };

await users.createUser('bob', 'password123', 'user'); users.setAgents('bob', ['claude', 'studio']);
const uid = users.accountId(users.getUser('bob')), B = 'u:' + uid;
const bob = () => contextFor(userIdentity(uid)), byAdmin = () => contextFor({ ...userIdentity(uid), actor: 'admin' });
const service = (owner, name, key, shared = false) => P.createProvider({ dialect: 'openai', preset: 'openai-compat', name, baseUrl: 'http://8.8.8.8/v1', apiKey: key, shared, retries: 0, models: [{ id: 'img', kind: 'image' }] }, owner).id + '/img';
const own = service(B, '我的', 'k-bob-0001'), lent = service('admin', '服主的', 'k-host-0001', true);
const make = async (ctx, key) => { const { done } = jobs.startJob(ctx, { kind: 'image', key, prompt: 'x' }); return done; };
const today = () => users.usageWindow(uid).today.media || 0;
const keys = (o) => catalog(o).kinds.image.groups.flatMap((g) => g.models.map((m) => m.key)).sort();

test('花自己 Key 的不看服主开没开放、也不计次；花服主的照旧。作品记着花的是谁的，用量页据此分两边', async () => {
  const a = await make(bob(), own);
  assert.equal(a.state, 'done', a.error);
  assert.throws(() => jobs.startJob(bob(), { kind: 'image', key: lent, prompt: 'x' }), (e) => e.status === 429 && /未开放/.test(e.title));
  assert.equal(today(), 0);
  setPolicy({ member: { media: true } });
  const b = await make(bob(), lent);
  assert.deepEqual([today(), used.splice(0)], [1, ['k-bob-0001', 'k-host-0001']]);
  const side = (r) => summarizeSidecar(media.get(r.result[0].id, bob().media)).m[0][5];
  assert.deepEqual([side(a), side(b)], ['o', 's']);
  setPolicy({ member: { media: false } });
});

test('Claude 的出图工具同一个规矩：服主没开放媒体，自己有服务的成员照样有工具，花自己的不计次', async () => {
  assert.ok(studio.claude.mcp(bob()).media);
  assert.deepEqual(studio.claude.mcp(byAdmin()).media ? 1 : 0, 1, '管理员代发的不受成员开关限制，照旧');
  const a = makeAdapter({ ctx: bob(), genKey: B, getGen: () => null });
  const n = today();
  const r = await a.generate('image', { kind: 'image', key: own, prompt: 'x' }, { id: a.newId(), onProgress() {} });
  assert.ok(r.file);
  await assert.rejects(a.generate('image', { kind: 'image', key: lent, prompt: 'x' }, { id: a.newId(), onProgress() {} }), /未开放图片/);
  assert.equal(today(), n);
  used.length = 0;
});

test('服主停用：目录、出图、试跑、配置都用不了自己的，Key 取不出来，能看见能删；重新打开就恢复', async () => {
  setPolicy({ member: { ownKeys: false, media: true } });
  assert.deepEqual(keys(B), [lent]);
  assert.throws(() => jobs.startJob(bob(), { kind: 'image', key: own, prompt: 'x' }), /管理员已停用成员自己的 API Key/);
  assert.throws(() => trial(bob(), B, { key: own, dry: true }), /已停用/);
  assert.throws(() => writeConfig(B, { key: own, over: null }), /已停用/);
  const p = P.getProvider(own.split('/')[0], B);
  assert.deepEqual([P.providerSecret(p).key, P.publicProvider(p).keyTail], ['', '0001']);
  const row = studio.hubFor(B).list().find((x) => x.id === p.id);
  assert.deepEqual([row.hasKey, row.keyTail], [true, '0001'], '停用不是「缺少 Key」');
  assert.equal((await make(bob(), lent)).state, 'done', '服主共享的照常');
  setPolicy({ member: { ownKeys: true, media: false } });
  assert.deepEqual(keys(B), [own, lent].sort());
  used.length = 0;
  assert.equal((await make(bob(), own)).state, 'done');
  assert.deepEqual(used.splice(0), ['k-bob-0001']);
});

test('管理员代发的那一轮里来调接口：服务列表是空的，测不了也删不了他的', async () => {
  const { registerStudioApi } = await import('./routes/api.mjs'), { identityOfCtx } = await import('@bridge/core/runtime/identity.mjs'), { Readable } = await import('node:stream');
  const routes = {};
  registerStudioApi({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; }, prefix() {} }, { identify: () => identityOfCtx(byAdmin()) });
  const call = (route, body = {}) => new Promise((resolve) => { let code = 0; routes[route](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {} }), { writeHead(c) { code = c; }, end(s) { resolve({ code, ...JSON.parse(s) }); } }, new URL('http://x/')); });
  const pid = own.split('/')[0], page = await call('GET /api/studio/providers');
  assert.deepEqual([page.providers, page.own.why], [[], 'proxy']);
  used.length = 0;
  assert.equal((await call('POST /api/studio/providers/test', { id: pid })).code, 403);
  await call('POST /api/studio/providers/delete', { id: pid });
  assert.deepEqual([used, !!P.getProvider(pid, B)], [[], true]);
});

test('管理员代发的只看得到服主共享的', () => {
  assert.deepEqual(keys(P.lookupOwner(byAdmin())), [lent]);
  assert.throws(() => jobs.startJob(byAdmin(), { kind: 'image', key: own, prompt: 'x' }), /仅限成员本人使用/);
  assert.equal(used.length, 0);
});

test('删号（数据归档也一样）：他的服务、Key、任务记录都没了，服主的不受影响', async () => {
  const { deleteAccount } = await import('@bridge/core/runtime/account-lifecycle.mjs');
  const { studioOwnerDir } = await import('@bridge/core/runtime/studio-settings.mjs');
  const { existsSync } = await import('node:fs');
  await make(bob(), own);
  assert.equal(existsSync(studioOwnerDir(B)), true);
  await deleteAccount('bob', { mode: 'archive' });
  await new Promise((r) => setTimeout(r, 700));   // 任务记录是攒半秒再写的：确认不会又冒出来
  assert.deepEqual([existsSync(studioOwnerDir(B)), P.getProvider(own.split('/')[0], B), P.hostProviders().length], [false, null, 1]);
});
