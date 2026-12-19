// 模型中心去向的真进程集成测（BRIDGE_CODEX_IT=1 才跑）：真的 hub app-server → bridge 内部接口（hub/router.mjs）
// → 模型服务的 Responses 端点（这里是假接口）。模型名「<服务>/<模型>」在内部接口里换回真名。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from '../pool/accounts.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import { startMockResponses, mockText } from '../testing/mock-responses.mjs';
import { provideModelService } from '@bridge/core/runtime/model-services.mjs';
import { registerCodexHubRoutes } from './router.mjs';
import { HUB_ID, hubCatalog, resolveHubModel, _setHubBaseForTest } from './provider.mjs';
import { codexChatEntry } from '../agents/codex/chat-entry.mjs';
import * as codexProjects from '../codex-projects.mjs';
import * as codexHist from '../codex-history.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';

// 只挂 hub 路由的极小 HTTP 服务（测试里没有整个 bridge）
async function hubHttp() {
  const routes = new Map();
  registerCodexHubRoutes({ on: (method, p, fn) => routes.set(`${method} ${p}`, fn) });
  const srv = http.createServer((req, res) => {
    const fn = routes.get(`${req.method} ${new URL(req.url, 'http://x').pathname}`);
    if (!fn) { res.writeHead(404); res.end(); return; }
    fn(req, res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/api/internal/codex-hub`, close: () => new Promise((r) => srv.close(r)) };
}

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = (code) => { res.statusCode = code; };
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = (body) => { res.writableEnded = true; if (body) res.body = body; };
  return res;
}

test('Codex 经 hub 进程跑模型中心的模型；成员只看共享的服务；令牌不对被拒', { skip, timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hub-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  const upstream = await startMockResponses({ script: (body) => ({ items: [mockText('上游答：' + body?.model)] }) });
  const web = await hubHttp();
  _setHubBaseForTest(web.url);
  const shared = provideModelService('it-plugin', 'IT', { id: 'svc-a', name: '服务 A', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: true, models: [{ id: 'vendor/model-1' }] });
  const priv = provideModelService('it-plugin', 'IT', { id: 'svc-b', name: '服务 B', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: false,
    models: [{ id: 'gpt-6.3-astra', contextWindow: 872000, maxContextWindow: 872000, inputModalities: ['text', 'image', 'audio'],
      speeds: ['fast'], reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], effortDefault: 'low' }] });
  t.after(async () => {
    try { getAppServer(HUB_ID).killSync(); } catch {}
    await removeAppServer(HUB_ID, { graceful: false });
    shared.dispose(); priv.dispose();
    _setHubBaseForTest('');
    await web.close();
    await upstream.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const admin = hubCatalog({ kind: 'admin' });
  assert.equal(admin.length, 2);
  const member = hubCatalog({ kind: 'user' });
  assert.deepEqual(member.map((s) => s.name), ['服务 A'], '成员只看共享给成员的服务');
  const modelId = member[0].models[0].id;
  assert.match(modelId, /^h[0-9a-f]{10}\/vendor\/model-1$/);
  assert.ok(resolveHubModel(modelId));
  assert.equal(resolveHubModel(admin.find((s) => s.name === '服务 B').models[0].id, { kind: 'user' }), null);

  const denied = await fetch(web.url + '/models', { headers: { authorization: 'Bearer wrong' } });
  assert.equal(denied.status, 403);

  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const ctx = { kind: 'admin', key: 'admin-hub-it', shell: false, cwd: work, codexHist: path.join(dir, 'hist'), codexProjects: path.join(dir, 'projects.json') };
  const project = codexProjects.createProject(ctx.codexProjects, ctx, { path: work });
  // 走真实入口（POST /api/chat 的 chat.codex）：模型中心的模型 id 带 /，入口不能把它挡成默认模型
  const send = (message, sessionId) => {
    const res = fakeRes();
    return Promise.resolve(codexChatEntry({}, res, { parsed: { codexModel: modelId, codexEffort: 'medium', codexProjectId: project.id }, message, sessionId, ctx, attachments: () => [] })).then(() => res);
  };
  const res = await send('你好');
  const done = res.events.find((e) => e.type === 'done');
  assert.ok(done, JSON.stringify(res.events.filter((e) => e.type === 'error')) + (res.body || ''));
  assert.equal(done.result, '上游答：vendor/model-1', '内部接口把模型名换回真名再转给服务');
  // hub home 的模型资料表登记了「<服务>/<模型>」：Codex 不再退回通用资料（本机有官方 models_cache 时才写得出资料表）
  assert.ok(!res.events.some((e) => e.type === 'warning' && /Model metadata for/.test(e.message || '')), '不该再报 Model metadata not found');
  assert.equal(codexHist.readThreadMeta(done.sessionId, ctx.codexHist).accountId, HUB_ID);

  // 续聊：仍走 hub
  const res2 = await send('再来', done.sessionId);
  assert.ok(res2.events.find((e) => e.type === 'done'), JSON.stringify(res2.events.filter((e) => e.type === 'error')));
  assert.ok(upstream.posts().length >= 2);
  const astra = admin.find((s) => s.name === '服务 B').models[0];
  assert.equal(astra.effortDefault, 'low');
  assert.equal(astra.contextWindow, 872000);
  assert.ok(astra.inputModalities.includes('audio'));
  const result = fakeRes();
  const voice = path.join(work, 'voice.wav');
  // 100ms 单声道 16kHz PCM 静音。
  writeFileSync(voice, Buffer.concat([Buffer.from('52494646a40c000057415645666d74201000000001000100803e0000007d00000200100064617461800c0000', 'hex'), Buffer.alloc(3200)]));
  await codexChatEntry({}, result, { parsed: { codexModel: astra.id, codexEffort: 'persistent', codexProjectId: project.id,
    codexAttachmentMeta: [{ path: voice, kind: 'voice', ms: 100 }] },
    message: '你好', ctx, attachments: () => [voice] });
  assert.equal(result.events.find((e) => e.type === 'done')?.result, '上游答：gpt-6.3-astra');
  assert.ok(result.events.find((e) => e.contextUsage)?.contextUsage.windowTokens > 800000);
  assert.equal(upstream.posts().at(-1).body.reasoning.effort, 'persistent');
  assert.ok(upstream.posts().at(-1).body.input.some((m) => m.content?.some?.((p) => p.type === 'input_audio')));
  // 同一条已加载的会话，保留基础档和计划模式，不允许第一次的选择冻结在后续轮里。
  const sid = result.events.find(e => e.type === 'done').sessionId;
  for (const [effort, ultra] of [['persistent', true], ['persistent', false], ['max', true], ['low', true], ['high', false]]) {
    const res = fakeRes();
    await codexChatEntry({}, res, { parsed: { codexModel: astra.id, codexEffort: effort, codexUltra: ultra,
      codexMode: effort === 'max' ? 'plan' : undefined, codexProjectId: project.id },
      message: '测试独立选择', sessionId: sid, ctx, attachments: () => [] });
    assert.equal(res.events.find(e => e.type === 'done')?.sessionId, sid);
    const session = res.events.find(e => e.type === 'session');
    assert.deepEqual([session.effort, session.ultra], [effort, ultra]);
    assert.equal(codexHist.readThreadMeta(sid, ctx.codexHist).ultra, ultra);
    const body = upstream.posts().at(-1).body;
    assert.equal(body.reasoning.effort, effort);
    const notes = body.input.filter(x => x.role === 'developer').map(x => JSON.stringify(x)).filter(s => s.includes('<bridge.ultra>'));
    const tools = body.tools || body.input.filter(x => x.type === 'additional_tools').flatMap(x => x.tools);
    assert.match(JSON.stringify(tools), /"name":"spawn_agent"/);
    if (effort === 'persistent') assert.ok(body.input.some(x => x.role === 'developer' && JSON.stringify(x).includes('<persistent_mode>')));
    assert.ok(notes.length > 0);
    assert.equal(notes.at(-1).includes('已勾选独立 Ultra'), ultra);
    assert.ok(!body.input.some(x => x.role === 'user' && JSON.stringify(x).includes('<bridge.ultra>')));
  }
  for (const codexEffort of ['ultra', 'xhigh', undefined]) {
    const res = fakeRes();
    const fast = codexEffort === 'ultra';
    await codexChatEntry({}, res, { parsed: { codexModel: astra.id, codexEffort, codexServiceTier: fast ? 'fast' : 'standard', codexProjectId: project.id },
      message: '你好', ctx, attachments: () => [] });
    assert.equal(res.events.find((e) => e.type === 'done')?.result, '上游答：gpt-6.3-astra' + (fast ? '@fast' : ''));
    assert.equal(upstream.posts().at(-1).body.reasoning.effort, codexEffort || 'low');
  }
});

// 速度档（12-12）：选了 Fast / Ultrafast，编排把「<服务>/<模型>@<档>」交给 hub 进程（资料表里登记了隐藏别名），
// hub 进程照这个名字发 Responses，内部接口转给服务时是「<模型>@<档>」（再往后由网关去掉后缀、带 service_tier）
test('速度档：真 hub 进程认得「…@ultrafast」别名，服务收到「<模型>@ultrafast」；sidecar 记本体与生效档', { skip, timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hub-speed-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  const upstream = await startMockResponses({ script: (body) => ({ items: [mockText('上游答：' + body?.model)] }) });
  const web = await hubHttp();
  _setHubBaseForTest(web.url);
  const svc = provideModelService('it-plugin-speed', 'IT', { id: 'svc-s', name: '速度服务', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: true,
    models: [{ id: 'gpt-6.2-sol', speeds: ['fast', 'ultrafast'] }] });
  t.after(async () => {
    try { getAppServer(HUB_ID).killSync(); } catch {}
    await removeAppServer(HUB_ID, { graceful: false });
    svc.dispose();
    _setHubBaseForTest('');
    await web.close();
    await upstream.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const modelId = hubCatalog({ kind: 'admin' }).find((s) => s.name === '速度服务').models[0].id;
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const ctx = { kind: 'admin', key: 'admin-hub-speed-it', shell: false, cwd: work, codexHist: path.join(dir, 'hist'), codexProjects: path.join(dir, 'projects.json') };
  const project = codexProjects.createProject(ctx.codexProjects, ctx, { path: work });
  const send = (parsed, message, sessionId) => {
    const res = fakeRes();
    return Promise.resolve(codexChatEntry({}, res, { parsed: { codexEffort: 'medium', codexProjectId: project.id, ...parsed }, message, sessionId, ctx, attachments: () => [] })).then(() => res);
  };
  const res = await send({ codexModel: modelId, codexServiceTier: 'ultrafast' }, '你好');
  const done = res.events.find((e) => e.type === 'done');
  assert.ok(done, JSON.stringify(res.events.filter((e) => e.type === 'error')) + (res.body || ''));
  assert.equal(done.result, '上游答：gpt-6.2-sol@ultrafast');
  assert.ok(!res.events.some((e) => e.type === 'warning' && /Model metadata for/.test(e.message || '')), '别名登记进了资料表：不该报 Model metadata not found');
  const meta = codexHist.readThreadMeta(done.sessionId, ctx.codexHist);
  assert.deepEqual([meta.model, meta.serviceTier], [modelId, 'ultrafast']);
  // 换回 Standard 续聊：同一线程，服务收到不带后缀的本体
  const res2 = await send({ codexServiceTier: 'standard' }, '再来', done.sessionId);
  const done2 = res2.events.find((e) => e.type === 'done');
  assert.ok(done2, JSON.stringify(res2.events.filter((e) => e.type === 'error')));
  assert.equal(done2.result, '上游答：gpt-6.2-sol');
});
