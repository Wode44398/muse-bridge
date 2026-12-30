// 子智能体的列表、转录与实时流，真 Codex 进程加假模型接口（BRIDGE_CODEX_IT=1 才跑）。不碰本机 ~/.codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from '../pool/accounts.mjs';
import { createHome } from '../pool/homes.mjs';
import { migrateThread } from '../pool/migrate.mjs';
import { _setHostFactoryForTest, _resetHostsForTest, hostOf } from '../pool/hosts.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import { startMockResponses, writeMockConfig, MOCK_ENV, mockText, mockFunctionCall } from '../testing/mock-responses.mjs';
import { runCodexChat } from '../agents/codex.mjs';
import { setThreadAccount } from '../ownership.mjs';
import * as subagents from './index.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';
const IDS = ['cx-sub-a', 'cx-sub-b'];
const collab = (name, args) => ({ items: [mockFunctionCall(name, args, undefined, { namespace: 'collaboration' })] });
const until = async (fn, what, limit = 20_000) => {
  for (const end = Date.now() + limit; Date.now() < end;) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); }
  assert.fail('没等到：' + what);
};

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, headersSent: false });
  res.writeHead = () => { res.headersSent = true; };
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = () => { res.writableEnded = true; };
  return res;
}

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-sub-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _setHostFactoryForTest((a) => getAppServer(a.id, { home: a.home, inherit: 'pool', env: MOCK_ENV, label: a.label }));
  const nth = new Map();
  const mock = await startMockResponses({ script: (body) => {
    // 是谁在问：派下来的任务写着收件人；都没有的是主线程，其中不带「开始」的是预热
    const input = body.input || [];
    const who = (input.find((i) => i.type === 'agent_message')?.recipient || '/root').split('/').pop();
    if (who === 'root' && !JSON.stringify(input).includes('开始')) return { items: [mockText('预热')] };
    const n = (nth.get(who) || 0) + 1;
    nth.set(who, n);
    if (who === 'root') return n === 1 ? collab('spawn_agent', { task_name: 'scout', message: '查', fork_turns: 'none' }) : n === 2 ? collab('wait_agent', { timeout_ms: 30_000 }) : { items: [mockText('主线程答复')] };
    if (who === 'helper') return { items: [mockText('孙的答复')] };
    if (n === 1) return collab('spawn_agent', { task_name: 'helper', message: '帮', fork_turns: 'none' });
    if (n === 2) return { items: [mockFunctionCall('exec_command', { cmd: 'echo first-step' })] };
    if (n === 3) return { items: [mockFunctionCall('exec_command', { cmd: 'Start-Sleep -Milliseconds 1800; echo second-step', yield_time_ms: 9000 })] };
    return { items: [mockText('子的答复，分几段写出来')], textDeltas: ['子的答复，', '分几段', '写出来'], chunkDelayMs: 200 };
  } });
  for (const id of [...IDS, 'cx-sub-local']) {
    const home = createHome(id);
    writeMockConfig(home, { baseUrl: mock.baseUrl, extra: '[features.multi_agent_v2]\nenabled = true\n' });
    writeFileSync(path.join(home, 'auth.json'), '{}');
    if (IDS.includes(id)) accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home });
    else getAppServer('local', { home, inherit: 'pool', env: MOCK_ENV });
  }
  t.after(async () => {
    for (const id of [...IDS, 'local']) { try { getAppServer(id).killSync(); } catch {} await removeAppServer(id, { graceful: false }); }
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    await mock.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  return { work, ctx: { kind: 'admin', key: 'admin-sub-it', shell: false, cwd: work, codexHist: path.join(dir, 'hist') } };
}

test('列出父子孙、中途接流不漏不重、别人读不到、换号后仍能读', { skip, timeout: 120_000 }, async (t) => {
  const { ctx, work } = await setup(t);
  const res = fakeRes();
  const run = runCodexChat({}, res, {
    message: '开始', codexModel: 'mock-model', codexEffort: 'medium', codexAccount: IDS[0], codexSandbox: 'danger-full-access', codexApproval: 'never',
    codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx,
  });
  const session = await until(() => res.events.find((e) => e.type === 'session')?.sessionId, '主线程开出来');
  const started = await until(() => res.events.find((e) => e.type === 'tool' && e.tool.kind === 'subagent' && e.tool.activity === 'started')?.tool, '派出子智能体');
  const agent = started.agentThreadId;

  // 第二条命令正在跑：列表说得出它在做什么，这时接上去
  const busy = await until(async () => {
    const { agents } = await subagents.listAgents(ctx, { session });
    const a = agents.find((x) => x.id === agent);
    return /second-step/.test(a?.step?.command || '') && agents.length === 2 && agents;
  }, '第二条命令在跑');
  assert.deepEqual(busy.map((a) => [a.path, a.depth, a.id === agent ? a.status : '']), [['/root/scout', 1, 'running'], ['/root/scout/helper', 2, '']]);
  assert.ok(busy[0].nick && busy[0].startedAt > 0 && !('aggregatedOutput' in busy[0].step));

  const live = fakeRes();
  await subagents.streamAgent(ctx, { session, agent }, live);
  const snap = live.events[0];
  assert.equal(snap.type, 'snapshot');
  assert.equal(snap.running, true);
  const commands = (items) => items.filter((i) => i.type === 'commandExecution').map((i) => /first-step/.test(i.command) ? 'first' : 'second');
  assert.deepEqual(commands(snap.turns[0].items), ['first'], '快照里是已完成的条目');
  assert.ok(live.events.some((e) => e.type === 'item' && !e.done && /second-step/.test(e.item.command || '')), '进行中的那条单独补上');

  await run;
  await until(() => live.events.some((e) => e.type === 'turn-end'), '子智能体收尾');
  const done = live.events.filter((e) => e.type === 'item' && e.done).map((e) => e.item);
  assert.deepEqual(commands(done), ['second']);
  assert.equal(done.find((i) => i.type === 'agentMessage')?.text, '子的答复，分几段写出来');
  assert.equal(live.events.filter((e) => e.type === 'delta' && e.field === 'text').map((e) => e.delta).join(''), '子的答复，分几段写出来');
  live.emit('close');
  assert.equal(hostOf(IDS[0]).agentLive.watchers.size, 0, '断开后不再留着登记');

  // 主线程收到的活动：启动、完成各一条
  const acts = new Set(res.events.filter((e) => e.type === 'tool' && e.tool.kind === 'subagent').map((e) => e.tool.activity));
  assert.ok(acts.has('started') && acts.has('completed'), [...acts].join());

  // 归属：别的身份、和这个会话无关的线程号都回 404；主线程自己不算子智能体
  const other = { ...ctx, key: 'someone-else', kind: 'member' };
  await assert.rejects(subagents.listAgents(other, { session }), { status: 404 });
  await assert.rejects(subagents.agentTurns(other, { session, agent }), { status: 404 });
  for (const id of [session, '01a2b53b-0000-7000-8000-000000000000', '../x', '']) await assert.rejects(subagents.agentTurns(ctx, { session, agent: id }), { status: 404 });

  // 没在跑：发完快照就结束
  const cold = fakeRes();
  await subagents.streamAgent(ctx, { session, agent }, cold);
  await until(() => cold.writableEnded, '空闲的流自己结束');
  assert.deepEqual(cold.events.map((e) => e.type), ['snapshot', 'idle']);
  assert.deepEqual(commands(cold.events[0].turns[0].items), ['first', 'second']);

  // 主线程换到另一个号：子智能体的记录留在原来的号上，列表与转录照样读得到
  await migrateThread({ threadId: session, fromId: IDS[0], toId: IDS[1], onCopied: () => setThreadAccount(ctx, session, IDS[1]) });
  const after = await subagents.listAgents(ctx, { session });
  assert.deepEqual(after.agents.map((a) => [a.path, a.status]), [['/root/scout', 'done'], ['/root/scout/helper', 'done']]);
  // 原来那个号的进程停着时用上次读到的，不为刷新名册把它拉起来
  await hostOf(IDS[0]).stop({ graceful: false });
  assert.equal((await subagents.listAgents(ctx, { session })).agents.length, 2);
  assert.equal(hostOf(IDS[0]).ready, false);
  const page = await subagents.agentTurns(ctx, { session, agent });
  assert.equal(page.turns[0].items.at(-1).text, '子的答复，分几段写出来');
});
