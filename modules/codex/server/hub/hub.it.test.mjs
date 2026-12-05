// 模型中心去向的真进程集成测（BRIDGE_CODEX_IT=1 才跑）：真的 hub app-server → bridge 内部接口（hub/router.mjs）
// → 模型服务的 Responses 端点（这里是假接口）。模型名「<服务>/<模型>」在内部接口里换回真名。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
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
  const priv = provideModelService('it-plugin', 'IT', { id: 'svc-b', name: '服务 B', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: false, models: [{ id: 'model-2' }] });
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
});
