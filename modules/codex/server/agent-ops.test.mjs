import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setCurrentGen, clearCurrentGenIfMatches } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import * as codexHist from './codex-history.mjs';
import { codexAgentOps as ops } from './agent-ops.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';
import { _setRegistryFileForTest } from './pool/accounts.mjs';
import { _resetOwnershipForTest, claimThread } from './ownership.mjs';

class OpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const SID = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0042';

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-ops-'));
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  const ctx = { kind: 'admin', key: 'admin-ops-' + Math.random().toString(16).slice(2), codexHist: dir };
  codexHist.ensureConversation(SID, dir, { titleHint: '查日志的会话', projectId: 'p1', projectName: 'P' });
  claimThread(ctx, SID, 'local');
  codexHist.appendTurn(SID, '帮我看下错误日志', '找到了三处报错', dir, {});
  const calls = [];
  const kit = { OpError, routeError: (r) => r.json?.error || 'x', internalRequest: async (_id, method, url, body) => { calls.push({ method, url, body }); return { status: 200, json: { ok: true } }; } };
  const gens = [];
  const addGen = (events) => {
    const g = { agent: 'codex', sessionId: SID, events, subscribers: new Set(), done: false, startedAt: 1, userText: '在跑', abort: new AbortController() };
    setCurrentGen(codexGenKey(ctx.key), g);
    gens.push(g);
    return g;
  };
  t.after(() => {
    for (const g of gens) clearCurrentGenIfMatches(codexGenKey(ctx.key), g);
    sessionQuestions.delete(SID);
    rmSync(dir, { recursive: true, force: true });
  });
  return { ctx, kit, calls, addGen };
}

test('list / search / read：按 sidecar；在跑的标 running', async (t) => {
  const { ctx, kit, addGen } = setup(t);
  addGen([]);
  const l = await ops.list(ctx, {}, {}, kit);
  assert.equal(l.sessions[0].id, SID);
  assert.equal(l.sessions[0].running, true);
  const s = await ops.search(ctx, { q: '三处报错' }, {}, kit);
  assert.equal(s.results[0].matchedIn, 'content');
  assert.equal(s.results[0].role, 'assistant');
  const r = await ops.read(ctx, { sessionId: SID }, {}, kit);
  assert.deepEqual(r.messages.map((m) => m.role), ['user', 'assistant']);
  await assert.rejects(ops.read(ctx, { sessionId: '0199aaaa-bbbb-7ccc-8ddd-eeeeffff9999' }, {}, kit), (e) => e.code === 'not_found');
});

test('pending / answer：审批走 /api/answer 的 decision，提问把选项文字换成 selected', async (t) => {
  const { ctx, kit, calls, addGen } = setup(t);
  addGen([
    { type: 'perm_request', qid: 'codex:t:1', sessionId: SID, title: 'Codex 想运行命令', preview: { kind: 'command', command: 'rm -rf build' }, canAlways: true },
    { type: 'question', qid: 'codex:t:2', sessionId: SID, questions: [{ header: '库', question: '用哪个？', options: [{ label: 'SQLite' }, { label: 'Postgres' }], multiSelect: false }] },
  ]);
  sessionQuestions.set(SID, { qid: 'codex:t:1', kind: 'permission', ownerKey: ctx.key, questions: [{ header: 'Codex', question: 'x' }] });
  sessionQuestions.set(SID, { qid: 'codex:t:2', kind: 'question', ownerKey: ctx.key, questions: [{ header: '库', question: '用哪个？' }] });
  const p = await ops.pending(ctx, {}, {}, kit);
  assert.deepEqual(p.pending.map((x) => x.kind), ['approval', 'question']);
  assert.equal(p.pending[0].command, 'rm -rf build');
  const w = await ops.wait(ctx, { sessionId: SID, timeout: 0 }, {}, kit);
  assert.equal(w.status, 'needs_input');

  await ops.answer(ctx, { id: 'codex:t:1', decision: 'always' }, { identity: {} }, kit);
  assert.deepEqual(calls.at(-1), { method: 'POST', url: '/api/answer', body: { qid: 'codex:t:1', decision: 'always' } });
  await ops.answer(ctx, { id: 'codex:t:2', answers: ['Postgres'] }, { identity: {} }, kit);
  assert.deepEqual(calls.at(-1).body, { qid: 'codex:t:2', answers: [{ selected: ['Postgres'] }] });
  await assert.rejects(ops.answer(ctx, { id: 'codex:t:1' }, { identity: {} }, kit), (e) => e.code === 'bad_args');
  await assert.rejects(ops.answer(ctx, { id: 'nope', decision: 'once' }, { identity: {} }, kit), (e) => e.code === 'not_found');
});

test('send：在跑时 steer / queue 走会话操作接口；新会话默认无项目，也可指定项目', async (t) => {
  const { ctx, kit, calls, addGen } = setup(t);
  addGen([]);
  await ops.send(ctx, { sessionId: SID, message: '顺便看下测试', whenBusy: 'steer' }, { identity: {} }, kit);
  assert.deepEqual(calls.at(-1), { method: 'POST', url: '/api/codex/thread/steer', body: { session: SID, text: '顺便看下测试' } });
  const q = await ops.send(ctx, { sessionId: SID, message: '然后提交', whenBusy: 'queue' }, { identity: {} }, kit);
  assert.equal(q.status, 'queued');
  assert.equal(calls.at(-1).url, '/api/codex/thread/queue/add');
  kit.internalRequest = async (_identity, method, url, body) => {
    calls.push({ method, url, body });
    return { sse:true, events:[{ type:'session', sessionId:SID }], res:{ detach() {} } };
  };
  await ops.send(ctx, { message:'新会话' }, { identity:{} }, kit);
  assert.equal(calls.at(-1).body.codexProjectId, 'projectless');
  await ops.send(ctx, { message:'项目会话', project:'p1' }, { identity:{} }, kit);
  assert.equal(calls.at(-1).body.codexProjectId, 'p1');
});

test('overview：在跑的轮与在等的卡', (t) => {
  const { ctx, addGen } = setup(t);
  addGen([{ type: 'perm_request', qid: 'codex:t:9', sessionId: SID, title: '改文件' }]);
  sessionQuestions.set(SID, { qid: 'codex:t:9', kind: 'permission', ownerKey: ctx.key, questions: [] });
  const o = ops.overview(ctx);
  assert.equal(o.agent, 'codex');
  assert.equal(o.running.length, 1);
  assert.equal(o.pending[0].summary, '改文件');
});

test('只剩用户本人才能答的卡：wait / pending / overview 说清要提醒用户，不带卡的内容与编号；有普通卡时照旧', async (t) => {
  const { ctx, kit, addGen } = setup(t);
  const gen = addGen([{ type: 'perm_request', qid: 'codex:t:7', sessionId: SID, title: '删除会话', userOnly: true }]);
  sessionQuestions.set(SID, { qid: 'codex:t:7', kind: 'permission', ownerKey: ctx.key, questions: [], userOnly: true });
  const WAITING = /只能用户本人在界面上答.*请提醒用户打开该会话处理/;
  const w = await ops.wait(ctx, { sessionId: SID, timeout: 0 }, {}, kit);
  assert.deepEqual([w.status, w.userOnlyPending], ['running', true]);
  assert.match(w.next, WAITING);
  const p = await ops.pending(ctx, { sessionId: SID }, {}, kit);
  assert.deepEqual([p.pending, p.userOnlySessions], [[], [SID]]);
  assert.match(p.note, WAITING);
  const o = ops.overview(ctx);
  assert.deepEqual([o.pending, o.userOnlySessions], [[], [SID]]);
  assert.doesNotMatch(JSON.stringify([w, p, o]), /codex:t:7|删除会话/);
  const { codexCollabDriver } = await import('./collab.mjs');
  assert.equal(await codexCollabDriver.userOnlyPending({ ...ctx, allowCodex: true }, SID), true);
  sessionQuestions.delete(SID, 'codex:t:7');
  gen.events.push({ type: 'perm_request', qid: 'codex:t:8', sessionId: SID, title: '改文件' });
  sessionQuestions.set(SID, { qid: 'codex:t:8', kind: 'permission', ownerKey: ctx.key, questions: [] });
  assert.deepEqual(Object.keys(await ops.pending(ctx, {}, {}, kit)), ['pending'], '只有普通卡：返回形状不变');
  assert.equal((await ops.wait(ctx, { sessionId: SID, timeout: 0 }, {}, kit)).status, 'needs_input');
  assert.equal(await codexCollabDriver.userOnlyPending({ ...ctx, allowCodex: true }, SID), false);
});
