// 外部子智能体，真 Codex 进程加假模型接口（BRIDGE_CODEX_IT=1 才跑）：主线程在账号池，照说明把活派到模型中心，任务明文到达、结果交回、名册与转录读得到。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-ext-it-'));
process.env.BRIDGE_DATA_ROOT = dir;
after(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} });   // 跳过时也不留目录
const accounts = await import('../pool/accounts.mjs');
const { createHome } = await import('../pool/homes.mjs');
const { _setHostFactoryForTest, _resetHostsForTest } = await import('../pool/hosts.mjs');
const { getAppServer, removeAppServer } = await import('../runtime/instances.mjs');
const { startMockResponses, writeMockConfig, MOCK_ENV, mockText, mockFunctionCall } = await import('../testing/mock-responses.mjs');
const { runCodexChat } = await import('../agents/codex.mjs');
const { readThreadMeta } = await import('../codex-history.mjs');
const { deleteCodexThread } = await import('../threads/delete.mjs');
const { listTurns } = await import('../threads/ops.mjs');
const subagents = await import('../subagents/index.mjs');
const { extAgent, extAgentsOf } = await import('./ledger.mjs');
const { HUB_ID, hubCatalog, _setHubBaseForTest } = await import('../hub/provider.mjs');
const { registerCodexHubRoutes } = await import('../hub/router.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { updatePolicy, saveStrategy } = await import('@bridge/core/runtime/dispatch-policy.mjs');
const { pendingQuestions } = await import('@bridge/core/runtime/questions.mjs');
const { toolFromItem } = await import('../../../../web/src/lib/codex/turns.js');

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';
const ID = 'cx-ext-a', work = path.join(dir, 'work');
const ctx = { kind: 'admin', key: 'admin-ext-it', shell: true, cwd: work, dataDir: dir, codexHist: path.join(dir, 'hist') };
mkdirSync(work, { recursive: true });

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead() {}, end() { res.writableEnded = true; } });
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  return res;
}
const until = async (fn, what) => { for (const end = Date.now() + 20_000; Date.now() < end;) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); } assert.fail('没等到：' + what); };
const start = (o) => {
  const res = fakeRes();
  const done = runCodexChat({}, res, { message: '开始', codexModel: 'gpt-6.2-sol', codexAccount: ID, codexEffort: 'medium', codexSandbox: 'danger-full-access', codexApproval: 'never', codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx, ...o });
  return { res, done };
};
const call = (args) => ({ items: [mockFunctionCall('run_agent', args, undefined, { namespace: 'bridge_agents' })] });
const outputs = (body) => (body.input || []).filter((i) => i.type === 'function_call_output').map((i) => (typeof i.output === 'string' ? i.output : i.output.map((c) => c.text || '').join('')));

test('派到模型中心：明文任务、并进名册与转录、接着用、审批弹在主对话、停止连带、删除连带', { skip, timeout: 150_000 }, async (t) => {
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _setHostFactoryForTest((a) => getAppServer(a.id, { home: a.home, inherit: 'pool', env: MOCK_ENV, label: a.label }));
  let root = () => ({ items: [mockText('主线程答复')] }), agent = root, told = '';
  const mock = await startMockResponses({ script: (b) => {
    if (!JSON.stringify(b.input || []).includes('开始')) return { items: [mockText('预热')] };
    told = b.input.flatMap((i) => (Array.isArray(i.content) ? i.content : [])).map((c) => c.text || '').findLast((x) => x.includes('[子智能体调度]')) || told;
    return root(b);
  } });
  const asked = () => mock.posts().filter((r) => /responses/.test(r.url)).map((r) => r.body);   // 另有统计上报
  const seen = [];
  const upstream = await startMockResponses({ script: (b) => { seen.push(b); return agent(b); } });
  for (const id of [ID, 'cx-ext-local']) {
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
  const efforts = ['low', 'medium', 'high'];
  const service = provideModelService('it', 'IT', { id: 'svc', name: '服务', protocol: 'openai', baseUrl: upstream.baseUrl, responsesUrl: upstream.baseUrl, agents: ['codex'], members: true,
    models: [{ id: 'qwen-it', label: 'Qwen IT', contextWindow: 200_000, reasoningLevels: efforts, efforts, effortDefault: 'low' }] });
  t.after(async () => {
    for (const id of [ID, 'local', HUB_ID]) { try { getAppServer(id).killSync(); } catch {} await removeAppServer(id, { graceful: false }); }
    service.dispose(); _setHubBaseForTest(''); _setHostFactoryForTest(null); _resetHostsForTest();
    await Promise.all([mock.close(), upstream.close(), new Promise((r) => { web.close(r); web.closeAllConnections(); })]);
  });
  const qwen = hubCatalog(ctx)[0].models[0].id;

  // 没放开时：说明里没有模型中心的型号，硬派也被挡下
  root = (b) => (outputs(b).length ? { items: [mockText('好')] } : call({ message: '偷跑', model: qwen }));
  let { res, done } = start();
  await done;
  assert.doesNotMatch(told, /run_agent/);
  assert.equal(seen.length, 0);
  assert.match(outputs(asked().at(-1))[0], /没有允许/);
  assert.ok(res.events.some((e) => e.type === 'tool' && e.tool.kind === 'bridge_tool' && e.tool.success === false), '没派成的画成失败的工具');

  updatePolicy(ctx, { pool: 'hub' }, { scope: 'codex' });
  saveStrategy(ctx, { id: 's-00000000', overrides: { normal: { model: qwen, effort: 'high' } } }, { scope: 'codex' });

  // 照说明派：任务明文到、强度对、权限跟主对话；它跑命令要批准时卡弹在主对话里
  let sent = null;
  root = (b) => {
    if (outputs(b).length) return { items: [mockText('主线程答复')] };
    const [, model, effort] = new RegExp(`）(${qwen}) \\+ (\\w+)`).exec(told) || [];
    return call(sent = { task_name: '数 文件', message: '数一数 src 里的文件', model, reasoning_effort: effort });
  };
  agent = (b) => (outputs(b).length ? { items: [mockText('一共 7 个')] } : { items: [mockFunctionCall('exec_command', { cmd: 'echo counting', sandbox_permissions: 'require_escalated', justification: '要数' })] });
  ({ res, done } = start({ codexApproval: 'untrusted' }));
  const session = await until(() => res.events.find((e) => e.type === 'session')?.sessionId, '主线程');
  const perm = await until(() => res.events.find((e) => /perm|approval/.test(e.type) && e.qid), '审批卡弹在主对话');
  assert.equal(perm.sessionId, session);
  const [waiting] = (await subagents.listAgents(ctx, { session })).agents;
  assert.deepEqual([waiting.path, waiting.status, waiting.model, waiting.effort], ['/root/数_文件', 'waiting', qwen, 'high']);
  pendingQuestions.get(perm.qid).settle({ decision: 'once' });
  await done;
  assert.equal(readThreadMeta(session, ctx.codexHist).tooling, 'hub2');
  assert.equal(sent.model, qwen);
  assert.match(told, /run_agent/);
  assert.equal(seen[0].model, 'qwen-it');
  assert.equal(seen[0].reasoning?.effort, 'high');
  assert.ok(seen[0].input.some((i) => i.role === 'user' && JSON.stringify(i).includes('数一数 src 里的文件')), '任务是明文');
  assert.ok(!JSON.stringify(seen[0]).includes('"spawn_agent"'), '不能再往下派');
  const result = outputs(asked().at(-1)).at(-1);
  assert.match(result, new RegExp(`^agent_id=${waiting.id} name=数_文件\\n\\n一共 7 个$`));

  const rows = res.events.filter((e) => e.type === 'tool' && (e.tool.kind === 'subagent' || e.tool.kind === 'bridge_tool')).map((e) => e.tool);
  assert.deepEqual(rows.map((r) => [r.kind, r.activity, r.agentThreadId, r.agentPath]), [['subagent', 'started', waiting.id, '/root/数_文件']]);
  // 重开对话时从历史认出来的，和实时那一行一样
  const agentsIn = async () => (await listTurns(ctx, { session, limit: 1 })).turns[0].items.map(toolFromItem).filter((x) => x?.kind === 'subagent');
  assert.deepEqual(await agentsIn(), rows);

  const page = await subagents.agentTurns(ctx, { session, agent: waiting.id });
  assert.equal(page.turns[0].items.at(-1).text, '一共 7 个');
  await assert.rejects(subagents.agentTurns({ ...ctx, key: '别人' }, { session, agent: waiting.id }), { status: 404 });

  // 接着用同一个：带着它自己的上下文
  agent = () => ({ items: [mockText('还是 7 个，见 AskUserQuestion 与 mcp__browser__open')] });
  root = (b) => (JSON.stringify(b.input).includes('还是 7 个') ? { items: [mockText('好')] } : call({ agent_id: waiting.id, message: '再数一遍' }));
  await start({ message: '开始再数', sessionId: session }).done;
  assert.match(JSON.stringify(seen.at(-1).input), /一共 7 个.*再数一遍/s);
  assert.deepEqual((await subagents.listAgents(ctx, { session })).agents.map((a) => a.status), ['done']);
  assert.match(outputs(asked().at(-1)).at(-1), /见 AskUserQuestion 与 mcp__browser__open$/, '答复原样交回，不改口');
  assert.equal((await agentsIn())[0].activity, 'interacted');

  // 主对话停了它也停
  agent = () => ({ items: [mockText('很慢')], delayMs: 3_000 });
  root = () => call({ task_name: 'slow', message: '慢慢来', model: 'Qwen IT' });
  let gen = null;
  const slow = start({ message: '开始慢的', sessionId: session, onGen: (g) => { gen = g; } });
  await until(async () => (await subagents.listAgents(ctx, { session })).agents.find((a) => a.path === '/root/slow' && a.status === 'running'), '慢的在跑');
  gen.abort.abort();
  await slow.done;
  const ended = await until(async () => { const a = (await subagents.listAgents(ctx, { session })).agents.find((x) => x.path === '/root/slow'); return a.status !== 'running' && a; }, '跟着停');
  assert.equal(ended.status, 'stopped');
  const stopped = slow.res.events.filter((e) => e.type === 'tool').map((e) => e.tool);
  assert.deepEqual(stopped.map((x) => x.kind), ['subagent']);
  assert.deepEqual(await agentsIn(), stopped, '停下的也认得出是哪一个');

  // 计划模式：子智能体也只调查
  agent = () => ({ items: [mockText('查过了')] });
  root = (b) => (outputs(b).length ? { items: [mockText('计划')] } : call({ message: '查一查', model: qwen }));
  const planning = start({ message: '开始计划', sessionId: null, codexMode: 'plan' });
  await planning.done;
  const planSession = planning.res.events.find((e) => e.type === 'session').sessionId;
  assert.match(JSON.stringify(seen.at(-1).input), /查一查/);
  assert.match(JSON.stringify(seen.at(-1).input), /计划模式：只调查和分析/);

  // 接着用同一个去动手：先前的限制要撤回
  const planner = seen.length;
  const planned = (await until(() => extAgentsOf(ctx, planSession)[0], '计划里派的')).id;
  root = (b) => (outputs(b).length >= 2 ? { items: [mockText('好')] } : call({ agent_id: planned, message: '动手改' }));
  await start({ message: '开始实施', sessionId: planSession }).done;
  assert.ok(seen.length > planner);
  assert.match(JSON.stringify(seen.at(-1).input), /计划模式已结束/);

  // 并行派两个同名的，都要批准：两张卡都到，写明是谁在问；名字不撞
  root = (b) => (outputs(b).length >= 2 ? { items: [mockText('好')] } : { items: ['甲', '乙'].map((m) => call({ task_name: 'pair', message: m, model: qwen }).items[0]) });
  agent = (b) => (outputs(b).length ? { items: [mockText('行')] } : { items: [mockFunctionCall('exec_command', { cmd: 'echo pair', sandbox_permissions: 'require_escalated', justification: '要' })] });
  const pair = start({ message: '开始一对', sessionId: null, codexApproval: 'untrusted' });
  const asks = await until(() => { const all = pair.res.events.filter((e) => e.type === 'perm_request'); return all.length === 2 && all; }, '两张卡');
  assert.deepEqual(asks.map((e) => e.agent).sort(), ['pair', 'pair_2']);
  for (const e of asks) pendingQuestions.get(e.qid).settle({ decision: 'once' });
  await pair.done;

  // 主对话的进程没了：派出去的跟着停，不留在后台继续改文件；接着删会话，它的记录也删得掉
  agent = () => ({ items: [mockText('晚了')], delayMs: 3_000 });
  root = () => call({ task_name: 'orphan', message: '孤儿', model: qwen });
  const lost = start({ message: '开始孤儿', sessionId: null });
  const lostId = await until(() => lost.res.events.find((e) => e.type === 'session')?.sessionId, '会话');
  const orphan = await until(async () => (await subagents.listAgents(ctx, { session: lostId })).agents.find((a) => a.status === 'running'), '孤儿在跑');
  getAppServer(ID).killSync();
  await lost.done;
  await until(() => !getAppServer(HUB_ID).turns.has(orphan.id), '跟着停');
  assert.equal(extAgent(ctx, orphan.id).status, 'stopped');
  root = () => ({ items: [mockText('好')] });
  assert.equal((await deleteCodexThread(ctx, lostId)).ok, true);

  assert.equal((await deleteCodexThread(ctx, session)).ok, true);
  const hub = getAppServer(HUB_ID);
  await until(() => hub.request('thread/read', { threadId: waiting.id, includeTurns: false }).then(() => false, () => true), '子智能体的记录一并删掉');
});
