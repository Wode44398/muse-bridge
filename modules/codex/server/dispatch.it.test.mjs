// 真 Codex 加假模型接口（BRIDGE_CODEX_IT=1 才跑）：说明确实发给了模型；照说明的写法派，子智能体真的跑在指定的型号与强度上——账号池与模型中心各一遍。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-dispatch-it-'));
process.env.BRIDGE_DATA_ROOT = dir;
const accounts = await import('./pool/accounts.mjs');
const { createHome } = await import('./pool/homes.mjs');
const { _setHostFactoryForTest, _resetHostsForTest } = await import('./pool/hosts.mjs');
const { getAppServer, removeAppServer } = await import('./runtime/instances.mjs');
const { startMockResponses, writeMockConfig, MOCK_ENV, mockText, mockFunctionCall } = await import('./testing/mock-responses.mjs');
const { runCodexChat } = await import('./agents/codex.mjs');
const { readThreadMeta } = await import('./codex-history.mjs');
const { revert } = await import('./threads/ops.mjs');
const { HUB_ID, hubCatalog, _setHubBaseForTest } = await import('./hub/provider.mjs');
const { registerCodexHubRoutes } = await import('./hub/router.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { updatePolicy } = await import('@bridge/core/runtime/dispatch-policy.mjs');

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';
const ID = 'cx-dispatch-a';
const work = path.join(dir, 'work');
const ctx = { kind: 'admin', key: 'admin-dsp-it', shell: true, cwd: work, dataDir: dir, codexHist: path.join(dir, 'hist') };
mkdirSync(work, { recursive: true });

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead() {}, end() { res.writableEnded = true; } });
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  return res;
}
/** 主线程照说明里「最难」那一档的写法派一个 → { told: 主线程收到的说明, child: 子智能体的请求 }；spawn 是假接口替模型写的调用 */
function script(seen) {
  let step = 0;
  return (body) => {
    const text = JSON.stringify(body.input || []);
    if ((body.input || []).some((i) => i.type === 'agent_message' && /scout/.test(i.recipient || ''))) { seen.child = body; return { items: [mockText('子的答复')] }; }
    if (!text.includes('开始')) return { items: [mockText('预热')] };
    if (step++) return { items: [step === 2 ? mockFunctionCall('wait_agent', { timeout_ms: 20_000 }, undefined, { namespace: 'collaboration' }) : mockText('主线程答复')] };
    seen.told = body.input.flatMap((i) => (Array.isArray(i.content) ? i.content : [])).map((c) => c.text || '').find((x) => x.includes('[子智能体调度]')) || '';
    const [, model, effort] = /）(\S+) \+ (\w+)；/.exec(seen.told) || [];
    Object.assign(seen, { model, effort });
    return { items: [mockFunctionCall('spawn_agent', { task_name: 'scout', message: '查', model, reasoning_effort: effort, fork_turns: 'none' }, undefined, { namespace: 'collaboration' })] };
  };
}
const run = async (o) => {
  const res = fakeRes();
  await runCodexChat({}, res, { message: '开始', codexEffort: 'medium', codexSandbox: 'danger-full-access', codexApproval: 'never', codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx, ...o });
  return res.events;
};

test('账号池的会话：默认派旗舰；模型中心的会话：派模型中心的型号', { skip, timeout: 90_000 }, async (t) => {
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _setHostFactoryForTest((a) => getAppServer(a.id, { home: a.home, inherit: 'pool', env: MOCK_ENV, label: a.label }));
  const pool = {}, hub = {};
  const mock = await startMockResponses({ script: script(pool) }), upstream = await startMockResponses({ script: script(hub) });
  for (const id of [ID, 'cx-dispatch-local']) {
    const home = createHome(id);
    writeMockConfig(home, { baseUrl: mock.baseUrl, model: 'gpt-6.2-sol' });
    writeFileSync(path.join(home, 'auth.json'), '{}');
    if (id === ID) accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home });
    else getAppServer('local', { home, inherit: 'pool', env: MOCK_ENV });
  }
  const routes = new Map();
  registerCodexHubRoutes({ on: (method, p, fn) => routes.set(`${method} ${p}`, fn) });
  const web = http.createServer((req, res) => { const fn = routes.get(`${req.method} ${new URL(req.url, 'http://x').pathname}`); if (fn) fn(req, res); else res.writeHead(404).end(); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  _setHubBaseForTest(`http://127.0.0.1:${web.address().port}/api/internal/codex-hub`);
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const service = provideModelService('it', 'IT', { id: 'svc', name: '服务', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: true,
    models: ['gpt-6.3-astra', 'gpt-6.2-sol'].map((id) => ({ id, contextWindow: 400_000, reasoningLevels: efforts, efforts, effortDefault: 'low' })) });
  t.after(async () => {
    for (const id of [ID, 'local', HUB_ID]) { try { getAppServer(id).killSync(); } catch {} await removeAppServer(id, { graceful: false }); }
    service.dispose(); _setHubBaseForTest(''); _setHostFactoryForTest(null); _resetHostsForTest();
    await Promise.all([mock.close(), upstream.close(), new Promise((r) => { web.close(r); web.closeAllConnections(); })]);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const events = await run({ codexModel: 'gpt-6.2-sol', codexAccount: ID });
  const session = events.find((e) => e.type === 'session')?.sessionId;
  assert.ok(pool.told, '主线程收到了说明');
  assert.equal(pool.model, 'gpt-6.3-astra', '主线程是 Sol，派的仍是旗舰');
  assert.deepEqual([pool.child?.model, pool.child?.reasoning?.effort], [pool.model, pool.effort]);
  assert.equal(readThreadMeta(session, ctx.codexHist).dispatch, true);

  // 关掉策略：这条对话的下一轮撤回一次；回退以后不知道历史停在哪，重新当成说过
  updatePolicy(ctx, { enabled: false }, { scope: 'codex' });
  const at = mock.posts().length;
  await run({ message: '再来', sessionId: session, codexModel: 'gpt-6.2-sol' });
  const sent = JSON.stringify(mock.posts().slice(at).map((r) => r.body.input));
  assert.match(sent, /的要求已取消/);
  assert.equal(readThreadMeta(session, ctx.codexHist).dispatch, false);
  const list = await getAppServer(ID).request('thread/turns/list', { threadId: session, limit: 10, sortDirection: 'desc', itemsView: 'full' });
  await revert(ctx, { session, beforeTurnId: list.data[0].id });
  assert.equal(readThreadMeta(session, ctx.codexHist).dispatch, true);

  updatePolicy(ctx, { enabled: true, pool: 'all' }, { scope: 'codex' });
  const [astra, sol] = hubCatalog(ctx)[0].models.map((m) => m.id);
  await run({ codexModel: sol });
  assert.equal(hub.model, astra, '模型中心的会话按性价比在它自己的型号里选');
  assert.deepEqual([hub.child?.model, hub.child?.reasoning?.effort], ['gpt-6.3-astra', hub.effort]);
});
