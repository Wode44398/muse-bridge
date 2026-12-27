// bridge 连接器的契约：发现元数据合 Claude 的硬要求、401 带 resource_metadata（头里只有 ASCII）、动态注册的校验、
// 两条确认路（已登录确认 / 在 bridge 里输 6 位数字）、PKCE、授权码重放即撤销、刷新令牌轮换与宽限、按授权档给工具、
// 会改东西的工具先在 bridge 里批（拒绝 / 时间窗 / 断开即撤卡）、agent 密钥直连、敏感文件、记忆索引只出现一次。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-connector-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_CONNECTOR_DIR = path.join(tmp, 'connector');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude-config');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const proj = path.join(process.env.VAULT_PATH, 'proj');
mkdirSync(path.join(proj, '.claude'), { recursive: true });
mkdirSync(path.join(tmp, 'mem'), { recursive: true });
writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: path.join(tmp, 'mem') }));
writeFileSync(path.join(process.env.VAULT_PATH, 'CLAUDE.md'), '# 根说明\n用中文。\n');
writeFileSync(path.join(proj, 'CLAUDE.md'), '# 项目说明\n这是 proj。\n');
const MASTER = 'master-token-for-connector-tests-0123';
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port: 8787, token: MASTER, features: { multiUser: true, remoteAdmin: true }, devices: false }, null, 2));

const users = await import('../users.mjs');
const { createAuth } = await import('../auth.mjs');
const { makeIdentify } = await import('../runtime/identity.mjs');
const { createRouter } = await import('../runtime/router.mjs');
const { mountConnector } = await import('./index.mjs');
const { redirectMatches, validateRegistration, redirectUriAllowed } = await import('./oauth/clients.mjs');
const { isSensitivePath, isSensitiveRemotePath } = await import('./mcp/sensitive.mjs');
const { _resetApprovalsForTest } = await import('./approvals.mjs');

const auth = createAuth(MASTER, false, { isAdminSession: users.isAdminSession });
const identify = makeIdentify({ authOk: auth.authOk, getCookie: auth.getCookie, bearerToken: auth.bearerToken, queryToken: auth.queryToken });
const router = createRouter();
mountConnector({ router, auth: { identify, adminGen: auth.gen }, multiUser: () => true });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
after(async () => { server.close(); _resetApprovalsForTest(); await new Promise((r) => setTimeout(r, 200)); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const ADMIN = { authorization: 'Bearer ' + MASTER, 'content-type': 'application/json' };
const api = (p, body) => fetch(base + p, body === undefined ? { headers: ADMIN } : { method: 'POST', headers: ADMIN, body: JSON.stringify(body) }).then((r) => r.json());
const b64url = (s) => createHash('sha256').update(s).digest('base64url');
const field = (html, name) => (new RegExp(`name="${name}" value="([^"]+)"`).exec(html) || [])[1];
const VERIFIER = 'v'.repeat(50);
const REDIRECT = 'http://localhost:7777/callback';

async function register(name = 't') {
  const r = await fetch(base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) });
  assert.equal(r.status, 201);
  return (await r.json()).client_id;
}
const authorizeUrl = (clientId, extra = {}) => base + '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: b64url(VERIFIER), code_challenge_method: 'S256', state: 'st', scope: 'bridge full', ...extra });

async function consent(clientId, { full = true } = {}) {
  const page = await (await fetch(authorizeUrl(clientId), { headers: { cookie: 'bridge_auth=' + MASTER } })).text();
  const r = await fetch(base + '/oauth/authorize', { method: 'POST', redirect: 'manual', headers: { cookie: 'bridge_auth=' + MASTER, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ req: field(page, 'req'), csrf: field(page, 'csrf'), action: 'allow', ...(full ? { full: '1' } : {}) }) });
  assert.equal(r.status, 303);
  return new URL(r.headers.get('location')).searchParams.get('code');
}
async function exchange(clientId, code, verifier = VERIFIER) {
  const r = await fetch(base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier, redirect_uri: REDIRECT }) });
  return { status: r.status, body: await r.json() };
}
async function connect(opts) { const id = await register(); const t = await exchange(id, await consent(id, opts)); assert.equal(t.status, 200); return { id, ...t.body }; }

let rpcId = 0;
async function rpc(token, method, params = {}, { signal } = {}) {
  const r = await fetch(base + '/mcp', { method: 'POST', signal, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return { status: r.status, headers: r.headers, body: r.status === 200 ? await r.json() : await r.text() };
}
const callTool = (token, name, args, o) => rpc(token, 'tools/call', { name, arguments: args }, o).then((x) => x.body.result);
const textOf = (res) => (res?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
async function approve(tool, decision = { allow: true }) {
  for (let i = 0; i < 100; i++) {
    const it = ((await api('/api/connector/pending')).pending || []).find((x) => x.kind === 'tool' && x.tool === tool);
    if (it) return api('/api/connector/decide', { id: it.id, ...decision });
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('没等到 ' + tool + ' 的批准卡');
}

test('发现元数据：resource 一字不差、CIMD + none + S256、只认第一个授权服务器', async () => {
  const prm = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(prm.resource, base + '/mcp');
  assert.deepEqual(prm.authorization_servers, [base]);
  const as = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
  assert.equal(as.issuer, base);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.ok(as.token_endpoint_auth_methods_supported.includes('none'));
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.registration_endpoint && as.scopes_supported.includes('offline_access'));
});

test('没带令牌 / 令牌无效 → 401 + WWW-Authenticate（resource_metadata，头里只有 ASCII）', async () => {
  const a = await rpc('', 'initialize', {});
  assert.equal(a.status, 401);
  assert.match(a.headers.get('www-authenticate'), /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/);
  const b = await rpc('bca_nope', 'tools/list');
  assert.equal(b.status, 401);
  assert.match(b.headers.get('www-authenticate'), /error="invalid_token"/);
  assert.match(b.headers.get('www-authenticate'), /^[\x20-\x7e]+$/);
  const pre = await fetch(base + '/mcp', { method: 'OPTIONS' });
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
});

test('动态注册：回调地址只收 https、回环 http、私有协议；回环不比端口', () => {
  assert.ok(redirectUriAllowed('https://claude.ai/api/mcp/auth_callback'));
  assert.ok(redirectUriAllowed('http://127.0.0.1:5555/cb') && redirectUriAllowed('http://localhost/callback') && redirectUriAllowed('cursor://anysphere/cb'));
  assert.ok(!redirectUriAllowed('http://evil.com/cb') && !redirectUriAllowed('javascript:alert(1)') && !redirectUriAllowed('https://x.com/cb#frag'));
  assert.equal(validateRegistration({ redirect_uris: ['http://evil.com/cb'] }).error, 'invalid_redirect_uri');
  assert.ok(redirectMatches(['http://localhost/callback'], 'http://localhost:51234/callback'));
  assert.ok(redirectMatches(['http://127.0.0.1/callback'], 'http://127.0.0.1:9/callback'));
  assert.ok(!redirectMatches(['http://localhost/callback'], 'http://localhost:1/other'));
  assert.ok(!redirectMatches(['https://a.com/cb'], 'https://a.com/cb2'));
});

test('授权页：回调地址对不上就地报错、不跳回；没有 PKCE 跳回 invalid_request', async () => {
  const id = await register();
  const bad = await fetch(authorizeUrl(id, { redirect_uri: 'https://evil.com/cb' }), { redirect: 'manual' });
  assert.equal(bad.status, 400);
  const noPkce = await fetch(authorizeUrl(id, { code_challenge_method: 'plain' }), { redirect: 'manual' });
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.get('location')).searchParams.get('error'), 'invalid_request');
  const page = await fetch(authorizeUrl(id));
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('已登录确认 → 换令牌；PKCE 不对、授权码重放（同时撤掉那条授权）', async () => {
  const id = await register();
  const code = await consent(id);
  assert.equal((await exchange(id, code, 'w'.repeat(50))).body.error, 'invalid_grant');
  const id2 = await register();
  const code2 = await consent(id2);
  const ok = await exchange(id2, code2);
  assert.equal(ok.status, 200);
  assert.ok(ok.body.access_token.startsWith('bca_') && ok.body.refresh_token.startsWith('bcr_'));
  assert.equal(ok.body.scope, 'bridge full');
  assert.equal((await rpc(ok.body.access_token, 'tools/list')).status, 200);
  assert.equal((await exchange(id2, code2)).body.error, 'invalid_grant');
  assert.equal((await rpc(ok.body.access_token, 'tools/list')).status, 401);
});

test('在 bridge 里确认：卡上不带数字、输错计次、输对后等待页拿到跳回地址；没勾完全访问 → bridge 档', async () => {
  const id = await register('ask');
  const page = await (await fetch(authorizeUrl(id))).text();
  assert.match(page, /name="account"/);
  const wait = await (await fetch(base + '/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ req: field(page, 'req'), csrf: field(page, 'csrf'), action: 'ask' }) })).text();
  const digits = [...wait.matchAll(/<i>(\d)<\/i>/g)].map((m) => m[1]).join('');
  assert.equal(digits.length, 6);
  const card = (await api('/api/connector/pending')).pending.find((x) => x.kind === 'login');
  assert.ok(card && !JSON.stringify(card).includes(digits));
  const wrong = await fetch(base + '/api/connector/decide', { method: 'POST', headers: ADMIN, body: JSON.stringify({ id: card.id, allow: true, code: digits === '000000' ? '111111' : '000000' }) });
  assert.equal(wrong.status, 403);
  assert.equal((await api('/api/connector/decide', { id: card.id, allow: true, code: digits, full: false })).ok, true);
  const st = await (await fetch(`${base}/oauth/authorize/status?req=${field(page, 'req')}&csrf=${field(page, 'csrf')}`)).json();
  assert.equal(st.state, 'approved');
  const tok = await exchange(id, new URL(st.redirect).searchParams.get('code'));
  assert.equal(tok.body.scope, 'bridge');
  const names = (await rpc(tok.body.access_token, 'tools/list')).body.result.tools.map((t) => t.name);
  assert.ok(names.includes('bridge_context') && names.includes('memory') && names.includes('bridge_call'));
  assert.ok(!names.includes('run_command') && !names.includes('read_file') && !names.includes('browser'));
  const r = await callTool(tok.body.access_token, 'bridge_call', { op: 'files.list', args: {} });
  assert.ok(r.isError && /完全访问/.test(textOf(r)));
  // agent 密钥等同本人登录，拿它直连就是完全访问：本档能生成的话，档位形同虚设。放行模式下没有批准卡兜着，也要拒
  await api('/api/connector/settings', { confirm: 'none' });
  try {
    const mint = await callTool(tok.body.access_token, 'bridge_call', { op: 'keys.create', args: { label: '越档' } });
    assert.ok(mint.isError && /完全访问/.test(textOf(mint)) && !/bak_/.test(textOf(mint)), 'keys.create：' + textOf(mint).slice(0, 60));
    assert.ok(!(await callTool(tok.body.access_token, 'bridge_call', { op: 'keys.list' })).isError, '看有哪些密钥照给');
  } finally { await api('/api/connector/settings', { confirm: 'bridge' }); }
  // 通用接口能调任意 /api 路由（含文件与连接器设置），本档同样不给
  for (const op of ['api.get', 'api.call', 'api.routes']) {
    const a = await callTool(tok.body.access_token, 'bridge_call', { op, args: { path: '/api/files?path=.' } });
    assert.ok(a.isError && /完全访问/.test(textOf(a)), op + '：' + textOf(a));
  }
});

test('刷新令牌：轮换、旧的在宽限期内还能用一次、错的 → invalid_grant', async () => {
  const c = await connect();
  const refresh = (rt) => fetch(base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: c.id }) }).then((r) => r.json());
  const a = await refresh(c.refresh_token);
  assert.ok(a.access_token && a.refresh_token !== c.refresh_token);
  const b = await refresh(c.refresh_token);
  assert.ok(b.access_token, '并发刷新：旧的刷新令牌宽限期内仍可用');
  assert.equal((await refresh('bcr_nope')).error, 'invalid_grant');
  const other = await register();
  const cross = await fetch(base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: b.refresh_token, client_id: other }) }).then((r) => r.json());
  assert.equal(cross.error, 'invalid_grant');
});

test('完全访问：会改东西的先批（允许 / 拒绝 / 时间窗）；只读的不批；敏感文件读也要批', async () => {
  const c = await connect();
  const tok = c.access_token;
  const names = (await rpc(tok, 'tools/list')).body.result.tools.map((t) => t.name);
  for (const n of ['read_file', 'write_file', 'edit_file', 'run_command', 'command_status', 'git', 'gh', 'browser', 'terminal', 'bridge_context']) assert.ok(names.includes(n), n);
  const ctx = await callTool(tok, 'bridge_context', { project: 'proj' });
  assert.match(textOf(ctx), /这是 proj/);
  assert.match(textOf(ctx), /根说明/);

  let p = callTool(tok, 'write_file', { path: 'proj/a.txt', content: '一\n二\n' });
  await approve('write_file');
  assert.match(textOf(await p), /已新建/);
  p = callTool(tok, 'edit_file', { path: 'proj/a.txt', old_string: '二', new_string: '2' });
  await approve('edit_file', { allow: false });
  const denied = await p;
  assert.ok(denied.isError && /拒绝/.test(textOf(denied)));
  assert.equal(readFileSync(path.join(proj, 'a.txt'), 'utf8'), '一\n二\n');
  p = callTool(tok, 'edit_file', { path: 'proj/a.txt', old_string: '二', new_string: '2' });
  await approve('edit_file', { allow: true, window: true });
  await p;
  const again = await callTool(tok, 'edit_file', { path: 'proj/a.txt', old_string: '一', new_string: '1' });
  assert.ok(!again.isError, '时间窗内同类免批');
  assert.equal(readFileSync(path.join(proj, 'a.txt'), 'utf8'), '1\n2\n');
  const read = await callTool(tok, 'read_file', { path: 'proj/a.txt' });
  assert.match(textOf(read), /1\t1/);

  p = callTool(tok, 'read_file', { path: path.join(tmp, 'config.json') });
  await approve('read_file', { allow: false });
  assert.ok((await p).isError, '读 bridge 的 config.json 要批');

  const audit = await api('/api/connector/audit?limit=50');
  assert.ok(audit.calls.some((x) => x.tool === 'edit_file' && x.result === 'denied'));
});

test('对方断开：批准卡自动撤掉', async () => {
  const c = await connect();
  const ac = new AbortController();
  callTool(c.access_token, 'write_file', { path: 'proj/abort.txt', content: 'x' }, { signal: ac.signal }).catch(() => {});
  for (let i = 0; i < 100 && !(await api('/api/connector/pending')).pending.some((x) => x.tool === 'write_file'); i++) await new Promise((r) => setTimeout(r, 30));
  ac.abort();
  let left = 1;
  for (let i = 0; i < 100 && left; i++) { await new Promise((r) => setTimeout(r, 30)); left = (await api('/api/connector/pending')).pending.filter((x) => x.tool === 'write_file').length; }
  assert.equal(left, 0);
});

test('完全放行：写文件、读敏感文件都不弹卡，开工必读写明；设置收 none、拒未知值', async () => {
  const c = await connect();
  const tok = c.access_token;
  await api('/api/connector/settings', { confirm: 'none' });
  try {
    const w = await callTool(tok, 'write_file', { path: 'proj/free.txt', content: 'free' });
    assert.ok(!w.isError, textOf(w));
    assert.equal(readFileSync(path.join(proj, 'free.txt'), 'utf8'), 'free');
    assert.ok(!(await callTool(tok, 'read_file', { path: path.join(tmp, 'config.json') })).isError, '敏感文件也不批');
    assert.equal((await api('/api/connector/pending')).pending.length, 0);
    assert.match(textOf(await callTool(tok, 'bridge_context', { part: 'rules' })), /完全放行/);
    const bad = await fetch(base + '/api/connector/settings', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'bridge_auth=' + MASTER }, body: JSON.stringify({ confirm: 'whatever' }) });
    assert.equal(bad.status, 400);
  } finally { await api('/api/connector/settings', { confirm: 'bridge' }); }
});

test('agent 密钥直连：主机的按完全访问；吊销授权后立刻 401', async () => {
  const k = users.createAgentKey({ admin: true, gen: auth.gen }, { label: 'cc' });
  const names = (await rpc(k.token, 'tools/list')).body.result.tools.map((t) => t.name);
  assert.ok(names.includes('run_command'));
  const c = await connect();
  const g = (await api('/api/connector')).grants.find((x) => x.clientId === c.id);
  assert.ok(g && g.scope === 'full');
  assert.equal((await api('/api/connector/revoke', { id: g.id })).ok, true);
  assert.equal((await rpc(c.access_token, 'tools/list')).status, 401);
});

test('关掉允许完全访问：已有的完全访问授权按 bridge 档；关掉连接器：403', async () => {
  const c = await connect();
  await api('/api/connector/settings', { allowFull: false });
  try {
    const names = (await rpc(c.access_token, 'tools/list')).body.result.tools.map((t) => t.name);
    assert.ok(!names.includes('run_command'));
    await api('/api/connector/settings', { enabled: false });
    assert.equal((await rpc(c.access_token, 'tools/list')).status, 403);
  } finally { await api('/api/connector/settings', { allowFull: true, enabled: true }); }
  assert.ok((await rpc(c.access_token, 'tools/list')).body.result.tools.some((t) => t.name === 'run_command'));
});

test('记忆：写入守住 frontmatter、更新时索引原地改且只出现一次、删除连指针', async () => {
  const c = await connect();
  const w = (body) => callTool(c.access_token, 'memory', { action: 'write', project: 'proj', name: 'project_demo', description: '描述', type: 'project', body, title: '示例', hook: body });
  await w('第一版');
  await w('第二版');
  const idx = readFileSync(path.join(tmp, 'mem', 'MEMORY.md'), 'utf8');
  assert.equal(idx.match(/project_demo\.md/g).length, 1);
  assert.match(idx, /第二版/);
  const doc = readFileSync(path.join(tmp, 'mem', 'project_demo.md'), 'utf8');
  assert.match(doc, /^---\nname: project_demo\ndescription: 描述\nmetadata:\n {2}type: project\n {2}last_edited_by: claude\n/);
  await callTool(c.access_token, 'memory', { action: 'delete', project: 'proj', name: 'project_demo' });
  assert.ok(!readFileSync(path.join(tmp, 'mem', 'MEMORY.md'), 'utf8').includes('project_demo'));
});

test('敏感路径：bridge 的凭据与台账、SSH、各家 CLI 登录、.env', () => {
  assert.ok(isSensitivePath(path.join(tmp, 'config.json')) && isSensitivePath(path.join(tmp, 'sessions.json')) && isSensitivePath(path.join(tmp, 'secrets', 'x')));
  assert.ok(isSensitivePath(path.join(os.homedir(), '.ssh', 'id_ed25519')) && isSensitivePath(path.join(os.homedir(), '.claude', '.credentials.json')));
  assert.ok(isSensitivePath(path.join(proj, '.env')) && isSensitivePath(path.join(proj, '.env.local')));
  assert.ok(!isSensitivePath(path.join(proj, 'CLAUDE.md')) && !isSensitivePath(path.join(proj, 'src', 'config.mjs')));
  assert.ok(isSensitiveRemotePath('C:\\Users\\a\\.ssh\\id_rsa') && !isSensitiveRemotePath('D:/work/readme.md'));
});

test('git / gh：只读白名单免批，会改东西的、带危险参数的、点名敏感文件的、gh auth / api 退回要批', async () => {
  const { repoReadOnly } = await import('./mcp/tools/repo.mjs');
  for (const a of [['status', '--short'], ['log', '--oneline', '-20'], ['diff', 'HEAD~1', '--stat'], ['branch', '-a'], ['tag', '-l', 'v*'], ['stash', 'list'], ['remote', '-v']]) assert.equal(repoReadOnly('git', a, proj), null, a.join(' '));
  for (const a of [['commit', '-m', 'x'], ['push'], ['branch', 'nb'], ['tag', 'v1'], ['stash'], ['-c', 'a=b', 'log'], ['diff', '--no-index', 'a', 'b'], ['log', '--output=x'], ['grep', '-Ovim', 'x'], ['show', 'HEAD:.env']]) assert.ok(repoReadOnly('git', a, proj), a.join(' '));
  for (const a of [['issue', 'list'], ['pr', 'checks', '3'], ['run', 'view', '1']]) assert.equal(repoReadOnly('gh', a, proj), null, a.join(' '));
  for (const a of [['auth', 'token'], ['api', 'repos/a/b'], ['issue', 'create'], ['pr', 'view', '3', '--web']]) assert.ok(repoReadOnly('gh', a, proj), a.join(' '));
});

test('bridge_call：目录带参数名、参数不对附参数表、毫秒时间戳旁加本地时间', async () => {
  const { paramTable, withLocalTimes, bridgeOpsTools } = await import('./mcp/tools/bridge-ops.mjs');
  assert.match(bridgeOpsTools()[1].describe({ scope: 'full' }), /sessions\.search\([^)]*q\*/);
  assert.match(paramTable('sessions.search'), /- q（string，必填）/);
  const r = withLocalTimes({ items: [{ updatedAt: 1765400000000, count: 3 }] });
  assert.match(r.items[0].updatedAtLocal, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC[+-]\d\d:\d\d$/);
  assert.equal(r.items[0].countLocal, undefined);
});

test('手动登记客户端：第一次允许时固定跳回地址、之后别的地址就地报错；不用填账号、卡推给登记人；带密钥的要出示；删掉连授权一起撤', async () => {
  const MUSE = 'https://muse.example.com/oauth/callback';
  const made = await api('/api/connector/clients', { name: 'Muse' });
  assert.ok(made.ok && made.client.id.startsWith('bcl_') && !made.secret);
  const id = made.client.id;
  assert.ok((await api('/api/connector')).clients.some((c) => c.id === id && c.name === 'Muse' && !c.redirectUris.length));
  assert.equal((await fetch(base + '/api/connector/clients', { method: 'POST', headers: ADMIN, body: JSON.stringify({ name: 'x', redirectUri: 'http://evil.com/cb' }) })).status, 400);
  // 没登录：问页不出账号栏，写明首次固定
  const url = authorizeUrl(id, { redirect_uri: MUSE });
  const page = await (await fetch(url)).text();
  assert.ok(!/name="account"/.test(page) && /muse\.example\.com/.test(page) && /固定/.test(page));
  const wait = await (await fetch(base + '/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ req: field(page, 'req'), csrf: field(page, 'csrf'), action: 'ask', account: 'nobody' }) })).text();
  const digits = [...wait.matchAll(/<i>(\d)<\/i>/g)].map((m) => m[1]).join('');
  const card = (await api('/api/connector/pending')).pending.find((x) => x.kind === 'login' && x.client.manual);
  assert.ok(card && card.client.bind && card.client.name === 'Muse');
  assert.equal((await api('/api/connector/decide', { id: card.id, allow: true, code: digits, full: true })).ok, true);
  const st = await (await fetch(`${base}/oauth/authorize/status?req=${field(page, 'req')}&csrf=${field(page, 'csrf')}`)).json();
  assert.equal(st.state, 'approved');
  assert.ok(st.redirect.startsWith(MUSE + '?'));
  const tok = await fetch(base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(st.redirect).searchParams.get('code'), client_id: id, code_verifier: VERIFIER, redirect_uri: MUSE }) }).then((r) => r.json());
  assert.ok(tok.access_token && tok.scope === 'bridge full');
  assert.deepEqual((await api('/api/connector')).clients.find((c) => c.id === id).redirectUris, [MUSE]);
  // 固定之后：别的地址就地报错
  assert.equal((await fetch(authorizeUrl(id, { redirect_uri: 'https://evil.example.com/cb' }), { redirect: 'manual' })).status, 400);
  // 已登录确认也走得通（同一个地址）
  const page2 = await (await fetch(url, { headers: { cookie: 'bridge_auth=' + MASTER } })).text();
  assert.ok(/name="action" value="allow"/.test(page2));
  // 带密钥的：换令牌要出示
  const sec = await api('/api/connector/clients', { name: 'S', redirectUri: REDIRECT, secret: true });
  assert.ok(sec.secret && sec.secret.startsWith('bcs_') && sec.client.hasSecret);
  const code = await consent(sec.client.id);
  assert.equal((await exchange(sec.client.id, code)).status, 401);
  // 删掉：授权一起撤，令牌立刻失效，编号不再认
  assert.equal((await rpc(tok.access_token, 'tools/list')).status, 200);
  const del = await api('/api/connector/clients/delete', { id });
  assert.ok(del.ok && del.revoked === 1);
  assert.equal((await rpc(tok.access_token, 'tools/list')).status, 401);
  assert.match(await (await fetch(url)).text(), /登记客户端/);
});
