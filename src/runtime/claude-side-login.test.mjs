// CLI 自带的那份登录（claude-side-login.mjs）：会话落在做过完整登录的号上才换、只给管理员、只声明两项权限；
// 一个会话始终带同一份（换一次 = 冷起一次）；快过期先刷新、并发只刷一次、刷不成不拖累每条消息。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const HOUR = 3600_000;
const FULL = ['user:inference', 'user:mcp_servers', 'user:profile'];
const dir = mkdtempSync(path.join(tmpdir(), 'claude-side-login-'));
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
  token: 'test-token-0123456789abcdef0123456789',
  claudeAccounts: [
    { id: 'plain', label: 'P', token: 'tokP' },
    { id: 'full', label: 'F', token: 'tokF', login: { accessToken: 'login-1', refreshToken: 'r1', expiresAt: Date.now() + 7 * HOUR, scopes: FULL } },
  ],
  claudeActiveAccount: 'plain',
  claudeAutoSwitch: { enabled: true, strategy: 'smart', seamless: true },
}));
// 假钩子：刷新的次数与结果由用例定
const overlay = path.join(dir, 'overlay');
mkdirSync(path.join(overlay, 'server', 'hooks'), { recursive: true });
writeFileSync(path.join(overlay, 'server', 'hooks', 'fake-resets.mjs'),
  'export const hooks = { claudeLimitResets: (core) => ({ overview: async () => ({}), freshLogin: (id, o) => globalThis.__freshLogin(core, id, o) }) };\n');
for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES']) delete process.env[k];
process.env.BRIDGE_DATA_ROOT = dir;
process.env.BRIDGE_OVERLAY_DIR = overlay;

const fake = http.createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"usage":{"input_tokens":1,"output_tokens":1}}');
});
await new Promise((ok) => fake.listen(0, '127.0.0.1', ok));
process.env.BRIDGE_CLAUDE_UPSTREAM = `http://127.0.0.1:${fake.address().port}`;

const { initClaudeUpstream, engineUpstream } = await import('./claude-upstream.mjs');
const { claudeEngineEnv, setFreeze, setAccountLogin, accountIdForToken, noteLoginToken } = await import('./claude-account.mjs');
const { setRouterSettings } = await import('./account-router.mjs');
const { withSessionLogin } = await import('./claude-side-login.mjs');

initClaudeUpstream();
test.after(() => { fake.close(); fake.closeAllConnections(); });
test.after(() => globalThis[Symbol.for('undici.globalDispatcher.1')]?.close());
let up = null;
for (let i = 0; i < 100 && !(up = engineUpstream()); i++) await new Promise((ok) => setTimeout(ok, 20));
assert.ok(up, '代理没起来');

const MODEL = 'claude-fable-5-2';
const admin = { kind: 'admin', sandbox: false };
// 新会话落在哪个号上：把另一个冻住
const placeOn = (id) => { for (const a of ['plain', 'full']) setFreeze(a, { frozen: false }); setFreeze(id === 'full' ? 'plain' : 'full', { frozen: true }); };
const env = (o = {}) => withSessionLogin(claudeEngineEnv({}), { ctx: admin, model: MODEL, ...o });
// 让代理见过这个会话：它的 CLI 带着 token 发过一个请求
const spoke = (sid, token) => fetch(up.baseUrl + '/v1/messages?beta=true', {
  method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-claude-code-session-id': sid },
  body: JSON.stringify({ model: MODEL, max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }),
}).then((r) => r.text());
let refreshes = 0;
globalThis.__freshLogin = async () => { refreshes++; return null; };
const login = (o) => setAccountLogin('full', { accessToken: 'login-1', refreshToken: 'r1', expiresAt: Date.now() + 7 * HOUR, scopes: FULL, ...o });

test('会话落在做过完整登录的号上：带那份登录，只声明推理与账号信息两项权限，读数认得出是哪个号', async () => {
  placeOn('full');
  const e = await env();
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, 'login-1');
  assert.equal(e.CLAUDE_CODE_OAUTH_SCOPES, 'user:inference user:profile');
  assert.equal(accountIdForToken(e.CLAUDE_CODE_OAUTH_TOKEN), 'full');
});

test('落在没登录的号上、成员、快照、不经代理：原样', async () => {
  placeOn('plain');
  const e = await env();
  assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, 'tokP');
  assert.ok(!('CLAUDE_CODE_OAUTH_SCOPES' in e));
  placeOn('full');
  for (const ctx of [null, { kind: 'user', sandbox: true }, { kind: 'snap', sandbox: true }, { kind: 'user', sandbox: false }]) {
    assert.notEqual((await env({ ctx })).CLAUDE_CODE_OAUTH_TOKEN, 'login-1', JSON.stringify(ctx));
  }
  setRouterSettings({ enabled: false });
  const direct = await withSessionLogin({ CLAUDE_CODE_OAUTH_TOKEN: 'tokF' }, { ctx: admin, model: MODEL });
  assert.equal(direct.CLAUDE_CODE_OAUTH_TOKEN, 'tokF');
  setRouterSettings({ enabled: true, strategy: 'smart', seamless: true });
});

test('一个会话始终带同一份：起头用推理令牌的不中途换，带着登录的换了号、刷新过也不换', async () => {
  placeOn('full');
  await spoke('s-plain', 'tokP');
  assert.ok(!('CLAUDE_CODE_OAUTH_SCOPES' in (await env({ sid: 's-plain' }))));
  await env();                       // 登记 login-1
  await spoke('s-login', 'login-1');
  login({ accessToken: 'login-2' });
  assert.equal((await env({ sid: 's-login' })).CLAUDE_CODE_OAUTH_TOKEN, 'login-1');
  assert.equal(accountIdForToken('login-1'), 'full');
  assert.equal((await env()).CLAUDE_CODE_OAUTH_TOKEN, 'login-2');   // 新会话拿新的
});

test('放了很久、带着的登录已过期的会话：换成新的那份，不退回推理令牌', async () => {
  placeOn('full');
  noteLoginToken('long-gone', 'full', Date.now() - HOUR);
  await spoke('s-idle', 'long-gone');
  await env();
  assert.equal((await env({ sid: 's-idle' })).CLAUDE_CODE_OAUTH_TOKEN, 'login-2');
});

test('号被冻结或登录被清掉：带着的那份不再沿用', async () => {
  placeOn('plain');
  assert.equal((await env({ sid: 's-login' })).CLAUDE_CODE_OAUTH_TOKEN, 'tokP');
  placeOn('full');
  setAccountLogin('full', null);
  assert.equal((await env({ sid: 's-login' })).CLAUDE_CODE_OAUTH_SCOPES, undefined);
  login();
});

test('快过期先刷新：并发只刷一次，刷到的当场用上', async () => {
  placeOn('full');
  login({ accessToken: 'old', expiresAt: Date.now() + 30 * 60_000 });
  refreshes = 0;
  globalThis.__freshLogin = async (core, id) => {
    refreshes++;
    await new Promise((ok) => setTimeout(ok, 20));
    core.setAccountLogin(id, { ...core.accountLogin(id), accessToken: 'new', expiresAt: Date.now() + 8 * HOUR });
    return core.accountLogin(id);
  };
  const es = await Promise.all([env(), env(), env()]);
  assert.deepEqual(es.map((e) => e.CLAUDE_CODE_OAUTH_TOKEN), ['new', 'new', 'new']);
  assert.equal(refreshes, 1);
});

test('刷新不成：手头那份没到点就先用，隔一阵才再试；已经到点的不带；没有账号信息权限的不带', async () => {
  placeOn('full');
  refreshes = 0;
  globalThis.__freshLogin = async () => { refreshes++; return null; };
  login({ accessToken: 'aging', expiresAt: Date.now() + 30 * 60_000 });
  assert.equal((await env()).CLAUDE_CODE_OAUTH_TOKEN, 'aging');
  assert.equal((await env()).CLAUDE_CODE_OAUTH_TOKEN, 'aging');
  assert.equal(refreshes, 1);
  login({ accessToken: 'dead', expiresAt: Date.now() - 1000 });
  assert.notEqual((await env()).CLAUDE_CODE_OAUTH_TOKEN, 'dead');
  login({ accessToken: 'narrow', scopes: ['user:inference'] });
  assert.notEqual((await env()).CLAUDE_CODE_OAUTH_TOKEN, 'narrow');
});
