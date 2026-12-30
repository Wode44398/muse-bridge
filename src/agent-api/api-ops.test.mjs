// 通用接口 api.routes / api.get / api.call（12-13，维护者：「不要再有不能操作的 bridge 内容」）与 keys.create：
//   · api.routes 列出 /api 路由，带归属与登记它的代码位置（router.catalog 的 src）；q 多词全中才算、prefix 筛前缀；
//   · api.get / api.call 以调用者本人的身份走现成路由：路由自己的鉴权照常——成员调不到只给管理员的、管理员调得到；
//     非 2xx 不报错、原样回 status；只能调 /api/ 下的（规范化之后再判）；登录 / 登出不给；SSE 收够条数就返回；
//   · 主机管理员的进程内请求算控制台的管理员凭据（auth.mjs adminCredential），成员不算；
//   · keys.create 生成密钥，明文只在返回里出现一次，keys.list 里看得到这把。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-api-ops-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
mkdirSync(process.env.VAULT_PATH, { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: 'x'.repeat(32), features: { multiUser: true } }, null, 2));

const users = await import('../users.mjs');
const { INTERNAL_IDENTITY, contextFor } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { createAuth } = await import('../auth.mjs');
const { setInternalRouter, identityOfCtx } = await import('./internal.mjs');
const { callOp, OpError } = await import('./registry.mjs');
await import('./ops/index.mjs');

const auth = createAuth('y'.repeat(32), false, {});
const identify = (req) => req[INTERNAL_IDENTITY] || { kind: 'none' };
const router = createRouter();
const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
// 替身路由：一条只给管理员（照控制台的写法认 authOk），一条谁登录都行、回显请求，一条 SSE，一条回二进制，一条 500
router.on('GET', '/api/admin/demo', (req, res) => (auth.authOk(req) ? J(res, 200, { ok: true, users: ['a'] }) : J(res, 404, { error: 'not found' })));
router.on(['GET', 'POST'], '/api/echo', async (req, res, url) => {
  const who = identify(req);
  if (who.kind !== 'admin' && who.kind !== 'user') return J(res, 401, { error: 'unauthorized' });
  let raw = ''; for await (const c of req) raw += c;
  J(res, 200, { kind: who.kind, method: req.method, q: Object.fromEntries(url.searchParams), body: raw ? JSON.parse(raw) : null, actor: req.headers['x-bridge-actor'] || '' });
});
router.on('GET', '/api/stream-demo', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let i = 0;
  const t = setInterval(() => { res.write(`data: ${JSON.stringify({ n: ++i })}\n\n`); if (i >= 10) { clearInterval(t); res.end(); } }, 5);
  res.on('close', () => clearInterval(t));
});
router.on('GET', '/api/bin-demo', (req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])); });
router.on('POST', '/api/boom', (req, res) => J(res, 500, { error: '炸了' }));
router.on('POST', '/api/asks-first', () => new Promise(() => {}));   // 像在等用户点头：一直不回应
router.prefix('GET', '/api/pre/', (req, res) => J(res, 200, { ok: true }));
setInternalRouter(router);

const adminId = { kind: 'admin', user: null };
const admin = contextFor(adminId);
await users.createUser('apiops', 'pw-apiops-123', 'user');
const memberId = identityOfCtx(contextFor({ kind: 'user', user: users.getUser('apiops').id || 'apiops' }));
const member = contextFor(memberId);
const env = (identity, extra = {}) => ({ via: 'mcp', identity, origin: 'https://bridge.example', ...extra });
const run = (ctx, id, op, args = {}, extra) => callOp(ctx, op, args, env(id, extra));
const code = async (p) => { try { await p; return 'ok'; } catch (e) { assert.ok(e instanceof OpError, String(e)); return e.code; } };

test('api.routes：列出 /api 路由，带归属与登记位置；q 多词全中、prefix 筛前缀；前缀路由标 prefix', async () => {
  const all = await run(admin, adminId, 'api.routes');
  const demo = all.routes.find((r) => r.path === '/api/admin/demo');
  assert.ok(demo, '替身路由在目录里');
  assert.deepEqual(demo.methods, ['GET']);
  assert.equal(demo.group, '服务器管理');
  assert.match(demo.src, /api-ops\.test\.mjs:\d+$/, 'src 指到登记它的那一行');
  assert.ok(all.routes.find((r) => r.path === '/api/pre/' && r.prefix === true));
  assert.ok(all.routes.every((r) => r.path.startsWith('/api/')));
  const q = await run(admin, adminId, 'api.routes', { q: 'stream demo' });
  assert.deepEqual(q.routes.map((r) => r.path), ['/api/stream-demo']);
  const p = await run(admin, adminId, 'api.routes', { prefix: '/api/admin/' });
  assert.deepEqual(p.routes.map((r) => r.path), ['/api/admin/demo']);
  const lim = await run(admin, adminId, 'api.routes', { limit: 1 });
  assert.equal(lim.routes.length, 1);
  assert.equal(lim.more, lim.total - 1);
});

test('api.get / api.call：以调用者本人的身份走现成路由；查询串合并、body 按 JSON 发；成员是成员', async () => {
  const g = await run(member, memberId, 'api.get', { path: '/api/echo?a=1', query: { b: 2, o: { x: 1 } } });
  assert.equal(g.status, 200);
  assert.equal(g.ok, true);
  assert.equal(g.json.kind, 'user');
  assert.deepEqual(g.json.q, { a: '1', b: '2', o: '{"x":1}' });
  const c = await run(admin, adminId, 'api.call', { path: '/api/echo', body: { hello: '世界' } });
  assert.equal(c.json.kind, 'admin');
  assert.equal(c.json.method, 'POST');
  assert.deepEqual(c.json.body, { hello: '世界' });
});

test('控制台：主机管理员的进程内请求算管理员凭据，成员不算（路由回 404 原样给出，不报错）', async () => {
  const a = await run(admin, adminId, 'api.get', { path: '/api/admin/demo' });
  assert.equal(a.status, 200);
  assert.deepEqual(a.json.users, ['a']);
  const m = await run(member, memberId, 'api.get', { path: '/api/admin/demo' });
  assert.equal(m.status, 404);
  assert.equal(m.ok, false);
  // 网络来的请求（没有 INTERNAL_IDENTITY）照旧要凭据
  assert.equal(auth.authOk({ headers: {} }), false);
  assert.equal(auth.authOk({ headers: {}, [INTERNAL_IDENTITY]: { kind: 'user', user: 'u1' } }), false);
  assert.equal(auth.authOk({ headers: {}, [INTERNAL_IDENTITY]: { kind: 'admin', user: null } }), true);
});

test('只能调 /api/ 下的：规范化后跳出去的、非 / 开头的、登录登出一律 bad_args', async () => {
  assert.equal(await code(run(admin, adminId, 'api.get', { path: '/api/../agent/v1/whoami' })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'api.get', { path: 'api/echo' })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'api.get', { path: '/w/abc' })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'api.call', { path: '/api/login' })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'api.call', { path: '/api/logout' })), 'bad_args');
  assert.equal(await code(run(admin, adminId, 'api.call', { method: 'TRACE', path: '/api/echo' })), 'bad_args');
});

test('非 2xx 原样回；SSE 收够 events 条就返回；二进制只回大小；超长正文截断', async () => {
  const b = await run(admin, adminId, 'api.call', { path: '/api/boom' });
  assert.equal(b.status, 500);
  assert.equal(b.ok, false);
  assert.equal(b.json.error, '炸了');
  const s = await run(admin, adminId, 'api.get', { path: '/api/stream-demo', events: 3 });
  assert.equal(s.stream, true);
  assert.deepEqual(s.events.map((e) => e.n), [1, 2, 3]);
  const bin = await run(admin, adminId, 'api.get', { path: '/api/bin-demo' });
  assert.equal(bin.binary, true);
  assert.equal(bin.bytes, 7);
  assert.equal(bin.json, undefined);
  const long = await run(admin, adminId, 'api.call', { path: '/api/echo', body: { s: 'x'.repeat(5000) }, maxChars: 1000 });
  assert.equal(long.truncated, true);
  assert.equal(long.text.length, 1000);
  assert.ok(long.chars > 5000);
});

test('到点还没回应的路由：成没成还不知道，不报 ok', async () => {
  const r = await run(member, memberId, 'api.call', { path: '/api/asks-first', timeoutMs: 1000 });
  assert.deepEqual([r.ok, r.timedOut], [false, true]);
  assert.match(r.note, /仍在后台跑/);
});

test('会话里调：带 x-bridge-actor（同 files.*，共用记忆的回执记到那个会话）；外部调用不带', async () => {
  const out = await run(admin, adminId, 'api.call', { path: '/api/echo' }, { via: 'http' });
  assert.equal(out.json.actor, '');
});

test('keys.create：生成一把，明文只在返回里；keys.list 看得到；成员也能给自己生成', async () => {
  const k = await run(admin, adminId, 'keys.create', { label: '测试用的 Codex' });
  assert.match(k.key, /^bak_/);
  assert.equal(k.label, '测试用的 Codex');
  assert.match(k.prompt, /bridge\.example/);
  const list = await run(admin, adminId, 'keys.list');
  assert.ok(list.keys.some((x) => x.id === k.id && !('token' in x) && !('key' in x)));
  const mk = await run(member, memberId, 'keys.create', { label: '成员的' });
  assert.match(mk.key, /^bak_/);
  assert.ok(!(await run(admin, adminId, 'keys.list')).keys.some((x) => x.id === mk.id), '各管各的');
});
