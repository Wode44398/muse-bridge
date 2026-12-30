// 子会话停在待批准 / 提问的卡片上：派它的会话要收到通知（空闲就唤醒、在跑就插进当前这一轮），发消息的回执、会话列表照实写。
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'family-needs-root-'));
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const C = await import('../collab/calls.mjs');
const { busPublish } = await import('./bus.mjs');
const { sessionQuestions } = await import('./questions.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('./gen.mjs');
const { resultText } = await import('../collab/instructions.mjs');
const { registerCollabDriver } = await import('../collab/drivers.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const K = 'aaaaaaaa-0000-4000-8000-000000000101';
const K2 = 'aaaaaaaa-0000-4000-8000-000000000102';
const X = 'agy-sess-0001';
const D = 'dddddddd-0000-4000-8000-00000000000d';
const HOLD = 60;
const SETTLE = 5;
const WAKE = 1700;   // 唤醒前内核自己要等的那一小会儿

let dir, ctx, replays, keyN = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 「应当发生」的等到发生为止（机器忙时定时器会晚），「不应发生」的才用固定等待
async function until(ok, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await wait(10);
}
const wakes = () => replays.filter((rq) => rq.body.sessionId === A).map((rq) => rq.body.message);
// family 缺省 = 父会话派的那一轮；null = 用户自己在里面聊
function liveClaude(sid, family = { origin: { kind: 'spawn', from: [A] } }) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}
const changed = (sid) => busPublish(ctx.key, { type: 'question', sessionId: sid });
function ask(sid, qid, question = '要运行 npm test 吗？', kind = 'permission') {
  sessionQuestions.set(sid, { qid, kind, ownerKey: ctx.key, questions: [{ question }], ts: Date.now() });
  changed(sid);
}
const answer = (sid, qid) => { sessionQuestions.delete(sid, qid); changed(sid); };
function kidOf(sid = K, family) {
  F.addLink(ctx, sid, { parent: A, title: '跑测试', name: 'run-tests' });
  const g = liveClaude(sid, family);
  F.watchTurn(ctx, 'claude', sid);
  return g;
}

beforeEach(() => {
  F._resetFamily();
  F._setNeedTiming({ hold: HOLD, settle: SETTLE });
  sessionQuestions.clear();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-needs-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'nd' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude', 'agy'], allowDimensio: true };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    liveClaude(rq.body.sessionId || rq.family?.newSessionId, rq.family);
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});
after(() => {
  F._resetFamily(); F._setNeedTiming();
  for (const d of [dir, root]) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
});

test('子会话停在卡片上、父会话空闲：唤醒父会话，写明是哪个会话、在等什么、怎么处理', async () => {
  kidOf();
  ask(K, 'q1');
  await until(() => wakes().length);
  const w = wakes();
  assert.equal(w.length, 1);
  assert.match(w[0], new RegExp(`<note from="${K}" name="run-tests" title="跑测试" status="waiting"`));
  assert.match(w[0], /等待批准：要运行 npm test 吗？/);
  assert.match(w[0], /manage_session/);
  assert.doesNotMatch(w[0], /waitId=|group=|都停下了|收工/, '不是汇报，内部编号也不给模型看');
  changed(K);
  await wait(HOLD + 40);
  assert.equal(wakes().length, 1, '同一张卡只通知一次');
});

test('父会话正在跑：插进它当前这一轮，只带这一条', async () => {
  const parent = liveClaude(A, null);
  kidOf();
  ask(K, 'q1', '用哪个端口？', 'question');
  await until(() => parent.steered.length);
  assert.equal(parent.steered.length, 1);
  assert.match(parent.steered[0], /status="waiting"[^]*等待回答：用哪个端口？/);
  assert.equal(replays.length, 0);
  assert.equal((F._inbox(ctx, A) || []).length, 0, '送过了就不再留在收件箱里');
});

test('卡片刚出来就处理掉：不通知；换了一张卡：重新计时、再通知一次', async () => {
  const parent = liveClaude(A, null);
  kidOf();
  ask(K, 'q1', '第一张');
  await wait(HOLD / 3);
  answer(K, 'q1');
  await wait(HOLD + 60);
  assert.equal(parent.steered.length, 0);
  ask(K, 'q2', '第二张');
  await until(() => parent.steered.length === 1);
  answer(K, 'q2');
  ask(K, 'q3', '第三张');
  await until(() => parent.steered.length === 2);
  assert.deepEqual(parent.steered.map((m) => /第.张/.exec(m)[0]), ['第二张', '第三张']);
});

test('同时挂着几张卡：从最早那张起依次通知，各一次；后来的新会话建议不盖住它', async () => {
  const parent = liveClaude(A, null);
  kidOf();
  ask(K, 'q1', '第一张');
  ask(K, 'q2', '第二张');
  ask(K, 'q3', '要不要开新会话', 'offer');
  await until(() => parent.steered.length);
  await wait(HOLD + 60);
  assert.deepEqual(parent.steered.map((m) => /第.张/.exec(m)?.[0]), ['第一张']);
  answer(K, 'q1');
  await until(() => parent.steered.length === 2);
  await wait(HOLD + 60);
  assert.deepEqual(parent.steered.map((m) => /第.张/.exec(m)?.[0]), ['第一张', '第二张']);
});

test('通知还没送出去卡片就处理掉了：作废，不拿过时的卡片唤醒父会话', async () => {
  kidOf();
  ask(K, 'q1');
  await wait(HOLD + 60);
  assert.equal(wakes().length, 0, '还在唤醒前的等待里');
  answer(K, 'q1');
  await wait(WAKE);
  assert.equal(wakes().length, 0);
});

test('用户自己在子会话里聊的那一轮、没有父会话的会话：不通知', async () => {
  const parent = liveClaude(A, null);
  kidOf(K, null);
  liveClaude(K2);
  F.watchTurn(ctx, 'claude', K2);
  ask(K, 'q1');
  ask(K2, 'q2');
  await wait(HOLD + 80);
  assert.equal(parent.steered.length, 0);
  assert.equal(replays.length, 0);
});

test('新会话建议这类不拦住那一轮的卡片：不通知', async () => {
  const parent = liveClaude(A, null);
  kidOf();
  ask(K, 'q1', '要不要开新会话', 'offer');
  await wait(HOLD + 80);
  assert.equal(parent.steered.length, 0);
});

test('发消息给停在卡片上的会话：结果带着那张卡，文案不说「插进当前这一轮」就算完；会话列表那一行也带着', async () => {
  kidOf();
  const plain = await F.sendFor(ctx, { agent: 'claude', sid: A }, { to: K, text: '补一句' });
  assert.equal(plain.need, undefined);
  ask(K, 'q1');
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A }, { to: K, text: '再补一句' });
  assert.equal(r.ok, true);
  assert.equal(r.need.kind, 'permission');
  const said = resultText('send', r, 'claude');
  assert.match(said, /对方停在一张卡片上（等待批准：要运行 npm test 吗？），那张卡处理之后它才会读到这条消息/);
  assert.match(said, /manage_session/);
  const row = (await F.linkedSessions(ctx, A)).children.find((x) => x.id === K);
  assert.equal(row.state, 'working');
  assert.equal(row.need.text, '要运行 npm test 吗？');
  answer(K, 'q1');
  assert.equal((await F.linkedSessions(ctx, A)).children.find((x) => x.id === K).need, undefined);
});

test('只能用户本人答的卡：照样通知，但不写内容、不叫它代答；内容相同的下一张算另一张，再通知一次', async () => {
  kidOf();
  const own = (qid) => {
    sessionQuestions.set(K, { qid, kind: 'permission', userOnly: true, ownerKey: ctx.key, questions: [{ question: '要发布 npm 包吗？' }], obj: 'npm publish', ts: Date.now() });
    changed(K);
  };
  own('q1');
  await until(() => wakes().length);
  assert.match(wakes()[0], /等待用户本人处理（助手无法代答）/);
  assert.match(wakes()[0], /提醒用户打开该会话处理，不要用其他方式代答/);
  assert.doesNotMatch(wakes()[0], /要发布|npm publish/);
  sessionQuestions.delete(K, 'q1');
  own('q2');
  const parent = findGenBySession(ctx.key, A);   // 上一条把它叫起来了，这一条插进它正在跑的那一轮
  await until(() => parent.steered.length);
  assert.equal(parent.steered.length, 1);
});

// 别家子会话：卡片从驱动的在跑表里读
function fakeAgy() {
  const d = {
    agent: 'agy', label: 'Antigravity', projects: () => [], available: () => true, card: null, working: true,
    caps: { steer: true, stop: true, ownInbox: false, idRe: /^agy-sess-/ },
    live: () => (d.working ? [{ sessionId: X, cwd: dir, startedAt: 1, need: d.card }] : []),
    state: () => (d.working ? 'working' : 'idle'), title: () => 'agy 子会话', report: () => '', sessionCwd: () => dir,
    async spawn(c, req) { req.onSession(X); return { ok: true, id: X }; },
    deliver: async () => ({ ok: true, how: 'inserted' }),
  };
  registerCollabDriver(d);
  return d;
}

test('Antigravity 子会话停在卡片上：同样通知，带上是哪一家、哪次调用；调用结案之后（用户自己接着聊）不通知', async () => {
  const agy = fakeAgy();
  const parent = liveClaude(A, null);
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '看截图', prompt: 'p', background: 'b' });
  assert.equal(r.ok, true);
  F.familyAgentTurnStart(ctx, 'agy', X);
  agy.card = { kind: 'permission', text: '允许运行命令？', tool: 'Shell', obj: 'dir', id: 'p1' };
  busPublish(ctx.key, { type: 'agy.run', sessionId: X });
  await until(() => parent.steered.length);
  assert.equal(parent.steered.length, 1);
  assert.match(parent.steered[0], new RegExp(`from="${X}"[^>]*status="waiting"[^>]*agent="agy"[^>]*call="call_[0-9a-f]{8}"`));
  assert.match(parent.steered[0], /等待批准：允许运行命令？ — Shell：dir/);
  const s = await F.sendFor(ctx, { agent: 'claude', sid: A }, { to: X, text: '在吗' });
  assert.equal(s.need.obj, 'dir');

  agy.card = null; agy.working = false;
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: X, family: { origin: { kind: 'spawn', from: [A] } } }, { status: 'done', text: '看完了' });
  for (const c of C.allCalls(ctx)) if (c.state === 'running' || c.state === 'starting') C.updateCall(ctx, c.id, { state: 'done' });
  parent.steered.length = 0;
  agy.working = true; agy.card = { kind: 'question', text: '用户自己问的', id: 'p2' };
  F.familyAgentTurnStart(ctx, 'agy', X, { user: true });
  busPublish(ctx.key, { type: 'agy.run', sessionId: X });
  await wait(HOLD + 80);
  assert.ok(!parent.steered.some((m) => /用户自己问的/.test(m)));
});

test('Antigravity 子会话被别的会话叫起来的那一轮停在卡片上：不通知派它的会话', async () => {
  const agy = fakeAgy();
  const parent = liveClaude(A, null);
  await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '看截图', prompt: 'p', background: 'b' });
  F.familyAgentTurnStart(ctx, 'agy', X);
  agy.working = false;
  // 派活的那一轮收工：记下「最近一轮是父会话派的」，调用结案
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: X, family: { origin: { kind: 'spawn', from: [A] } } }, { status: 'done', text: '看完了' });
  for (const c of C.allCalls(ctx)) C.updateCall(ctx, c.id, { state: 'done' });
  parent.steered.length = 0;
  // 另一个会话发消息叫它再跑一轮
  const { id } = C.newCall(ctx, { from: { agent: 'claude', sid: K2 }, to: { agent: 'agy', sid: X }, kind: 'send', title: '再看一张' });
  C.updateCall(ctx, id, { state: 'running' });
  agy.working = true; agy.card = { kind: 'permission', text: '别人叫起来的', id: 'p3' };
  F.familyAgentTurnStart(ctx, 'agy', X);
  busPublish(ctx.key, { type: 'agy.run', sessionId: X });
  await wait(HOLD + 120);
  assert.ok(!parent.steered.some((m) => /别人叫起来的/.test(m)));
});

function fakeDimensio(notes) {
  F._setDriverForTest('dimensio', {
    agent: 'dimensio', label: 'dimensio', live: () => [], projects: () => [], available: () => true,
    caps: { ownInbox: true, steer: true, stop: true, idRe: /^d{8}-/ },
    state: () => 'idle', title: () => '', report: async () => '', info: async () => ({}),
    spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true, how: 'woke' }), childState: async () => {}, noteState() {},
    note: async (c, sid, item) => { notes.push({ sid, item }); return { ok: true }; },
  });
}

test('父会话在 dimensio（自己有收件箱）：通知交给它那边的收件箱', async () => {
  const notes = [];
  fakeDimensio(notes);
  F.addLink(ctx, K, { parent: D, parentAgent: 'dimensio', title: '跑测试', name: 'run-tests' });
  liveClaude(K, { origin: { kind: 'spawn', from: [D] } });
  F.watchTurn(ctx, 'claude', K);
  ask(K, 'q1');
  await until(() => notes.some((n) => n.item.status === 'waiting'));
  const got = notes.filter((n) => n.item.status === 'waiting');
  assert.equal(got.length, 1);
  assert.equal(got[0].sid, D);
  assert.equal(got[0].item.text, '等待批准：要运行 npm test 吗？');
  assert.match(got[0].item.waitId, /^[a-f0-9-]{36}$/);
});

test('dimensio 那边发来的消息、查来的状态：对方停在卡片上时都写明', async () => {
  fakeDimensio([]);
  F.addLink(ctx, K, { parent: D, parentAgent: 'dimensio', title: '跑测试', name: 'run-tests' });
  liveClaude(K, { origin: { kind: 'spawn', from: [D] } });
  const before = await F.foreignInfo(ctx, [K]);
  assert.equal(Object.values(before)[0].waiting, undefined);
  ask(K, 'q1');
  const info = await F.foreignInfo(ctx, [K]);
  assert.equal(Object.values(info)[0].waiting, '等待批准：要运行 npm test 吗？');
  const r = await F.deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: D, fromAgent: 'dimensio', fromName: 'dim', fromTitle: 'Dim', to: K, kind: 'message', text: '补一句' });
  assert.equal(r.ok, true);
  assert.equal(r.waiting, '等待批准：要运行 npm test 吗？');
});

test('通知还压着、子会话已移出会话树或已删除（那一轮还停在卡片上）：作废，不唤醒父会话；改挂到别的会话名下的，送给现在的父会话', async () => {
  const held = () => until(() => F._inbox(ctx.key, A).some((i) => i.status === 'waiting'));
  for (const drop of [(c) => F.removeFromTree(c, K), (c) => F.sessionGone(c, K, { agent: 'claude' })]) {
    if (!findGenBySession(ctx.key, K)) kidOf(); else { F.addLink(ctx, K, { parent: A, title: '跑测试', name: 'run-tests' }); F.watchTurn(ctx, 'claude', K); }
    ask(K, 'q1');
    await held();
    assert.equal(wakes().length, 0, '前提：还没送出去');
    drop(ctx);
    await wait(WAKE);
    assert.equal(wakes().length, 0);
    F._resetFamily();
    F._setNeedTiming({ hold: HOLD, settle: SETTLE });
    F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
    sessionQuestions.clear();
  }
  kidOf(K2);
  ask(K2, 'q2');
  await held();
  const B = 'aaaaaaaa-0000-4000-8000-000000000002';
  assert.equal(F.reparentChildren(ctx, A, { agent: 'claude', sid: B, title: '接手的' }).inboxMoved, 1);
  F.wakeSoon(ctx, B);
  const got = () => replays.find((rq) => rq.body.sessionId === B);
  await until(got);
  assert.match(got().body.message, /status="waiting"/);
  assert.equal(wakes().length, 0);
});
