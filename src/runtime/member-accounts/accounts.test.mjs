// 成员自己的 Claude 账号：别人的 ID 等于不存在、凭据加密且挪不动、用谁的由他选、不悄悄换边、服主的令牌不出现在成员手里。
// 真沙箱那一半（读不到别人的文件、进程、端口）在 member-box/box.test.mjs。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'own-accounts-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });   // 最后再删一次：有的模块收尾后还会写日志
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', '_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL']) delete process.env[k];
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'no-login');
mkdirSync(path.join(root, 'users', '_system'), { recursive: true });
const HOST = 'sk-ant-oat01-HOST-A', HOST_B = 'sk-ant-oat01-HOST-B';
writeFileSync(path.join(root, 'config.json'), JSON.stringify({
  token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2,
  claudeAccounts: [{ id: 'a-1', label: '服主的号', token: HOST }, { id: 'a-2', label: '服主的号二', token: HOST_B }], claudeActiveAccount: 'a-1',
}));
// 假上游：记下每个请求带的认证，按 reply 回
const seen = [];
let reply = () => ({ status: 200, headers: {}, body: { ok: 1 } });
const upstream = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const r = { url: req.url, auth: req.headers.authorization || '', key: req.headers['x-api-key'] || '', headers: req.headers, body };
  seen.push(r);
  const out = reply(r);
  if (out.sse) { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of out.sse) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); if (!out.hang) res.end(); return; }
  res.writeHead(out.status, { 'content-type': 'application/json', 'anthropic-organization-id': 'HOST-ORG', ...out.headers });
  res.end(JSON.stringify(out.body));
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
process.env.BRIDGE_CLAUDE_UPSTREAM = 'http://127.0.0.1:' + upstream.address().port;

const own = await import('../member-accounts.mjs');
const vault = await import('./vault.mjs');
const box = await import('../member-box.mjs');
const { activeAccountId, claudeEngineEnv, setActive, setEngineUpstream } = await import('../claude-account.mjs');
const { config } = await import('../../config/index.mjs');
const { servedAccount, memberSid } = await import('../claude-upstream.mjs');
const router = await import('../account-router.mjs');
const status = await import('../status.mjs');
const { holdAdmitted, holdShared } = await import('./lease.mjs');
const P = await import('../claude-providers.mjs');
const { setPolicy } = await import('../policy.mjs');
const { _resetClaudeSourceForTest, sharedWorked } = await import('./claude.mjs');
const { _closeDoorForTest } = await import('../member-box/door.mjs');

const ctxOf = (id, more = {}) => {
  const cwd = path.join(root, 'users', id), dataDir = path.join(cwd, '.bridge');
  return { kind: 'user', user: id, key: 'u:' + id, actor: 'u:' + id, scope: 'u:' + id, sandbox: true, shell: true, cwd, dataDir, configDir: path.join(dataDir, 'claude'), allowClaude: true, ...more };
};
const alice = ctxOf('alice'), bob = ctxOf('bob');
const add = (id, token, label) => own.addOwn(id, 'claude', { label, secret: { token } }).id;
// 官方程序手里那份占位凭据放在哪个请求头里
const creds = (env) => (env.ANTHROPIC_API_KEY ? { 'x-api-key': env.ANTHROPIC_API_KEY } : { authorization: 'Bearer ' + (env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_AUTH_TOKEN) });
const full = (id) => status.applyRateLimit({ rateLimitType: 'five_hour', status: 'rejected', resetsAt: Date.now() + 3600_000 }, id);
before(async () => { setPolicy({ member: { ownAccounts: true, hostSubscription: true } }); box._forceBoxForTest(true); await box.ensureDoor(); });
// 本机代理常驻、连接也留着，跑完自己退
after(() => { upstream.closeAllConnections(); upstream.close(); _closeDoorForTest(); rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
beforeEach(() => { for (const id of ['alice', 'bob']) own.dropMember(id); _resetClaudeSourceForTest(); seen.length = 0; reply = () => ({ status: 200, headers: {}, body: { ok: 1 } }); });

test('凭据：落盘是密文，挪到别人名下、挪到自己的另一个账号下都解不开；删号连盐一起没', () => {
  const a = add('alice', 'ALICE-SECRET-TOKEN'), a2 = add('alice', 'ALICE-SECOND'), b = add('bob', 'BOB-SECRET-TOKEN');
  assert.equal(own.ownSecret('alice', 'claude', a).token, 'ALICE-SECRET-TOKEN');
  const dir = (m) => path.join(root, 'users', '_system', 'member-accounts', m);
  const every = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
  assert.doesNotMatch(every(path.join(root, 'users')), /ALICE-SECRET-TOKEN|BOB-SECRET-TOKEN/);
  // 别人的 ID：四种口径都当不存在
  assert.equal(own.ownSecret('bob', 'claude', a), null);
  assert.equal(own.ownAccount('bob', 'claude', a), null);
  for (const f of [() => own.removeOwn('bob', 'claude', a), () => own.setActiveOwn('bob', 'claude', a), () => own.freezeOwn('bob', 'claude', a, { frozen: true }), () => own.updateOwn('bob', 'claude', a, { label: 'x' }), () => own.moveOwn('bob', 'claude', a, 1), () => own.replaceOwnSecret('bob', 'claude', a, { token: 'x' })]) assert.equal(f().error, '未找到该账号');
  // 把 alice 的密文盖到 bob 的账号上、盖到她自己的另一个账号上
  copyFileSync(path.join(dir('alice'), a + '.enc'), path.join(dir('bob'), b + '.enc'));
  assert.equal(own.ownSecret('bob', 'claude', b), null);
  copyFileSync(path.join(dir('alice'), a + '.enc'), path.join(dir('alice'), a2 + '.enc'));
  assert.equal(own.ownSecret('alice', 'claude', a2), null);
  assert.equal(vault.open('../_system', a), null);
  assert.throws(() => vault.seal('../_system', a, {}), /成员 id/);
  own.dropMember('alice');
  assert.equal(existsSync(dir('alice')), false);
});

test('没加自己的账号时：和以前一样用服主的，但手里只有占位令牌，请求由服务端代签', async () => {
  const p = own.pickClaude(alice);
  assert.deepEqual([p.side, p.acct], ['shared', 'a-1']);
  const env = claudeEngineEnv(alice);
  assert.doesNotMatch(JSON.stringify(env), /HOST-A|HOST-B/);
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{40}\/claude\/shared$/);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1', '占位令牌不拿去直连官方接口');
  const post = (url, h = {}, o = {}) => fetch(url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', ...creds(env), ...h }, body: '{"model":"claude-opus-5-6"}', ...o });
  // 没有对话在跑：门不签
  assert.equal((await post(env.ANTHROPIC_BASE_URL)).status, 403);
  const release = holdShared('alice');
  // 只换凭据：CLI 带来的头原样过去，没多没少
  const its = { 'anthropic-beta': 'one,two', 'anthropic-version': '2023-06-01', 'x-app': 'cli', 'x-claude-code-session-id': 'S1' };
  const r = await post(env.ANTHROPIC_BASE_URL, its);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('anthropic-organization-id'), null);
  assert.deepEqual(Object.fromEntries(Object.entries(seen.at(-1).headers).filter(([k]) => /^(anthropic-|x-|authorization)/.test(k))), { ...its, authorization: 'Bearer ' + HOST });
  // 服主切号：下一个请求就用新的，成员这边不用重起
  setActive('a-2');
  await post(env.ANTHROPIC_BASE_URL); assert.equal(seen.at(-1).auth, 'Bearer ' + HOST_B);
  setActive('a-1');
  // 只签模型请求：账号资料、用量、文件这些接口一律不通
  for (const p2 of ['/api/oauth/profile', '/api/oauth/usage', '/v1/files', '/v1/sessions', '/v1/messages/../../api/oauth/profile', '/v1/messages/batches']) {
    const n = seen.length;
    const res = await new Promise((resolve) => { const u = new URL(env.ANTHROPIC_BASE_URL); http.request({ host: u.hostname, port: u.port, path: u.pathname + p2, method: 'GET' }, (x) => { x.resume(); resolve(x); }).end(); });
    assert.equal(res.statusCode, 404, p2); assert.equal(seen.length, n, p2);
  }
  // 拿自己的令牌去走别人的门、去带别人的子 agent 令牌：都不认
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  assert.equal((await post(env.ANTHROPIC_BASE_URL + '/r/' + providerRouteToken('u:bob'))).status, 404);
  assert.equal((await post(env.ANTHROPIC_BASE_URL + '/r/' + providerRouteToken('admin'))).status, 404);
  assert.equal((await post(env.ANTHROPIC_BASE_URL.replace(/\/[0-9a-f]{40}\//, '/' + 'f'.repeat(40) + '/'))).status, 404);
  release();
  assert.equal((await post(env.ANTHROPIC_BASE_URL)).status, 403);
});

test('自己的账号：加了不会自动改用，选了才用；令牌只进他自己的环境，直连官方', () => {
  const a = add('alice', 'ALICE-1', '主号');
  assert.equal(own.pickClaude(alice).side, 'shared');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  const p = own.pickClaude(alice);
  assert.deepEqual([p.side, p.acct, p.label, p.moved], ['own', a, '主号', '']);
  const env = claudeEngineEnv(alice);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'ALICE-1');
  assert.equal(env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, undefined, '自己的账号照官方程序原样跑');
  assert.equal(own.pickClaude(bob).side, 'shared');
  assert.doesNotMatch(JSON.stringify(claudeEngineEnv(bob)), /ALICE-1|HOST-/);
  // 管理员代聊、插件代跑：只能花服主的，动不了他自己的
  for (const c of [ctxOf('alice', { actor: 'admin' }), ctxOf('alice', { proxied: true })]) {
    assert.equal(own.pickClaude(c).side, 'shared');
    assert.doesNotMatch(JSON.stringify(claudeEngineEnv(c)), /ALICE-1/);
  }
});

test('服主没开放、后来又关掉：选了自己的就停下说明，不替他换成服主的', () => {
  add('alice', 'ALICE-1', '主号');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  setPolicy({ member: { ownAccounts: false } });
  try {
    assert.equal(own.pickClaude(alice).side, 'none');
    const env = claudeEngineEnv(alice);
    assert.deepEqual([env.CLAUDE_CODE_OAUTH_TOKEN, env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_BASE_URL], [undefined, undefined, undefined, undefined]);
    assert.equal(own.pickClaude(bob).side, 'shared');
  } finally { setPolicy({ member: { ownAccounts: true } }); }
});

test('自己的一个用尽换自己的下一个；关掉就不换', () => {
  const a = add('alice', 'T1', '一'), b = add('alice', 'T2', '二'), c = add('alice', 'T3', '三');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  own.freezeOwn('alice', 'claude', b, { frozen: true });
  full(a);
  // 只看不动
  assert.equal(own.pickClaude(alice, { peek: true }).acct, c);
  assert.equal(own.ownAccounts('alice', 'claude').find((x) => x.active).id, a);
  const p = own.pickClaude(alice);
  assert.equal(p.acct, c);
  assert.deepEqual([p.switched.from, p.switched.to], ['一', '三']);
  assert.equal(own.pickClaude(alice).switched, null);   // 换过去以后就一直用它，不再提示
  own.setActiveOwn('alice', 'claude', a);
  own.setOwnPrefs('alice', 'claude', { autoNext: false });
  assert.equal(own.pickClaude(alice).acct, a);
});

test('重新登录：登录失效的标记当场作废，撞了限额的不跟着清', async () => {
  const { ownAdapter } = own, a = add('alice', 'T1', '一');
  const block = () => ownAdapter('claude').view(alice).accounts.find((x) => x.id === a).block?.type || '';
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  await own.claudeLimitHit(alice, own.pickClaude(alice), a, { kind: 'auth', model: 'claude-opus-5-6' });
  assert.equal(block(), 'auth');
  assert.equal(ownAdapter('claude').replace('alice', a, { token: '不像令牌' }).error?.length > 0, true);
  assert.equal(block(), 'auth', '没换成的不算');
  assert.equal(ownAdapter('claude').replace('alice', a, { token: 'sk-ant-oat01-' + 'n'.repeat(60) }).ok, true);
  assert.equal(block(), '');
  full(a); ownAdapter('claude').replace('alice', a, { token: 'sk-ant-oat01-' + 'm'.repeat(60) });
  assert.equal(block(), 'five_hour');
});

test('不悄悄换边：自己的用尽了，没开开关就停在自己的上；开了才换，换了带着原因', async () => {
  const a = add('alice', 'T1', '一');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  full(a);
  assert.equal(own.pickClaude(alice).side, 'own');
  own.setOwnPrefs('alice', 'claude', { ownToShared: true });
  const p = own.pickClaude(alice);
  assert.deepEqual([p.side, p.moved], ['shared', 'own']);
  assert.ok(p.reason);
  // 冻结到一个可用的都没有、又没开开关：说清楚，不去用服主的
  own.setOwnPrefs('alice', 'claude', { ownToShared: false });
  own.freezeOwn('alice', 'claude', a, { frozen: true });
  assert.equal(own.pickClaude(alice).side, 'none');
});

test('反过来也一样：服主的用尽了，没开开关不动自己的', async () => {
  const a = add('alice', 'T1', '一');
  own.setOwnPrefs('alice', 'claude', { source: 'shared' });
  const info = { kind: 'rate_limit', type: 'five_hour', resetsAt: Date.now() + 3600_000, model: 'claude-opus-5-6' };
  assert.equal(await own.claudeLimitHit(alice, own.pickClaude(alice), 'a-1', info), null);
  assert.equal(own.pickClaude(alice).side, 'shared');
  own.setOwnPrefs('alice', 'claude', { sharedToOwn: true });
  _resetClaudeSourceForTest();
  const sw = await own.claudeLimitHit(alice, own.pickClaude(alice), 'a-1', info);
  assert.equal(sw.crossed, 'own');
  const p = own.pickClaude(alice);
  assert.deepEqual([p.side, p.acct, p.moved], ['own', a, 'shared']);
  // 自己的也撞了：服主那边还没恢复，停下，不来回倒
  assert.equal(await own.claudeLimitHit(alice, p, a, info), null);
  // bob 不受影响：替 alice 记的那一笔只管她
  assert.equal(own.pickClaude(bob).side, 'shared');
});

test('自己的撞墙：换到自己的下一个；没有下一个、没开开关就停下', async () => {
  const a = add('alice', 'T1', '一'), b = add('alice', 'T2', '二');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  const info = { kind: 'auth', model: 'claude-opus-5-6' };
  const sw = await own.claudeLimitHit(alice, own.pickClaude(alice), a, info);
  assert.deepEqual([sw.own, sw.fromLabel, sw.toLabel], [true, '一', '二']);
  assert.equal(own.pickClaude(alice).acct, b);
  assert.equal(await own.claudeLimitHit(alice, own.pickClaude(alice), b, info), null);
  // 自己的号撞墙不影响服主的号池
  assert.equal(router.accountBlock('a-1', 'claude-opus-5-6'), null);
});

test('自己的轮：用量弹层报自己的号；服主的只报额度，不报是哪个号', () => {
  const a = add('alice', 'T1', '一');
  status.applyProbedLimits({ five_hour: { status: 'allowed', pct: 12, resetsAt: Date.now() + 1e6 } }, 'a-1');
  const s = own.memberLimitsView(alice, 'S1');
  assert.deepEqual([s.side, s.account, s.label], ['shared', '', undefined]);
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  status.applyProbedLimits({ five_hour: { status: 'allowed', pct: 34, resetsAt: Date.now() + 1e6 } }, a);
  const o = own.memberLimitsView(alice, 'S1');
  assert.deepEqual([o.side, o.account, o.label, o.limits.five_hour.pct], ['own', a, '一', 34]);
});

test('花服主的按代签的请求当场入账：不带会话 ID、绕开 CLI 直接打门的也算', async () => {
  const users = await import('../../users.mjs');
  if (!users.getUser('dave')) await users.createUser('dave', 'pw-12345678', 'pro', { trustAck: 1 });
  const id = users.accountIdOf('dave'), dave = ctxOf(id);
  const usage = { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 0 };
  reply = () => ({ status: 200, headers: {}, body: { type: 'message', usage } });
  const env = claudeEngineEnv(dave), url = env.ANTHROPIC_BASE_URL + '/v1/messages', release = holdShared(id);
  await (await fetch(url, { method: 'POST', headers: creds(env), body: '{"model":"claude-opus-5-6"}' })).text();
  await (await fetch(url, { method: 'POST', headers: { ...creds(env), 'x-claude-code-session-id': 'S9' }, body: '{"model":"claude-haiku-5-5"}' })).text();
  release();
  await new Promise((r) => setTimeout(r, 20));
  const t = users.usageWindow(id).today;
  // opus：1000×5 + 100000×0.5 + 1000×25 = 0.08；haiku 是它的五分之一
  assert.deepEqual([t.tokens, t.costUsd, t.turns, users.getUsage(id).calls], [204_000, 0.096, 0, 0]);
  assert.equal(own.takeLent(id, 'S9').tokens, 102_000);
  assert.equal(own.takeLent(id, 'S9').tokens, 0);
  // 自己的号走门时不入账
  add(id, 'DAVE-1', '一');
  own.setOwnPrefs(id, 'claude', { source: 'own' });
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  const mine = claudeEngineEnv(dave, { route: providerRouteToken('u:' + id) });
  assert.match(mine.ANTHROPIC_BASE_URL, /\/claude\/own\/r\//);
  await (await fetch(mine.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer ' + mine.CLAUDE_CODE_OAUTH_TOKEN }, body: '{"model":"claude-opus-5-6"}' })).text();
  assert.equal(seen.at(-1).auth, 'Bearer DAVE-1');
  assert.equal(users.usageWindow(id).today.tokens, 204_000);
});

test('会话 ID 写成别人的：只落在自己名下，碰不到别人的记录', async () => {
  const release = holdShared('bob'), env = claudeEngineEnv(bob);
  await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { ...creds(env), 'x-claude-code-session-id': 'ALICE-SESSION' }, body: '{"model":"claude-opus-5-6"}' });
  release();
  assert.equal(servedAccount('ALICE-SESSION'), '');
  assert.equal(servedAccount(memberSid('bob', 'ALICE-SESSION')), 'a-1');
});

test('来源台账：分段认得准；主线程换过边之后，子 agent 的型号重新记；管理员不记', () => {
  const say = (o) => own.noteSource(alice, { agent: 'claude', sid: 'S', ...o });
  const at = own.sourceReader(alice);
  assert.equal(at('claude', 'S', '', 100), '');
  say({ side: 'shared', at: 1000 }); say({ side: 'own', ref: 'svc', model: 'glm', at: 2000 });
  say({ side: 'own', ref: 'o-1', at: 3000 }); say({ side: 'own', ref: 'svc', model: 'glm', at: 3500 });
  say({ side: 'shared', at: 4000 });
  assert.deepEqual([999, 1000, 2999, 3000, 3999, 4000].map((t) => at('claude', 'S', '', t)), ['', 's', 's', 'o', 'o', 's']);
  assert.deepEqual([1500, 2500, 3600].map((t) => at('claude', 'S', 'glm', t)), ['s', 'o', 'o']);
  assert.equal(own.sourceReader(bob)('claude', 'S', '', 5000), '');
  assert.equal(own.noteSource({ kind: 'admin', dataDir: root }, { agent: 'claude', sid: 'S', side: 'own' }), null);
  assert.doesNotMatch(readFileSync(path.join(alice.dataDir, 'usage-sources.jsonl'), 'utf8'), /a-1/);
});

test('接口：别人的 ID 回不存在；管理员没有这个接口；凭据只进不出；关了功能只剩移除和改来源', async () => {
  const { registerOwnAccountRoutes } = await import('../../routes/own-accounts.mjs');
  const { Readable } = await import('node:stream');
  const users = await import('../../users.mjs');
  for (const n of ['alice', 'bob']) if (!users.getUser(n)) await users.createUser(n, 'pw-12345678', 'pro', { trustAck: 1 });
  const uid = { alice: users.accountIdOf('alice'), bob: users.accountIdOf('bob') };
  const routes = {};
  let who = null;
  registerOwnAccountRoutes({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, { identify: () => who });
  const call = async (as, m, p, body = {}) => {
    who = as === 'admin' ? { kind: 'admin' } : as === 'share' ? { kind: 'share', id: 'x' } : { kind: 'user', user: uid[as], name: as, tier: 'pro' };
    const res = { code: 0, body: '', writeHead(c) { this.code = c; }, end(x) { this.body = x; } };
    await routes[m + ' /api/own-accounts' + p](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {} }), res, new URL('http://x/api/own-accounts' + p + '?agent=' + (body.agent || 'claude')));
    return { code: res.code, ...JSON.parse(res.body), raw: res.body };
  };
  const T = 'sk-ant-oat01-' + 'a'.repeat(60);
  const one = await call('alice', 'POST', '/add', { label: '主号', token: ' ' + T + '\n' });
  assert.equal(one.code, 200, one.raw);
  assert.equal(one.first, true);
  assert.equal(one.accounts[0].label, '主号');
  assert.equal(own.ownSecret(uid.alice, 'claude', one.id).token, T);
  assert.match((await call('alice', 'POST', '/add', { token: 'sk-ant-api03-' + 'a'.repeat(60) })).error, /API Key/);
  assert.equal((await call('alice', 'POST', '/add', { token: T + '; rm' })).code, 400);
  assert.equal((await call('bob', 'GET', '')).accounts.length, 0);
  for (const [p, b] of [['/active', {}], ['/move', { delta: 1 }], ['/freeze', { frozen: true }], ['/update', { label: 'x' }], ['/update', { token: T }], ['/remove', {}], ['/login/start', {}]]) {
    const r = await call('bob', 'POST', p, { id: one.id, ...b });
    // 登录要先有官方程序；这台机器上没有时同样不能泄露「这个账号是有的」
    assert.ok([404, 400].includes(r.code), p + r.raw);
    assert.doesNotMatch(r.raw, /主号/, p);
  }
  assert.equal(own.ownAccount(uid.alice, 'claude', one.id).label, '主号');
  for (const as of ['admin', 'share']) for (const [m, p] of [['GET', ''], ['POST', '/add'], ['POST', '/remove'], ['POST', '/prefs']]) assert.ok([401, 403].includes((await call(as, m, p, { id: one.id, token: T })).code), as + p);
  assert.equal((await call('alice', 'GET', '', { agent: 'constructor' })).code, 404);
  assert.doesNotMatch(one.raw + (await call('alice', 'GET', '')).raw, /sk-ant-oat01-a{10}/);
  setPolicy({ member: { ownAccounts: false } });
  assert.equal((await call('alice', 'POST', '/add', { token: T })).code, 403);
  assert.equal((await call('alice', 'POST', '/prefs', { source: 'shared' })).code, 200);
  assert.equal((await call('alice', 'POST', '/remove', { id: one.id })).code, 200);
  setPolicy({ member: { ownAccounts: true } });
});

test('停用保留、删除清光：连自己填的 API Key 一起删，归档的数据里没有凭据', async () => {
  const { deleteAccount, ARCHIVE_DIR } = await import('../account-lifecycle.mjs');
  const users = await import('../../users.mjs');
  const { createProvider, listProviders } = await import('../claude-providers.mjs');
  await users.createUser('carol', 'pw-12345678', 'pro', { trustAck: 1 });
  const id = users.accountIdOf('carol'), key = 'u:' + id;
  const a = own.addOwn(id, 'claude', { label: 'x', secret: { token: 'CAROL-TOKEN' } }).id;
  createProvider({ name: '我的', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'CAROL-API-KEY', models: [{ id: 'm1' }] }, key);
  assert.equal(listProviders(key).length, 1);
  own.noteSource(key, { agent: 'claude', sid: 'S', side: 'own', ref: a });
  const r = await deleteAccount('carol', { mode: 'archive', drainMs: 10 });
  assert.equal(r.data, 'archived', JSON.stringify(r));
  assert.equal(own.ownAccounts(id, 'claude').length, 0);
  assert.equal(listProviders(key).length, 0);
  assert.equal(existsSync(path.join(root, 'claude-providers', 'users', id)), false);
  const text = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'latin1')).join('\n');
  assert.doesNotMatch(text(ARCHIVE_DIR), /CAROL-TOKEN|CAROL-API-KEY/);
  assert.doesNotMatch(text(path.join(root, 'users', '_system')), /CAROL-TOKEN/);
});

/** 真的建一个成员（额度、用量按账号记），回 [账号 id, 上下文]。 */
async function realMember(name) {
  const users = await import('../../users.mjs');
  if (!users.getUser(name)) await users.createUser(name, 'pw-12345678', 'pro', { trustAck: 1 });
  const id = users.accountIdOf(name);
  return { users, id, ctx: ctxOf(id) };
}
const until = async (ok, ms = 2000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 10)); } return true; };

test('额度用完：门上不再签；开跑前过了额度闸的那一轮可以跑完', async () => {
  const { users, id, ctx } = await realMember('erin');
  setPolicy({ quota: { dayTurns: 1 } });
  const release = holdShared(id);
  try {
    const env = claudeEngineEnv(ctx), pick = own.pickClaude(ctx), t0 = Date.now();
    const post = () => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { ...creds(env), 'x-claude-code-session-id': 'E1' }, body: '{"model":"claude-opus-5-6"}' });
    assert.equal((await post()).status, 200);
    assert.equal(own.claudeRefused(ctx, pick, { sid: 'E1', since: t0 }), null);
    users.noteTurnStart(id);
    const no = await post();
    assert.equal(no.status, 403);
    assert.match(await no.text(), /额度已用尽/);
    const why = own.claudeRefused(ctx, pick, { sid: 'E1', since: t0 });
    assert.deepEqual([why.kind, why.next], ['quota', null]); assert.match(why.title + why.message, /额度/);
    const go = holdAdmitted(id);
    assert.equal((await post()).status, 200);
    go();
    assert.equal((await post()).status, 403);
  } finally { release(); setPolicy({ quota: { dayTurns: 0 } }); }
});

test('回答到一半断开：已经用掉的照样入账，输出按收到的正文估；没断的不重复记', async () => {
  const { users, id, ctx } = await realMember('fay');
  const start = { type: 'message_start', message: { usage: { input_tokens: 1000, cache_read_input_tokens: 100_000, output_tokens: 1 } } };
  const words = Array.from({ length: 40 }, () => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x'.repeat(400) } }));
  const release = holdShared(id), env = claudeEngineEnv(ctx), url = env.ANTHROPIC_BASE_URL + '/v1/messages', headers = creds(env);
  try {
    reply = () => ({ sse: [start, ...words], hang: true });
    const ac = new AbortController();
    const r = await fetch(url, { method: 'POST', headers, body: '{"model":"claude-opus-5-6","stream":true}', signal: ac.signal });
    const rd = r.body.getReader(); let got = 0; while (got < 16_000) got += (await rd.read()).value.length;
    ac.abort();
    assert.ok(await until(() => users.usageWindow(id).today.tokens > 0), '断开后入了账');
    const t = users.usageWindow(id).today.tokens;
    assert.ok(t > 101_000 + 3000 && t < 101_000 + 6000, String(t));
    reply = () => ({ sse: [start, ...words, { type: 'message_delta', usage: { output_tokens: 500 } }, { type: 'message_stop' }] });
    await (await fetch(url, { method: 'POST', headers, body: '{"model":"claude-opus-5-6","stream":true}' })).text();
    await new Promise((x) => setTimeout(x, 30));
    assert.equal(users.usageWindow(id).today.tokens - t, 101_500);
    // 真的输出数已经给了、还没正式结束就断开：以真的为准，不拿估的盖过去
    const t2 = users.usageWindow(id).today.tokens;
    reply = () => ({ sse: [start, ...words, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 's'.repeat(9000) } }, { type: 'message_delta', usage: { output_tokens: 500 } }], hang: true });
    const ac2 = new AbortController(), rd2 = (await fetch(url, { method: 'POST', headers, body: '{"model":"claude-opus-5-6","stream":true}', signal: ac2.signal })).body.getReader();
    let text = ''; while (!text.includes('message_delta')) text += new TextDecoder().decode((await rd2.read()).value);
    ac2.abort();
    assert.ok(await until(() => users.usageWindow(id).today.tokens > t2));
    assert.equal(users.usageWindow(id).today.tokens - t2, 101_500);
  } finally { release(); }
});

test('共享的第三方服务，流式回答中途断开：照样入账，上游连接放得掉', async () => {
  const { users, id, ctx } = await realMember('ivy');
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  let closed = 0;
  const sse = (s, e) => s.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  const third = http.createServer(async (q, s) => {
    for await (const _ of q); s.on('close', () => { closed++; });
    s.writeHead(200, { 'content-type': 'text/event-stream' });
    sse(s, { type: 'message_start', message: { model: 'big-1', usage: { input_tokens: 700, output_tokens: 1 } } });
    const more = setInterval(() => sse(s, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'y'.repeat(4000) } }), 2);
    s.on('close', () => clearInterval(more));
  });
  await new Promise((r) => third.listen(0, '127.0.0.1', r));
  const p = P.createProvider({ name: '共享的', baseUrl: 'http://127.0.0.1:' + third.address().port, apiKey: 'HOST-THIRD', shared: true, compat: { useProxy: false }, retries: 0, models: [{ id: 'big-1' }] });
  const release = holdShared(id), env = claudeEngineEnv(ctx, { route: providerRouteToken('u:' + id) });
  try {
    const ac = new AbortController();
    const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: creds(env), signal: ac.signal, body: JSON.stringify({ model: P.customModelId(p.id, 'big-1'), stream: true, max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
    const rd = r.body.getReader(); let got = 0; while (got < 40_000) got += (await rd.read()).value.length;
    ac.abort();
    assert.ok(await until(() => users.usageWindow(id).today.tokens > 0), '入了账');
    assert.ok(users.usageWindow(id).today.tokens > 700 + 8000, String(users.usageWindow(id).today.tokens));
    assert.ok(await until(() => closed === 1), '上游连接放掉了');
  } finally { release(); P.deleteProvider(p.id); third.closeAllConnections(); third.close(); }
});

test('共享的 OpenAI 协议服务，上游半路断流或会话停止：按收到的正文入账，不记成 0；一个字没给就报错的不入账', async () => {
  const { users, id, ctx } = await realMember('jude');
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  let how = '';
  const third = http.createServer(async (q, s) => {
    for await (const _ of q);
    s.writeHead(200, { 'content-type': 'text/event-stream' });
    if (how === 'refused') { s.end('data: {"error":{"message":"boom"}}\n\n'); return; }
    if (how === 'mute') { s.write(': loading\n\n'); return; }
    for (let i = 0; i < 20; i++) s.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'y'.repeat(4000) } }] })}\n\n`);
    if (how !== 'stop') setTimeout(() => (how === 'drop' ? s.destroy() : s.end('data: {"error":{"message":"boom"}}\n\n')), 40);
  });
  await new Promise((r) => third.listen(0, '127.0.0.1', r));
  const p = P.createProvider({ name: '共享的', protocol: 'openai', baseUrl: `http://127.0.0.1:${third.address().port}/v1`, apiKey: 'HOST-THIRD', shared: true, compat: { useProxy: false }, retries: 0, models: [{ id: 'big-1' }] });
  const release = holdShared(id), env = claudeEngineEnv(ctx, { route: providerRouteToken('u:' + id) });
  const today = () => users.usageWindow(id).today.tokens;
  const ask = (signal) => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: creds(env), signal, body: JSON.stringify({ model: P.customModelId(p.id, 'big-1'), stream: true, max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
  try {
    for (how of ['drop', 'error', 'stop']) {
      const was = today(), ac = new AbortController(), r = await ask(ac.signal);
      if (how === 'stop') { const rd = r.body.getReader(); let got = 0; while (got < 80_000) got += (await rd.read()).value.length; ac.abort(); } else await r.text();
      assert.ok(await until(() => today() > was), how);
      const used = today() - was;
      assert.ok(used > 19_000 && used < 22_000, `${how}: ${used}`);
    }
    how = 'refused';
    const was = today();
    assert.match(await (await ask()).text(), /event: error/);
    assert.equal(today(), was, '上游没有受理，输入不收');
    how = 'mute';
    const ac = new AbortController(), rd = (await ask(ac.signal)).body.getReader();
    await rd.read(); ac.abort();
    assert.ok(await until(() => today() > was), '还没出字就停下：输入照收');
  } finally { release(); P.deleteProvider(p.id); third.closeAllConnections(); third.close(); }
});

test('子 agent 派给服主共享的第三方服务：按请求入账；用自己账号跑的轮里，额度用完了也派不动', async () => {
  const { users, id, ctx } = await realMember('gus');
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  const third = http.createServer(async (q, s) => { for await (const _ of q); s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify({ type: 'message', role: 'assistant', model: 'big-1', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 700, output_tokens: 50 } })); });
  await new Promise((r) => third.listen(0, '127.0.0.1', r));
  const p = P.createProvider({ name: '共享的', baseUrl: 'http://127.0.0.1:' + third.address().port, apiKey: 'HOST-THIRD', shared: true, compat: { useProxy: false }, retries: 0, models: [{ id: 'big-1' }] });
  add(id, 'GUS-1', '一'); own.setOwnPrefs(id, 'claude', { source: 'own' });
  const release = holdShared(id);
  const env = claudeEngineEnv(ctx, { route: providerRouteToken('u:' + id) });
  assert.match(env.ANTHROPIC_BASE_URL, /\/claude\/own\/r\//);
  const post = () => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN, 'x-claude-code-session-id': 'G1' }, body: JSON.stringify({ model: P.customModelId(p.id, 'big-1'), max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }) });
  try {
    const r = await post(); assert.equal(r.status, 200, await r.clone().text()); await r.text();
    assert.ok(await until(() => users.usageWindow(id).today.tokens === 750), String(users.usageWindow(id).today.tokens));
    assert.equal(own.takeLent(id, 'G1').tokens, 750);
    setPolicy({ quota: { dayTurns: 1 } }); users.noteTurnStart(id);
    const no = await post(); assert.equal(no.status, 403); assert.match(await no.text(), /额度已用尽/);
  } finally { release(); setPolicy({ quota: { dayTurns: 0 } }); P.deleteProvider(p.id); third.closeAllConnections(); third.close(); }
});

test('服主那边用不了的标记：只满了 Opus 不耽误 Sonnet；换了号、又跑通了就作废', async () => {
  const mine = add('alice', 'T1', '一');
  own.setOwnPrefs('alice', 'claude', { source: 'shared', sharedToOwn: true });
  const side = (model) => own.pickClaude(alice, { model, peek: true }).side;
  const hit = (type) => own.claudeLimitHit(alice, own.pickClaude(alice, { model: 'claude-opus-5-6' }), 'a-1', { kind: 'rate_limit', type, resetsAt: Date.now() + 3600_000, model: 'claude-opus-5-6' });
  await hit('seven_day_opus');
  assert.deepEqual([side('claude-opus-5-6'), side('claude-sonnet-5-6')], ['own', 'shared']);
  setActive('a-2'); assert.equal(side('claude-opus-5-6'), 'shared', '服主换了号');
  setActive('a-1'); assert.equal(side('claude-opus-5-6'), 'own');
  sharedWorked({ member: 'alice', acct: 'a-1', model: 'claude-opus-5-6' });
  assert.equal(side('claude-opus-5-6'), 'shared', '又跑通了');
  await hit('five_hour');
  assert.equal(side('claude-sonnet-5-6'), 'own', '各型号共用的额度满了，别的型号也用不了');
  assert.ok(mine);
});

test('自动继续等到什么时候：他在服主那边的额度用完了，不能拿号池的恢复时间当准', async () => {
  const { users, id, ctx } = await realMember('hal');
  const a = add(id, 'H1', '一'); own.setOwnPrefs(id, 'claude', { source: 'own', ownToShared: true });
  full(a);
  const at = () => own.claudeAvailableAt('claude-opus-5-6', 'u:' + id);
  const own1 = own.ownAdapter('claude').view(ctx).accounts[0].block.until;
  setPolicy({ quota: { dayTurns: 1 } }); users.noteTurnStart(id);
  try { assert.equal(at(), own1); } finally { setPolicy({ quota: { dayTurns: 0 } }); }
});

/** 照官方程序的样子经门发一个请求：手里是起进程时给的那份占位凭据。 */
const ask = (env, sid, h) => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { ...(h || creds(env)), 'x-claude-code-session-id': sid }, body: '{"model":"claude-opus-5-6"}' });
const HOST_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'];
const clearHostEnv = () => { for (const k of HOST_ENV) delete process.env[k]; config.anthropicApiKey = ''; };

test('服主那份认证换了种类：不拿手里这一种的头去配另一种的凭据，拒掉这个请求，换个进程按新的来', async () => {
  const release = holdShared('alice'), t0 = Date.now();
  try {
    const was = own.pickClaude(alice), old = claudeEngineEnv(alice);
    assert.equal(was.kind, 'oauth');
    assert.equal((await ask(old, 'K1')).status, 200);
    process.env.ANTHROPIC_API_KEY = 'HOST-KEY';
    const n = seen.length, no = await ask(old, 'K1');
    assert.equal(no.status, 403); assert.match(await no.text(), /已变更/);
    assert.equal(seen.length, n, '没有发给上游');
    const why = own.claudeRefused(alice, was, { sid: 'K1', since: t0 });
    assert.deepEqual([why.kind, why.next.changed, why.next.crossed], ['auth', true, undefined]);
    assert.equal(own.claudeRefused(alice, was, { sid: 'K1', since: Date.now() + 1 }), null, '上一轮收尾以后才拒的，不算到下一轮');
    assert.equal(own.claudeRefused(bob, own.pickClaude(bob), { sid: 'K1', since: t0 }), null, '会话编号一样也只管自己的');
    // 新进程：换成另一种占位凭据，也看不到真的
    const p = own.pickClaude(alice), key = claudeEngineEnv(alice);
    assert.deepEqual([p.kind, p.acct, key.CLAUDE_CODE_OAUTH_TOKEN], ['key', '', undefined]);
    assert.doesNotMatch(JSON.stringify(key), /HOST-/);
    assert.equal((await ask(key, 'K1')).status, 200);
    assert.deepEqual([seen.at(-1).key, seen.at(-1).auth], ['HOST-KEY', '']);
    assert.deepEqual(own.memberLimitsView(alice, 'K1').limits, {}, 'API Key 没有订阅的额度读数，不拿号池的顶上');
    // 服主接的是自己的网关
    delete process.env.ANTHROPIC_API_KEY;
    Object.assign(process.env, { ANTHROPIC_AUTH_TOKEN: 'HOST-GATE', ANTHROPIC_BASE_URL: process.env.BRIDGE_CLAUDE_UPSTREAM + '/gate' });
    assert.equal((await ask(key, 'K1')).status, 403);
    const gate = claudeEngineEnv(alice);
    assert.deepEqual([own.pickClaude(alice).kind, gate._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL], ['bearer', undefined]);
    assert.doesNotMatch(JSON.stringify(gate), /HOST-/);
    assert.equal((await ask(gate, 'K1')).status, 200);
    assert.deepEqual([seen.at(-1).url, seen.at(-1).auth, seen.at(-1).key], ['/gate/v1/messages', 'Bearer HOST-GATE', '']);
  } finally { clearHostEnv(); release(); }
});

test('手里拿的不是占位凭据（项目设置里另指定了一份）：不代签，说清楚，不怪服主的号', async () => {
  const release = holdShared('alice'), t0 = Date.now();
  try {
    const p = own.pickClaude(alice), env = claudeEngineEnv(alice);
    for (const h of [{ authorization: 'Bearer SOMETHING-ELSE' }, { 'x-api-key': 'SOMETHING-ELSE' }, {}]) assert.equal((await ask(env, 'F1', h)).status, 403);
    assert.equal(seen.length, 0);
    const why = own.claudeRefused(alice, p, { sid: 'F1', since: t0 });
    assert.equal(why.next, null); assert.match(why.message, /凭据/);
  } finally { release(); }
});

test('没有能用的账号：告诉页面怎么引导他。能登录自己的就去登录，有自己的、或改得回服主的去账号页，都不行才说找管理员', () => {
  const at = (ctx = alice) => own.memberLimitsView(ctx).blocked, a = add('alice', 'T1', '一');
  assert.equal(at(bob), undefined, '有得用就不带');
  own.setOwnPrefs('alice', 'claude', { source: 'own' });
  own.freezeOwn('alice', 'claude', a, { frozen: true });
  try {
    assert.deepEqual([at().title, at().go, at().key], ['自己的 Claude 账号均不可用', 'fix', true]);
    setPolicy({ member: { ownAccounts: false } });
    assert.deepEqual([at().go, /改用服务器账号/.test(at().message)], ['fix', true]);
    setPolicy({ member: { hostSubscription: false, ownKeys: false } });
    assert.deepEqual([at().title, at().message, at().go, at().key], ['无法使用自己的 Claude 账号', '管理员已停用此项功能。', '', false], '没有服务器账号可改用，就不叫他去改');
    assert.deepEqual([at(bob).title, at(bob).go], ['服务器未提供 Claude 账号', '']);
    setPolicy({ member: { ownAccounts: true } });
    assert.deepEqual([at(bob).go, at().go], ['add', 'fix']);
    const p = own.pickClaude(bob);
    assert.deepEqual([at(bob).title, at(bob).message], [p.title, p.message], '和硬发一条时报的一样');
  } finally { setPolicy({ member: { ownAccounts: true, hostSubscription: true, ownKeys: true } }); }
});

test('服主不向成员提供订阅：在跑的下一个请求就拦下，环境里也不再有；有 API Key 就用它；服主自己和服务账号照旧', async () => {
  const users = await import('../../users.mjs');
  await users.createUser('svc', 'pw-12345678', 'pro', { trustAck: 1 }); users.setService('svc', true);
  const svc = ctxOf(users.accountIdOf('svc')), admin = { kind: 'admin', key: 'admin' }, release = holdShared('alice'), t0 = Date.now();
  const was = own.pickClaude(alice), old = claudeEngineEnv(alice);
  setPolicy({ member: { hostSubscription: false } });
  try {
    const no = await ask(old, 'G1');
    assert.equal(no.status, 403); assert.match(await no.text(), /未提供/); assert.equal(seen.length, 0);
    const why = () => own.claudeRefused(alice, was, { sid: 'G1', since: t0 });
    assert.deepEqual([why().kind, why().next, why().title], ['auth', null, '服务器未提供 Claude 账号']);
    assert.equal(own.pickClaude(alice).side, 'none');
    assert.equal(own.ownAdapter('claude').view(alice).shared.available, false);
    // 他打开了「不可用时改用自己的」：换过去接着跑
    add('alice', 'T1', '一'); own.setOwnPrefs('alice', 'claude', { source: 'shared', sharedToOwn: true });
    assert.deepEqual(why().next, { fromLabel: '', toLabel: '一', reason: 'none', crossed: 'own' });
    // 没进沙箱的成员：令牌本来在进程的环境变量里
    box._forceBoxForTest(false);
    process.env.CLAUDE_CODE_OAUTH_TOKEN = HOST;   // 部署者经环境变量给的那种
    assert.equal(own.pickClaude(bob).side, 'none');
    assert.match(own.pickClaude(ctxOf('bob', { actor: 'admin' })).message, /允许成员使用服务器的 Claude 订阅/, '管理员代发时，说的是他自己该去哪打开');
    assert.doesNotMatch(JSON.stringify(claudeEngineEnv(bob)), /HOST-/);
    config.anthropicApiKey = 'HOST-CONF';   // 平时让位给号池的那一把
    assert.deepEqual([own.pickClaude(bob).kind, own.pickClaude(bob).acct], ['key', '']);
    const env = claudeEngineEnv(bob);
    assert.deepEqual([env.ANTHROPIC_API_KEY, env.CLAUDE_CODE_OAUTH_TOKEN], ['HOST-CONF', undefined]);
    router.setRouterSettings({ enabled: true }); for (const id of ['a-1', 'a-2']) router.noteCooldown(id, { type: 'five_hour', resetsAt: Date.now() + 3600_000 });
    assert.ok(own.claudeAvailableAt('claude-opus-5-6', 'admin') > Date.now());
    assert.equal(own.claudeAvailableAt('claude-opus-5-6', 'u:bob'), 0, '不等号池恢复');
    for (const c of [admin, svc]) { assert.equal(own.pickClaude(c), null); assert.equal(claudeEngineEnv(c).CLAUDE_CODE_OAUTH_TOKEN, HOST); }
    assert.equal(claudeEngineEnv(admin).ANTHROPIC_API_KEY, undefined);
  } finally { box._forceBoxForTest(true); clearHostEnv(); release(); setPolicy({ member: { hostSubscription: true } }); router.setRouterSettings({ enabled: false }); for (const id of ['a-1', 'a-2']) router.clearCooldown(id); }
  assert.equal(own.pickClaude(alice).side, 'shared');
});

test('没进沙箱的成员用服主给的 API Key，子 agent 派第三方模型要经本机代理：不动号池，CLI 自己的凭据原样过去', async () => {
  const { engineUpstream, ensureClaudeUpstream } = await import('../claude-upstream.mjs');
  const { providerRouteToken } = await import('../claude-providers-proxy.mjs');
  await ensureClaudeUpstream();
  const route = providerRouteToken('u:bob'), go = async (o, h) => { await (await ask({ ANTHROPIC_BASE_URL: engineUpstream(o).baseUrl }, 'P1', h)).text(); return [seen.at(-1).key, seen.at(-1).auth]; };
  router.setRouterSettings({ enabled: true, seamless: true });
  try {
    assert.deepEqual(await go({ route, keep: true }, { 'x-api-key': 'HOST-CONF' }), ['HOST-CONF', '']);
    assert.deepEqual(await go({ route }, { authorization: 'Bearer X' }), ['', 'Bearer ' + HOST], '别的照旧由号池换');
    assert.equal(engineUpstream({ keep: true }), null, '没有第三方子 agent 就直连');
    const door = (o) => new URL(engineUpstream(o).baseUrl).pathname.split('/')[1];
    assert.notEqual(door({ route, keep: true }), door({ route }), '两把键：改地址也换不到号池去');
  } finally { router.setRouterSettings({ enabled: false, seamless: false }); }
  // 主干上这一格会把 API Key 丢掉：号池没开路由、只为第三方子 agent 走代理时
  assert.deepEqual(await go({ route }, { 'x-api-key': 'HOST-KEY' }), ['HOST-KEY', '']);
  // 服主接的是自己的网关：还去那个网关，网关的 Key 不发给官方；成员自己的账号只去官方
  Object.assign(process.env, { ANTHROPIC_BASE_URL: process.env.BRIDGE_CLAUDE_UPSTREAM + '/gate', ANTHROPIC_API_KEY: 'GATE-KEY' });
  setEngineUpstream(engineUpstream);
  try {
    assert.deepEqual(await go({ route }, { 'x-api-key': 'GATE-KEY' }), ['GATE-KEY', '']); assert.equal(seen.at(-1).url, '/gate/v1/messages');
    assert.deepEqual(await go({ route }, { authorization: 'Bearer ' + HOST }), ['', 'Bearer ' + HOST]); assert.equal(seen.at(-1).url, '/v1/messages', '带的是订阅令牌的照旧去官方');
    box._forceBoxForTest(false);
    setPolicy({ member: { hostSubscription: false } });
    const env = claudeEngineEnv(bob, { route });
    assert.deepEqual([env.ANTHROPIC_API_KEY, env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL], ['GATE-KEY', undefined]);
    assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/r\//, '经本机代理');
    assert.equal((await ask(env, 'P2')).status, 200); assert.deepEqual([seen.at(-1).url, seen.at(-1).key], ['/gate/v1/messages', 'GATE-KEY']);
    box._forceBoxForTest(true);
    add('bob', 'BOB-1', '一'); own.setOwnPrefs('bob', 'claude', { source: 'own' });
    assert.equal((await ask(claudeEngineEnv(bob, { route }), 'P3')).status, 200); assert.deepEqual([seen.at(-1).url, seen.at(-1).auth], ['/v1/messages', 'Bearer BOB-1']);
    box._forceBoxForTest(false);
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com/';
    assert.equal(claudeEngineEnv(bob, { route })._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL, '1', '明写官方地址的，还当官方看');
  } finally { setEngineUpstream(null); box._forceBoxForTest(true); clearHostEnv(); setPolicy({ member: { hostSubscription: true } }); }
});

test('服主的号记不记冷却、换不换，只认门上看到的上游拒绝；沙箱里的程序报什么都不算', async () => {
  const info = { kind: 'rate_limit', type: 'seven_day', resetsAt: Date.now() + 7 * 86400_000, model: 'claude-opus-5-6', sid: 'L1', since: Date.now() };
  const blocked = (id) => router.accountBlock(id, 'claude-opus-5-6', { soft: false }), release = holdShared('alice');
  router.setRouterSettings({ enabled: true, strategy: 'fill', seamless: false });
  try {
    const p = own.pickClaude(alice), env = claudeEngineEnv(alice);
    assert.equal(await own.claudeLimitHit(alice, p, 'a-1', info), null);
    assert.equal(await own.claudeLimitHit(alice, p, 'a-1', { ...info, kind: 'auth' }), null);
    // 请求是他能随便拼的：少带头、要没权限的东西、出口被拦，上游回的 401 / 403 都不怪号，也不拿同一个请求去试别的号
    const say = (code, message) => { reply = () => ({ status: code, headers: {}, body: { type: 'error', error: { type: 'authentication_error', message } } }); };
    for (const seamless of [false, true]) {
      router.setRouterSettings({ seamless });
      for (const [code, message] of [[401, 'OAuth authentication is currently not supported.'], [401, 'x: Invalid bearer token'], [403, 'Request not allowed'], [403, 'Your account does not have access to this model']]) {
        say(code, message);
        const n = seen.length;
        assert.equal((await ask(env, 'L1')).status, code);
        assert.equal(await own.claudeLimitHit(alice, p, 'a-1', { ...info, kind: 'auth' }), null, message);
        assert.equal(seen.length, n + 1, message);
      }
    }
    assert.deepEqual([blocked('a-1'), blocked('a-2'), activeAccountId()], [null, null, 'a-1']);
    // 要另付费的功能（快速模式、长上下文）同样不怪号；Fable 要额外额度，说明这个号没有 Fable，只记 Fable
    const send = (model) => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { ...creds(env), 'x-claude-code-session-id': 'L1' }, body: JSON.stringify({ model }) });
    reply = (r) => (r.auth.endsWith('HOST-A') ? { status: 429, headers: {}, body: { type: 'error', error: { type: 'rate_limit_error', message: 'x', details: { error_code: 'credits_required' } } } } : { status: 200, headers: {}, body: { ok: 1 } });
    assert.equal((await send('claude-opus-5-6')).status, 429); assert.equal(blocked('a-1'), null);
    assert.equal((await send('claude-fable-5-2')).status, 200); assert.equal(blocked('a-1'), null);
    assert.ok(router.accountBlock('a-1', 'claude-fable-5-2', { soft: false })); assert.equal(activeAccountId(), 'a-2');
    router.clearCooldown('a-1'); setActive('a-1');
    // 上游明说这份凭据不行了才算；无缝换号开着，换下一个号当场重发
    for (const message of ['OAuth token has been revoked. Please obtain a new token.', 'Invalid authentication credentials']) {
      reply = (r) => (r.auth.endsWith('HOST-A') ? { status: 401, headers: {}, body: { type: 'error', error: { type: 'authentication_error', message } } } : { status: 200, headers: {}, body: { ok: 1 } });
      assert.equal((await ask(env, 'L1')).status, 200);
      assert.deepEqual([blocked('a-1').type, activeAccountId()], ['auth', 'a-2'], message);
      router.clearCooldown('a-1'); setActive('a-1');
    }
    router.setRouterSettings({ seamless: false });
    // 上游真的拒了：记的是上游说的那个时间，换号
    const reset = Math.floor(Date.now() / 1000) + 3600;
    reply = () => ({ status: 429, headers: { 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-reset': String(reset) }, body: { type: 'error', error: { type: 'rate_limit_error', message: 'limit' } } });
    assert.equal((await ask(env, 'L1')).status, 429);
    const sw = await own.claudeLimitHit(alice, p, 'a-1', info);
    assert.deepEqual([sw.fromLabel, sw.toLabel, activeAccountId()], ['服主的号', '服主的号二', 'a-2']);
    assert.deepEqual([blocked('a-1').type, blocked('a-1').until], ['five_hour', reset * 1000]);
  } finally { release(); router.setRouterSettings({ enabled: false, seamless: false }); router.clearCooldown('a-1'); setActive('a-1'); }
});
