// 后台会话：agent 或插件开的、不打扰用户的会话。不进默认列表、完成不通知，但「后台」分组里查得到；
// 用户本人在里面发话就转为普通会话，agent 与自动续跑发的不算。连假 agy 进程走真实 HTTP 路由。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-background-'));
const dir = (...p) => { const d = path.join(tmp, ...p); mkdirSync(d, { recursive: true }); return d; };
const MASTER = 'agy-background-master-token-0123456789';
const dataRoot = dir('data'), usersRoot = dir('users'), vaultDir = dir('vault'), agyData = dir('home', '.gemini', 'antigravity-cli');
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dataRoot, BRIDGE_USERS_ROOT: usersRoot, VAULT_PATH: vaultDir, CLAUDE_CONFIG_DIR: dir('claude-config'),
  AGY_BIN: path.join(HERE, 'testing', 'fake-acp-agent.mjs'), AGY_NO_WARMUP: '1', AGY_HOME_DIR: path.join(tmp, 'home'), AGY_APP_DATA_DIR: agyData,
  AGY_STANDALONE_ROOT: path.join(tmp, 'standalone'), FAKE_ACP_STATE_FILE: path.join(tmp, 'fake-acp-state.json'),
  BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_MODULES_SKIP: 'studio,codex,dimensio',
});
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({ port: 18996, token: MASTER, vaultPath: vaultDir, usersRoot, features: { multiUser: true } }));

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerAuthRoutes } = await import('@bridge/core/routes/auth.mjs');
const { registerChatRoutes } = await import('@bridge/core/routes/chat.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify, contextFor } = await import('@bridge/core/runtime/identity.mjs');
const { setEffectiveToken } = await import('@bridge/core/runtime/user-only.mjs');
const users = await import('@bridge/core/users.mjs');
const { setInternalRouter } = await import('@bridge/core/agent-api/internal.mjs');
const { callOp } = await import('@bridge/core/agent-api/registry.mjs');
await import('@bridge/core/agent-api/ops/index.mjs');
const { getLiveGens } = await import('@bridge/core/runtime/gen.mjs');
const { recentNotices, _resetNotices } = await import('@bridge/core/runtime/notices.mjs');
const { busSubscribe } = await import('@bridge/core/runtime/bus.mjs');
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('./acp/index.mjs');
const { getSessionMeta } = await import('./sessions.mjs');
const { setAgyBackground } = await import('./background-session.mjs');
const { agyGenKey, agyLive } = await import('./presence.mjs');
const { runAgyChat } = await import('./agents/agy.mjs');
const { agyCollabDriver } = await import('./collab.mjs');
const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');

setAcpClientForTest(new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd'), logFile: null, env: { ...process.env } }));

const auth = createAuth(MASTER, false, { isAdminSession: (t, g) => users.isAdminSession(t, g), isUserSession: (t) => !!users.getSession(t) });
setEffectiveToken(auth.effectiveToken);
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
registerAuthRoutes(router, { ...auth, adminGen: auth.gen, identify });
registerChatRoutes(router, { authOk: auth.authOk, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });
setInternalRouter(router);
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
server.unref();
const BASE = `http://127.0.0.1:${server.address().port}`;
const headersOf = (tok) => ({ authorization: `Bearer ${tok}`, 'content-type': 'application/json', connection: 'close' });
const H = headersOf(MASTER);

const identity = { kind: 'admin', user: null };
const admin = contextFor(identity);
const key = agyGenKey(admin.key || 'admin');
const op = (name, args = {}) => callOp(admin, name, { agent: 'agy', ...args }, { via: 'http', identity });
const meta = (sid) => getSessionMeta(admin.agyDir, sid);
const until = async (fn, what) => { const end = Date.now() + 15000; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('等不到：' + what); await new Promise((r) => setTimeout(r, 25)); } };
const idle = () => until(() => !getLiveGens(key).length, '收尾');
const list = async (qs = '', headers = H) => (await fetch(`${BASE}/api/agy/sessions${qs}`, { headers })).json();
const ids = (r) => r.sessions.map((s) => s.sessionId);
const post = async (url, body, headers = H) => { const r = await fetch(BASE + url, { method: 'POST', headers, body: JSON.stringify(body) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {} return { status: r.status, text, json }; };
const say = (body, headers = H) => post('/api/chat', { agent: 'agy', ...body }, headers);
const openBackground = async (message = '整理日报', o = {}) => { const r = await op('chat.send', { message, background: true, wait: 20, ...o }); return r; };

after(async () => {
  await shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  // users.mjs 对 usersRoot/_system 挂了 fs.watch：只清内容、留空壳（同 routes.test.mjs 的原因）
  for (const top of readdirSync(tmp)) if (top !== 'users') { try { rmSync(path.join(tmp, top), { recursive: true, force: true }); } catch {} }
});

test('后台会话：默认列表里没有、计数里有、单独取得到，完成不推通知', async () => {
  _resetNotices();
  const seen = [];
  const off = busSubscribe(admin.key, { write: (s) => { const e = JSON.parse(s.slice('data: '.length)); if (e.type === 'agy.run') seen.push(e); }, end() {} });
  const r = await openBackground();
  await idle();
  off?.();
  assert.equal(r.status, 'done', JSON.stringify(r));
  assert.equal(r.background, true);
  assert.equal(meta(r.sessionId).background, true);
  assert.ok(seen.length && seen.every((e) => e.background === true), '在跑事件带标记：' + JSON.stringify(seen));
  assert.equal(recentNotices(admin.key).length, 0, '完成不通知');

  const main = await list();
  assert.ok(!ids(main).includes(r.sessionId));
  assert.equal(main.backgroundCount, 1);
  const bg = await list('?background=1');
  assert.deepEqual(ids(bg), [r.sessionId]);
  assert.equal(bg.sessions[0].background, true);

  assert.ok(!(await op('sessions.list')).sessions.some((s) => s.id === r.sessionId));
  assert.deepEqual((await op('sessions.list', { background: true })).sessions.map((s) => [s.id, s.background]), [[r.sessionId, true]]);
  const hit = (await op('sessions.search', { q: '整理日报' })).results.find((s) => s.id === r.sessionId);
  assert.equal(hit?.background, true, '搜索照常搜得到');
});

test('普通会话不受影响：照常进列表、照常通知；网络请求自己写 background 不生效', async () => {
  _resetNotices();
  const r = await say({ message: '普通的一句', background: true });
  const sid = /"sessionId":"([0-9a-f-]{36})"/.exec(r.text)[1];
  await idle();
  assert.equal(meta(sid).background, undefined);
  assert.ok(ids(await list()).includes(sid));
  assert.equal(recentNotices(admin.key).filter((n) => n.sessionId === sid && n.kind === 'done').length, 1);
});

test('agent、agent 密钥、自动续跑、服务端自己的后续轮再发话：仍在后台', async () => {
  const { sessionId: sid } = await openBackground('盯着构建');
  const again = await op('chat.send', { sessionId: sid, message: '接着看', background: true, wait: 20 });
  assert.equal(again.background, false);
  assert.match(again.note, /background/);
  assert.equal((await op('chat.send', { sessionId: sid, message: '再看', wait: 20 })).background, undefined, '没传就不提');
  assert.equal(meta(sid).background, true);

  const k = users.createAgentKey({ admin: true, gen: auth.gen }, { label: '外部程序' });
  assert.equal((await say({ sessionId: sid, message: '外部程序发的' }, headersOf(k.token))).status, 200);
  await idle();
  assert.equal(meta(sid).background, true, 'agent 密钥不是用户本人');

  for (const f of ['limitResume', 'restartResume', 'netResume']) { await say({ sessionId: sid, message: '继续', [f]: true }); await idle(); }
  assert.equal(meta(sid).background, true, '自动续跑不是用户发话');

  _resetNotices();
  await runAgyChat(null, null, { message: '后台完成', sessionId: sid, cwd: meta(sid).cwd, internalWake: true, ctx: admin });
  await idle();
  assert.equal(meta(sid).background, true);
  assert.equal(recentNotices(admin.key).length, 0);
});

test('用户本人发话：转为普通会话，这一轮照常通知；插话与排队同样', async () => {
  const { sessionId: sid } = await openBackground('写周报');
  _resetNotices();
  await say({ sessionId: sid, message: '我来接着说' });
  await idle();
  assert.equal(meta(sid).background, undefined);
  assert.ok(ids(await list()).includes(sid));
  assert.equal(recentNotices(admin.key).filter((n) => n.kind === 'done').length, 1);

  for (const how of ['steer', 'queue']) {
    const r = await openBackground('[SLOW] [SLOW_LONG]', { wait: 0 });
    assert.equal(r.background, true);
    const said = await say({ sessionId: r.sessionId, message: '补一句', [how]: true });
    assert.equal(said.status, 200, said.text);
    assert.equal(meta(r.sessionId).background, undefined, how);
    await post('/api/agy/stop', { sessionId: r.sessionId, clearQueue: true });
    for (const g of getLiveGens(key)) g.abort.abort();
    await idle();
  }
});

test('被拒的发话不改标记：会话正在跑又没说排队', async () => {
  const r = await openBackground('[SLOW] [SLOW_LONG]', { wait: 0 });
  assert.equal((await say({ sessionId: r.sessionId, message: '撞上了' })).status, 409);
  assert.equal(meta(r.sessionId).background, true);
  for (const g of getLiveGens(key)) g.abort.abort();
  await idle();
});

test('等审批时回到主列表并通知，答完再回后台', async () => {
  _resetNotices();
  const r = await openBackground('[PERM] 跑个命令', { wait: 10 });
  assert.equal(r.status, 'needs_input', JSON.stringify(r));
  const during = await list();
  assert.equal(during.sessions.find((s) => s.sessionId === r.sessionId)?.background, true);
  assert.ok(!ids(await list('?background=1')).includes(r.sessionId), '同一个会话不在两处各出一次');
  assert.equal(recentNotices(admin.key).filter((n) => n.kind === 'permission').length, 1);
  assert.equal(agyLive(admin).runs.find((x) => x.sessionId === r.sessionId)?.background, true);
  await op('chat.answer', { id: r.pending[0].id, decision: 'deny' });
  await idle();
  assert.ok(!ids(await list()).includes(r.sessionId));
  assert.ok(ids(await list('?background=1')).includes(r.sessionId));
});

test('归档优先：已归档的后台会话只在归档里，恢复后回到后台', async () => {
  const { sessionId: sid } = await openBackground('存档用');
  const before = (await list()).backgroundCount;
  assert.equal((await post('/api/agy/session/delete', { id: sid })).status, 200);
  const main = await list();
  assert.equal(main.backgroundCount, before - 1);
  assert.ok(!ids(await list('?background=1')).includes(sid));
  assert.ok(ids(await list('?includeHidden=1')).includes(sid));
  await post('/api/agy/session/restore', { id: sid });
  assert.ok(ids(await list('?background=1')).includes(sid));
});

test('取消后台：会话回到列表；参数不全、会话不存在各有答复', async () => {
  const { sessionId: sid } = await openBackground('取消我');
  const at = meta(sid).updatedAt;
  const r = await post('/api/agy/session/background', { id: sid, background: false });
  assert.deepEqual([r.status, r.json?.background], [200, false], r.text);
  assert.ok(ids(await list()).includes(sid));
  assert.equal(meta(sid).updatedAt, at, '不算一次活动');
  assert.equal((await post('/api/agy/session/background', { background: false })).status, 400);
  assert.equal((await post('/api/agy/session/background', { id: '11111111-2222-4333-8444-555555555555', background: false })).status, 404);
  assert.equal(setAgyBackground(admin, '11111111-2222-4333-8444-555555555555', true), null);
  assert.equal(meta('11111111-2222-4333-8444-555555555555'), null, '不凭空造记录');
});

test('用户关闭了后台会话：新开的是普通会话；已有的回到列表、照常通知、各处不带标记；重新打开恢复，期间本人发过话、收藏过的除外', async () => {
  const old = await openBackground('老的后台'), talked = await openBackground('期间聊过的'), starred = await openBackground('期间收藏的');
  const before = (await list()).backgroundCount;
  const seen = [];
  const off = busSubscribe(admin.key, { write: (s) => { const e = JSON.parse(s.slice('data: '.length)); if (/^agy\.(run|sessions)$/.test(e.type)) seen.push(e); }, end() {} });
  _resetNotices();
  setClaudeSettings(admin, { backgroundSessions: false });
  try {
    assert.ok(seen.some((e) => e.type === 'agy.sessions'), '侧栏当场重取');
    const hit = (await op('sessions.search', { q: '老的后台' })).results.find((s) => s.id === old.sessionId);
    assert.ok(hit && !('background' in hit), JSON.stringify(hit));
    const fresh = await openBackground('关着时开的');
    await idle();
    assert.deepEqual([fresh.status, fresh.background], ['done', false]);
    assert.match(fresh.note, /用户关闭了后台会话/);
    assert.equal(meta(fresh.sessionId).background, undefined, '标记没记上');

    await op('chat.send', { sessionId: old.sessionId, message: '再跑一次', wait: 20 });
    await idle();
    assert.deepEqual(recentNotices(admin.key).filter((n) => n.kind === 'done').map((n) => n.sessionId).sort(), [fresh.sessionId, old.sessionId].sort());
    assert.ok(seen.filter((e) => e.type === 'agy.run').every((e) => !('background' in e)));

    const main = await list();
    assert.ok([old, talked, fresh].every((r) => ids(main).includes(r.sessionId)));
    assert.deepEqual([main.sessions.some((s) => 'background' in s), 'backgroundCount' in main], [false, false]);
    assert.deepEqual(ids(await list('?background=1')), []);
    const viaOp = await op('sessions.list', { limit: 200 });
    assert.deepEqual(['backgroundCount' in viaOp, viaOp.sessions.some((s) => 'background' in s)], [false, false]);
    assert.equal(setAgyBackground(admin, fresh.sessionId, true), false);
    assert.equal(meta(fresh.sessionId).background, undefined);

    const r = await op('chat.send', { sessionId: old.sessionId, message: '[PERM] 跑个命令', wait: 10 });
    assert.equal(recentNotices(admin.key).filter((n) => n.kind === 'permission').length, 1, '等审批照常通知');
    assert.equal('background' in agyLive(admin).runs.find((x) => x.sessionId === old.sessionId), false);
    await op('chat.answer', { id: r.pending[0].id, decision: 'deny' });
    await idle();

    await say({ sessionId: talked.sessionId, message: '我来接着说' });
    await idle();
    assert.equal((await post('/api/agy/session/favorite', { id: starred.sessionId, favorite: true })).status, 200);
    assert.equal((await post('/api/agy/session/favorite', { id: old.sessionId, favorite: false })).status, 200);
    await callOp(admin, 'api.call', { method: 'POST', path: '/api/agy/session/favorite', body: { id: old.sessionId, favorite: true } }, { via: 'http', identity });
    assert.equal(meta(old.sessionId).favorite, true);
    assert.deepEqual([old, talked, starred].map((x) => meta(x.sessionId).background), [true, undefined, undefined], '标记留着；本人发过话、收藏过的清掉，助手收藏的不算');
  } finally { off?.(); setClaudeSettings(admin, { backgroundSessions: true }); }
  const back = await list();
  assert.equal(back.backgroundCount, before - 2);
  assert.deepEqual([old, talked, starred].map((x) => ids(back).includes(x.sessionId)), [false, true, true]);
});

test('后台会话派出的会话也开在后台：从第一个事件起就带标记，做完不通知；驱动答得出它在不在后台', async () => {
  _resetNotices();
  const seen = [];
  const off = busSubscribe(admin.key, { write: (s) => { const e = JSON.parse(s.slice('data: '.length)); if (e.type === 'agy.run') seen.push(e); }, end() {} });
  const kid = (quiet) => agyCollabDriver.spawn(admin, {
    callId: 'call_0000000a', text: '整理日报', title: '子会话', cwd: vaultDir, parent: { agent: 'claude', sid: 'aaaaaaaa-0000-4000-8000-000000000001' },
    family: { origin: { kind: 'spawn', from: ['aaaaaaaa-0000-4000-8000-000000000001'] } }, ackMs: 10_000, quiet, onSession() {}, onFail() {},
  });
  const a = await kid(true);
  await idle();
  assert.equal(meta(a.id).background, true);
  assert.ok(seen.length && seen.every((e) => e.background === true), JSON.stringify(seen));
  assert.equal(recentNotices(admin.key).filter((n) => n.sessionId === a.id).length, 0);
  assert.equal(agyCollabDriver.inBackground(admin, a.id), true);
  const b = await kid(false);
  await idle();
  off?.();
  assert.equal(!!meta(b.id).background, false);
  assert.equal(agyCollabDriver.inBackground(admin, b.id), false);
  setClaudeSettings(admin, { backgroundSessions: false });
  try { assert.equal(agyCollabDriver.inBackground(admin, a.id), false, '用户关闭了后台会话'); }
  finally { setClaudeSettings(admin, { backgroundSessions: true }); }
});

test('成员看不到、也改不了别人的后台会话', async () => {
  const { setTenantClientFactoryForTest } = await import('./tenants.mjs');
  setTenantClientFactoryForTest((o) => new AcpClient({ ...o, logFile: null, env: { ...process.env, FAKE_ACP_STATE_FILE: path.join(tmp, 'tenant-state.json') } }));
  await users.createUser('bg_member', 'password123', 'pro');
  users.setAgents('bg_member', ['claude', 'agy']);
  const M = headersOf(users.createSession(users.accountIdOf('bg_member')));
  const { sessionId: sid } = await openBackground('主机的后台');
  const theirs = await list('?background=1', M);
  assert.deepEqual([ids(theirs), theirs.backgroundCount], [[], 0]);
  assert.equal((await post('/api/agy/session/background', { id: sid, background: false }, M)).status, 404);
  assert.equal(meta(sid).background, true);
});
