// 子会话断在网络上：失败汇报先扣着、调用不结案；续跑的那一轮接着答；放弃时（人接手 / 停下 / 重启后过期）补送。
// 会话协作与续跑清单用真的，只有 CLI、重放口和探测是假的。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const root = mkdtempSync(path.join(tmpdir(), 'net-interrupt-'));
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_MODULES_SKIP: 'all', BRIDGE_CLAUDE_IN_CHROME: '0', VAULT_PATH: root, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root });
const F = await import('../../runtime/session-family.mjs');
const { contextFor } = await import('../../runtime/identity.mjs');
const { tryStartGen } = await import('../../runtime/gen.mjs');
const { newCall, callById } = await import('../../collab/calls.mjs');
const { _setPluginStoreFile } = await import('../../collab/spaces.mjs');
const { _setTitleResolver } = await import('../../collab/claude-driver.mjs');
const NR = await import('../../runtime/net-resume.mjs');
const { noteNetOutcome, netTurnEnded, NET_WAIT_LINE } = await import('./net-interrupt.mjs');
const { deferResult } = await import('./bg-hold.mjs');
const { reportTurnError } = await import('./result.mjs');
const { attachedCalls } = await import('../../runtime/session-family/turn.mjs');
_setPluginStoreFile(path.join(root, 'no-plugins'));
_setTitleResolver(async () => '');

const ctx = contextFor({ kind: 'admin', user: null });
const NET = 'API Error: Connection error.';
let now = Date.now();
const deps = { probe: async () => false, enabledFor: () => true, hasTranscript: () => true, now: () => now };
beforeEach(() => { F._resetFamily(); NR._resetForTest(); NR._setDepsForTest(deps); });
after(() => { NR._resetForTest(); F._resetFamily(); rmSync(root, { recursive: true, force: true }); });

// 一轮：run 只带这几处用得到的字段
function turn(sid, family = null, plan = {}) {
  const gen = { sessionId: sid, events: [], subscribers: new Set(), done: false, family, abort: new AbortController() };
  assert.ok(tryStartGen(ctx.key, gen).ok);
  const run = {
    gen, plan: { ctx, ...plan }, limitReplay: { headers: { authorization: 'Bearer x' }, url: '/api/chat', body: { message: '原话' } }, runModel: 'claude-opus-5-5',
    send: (e) => gen.events.push(e), awaitingUser: new Set(), bgTasks: [], cutShells: new Set(), bgInfo: new Map(),
  };
  // 收尾的顺序同 emitDone → retireTurn
  const end = (result, isError = false, msg = { result, is_error: isError }) => {
    noteNetOutcome(run, msg);
    gen.events.push({ type: 'done', result, isError });
    gen.done = true;
    netTurnEnded(run);
    F.familyTurnEnded(ctx, gen);
  };
  return { gen, run, end };
}
function child(parent) {
  const sid = randomUUID();
  const c = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid }, brief: { title: '活', text: '干活' }, state: 'running' });
  F.addLink(ctx, sid, { parent, title: '组员', name: 'kid', kind: 'fresh', call: c.id });
  return { sid, call: c.id, family: { origin: { kind: 'spawn', from: [parent] }, calls: [c.id] } };
}
const notes = (sid) => F._inbox(ctx.key, sid);

test('断网的那一轮不汇报、不结案；续跑的那一轮照「父会话派的」汇报并结案', () => {
  const P = randomUUID(), k = child(P);
  const t = turn(k.sid, k.family);
  t.end(NET, true);
  assert.deepEqual(t.gen.events.map((e) => e.type), ['sys_line', 'done'], '提示行在 done 之前');
  assert.equal(t.gen.events[0].text, NET_WAIT_LINE);
  assert.equal(notes(P).length, 0);
  assert.equal(callById(ctx, k.call).state, 'running');
  assert.ok(NR.netWaiting(ctx.key, k.sid));

  const e = NR._entryForTest(ctx.key, k.sid);
  const { family } = NR.noteNetTurnStart(ctx.key, k.sid, { auto: true, family: NR.netFamily(e.family) });
  const t2 = turn(k.sid, family);
  t2.end('做完了');
  assert.deepEqual(notes(P).map((n) => [n.status, n.text, n.quiet]), [['done', '做完了', false]]);
  assert.equal(callById(ctx, k.call).state, 'done');
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
});

test('续跑又断网：仍旧扣着，接着等', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  const { family } = NR.noteNetTurnStart(ctx.key, k.sid, { auto: true, family: k.family });
  assert.equal(NR.netWaiting(ctx.key, k.sid), null);
  turn(k.sid, family).end(NET, true);
  assert.ok(NR.netWaiting(ctx.key, k.sid));
  assert.equal(notes(P).length, 0);
});

test('用户在子会话里接手：补送失败汇报，调用按失败结案', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  NR.noteNetTurnStart(ctx.key, k.sid, { auto: false });
  assert.deepEqual(notes(P).map((n) => [n.status, n.text, n.quiet]), [['failed', NET, false]]);
  assert.equal(callById(ctx, k.call).state, 'failed');
});

test('stop_session 停下在等网络的子会话：不再续，按停下安静地汇报', async () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  const r = await F.stopSession(ctx, 'claude', k.sid);
  assert.equal(r.ok, true);
  assert.equal(NR.netWaiting(ctx.key, k.sid), null);
  assert.deepEqual(notes(P).map((n) => [n.status, n.quiet]), [['stopped', true]]);
  assert.equal(callById(ctx, k.call).state, 'stopped');
});

test('隔了一次重启才放弃：按落盘的 family 补送', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  NR._resetForTest({ wipe: false });
  now += 13 * 3600_000;
  assert.equal(NR.initNetResume([]), 0);
  assert.deepEqual(notes(P).map((n) => [n.status, n.text]), [['failed', NET]]);
  assert.equal(callById(ctx, k.call).state, 'failed');
});

test('别的错误照旧当场汇报；自定义模型、插件沙箱、空闲压缩、没有重放身份的不排', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end('API Error: 529 Overloaded', true);
  assert.deepEqual(notes(P).map((n) => n.status), ['failed']);
  const waits = (family, plan, tweak = () => {}) => {
    const t = turn(randomUUID(), family, plan);
    tweak(t.run);
    t.end(NET, true);
    return !!NR.netWaiting(ctx.key, t.gen.sessionId);
  };
  assert.equal(waits(null, {}), true);
  assert.equal(waits(null, { custom: {} }), false);
  assert.equal(waits(null, { snap: {} }), false);
  assert.equal(waits({ origin: { kind: 'idle-compact', from: [] } }, {}), false);
  assert.equal(waits(null, {}, (run) => { run.limitReplay = null; }), false);
  assert.equal(waits(null, {}, (run) => { run.runModel = 'custom:p-abc123:y'; }), false);
});

test('挂着后台任务的一段断了：不算答复过；被停下的这一轮之后再断也不续', () => {
  const P = randomUUID(), k = child(P);
  const t = turn(k.sid, k.family);
  t.run.bgTasks = [{ task_id: 'job1', task_type: 'local_bash', description: '跑测试' }];
  assert.equal(deferResult(t.run, { session_id: k.sid, is_error: true, result: NET }), true);
  assert.ok(NR.netWaiting(ctx.key, k.sid));
  assert.equal(t.gen.familyAnswered, undefined);
  assert.equal(notes(P).length, 0);
  // CLI 自己接着跑通了：撤掉，正常汇报
  t.end('跑完了');
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
  assert.deepEqual(notes(P).map((n) => n.status), ['done']);

  const t2 = turn(randomUUID());
  NR.cancelNetResume(ctx.key, t2.gen.sessionId);
  t2.end(NET, true);
  assert.equal(NR.netWaiting(ctx.key, t2.gen.sessionId), null);
});

const JOBS = [{ task_id: 'job1', task_type: 'local_bash', description: '甲' }, { task_id: 'job2', task_type: 'local_bash', description: '乙' }];

test('挂起多段：前一段断网、后一段自己跑通又挂起——当场撤掉，不再发「继续」', () => {
  const P = randomUUID(), k = child(P);
  const t = turn(k.sid, k.family);
  t.run.bgTasks = JOBS;
  deferResult(t.run, { session_id: k.sid, is_error: true, result: NET });
  assert.ok(NR.netWaiting(ctx.key, k.sid));
  t.run.bgTasks = JOBS.slice(1);
  deferResult(t.run, { session_id: k.sid, is_error: false, result: '接着做完了一半' });
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
});

test('前一段断网、后一段是别的错误：撤掉，失败当场汇报', () => {
  const P = randomUUID(), k = child(P);
  const t = turn(k.sid, k.family);
  t.run.bgTasks = JOBS;
  deferResult(t.run, { session_id: k.sid, is_error: true, result: NET });
  const msg = { session_id: k.sid, is_error: true, result: "You've hit your limit" };
  reportTurnError(t.run, msg, { apiStatus: 429, errored: true, hasText: true, limitKind: 'rate_limit', lim: { type: 'seven_day', resetsAt: 0, title: '达到上限', hint: '' }, failover: null });
  t.gen.done = true;
  netTurnEnded(t.run);
  F.familyTurnEnded(ctx, t.gen);
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
  assert.deepEqual(notes(P).map((n) => n.status), ['failed']);
});

test('CLI 自己开了一轮（没经过请求、不带 family）：被中断的活由它的结局汇报、结案', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  assert.equal(notes(P).length, 0);
  turn(k.sid, null).end('后台完成了，也接着做完了');
  assert.deepEqual(notes(P).map((n) => [n.status, n.text]), [['done', '后台完成了，也接着做完了']]);
  assert.equal(callById(ctx, k.call).state, 'done');
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
});

test('用户发话时附上的会话消息：断网续跑后照样结案、发回执', () => {
  const A = randomUUID(), B = randomUUID();
  const c = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: B }, to: { agent: 'claude', sid: A }, brief: { title: '问', text: '问一句' }, state: 'running', receipt: true });
  attachedCalls.set(ctx.key + '|' + A, [c.id]);
  turn(A).end(NET, true);
  assert.equal(callById(ctx, c.id).state, 'running');
  const e = NR._entryForTest(ctx.key, A);
  NR.noteNetTurnStart(ctx.key, A, { auto: true, family: NR.netFamily(e.family) });
  attachedCalls.clear();   // 续跑开头会清掉它；重启后更是没有
  turn(A, NR.netFamily(e.family)).end('答好了');
  assert.equal(callById(ctx, c.id).state, 'done');
  assert.deepEqual(notes(B).map((n) => [n.kind, n.status]), [['receipt', 'done']]);
});

test('次数用尽后，同一个结局再报一次（挂起后又拿它定局）不会从头再来；失败照常汇报', () => {
  const P = randomUUID(), k = child(P);
  for (let i = 0; i < 10; i++) { turn(k.sid, k.family).end(NET, true); NR._entryForTest(ctx.key, k.sid).attempt = i + 1; NR.noteNetTurnStart(ctx.key, k.sid, { auto: true }); }
  const t = turn(k.sid, k.family);
  t.run.bgTasks = JOBS;
  const msg = { session_id: k.sid, is_error: true, result: NET };
  deferResult(t.run, msg);
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
  t.end(NET, true, msg);
  assert.equal(NR._entryForTest(ctx.key, k.sid), null);
  assert.equal(notes(P).filter((n) => n.status === 'failed').length, 1);
});

test('续跑的那一轮挂起时又断网、随后被停下：只汇报一次', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  NR.noteNetTurnStart(ctx.key, k.sid, { auto: true, family: k.family });
  const t = turn(k.sid, k.family);
  t.run.bgTasks = JOBS;
  deferResult(t.run, { session_id: k.sid, is_error: true, result: NET });
  NR.cancelNetResume(ctx.key, k.sid);
  assert.equal(notes(P).length, 0);
  t.gen.events.push({ type: 'interrupted' });
  t.gen.done = true;
  netTurnEnded(t.run);
  F.familyTurnEnded(ctx, t.gen);
  assert.deepEqual(notes(P).map((n) => [n.status, n.quiet]), [['stopped', true]]);
});

test('续跑正在发出、还没占到位时被停下：那次不许开，扣着的汇报照样补送', () => {
  const P = randomUUID(), k = child(P);
  turn(k.sid, k.family).end(NET, true);
  NR._entryForTest(ctx.key, k.sid).firing = true;
  NR.cancelNetResume(ctx.key, k.sid);
  assert.equal(NR.noteNetTurnStart(ctx.key, k.sid, { auto: true, own: true, family: k.family }).gone, true);
  assert.deepEqual(notes(P).map((n) => [n.status, n.quiet]), [['stopped', true]]);
  assert.equal(callById(ctx, k.call).state, 'stopped');
});

test('插进来还没读到的会话消息：调用不跟着续跑走，消息放回收件箱', () => {
  const A = randomUUID(), B = randomUUID();
  const c = newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: B }, to: { agent: 'claude', sid: A }, brief: { title: '问', text: '问一句' }, state: 'running', receipt: true });
  const t = turn(A);
  t.gen.familyCalls = new Set([c.id]);
  t.gen.familyUnread = new Map([['u1', [{ kind: 'message', from: B, text: '问一句', call: c.id }]]]);
  t.end(NET, true);
  assert.equal(notes(A).length, 1);
  assert.deepEqual(NR._entryForTest(ctx.key, A).family?.calls ?? [], []);
  assert.equal(callById(ctx, c.id).state, 'running');
});
