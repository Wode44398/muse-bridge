// 「只能用户本人答」的卡（harness 管会话时的操作确认）经反代来答：真起一个 harness 实例、真弹一张删除确认卡，上游模型是本机假接口。
// 助手（进程内请求、agent 密钥）答不了、卡留着；本人照常能答；普通提问卡助手照样能代答。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MASTER = 'dimensio-user-only-master-0123456789';
const root = mkdtempSync(path.join(os.tmpdir(), 'dim-user-only-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
// 跑测试的终端里带着的代理、密钥、数据位置都不给子进程：只许连假模型，只许写临时目录
for (const k of Object.keys(process.env)) if (/_PROXY$|API_KEY|TOKEN|SECRET|^(DIMENSIO|HARNESS|PROJECTS)_|^(SESSIONS|MEMORY|KNOWLEDGE)_DIR$/i.test(k)) delete process.env[k];
// 端口向系统要：按进程号算会撞上 Windows 保留的端口段
const freePort = async () => {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
};
// bridge 端口指到没人听的地方：harness 会去连它的插件工具，别连到本机真在跑的那个
const deadPort = await freePort();
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), WORKSPACE_DIR: path.join(root, 'vault'),
  DIMENSIO_DATA_DIR: path.join(root, 'dimensio'), DIMENSIO_CUSTOM_PROVIDERS_DIR: path.join(root, 'dimensio', 'custom-providers'),
  PROJECTS_ROOT: path.join(root, 'projects'), DIMENSIO_QUICK_ROOT: path.join(root, 'quick'),
  DIMENSIO_GLOBAL_GUIDE: path.join(root, 'GUIDE.md'), DIMENSIO_USER_CONFIG_DIRS: path.join(root, 'user-config'),
  BRIDGE_MODULES_SKIP: 'codex,agy,studio', HARNESS_PORT: String(await freePort()), PORT: String(deadPort),
});
for (const d of ['vault', 'dimensio/custom-providers']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ port: deadPort, token: MASTER, outboundProxy: 'off', features: { multiUser: true }, defaultsVersion: 2 }));

const { loadModules } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { registerHarnessRoutes, drainHarnesses } = await import('./harness.mjs');
const { makeIdentify } = await import('@bridge/core/runtime/identity.mjs');
const { createAuth } = await import('@bridge/core/auth.mjs');
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { internalRequest, setInternalRouter } = await import('@bridge/core/agent-api/internal.mjs');
const { USER_ONLY_CODE, USER_ONLY_REASON, USER_ONLY_KEY_REASON, setEffectiveToken } = await import('@bridge/core/runtime/user-only.mjs');
const users = await import('@bridge/core/users.mjs');

const auth = createAuth(MASTER, false, { isAdminSession: users.isAdminSession, isUserSession: (t) => !!users.getSession(t) });
setEffectiveToken(auth.effectiveToken);
const agentKey = users.createAgentKey({ admin: true, gen: auth.gen }, { label: 'bot' }).token;
const login = users.createAdminSession({ gen: auth.gen, label: 'phone' });

const router = createRouter();
registerHarnessRoutes(router, { identify: makeIdentify(auth) });
setInternalRouter(router);
const srv = http.createServer((req, res) => { router.dispatch(req, res); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));

// 假模型：用户说「CALL <json>」就发起那次工具调用，别的都答「好」
const model = http.createServer((req, res) => {
  let buf = '';
  req.on('data', (c) => { buf += c; });
  req.on('end', () => {
    let body = {}; try { body = JSON.parse(buf); } catch {}
    const last = (body.messages || []).at(-1);
    const said = typeof last?.content === 'string' ? last.content : (last?.content || []).map((p) => p.text || '').join('');
    const hit = body.tools?.length && last?.role === 'user' ? /CALL (\{.*\}) END/s.exec(said) : null;
    const call = hit && JSON.parse(hit[1]);
    const delta = call ? { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: '好' };
    const chunk = (d, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm-1', choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(chunk({ role: 'assistant', ...delta }) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
});
await new Promise((r) => model.listen(0, '127.0.0.1', r));

after(async () => {
  await drainHarnesses();
  for (const s of [srv, model]) { s.closeAllConnections(); s.close(); }
  setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
});

const web = async (p, body, headers = { authorization: 'Bearer ' + MASTER }) => {
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/harness/api${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, json: await r.json() };
};
const viaOp = (p, body) => internalRequest({ kind: 'admin', user: null }, 'POST', '/api/harness/api' + p, body);

const made = await web('/custom-providers', { name: '假模型', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, authStyle: 'none', models: [{ id: 'm-1', enabled: true, kind: 'chat' }] });
assert.equal(made.status, 200, JSON.stringify(made.json));
const config = { provider: made.json.id, model: 'm-1', permissionMode: 'bypass' };

// 开一轮；until 命中就把那一帧交回（这一轮继续在服务端等着），没给就等它跑完
async function run(message, until = null) {
  const abort = new AbortController();
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/harness/api/run`, { method: 'POST', signal: abort.signal, headers: { authorization: 'Bearer ' + MASTER, 'content-type': 'application/json' }, body: JSON.stringify({ message, config }) });
  assert.equal(r.status, 200, r.status === 200 ? '' : await r.text());
  let sid = '', buf = '';
  const seen = [];
  const dec = new TextDecoder();
  for await (const c of r.body) {
    buf += dec.decode(c, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data:'));
      buf = buf.slice(i + 2);
      if (!line) continue;
      const ev = JSON.parse(line.slice(5));
      seen.push(ev);
      if (ev.e === 'session') sid = ev.sessionId;
      if (until && ev.e === until) return { sid, ev, close: () => abort.abort() };
    }
  }
  assert.equal(until, null, '没等到 ' + until + '：' + JSON.stringify(seen).slice(0, 1500));
  return { sid };
}
const exists = async (id) => (await web('/sessions?limit=50')).json.some((s) => s.id === id);
const consent = (target) => run(`CALL ${JSON.stringify({ name: 'ManageSession', args: { to: 'dimensio:' + target, action: 'delete' } })} END`, 'ask');
const allow = (askId) => ({ askId, answers: [{ selected: ['允许'] }] });

test('删除确认卡：助手经进程内请求、agent 密钥来答都被拒，会话没删、卡还在；本人登录照常能答', { timeout: 120_000 }, async () => {
  const { sid: target } = await run('你好');
  const card = await consent(target);
  assert.match(card.ev.questions[0].question, /删除/);
  const url = `/sessions/${card.sid}/answer`;

  const op = await viaOp(url, allow(card.ev.id));
  assert.deepEqual([op.status, op.json.ok, op.json.code], [403, false, USER_ONLY_CODE], JSON.stringify(op.json));
  assert.equal(op.json.error, USER_ONLY_REASON, '不教会话里的助手换登录方式');
  // 自己带一个「我不是助手」的头也没用
  for (const more of [{}, { 'x-bridge-assistant': '0' }, { 'x-bridge-assistant': '' }]) {
    const key = await web(url, allow(card.ev.id), { authorization: 'Bearer ' + agentKey, ...more });
    assert.deepEqual([key.status, key.json.code], [403, USER_ONLY_CODE], JSON.stringify(more));
    assert.equal(key.json.error, USER_ONLY_KEY_REASON);
  }
  assert.equal(await exists(target), true, '没有被助手点头删掉');

  // 浏览器里残留着 agent 密钥的 cookie、自己带了那个头，都不耽误本人
  const me = await web(url, allow(card.ev.id), { authorization: 'Bearer ' + login, cookie: 'bridge_auth=' + encodeURIComponent(agentKey), 'x-bridge-assistant': '1' });
  assert.deepEqual([me.status, me.json], [200, { ok: true }]);
  for (let i = 0; i < 100 && await exists(target); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await exists(target), false, '本人点了允许才删');
  card.close();
});

test('普通提问卡：助手照样能代答', { timeout: 60_000 }, async () => {
  const card = await run(`CALL ${JSON.stringify({ name: 'AskUserQuestion', args: { questions: [{ header: '颜色', question: '选哪个颜色？', multiSelect: false, options: [{ label: '红', description: '红色' }, { label: '蓝', description: '蓝色' }] }] } })} END`, 'ask');
  const r = await viaOp(`/sessions/${card.sid}/answer`, { askId: card.ev.id, answers: [{ selected: ['蓝'] }] });
  assert.deepEqual([r.status, r.json], [200, { ok: true }]);
  card.close();
});
