// 历史按页读取的四个接口：真起路由，会话内容来自临时目录里的一份转录。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.join(HERE, '..', 'testing', 'fake-acp-agent.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-history-'));
const dataRoot = path.join(tmp, 'data');
const usersRoot = path.join(tmp, 'users');
const vaultDir = path.join(tmp, 'vault');
for (const d of [dataRoot, usersRoot, vaultDir]) mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dataRoot, BRIDGE_USERS_ROOT: usersRoot, VAULT_PATH: vaultDir,
  BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_MODULES_SKIP: 'studio,codex,dimensio',
  AGY_BIN: FAKE_AGENT, AGY_NO_WARMUP: '1', FAKE_ACP_STATE_FILE: path.join(tmp, 'state.json'),
});
const MASTER = 'agy-test-master-token-0123456789';
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({ port: 18993, token: MASTER, vaultPath: vaultDir, usersRoot, features: { multiUser: true } }));

const { loadModules, registerModuleRoutes } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerAuthRoutes } = await import('@bridge/core/routes/auth.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { makeIdentify } = await import('@bridge/core/runtime/identity.mjs');
const users = await import('@bridge/core/users.mjs');
const { setPolicy } = await import('@bridge/core/runtime/policy.mjs');
setPolicy({ member: { hostAgy: true } });
const { AcpClient, setAcpClientForTest, shutdownAgy } = await import('../acp/index.mjs');
const { setTenantClientFactoryForTest } = await import('../tenants.mjs');
const client = (extra = {}) => new AcpClient({ daemonCwd: path.join(dataRoot, 'agy', 'daemon-cwd'), logFile: null, env: { ...process.env }, ...extra });
const host = client();
host.dataDir = path.join(tmp, 'agy-data');
setAcpClientForTest(host);
setTenantClientFactoryForTest((opts) => client({ ...opts, logFile: null, env: { ...process.env, FAKE_ACP_STATE_FILE: path.join(tmp, 'tenant.json') } }));

const auth = createAuth(MASTER, false, { isAdminSession: (a, g) => users.isAdminSession(a, g), isUserSession: (a) => !!users.getSession(a) });
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
registerAuthRoutes(router, { ...auth, adminGen: auth.gen, identify });
registerModuleRoutes(router, { authOk: auth.authOk, identify });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();
const BASE = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  shutdownAgy();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  // usersRoot/_system 被 users.mjs 监视着：Windows 上删掉被监视的目录会让进程退不出去，只清空它里面的内容
  for (const d of [dataRoot, vaultDir, host.dataDir, ...readdirSync(usersRoot).filter((x) => x !== '_system').map((x) => path.join(usersRoot, x)), ...readdirSync(path.join(usersRoot, '_system')).map((x) => path.join(usersRoot, '_system', x))]) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* 假进程可能还占着 */ }
  }
});

const ADMIN = { authorization: `Bearer ${MASTER}` };
const get = async (p, q = {}, headers = ADMIN) => {
  const res = await fetch(`${BASE}${p}?${new URLSearchParams(q)}`, { headers: { ...headers, connection: 'close' } });
  return { status: res.status, gzip: res.headers.get('content-encoding') === 'gzip', body: await res.json().catch(() => null) };
};

const SID = '77777777-2222-3333-4444-555555555555';
const TURNS = 60;
const logs = path.join(host.dataDir, 'brain', SID, '.system_generated', 'logs');
mkdirSync(logs, { recursive: true });
const file = path.join(logs, 'transcript_full.jsonl');
const line = (o) => JSON.stringify({ status: 'DONE', ...o }) + '\n';
const LONG = 'p'.repeat(60 * 1024);
let step = 0;
const turnLines = (n) => line({ step_index: step++, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>第 ${n} 个问题</USER_REQUEST>` })
  + line({
    step_index: step++, source: 'MODEL', type: 'PLANNER_RESPONSE', content: `第 ${n} 个回答`,
    tool_calls: [
      { id: `c${n}`, name: 'run_command', args: { CommandLine: `echo ${n}`, ...(n === 3 ? { Payload: LONG } : {}) } },
      ...(n % 10 === 0 ? [{ id: `e${n}`, name: 'replace_file_content', args: { TargetFile: `src/f${n % 20}.js`, TargetContent: `旧 ${n}\n`, ReplacementContent: `新 ${n}\n` } }] : []),
    ],
  });
writeFileSync(file, Array.from({ length: TURNS }, (_, n) => turnLines(n)).join(''));

const strip = (m) => [m.role, m.text, (m.blocks || []).filter((b) => b.type === 'tool').map((b) => b.tool.toolCallId)];

test('往前翻页：各页拼起来与整份相同，无缺无重', async () => {
  const all = (await get('/api/agy/session', { id: SID })).body.messages;
  assert.equal(all.length, TURNS * 2);
  const tail = (await get('/api/agy/session', { id: SID, limit: 25 })).body;
  let { messages, start, headKey } = tail;
  assert.ok(start > 0 && tail.truncated);
  let pages = 0;
  while (start > 0) {
    const r = await get('/api/agy/session-page', { id: SID, before: start, limit: 25, at: headKey });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.total, r.body.start + r.body.messages.length, r.body.truncated], [TURNS * 2, start, r.body.start > 0]);
    messages = [...r.body.messages, ...messages];
    ({ start, headKey } = r.body);
    assert.ok(++pages < 20);
  }
  assert.ok(pages >= 3);
  assert.deepEqual(messages.map(strip), all.map(strip));
});

test('接口带着身份：起点那条变了回 409，参数不对回 400', async () => {
  const tail = (await get('/api/agy/session', { id: SID, limit: 20 })).body;
  const moved = await get('/api/agy/session-page', { id: SID, before: tail.start, at: 'u:1:abc' });
  assert.deepEqual([moved.status, moved.body.code], [409, 'history_changed']);
  assert.equal((await get('/api/agy/session-page', { id: SID, before: tail.start })).status, 409, '没带 at 也不能当对得上');
  assert.equal((await get('/api/agy/session-page', { id: SID, before: 9999, at: tail.headKey })).status, 409);
  const end = await get('/api/agy/session-page', { id: SID, before: tail.total, limit: 20 });
  assert.deepEqual([end.status, end.body.start, end.body.headKey], [200, tail.start, tail.headKey]);
  for (const before of ['', '-1', '1.5', 'x']) assert.equal((await get('/api/agy/session-page', { id: SID, before })).status, 400, before);
  for (const p of ['page', 'tool', 'outline', 'changes']) assert.equal((await get(`/api/agy/session-${p}`, {})).status, 400, p);
});

test('取单个工具的全文；找不到时带 code，前端据此与旧服务端的 404 区分', async () => {
  const page = (await get('/api/agy/session', { id: SID, limit: 200 })).body;
  const i = 7;
  const seen = page.messages[i].blocks.find((b) => b.type === 'tool').tool;
  assert.deepEqual(seen.clipped, { args: true });
  const r = await get('/api/agy/session-tool', { id: SID, toolCallId: seen.toolCallId, i });
  assert.equal(r.body.tool.args.Payload, LONG);
  assert.equal(r.body.partial, false);
  const none = await get('/api/agy/session-tool', { id: SID, toolCallId: '没有这个', i });
  assert.deepEqual([none.status, none.body.code], [404, 'tool_not_found']);
});

test('概要与改动清单', async () => {
  const o = (await get('/api/agy/session-outline', { id: SID, before: 40 })).body;
  assert.deepEqual([o.start, o.total, o.messages.length, o.messages[0].i], [0, TURNS * 2, 20, 1]);
  assert.ok(JSON.stringify(o).length < 20_000);
  const c = (await get('/api/agy/session-changes', { id: SID })).body;
  assert.deepEqual([c.total, c.files.map((f) => f.editCount)], [2, [3, 3]]);
  assert.deepEqual([c.files[0].firstOldText, c.files[0].lastNewText], ['旧 0\n', '新 40\n']);
});

test('成员读不到管理员的会话，未登录的一律拒绝', async () => {
  await users.createUser('pro_member', 'password123', 'pro');
  users.setAgents('pro_member', ['claude', 'agy']);
  const member = { authorization: `Bearer ${users.createSession(users.accountIdOf('pro_member'))}` };
  assert.equal((await get('/api/agy/status', {}, member)).status, 200, '这个成员本身能用');
  for (const [p, q] of [['page', { before: 10, at: 'x' }], ['tool', { toolCallId: 'c1', i: 3 }], ['outline', {}], ['changes', {}]]) {
    const r = await get(`/api/agy/session-${p}`, { id: SID, ...q }, member);
    assert.ok(r.status >= 400, `${p} ${r.status}`);
    assert.equal(JSON.stringify(r.body).includes('回答'), false);
    assert.equal((await get(`/api/agy/session-${p}`, { id: SID, ...q }, {})).status, 401, p);
  }
});

test('大响应压缩后再发', async () => {
  appendFileSync(file, Array.from({ length: 80 }, (_, k) => turnLines(k + 100).replace('个回答', '个回答' + '长'.repeat(500))).join(''));
  const r = await get('/api/agy/session-page', { id: SID, before: 270, limit: 200, at: (await get('/api/agy/session', { id: SID, limit: 10 })).body.headKey });
  assert.deepEqual([r.status, r.gzip], [200, true], JSON.stringify(r.body).slice(0, 200));
});
