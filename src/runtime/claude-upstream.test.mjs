// 号池「会话中无缝换号」的本机上游代理（claude-upstream.mjs）。
// 数据根指到临时目录、上游换成本地假 Anthropic（按 token 决定回什么），验证：流式原样透传并按号记余量、
// 额度被拒的 429 / 401 当场换号重发（CLI 只看到 200）、瞬时 429 原样回、快满的号在请求前就让位、
// CLI 的 env（地址 + 固定 token）、开关关着不注入。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'claude-upstream-'));
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
  token: 'test-token-0123456789abcdef0123456789',
  claudeAccounts: [{ id: 'a1', label: 'A', token: 'tokA' }, { id: 'a2', label: 'B', token: 'tokB' }],
  claudeActiveAccount: 'a1',
  claudeAutoSwitch: { enabled: true, returnToPrimary: false, seamless: true },
}));
process.env.BRIDGE_DATA_ROOT = dir;
// 测试不吃进程环境：从 Claude Code 会话的 shell 里跑时会继承 ANTHROPIC_BASE_URL / AUTH_TOKEN，
// 「开关关掉不注入代理地址」那条就会拿到继承来的地址而失败（10-21，R7）
delete process.env.ANTHROPIC_BASE_URL;
delete process.env.ANTHROPIC_AUTH_TOKEN;
delete process.env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL;   // bridge 起的会话终端里就带着它

// 假上游：behave[token](body) → { status, headers, chunks }。
const seen = [];   // { path, token, model }
let behave = {};
const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
  seen.push({ path: req.url, token, model: body.model, effort: body.output_config && body.output_config.effort });
  const r = (behave[token] || (() => ({ status: 200, chunks: ['ok'] })))(body);
  res.writeHead(r.status, { 'content-type': 'text/event-stream', ...(r.headers || {}) });
  for (const c of r.chunks || []) { res.write(c); await new Promise((ok) => setTimeout(ok, 5)); }
  res.end();
});
await new Promise((ok) => fake.listen(0, '127.0.0.1', ok));
process.env.BRIDGE_CLAUDE_UPSTREAM = `http://127.0.0.1:${fake.address().port}`;

const { initClaudeUpstream, engineUpstream, upstreamEvents, lastServedAccount } = await import('./claude-upstream.mjs');
const { claudeEngineEnv, setActive, activeAccountId } = await import('./claude-account.mjs');
const router = await import('./account-router.mjs');
const { accountLimits, applyProbedLimits } = await import('./status.mjs');

initClaudeUpstream();
// 假上游放在 after 里关：写在某条用例的断言之后，那条一失败它就不关，整个 node --test 挂住到超时
test.after(() => { fake.close(); fake.closeAllConnections(); });
// fetch（undici 全局连接池）照代理回的 Keep-Alive: timeout=65 把空闲连接留约一分钟，进程得挂到那时才退：跑完关掉它
test.after(() => globalThis[Symbol.for('undici.globalDispatcher.1')]?.close());
let up = null;
for (let i = 0; i < 100 && !(up = engineUpstream()); i++) await new Promise((ok) => setTimeout(ok, 20));
assert.ok(up, '代理没起来');

const reset = () => {
  setActive('a1'); router.clearCooldown('a1'); router.clearCooldown('a2');
  applyProbedLimits({ five_hour: { pct: 10 }, seven_day: { pct: 10 } }, 'a1');
  applyProbedLimits({ five_hour: { pct: 10 }, seven_day: { pct: 10 } }, 'a2');
  behave = {}; seen.length = 0;
};
const call = (model = 'claude-opus-5-5') => fetch(up.baseUrl + '/v1/messages?beta=true', {
  method: 'POST',
  headers: { authorization: 'Bearer from-cli', 'content-type': 'application/json', 'anthropic-beta': 'test-beta-2026' },
  body: JSON.stringify({ model, max_tokens: 1000, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
});
const rejected = { status: 429, headers: { 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-5h-utilization': '1.02', 'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 7200) }, chunks: ['{"type":"error","error":{"type":"rate_limit_error"}}'] };

test('CLI env：指向本机代理、声明按官方地址对待、token 固定为号池第一个号', () => {
  setActive('a2');
  const env = claudeEngineEnv({});
  assert.equal(env.ANTHROPIC_BASE_URL, up.baseUrl);
  assert.equal(env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL, '1');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'tokA');   // 激活的是 B，env 里仍是 A：换号不让停放的 CLI 冷起
  assert.match(env.NO_PROXY, /127\.0\.0\.1/);
  setActive('a1');
});

test('流式回答原样透传；鉴权换成激活号；响应头余量记到该号名下', async () => {
  reset();
  behave.tokA = () => ({ status: 200, headers: { 'anthropic-ratelimit-unified-5h-utilization': '0.42', 'anthropic-ratelimit-unified-5h-reset': String(Math.floor(Date.now() / 1000) + 3600) }, chunks: ['event: a\n\n', 'event: b\n\n'] });
  const r = await call();
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'event: a\n\nevent: b\n\n');
  assert.deepEqual(seen.map((s) => s.token), ['tokA']);
  assert.equal(seen[0].path, '/v1/messages?beta=true');
  assert.equal(accountLimits('a1').five_hour.pct, 42);
  assert.equal(lastServedAccount(), 'a1');
});

test('额度被拒的 429：给该号记冷却、换号、原样重发——CLI 只看到 200', async () => {
  reset();
  behave.tokA = () => rejected;
  behave.tokB = () => ({ status: 200, chunks: ['fromB'] });
  const switches = [];
  const on = (sw) => switches.push(sw);
  upstreamEvents.on('switch', on);
  const r = await call();
  upstreamEvents.off('switch', on);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'fromB');
  assert.deepEqual(seen.map((s) => s.token), ['tokA', 'tokB']);
  assert.equal(activeAccountId(), 'a2');
  assert.equal(switches.length, 1);
  assert.equal(switches[0].from, 'a1');
  assert.equal(lastServedAccount(), 'a2');
  // 下一个请求直接走 B，不再先撞 A
  seen.length = 0;
  await (await call()).text();
  assert.deepEqual(seen.map((s) => s.token), ['tokB']);
});

test('瞬时 429（不是额度被拒）原样回给 CLI，由它自己退避，不换号', async () => {
  reset();
  behave.tokA = () => ({ status: 429, headers: { 'retry-after': '1' }, chunks: ['{"type":"error"}'] });
  const r = await call();
  assert.equal(r.status, 429);
  assert.equal(await r.text(), '{"type":"error"}');
  assert.equal(activeAccountId(), 'a1');
  assert.equal(seen.length, 1);
});

test('401（token 失效）同样换号重发', async () => {
  reset();
  behave.tokA = () => ({ status: 401, chunks: ['{"type":"error","error":{"type":"authentication_error"}}'] });
  behave.tokB = () => ({ status: 200, chunks: ['ok'] });
  const r = await call();
  assert.equal(r.status, 200);
  assert.equal(activeAccountId(), 'a2');
});

test('快满（≥98%）的号在请求发出前就让位给更空的号', async () => {
  reset();
  applyProbedLimits({ five_hour: { pct: 99, resetsAt: Date.now() + 3600_000 } }, 'a1');
  const r = await call();
  assert.equal(r.status, 200);
  assert.deepEqual(seen.map((s) => s.token), ['tokB']);
  assert.equal(router.routerStatus().log[0].reason, 'near:five_hour');
  assert.equal(router.reasonText('near:five_hour'), '5 小时额度接近上限');
});

test('当前号只是快满、别的号也快满：不来回倒（每倒一次要重建提示缓存）', async () => {
  reset();
  applyProbedLimits({ five_hour: { pct: 99, resetsAt: Date.now() + 3600_000 } }, 'a1');
  applyProbedLimits({ five_hour: { pct: 99, resetsAt: Date.now() + 3600_000 } }, 'a2');
  await (await call('claude-sonnet-5-5')).text();
  assert.deepEqual(seen.map((s) => s.token), ['tokA']);
  assert.equal(activeAccountId(), 'a1');
});

test('全员用尽：429 原样回给 CLI（走原来的限额卡 / 到点续跑）', async () => {
  reset();
  behave.tokA = () => rejected;
  behave.tokB = () => rejected;
  const r = await call('claude-haiku-5-5');
  assert.equal(r.status, 429);
  assert.match(await r.text(), /rate_limit_error/);
  assert.ok(seen.length <= 2);
});

test('开关关掉：新起的 CLI 不再注入代理地址', () => {
  router.setRouterSettings({ seamless: false });
  const env = claudeEngineEnv({});
  assert.equal(env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL, undefined);
  router.setRouterSettings({ seamless: true });
});

// —— 官方订阅会话的子 agent 派第三方模型（/r/<令牌>，2026-10-30）——
// 假第三方服务（Anthropic 协议）：记下收到的鉴权与模型，订阅凭证绝不能到这里。
const third = [];
const fake3 = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  third.push({ path: req.url, key: req.headers['x-api-key'], auth: req.headers.authorization, model: body.model, effort: body.output_config && body.output_config.effort, thinking: body.thinking });
  if (/count_tokens/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":7}'); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('event: third\n\n');
});
await new Promise((ok) => fake3.listen(0, '127.0.0.1', ok));
test.after(() => { fake3.close(); fake3.closeAllConnections(); });
delete process.env.HTTPS_PROXY; delete process.env.https_proxy;
const P = await import('./claude-providers.mjs');
const { providerRouteToken } = await import('./claude-providers-proxy.mjs');
const prov = P.createProvider({
  name: '假三方', protocol: 'anthropic', baseUrl: `http://127.0.0.1:${fake3.address().port}`, apiKey: 'sk-third-party',
  models: [{ id: 'mimo-flash', label: 'Mimo Flash', thinking: 'none' }],
});
const route = providerRouteToken(P.HOST_OWNER);
const callRoute = (model, { tok = route, sub = '/v1/messages?beta=true', effort, agent, sid } = {}) => fetch(`${up.baseUrl}/r/${tok}${sub}`, {
  method: 'POST',
  headers: { authorization: 'Bearer from-cli', 'content-type': 'application/json', ...(agent ? { 'x-claude-code-agent-id': agent } : {}), ...(sid ? { 'x-claude-code-session-id': sid } : {}) },
  body: JSON.stringify({ model, max_tokens: 1000, stream: true, messages: [{ role: 'user', content: 'hi' }], ...(effort ? { output_config: { effort } } : {}) }),
});

test('第三方子 agent：env 地址带路由令牌', () => {
  const env = claudeEngineEnv({}, { route });
  assert.equal(env.ANTHROPIC_BASE_URL, `${up.baseUrl}/r/${route}`);
  assert.equal(env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL, '1');
});

test('第三方子 agent：第三方模型名转给那个服务，用它的 Key、不带订阅凭证；Anthropic 那边收不到', async () => {
  reset(); third.length = 0;
  const r = await callRoute('mimo-flash', { effort: 'low' });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'event: third\n\n');
  assert.equal(seen.length, 0);
  assert.equal(third.length, 1);
  assert.equal(third[0].key, 'sk-third-party');
  assert.equal(third[0].auth, undefined);
  assert.equal(third[0].model, 'mimo-flash');
  assert.equal(third[0].effort, undefined);   // CLI 的 output_config.effort 由代理按目标模型档位表改写（这个模型不分档 → 不发）
  // custom:<服务>:<型号> 写法同样认；count_tokens 也转过去
  third.length = 0;
  const c = await callRoute(P.customModelId(prov.id, 'mimo-flash'), { sub: '/v1/messages/count_tokens' });
  assert.deepEqual(await c.json(), { input_tokens: 7 });
  assert.equal(third.length, 1);
});

test('第三方子 agent：claude-* 与没登记的模型名照旧去 Anthropic；拼出来的令牌 404', async () => {
  reset(); third.length = 0;
  await (await callRoute('claude-haiku-5-5')).text();
  await (await callRoute('no-such-model')).text();
  assert.deepEqual(seen.map((s) => s.model), ['claude-haiku-5-5', 'no-such-model']);
  assert.equal(third.length, 0);
  const bad = await callRoute('mimo-flash', { tok: 'f'.repeat(32) });
  assert.equal(bad.status, 404);
  assert.equal(third.length, 0);
});

test('子 agent 点名的型号用不了：400 说清原因，Anthropic 与第三方都不打', async () => {
  const other = P.createProvider({ name: '另一家', protocol: 'anthropic', baseUrl: `http://127.0.0.1:${fake3.address().port}`, apiKey: 'sk-other', models: [{ id: 'dup' }, { id: 'off', enabled: false }] });
  const twin = P.createProvider({ name: '第三家', protocol: 'anthropic', baseUrl: `http://127.0.0.1:${fake3.address().port}`, apiKey: 'sk-twin', models: [{ id: 'dup' }] });
  const refused = async (model, re, opt) => {
    reset(); third.length = 0;
    const r = await callRoute(model, opt);
    assert.equal(r.status, 400, model);
    const { error } = await r.json();
    assert.equal(error.type, 'invalid_request_error');
    assert.ok(error.message.includes(model), error.message);
    assert.match(error.message, re);
    assert.deepEqual([seen.length, third.length], [0, 0], model);
  };
  try {
    const agent = 'agent-1';
    await refused('no-such-model', /不存在.*可用模型包括：.*mimo-flash/, { agent });
    await refused('no-such-model', /不存在/, { agent, sub: '/v1/messages/count_tokens' });
    await refused('dup', /多个服务/, { agent });
    await refused('off', /已停用/, { agent });
    for (const opt of [{ agent }, {}]) {   // 这两种写法只可能是点名点错了，主循环也报
      await refused('custom:h-12345678:mimo-flash', /格式无效/, opt);
      await refused('auto:xyz', /不是有效的档位/, opt);
    }
    // 主循环的裸名字照旧去 Anthropic，与第三方的停用、重名型号撞名也一样
    reset(); third.length = 0;
    for (const name of ['no-such-model', 'dup', 'off']) await (await callRoute(name)).text();
    for (const name of ['claude-haiku-5-5', 'opus', 'inherit']) await (await callRoute(name, { agent })).text();
    assert.deepEqual(seen.map((s) => s.model), ['no-such-model', 'dup', 'off', 'claude-haiku-5-5', 'opus', 'inherit']);
    assert.equal(third.length, 0);
    await (await callRoute('mimo-flash', { agent })).text();
    assert.deepEqual(third.map((x) => x.model), ['mimo-flash']);
  } finally { P.deleteProvider(other.id); P.deleteProvider(twin.id); }
});

test('没点名的子 agent 继承主循环的型号：服主网关自定的名字不算点错', async () => {
  reset(); third.length = 0;
  await (await callRoute('gateway-main', { sid: 's-1' })).text();
  await (await callRoute('gateway-main', { sid: 's-1', agent: 'agent-1' })).text();
  assert.deepEqual(seen.map((s) => s.model), ['gateway-main', 'gateway-main']);
  assert.equal((await callRoute('gateway-main', { sid: 's-2', agent: 'agent-1' })).status, 400, '别的会话用过的不算');
  process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'gateway-small';
  try { assert.equal((await callRoute('gateway-small', { sid: 's-2', agent: 'agent-1' })).status, 200); } finally { delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL; }
  // 窗口后缀 CLI 发请求前会去掉；写在用户设置的 env 里的由 CLI 自己读进去，bridge 的进程环境里没有
  const conf = mkdtempSync(path.join(tmpdir(), 'claude-conf-')), was = process.env.CLAUDE_CONFIG_DIR;
  writeFileSync(path.join(conf, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'gateway-set' } }));
  process.env.CLAUDE_CONFIG_DIR = conf; process.env.CLAUDE_CODE_SUBAGENT_MODEL = 'gateway-sub[1m]';
  try {
    for (const name of ['gateway-sub', 'gateway-set']) assert.equal((await callRoute(name, { sid: 's-2', agent: 'agent-1' })).status, 200, name);
    assert.equal((await callRoute('gateway-none', { sid: 's-2', agent: 'agent-1' })).status, 400);
  } finally { delete process.env.CLAUDE_CODE_SUBAGENT_MODEL; if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; rmSync(conf, { recursive: true, force: true }); }
});

test('auto:<档>：按性价比阶梯换成首选——订阅的 Claude 改写型号与档位去 Anthropic，第三方转给那个服务；count_tokens 只换型号', async () => {
  const R = await import('./model-ratings.mjs');
  R._setRatingsForTests({
    generated: 't', plans: { max20: { 'claude-opus-5-5': 1.4, 'claude-opus-5-5-high': 0.5 } },
    models: [
      { slug: 'claude-opus-5-5', base: 'claude-opus-5-5', effort: 'max', ii: 58, cost: 67 },
      { slug: 'claude-opus-5-5-high', base: 'claude-opus-5-5', effort: 'high', ii: 52, cost: 23 },
      { slug: 'mimo-flash', base: 'mimo-flash', effort: '', ii: 25, cost: 0.1 },
    ],
  });
  try {
    reset(); third.length = 0;
    await (await callRoute('auto:top', { effort: 'low' })).text();
    assert.deepEqual(seen.map((s) => [s.model, s.effort]), [['claude-opus-5-6', 'max']]);   // 子 agent 自己写的 low 不作数
    await (await callRoute('auto:hard')).text();
    assert.deepEqual(seen[1] && [seen[1].model, seen[1].effort], ['claude-opus-5-6', 'high']);
    await (await callRoute('auto:light')).text();
    assert.equal(seen.length, 2);
    assert.deepEqual(third.map((x) => [x.model, x.key]), [['mimo-flash', 'sk-third-party']]);
    const c = await callRoute('auto:top', { sub: '/v1/messages/count_tokens' });
    await c.text();
    assert.deepEqual(seen[2] && [seen[2].model, seen[2].effort], ['claude-opus-5-6', undefined]);
    // 没有任何评上分的模型：明确报错，不把 auto 名发到 Anthropic
    R._setRatingsForTests(false);
    const bad = await callRoute('auto:hard');
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.message, /auto:hard/);
    assert.equal(seen.length, 3);
  } finally { R._setRatingsForTests(null); }
});

test('无缝换号关着、只为第三方子 agent 走代理：env 不换 token，代理原样沿用 CLI 凭证、不换号', async () => {
  router.setRouterSettings({ seamless: false });
  try {
    reset();
    const env = claudeEngineEnv({}, { route });
    assert.equal(env.ANTHROPIC_BASE_URL, `${up.baseUrl}/r/${route}`);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'tokA');   // 激活号
    assert.equal(claudeEngineEnv({}).ANTHROPIC_BASE_URL, undefined);   // 不派第三方的轮照旧直连
    behave['from-cli'] = () => rejected;
    const r = await callRoute('claude-opus-5-5');
    assert.equal(r.status, 429);
    await r.text();
    assert.deepEqual(seen.map((s) => s.token), ['from-cli']);
    assert.equal(activeAccountId(), 'a1');
    third.length = 0;
    await (await callRoute('mimo-flash')).text();
    assert.equal(third[0].auth, undefined);
  } finally {
    router.setRouterSettings({ seamless: true });
  }
});
