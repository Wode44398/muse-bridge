// 命令面板的两条接口（/api/palette/ops、/api/palette/run）：登录态才进得来，操作表按身份给，危险操作要先确认，
// 执行的就是给 agent 用的那一套操作（文件搜索经现成的文件路由端到端）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-palette-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
mkdirSync(path.join(process.env.VAULT_PATH, 'notes'), { recursive: true });
const MASTER = 'master-token-for-palette-tests-0123456';
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: MASTER }, null, 2));
writeFileSync(path.join(process.env.VAULT_PATH, 'notes', '壁纸方案.md'), '# 壁纸\n');

const users = await import('../users.mjs');
const { createAuth } = await import('../auth.mjs');
const { makeIdentify } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { registerAgentApiRoutes } = await import('../agent-api/http.mjs');
const { registerFileRoutes } = await import('./files.mjs');
const { registerPaletteRoutes } = await import('./palette.mjs');
const { getOp } = await import('../agent-api/registry.mjs');

const auth = createAuth(MASTER, false, { isAdminSession: users.isAdminSession });
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
registerAgentApiRoutes(router, { identify, adminGen: auth.gen });   // 操作在进程内转调现成路由，要先把路由器交给它
registerFileRoutes(router, { identify });
registerPaletteRoutes(router, { identify });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
after(() => server.close());

const H = { Authorization: 'Bearer ' + MASTER, 'Content-Type': 'application/json' };
const get = async (p, headers = H) => { const r = await fetch(base + p, { headers }); return { status: r.status, json: await r.json().catch(() => null) }; };
const run = async (body, headers = H) => { const r = await fetch(base + '/api/palette/run', { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };

test('没登录进不来', async () => {
  assert.equal((await get('/api/palette/ops', {})).status, 401);
  assert.equal((await run({ op: 'whoami' }, { 'Content-Type': 'application/json' })).status, 401);
});

test('操作表：只列能用的，带分组名与参数', async () => {
  const r = await get('/api/palette/ops');
  assert.equal(r.status, 200);
  const ops = r.json.ops;
  assert.ok(ops.length > 20);
  const fs = ops.find((o) => o.name === 'files.search');
  assert.ok(fs && fs.groupTitle && fs.title && fs.params.properties.q);
  assert.deepEqual(fs.params.required, ['q']);
  assert.ok(ops.every((o) => ['read', 'write', 'danger'].includes(o.access)));
});

test('执行：就是操作表里那条操作', async () => {
  const r = await run({ op: 'files.search', args: { q: '壁纸' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.data.matches.some((m) => String(m.path).includes('壁纸方案.md')));
});

test('参数不对、没有这条操作：照操作表的错误回', async () => {
  const bad = await run({ op: 'files.search', args: {} });
  assert.equal(bad.json.ok, false);
  assert.ok(bad.status >= 400 && bad.status < 500);
  assert.equal((await run({ op: 'no.such' })).status, 404);
  assert.equal((await fetch(base + '/api/palette/run', { method: 'POST', headers: H, body: '{' })).status, 400);
});

test('危险操作：没带确认不执行', async () => {
  assert.equal(getOp('files.delete').access, 'danger');
  const r = await run({ op: 'files.delete', args: { path: 'notes/壁纸方案.md' } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'confirm_required');
  const again = await run({ op: 'files.search', args: { q: '壁纸' } });
  assert.ok(again.json.data.matches.length, '文件还在');
});
