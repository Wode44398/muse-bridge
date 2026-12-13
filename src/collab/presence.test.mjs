// 在跑表汇总（假驱动）：字段规整、按身份过滤、驱动出错不拖垮、最近结局、工作空间归属；总线推送的去抖与限频、账号隔离。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerCollabDriver, _resetCollabDrivers } from './drivers.mjs';
import { normRun, snapshot, currentRuns, rememberCtx, markDirty, DEBOUNCE_MS, STEP_MIN_MS, _resetPresence } from './presence.mjs';
import { recordStep, pokeCollab } from './step.mjs';
import { refreshWorkspaces, _resetWorkspaceCache } from './workspaces.mjs';
import { pathKey } from './paths.mjs';
import { busPublish, busSubscribe } from '../runtime/bus.mjs';
import { postNotice, _resetNotices } from '../runtime/notices.mjs';
import { markSeen, _resetSeen } from './seen.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-presence-'));
const projA = path.join(tmp, 'A');
mkdirSync(path.join(projA, 'deep'), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 订阅一条假 SSE，收集推来的 collab.runs
function listen(key) {
  const got = [];
  const res = { writableEnded: false, write(s) { const m = /^data: (.*)\n\n$/s.exec(s); if (m) { const o = JSON.parse(m[1]); if (o.type === 'collab.runs') got.push(o); } }, end() { this.writableEnded = true; } };
  const off = busSubscribe(key, res);
  return { got, off };
}

const FIELDS = ['ref', 'agent', 'sessionId', 'title', 'userText', 'cwd', 'ws', 'startedAt', 'state', 'need', 'step', 'bg', 'subagents', 'source', 'model'];

let liveA = [];
let liveB = [];
function setup() {
  _resetCollabDrivers(); _resetPresence(); _resetWorkspaceCache(); _resetNotices();
  registerCollabDriver({ agent: 'claude', label: 'Claude', live: () => liveA, projects: () => [{ id: 'p1', name: 'A', path: projA }], sessionCwd: (ctx, sid) => (sid === 's-done' ? path.join(projA, 'deep') : '') });
  registerCollabDriver({ agent: 'agy', label: 'Antigravity', live: () => liveB, projects: () => [] });
  registerCollabDriver({ agent: 'codex', label: 'Codex', live: () => { throw new Error('驱动坏了'); }, projects: () => [] });
}
test.after(() => { _resetPresence(); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('normRun：字段齐全；有 need 就是 needs-you；认不出的值按缺省', () => {
  const r = normRun('agy', { sessionId: 's1', userText: 'x'.repeat(300), startedAt: 5, state: 'weird', need: { kind: 'nope', text: '要批' }, step: { kind: 'tool', text: 'Bash：ls', at: 9 }, bg: -3, subagents: 2.7, source: 'capsule', model: 'm' });
  assert.deepEqual(Object.keys(r), FIELDS);
  assert.equal(r.ref, 'agy:s1');
  assert.equal(r.state, 'needs-you');
  assert.deepEqual(r.need, { kind: 'question', text: '要批' });
  assert.equal(r.userText.length, 200);
  assert.equal(r.title, r.userText, '没标题就取 userText');
  assert.equal(r.bg, 0);
  assert.equal(r.subagents, 2);
  assert.equal(r.source, 'capsule');
  const n = normRun('codex', { startedAt: 42 });
  assert.equal(n.ref, 'codex:new:42');
  assert.equal(n.sessionId, null);
  assert.equal(n.state, 'running');
  assert.equal(n.need, null);
  assert.equal(n.step, null);
  assert.equal(n.model, null);
  assert.equal(normRun('claude', { state: 'background' }).state, 'background');
  assert.equal(normRun('claude', { step: { kind: 'bogus', text: 'x' } }).step, null);
});

test('汇总：只问这个身份能用的驱动；坏驱动不拖垮；等人的排前面；ws 归到最具体的工作空间', async () => {
  setup();
  liveA = [
    { sessionId: 'c1', userText: '在跑', cwd: path.join(projA, 'deep'), startedAt: 10 },
    { sessionId: 'c2', userText: '等批', cwd: projA, startedAt: 5, need: { kind: 'permission', text: '运行 rm' } },
    { sessionId: 'c1', userText: '重复的', startedAt: 1 },
  ];
  liveB = [{ sessionId: 'g1', userText: 'agy', cwd: projA, startedAt: 3 }];
  const ctx = { kind: 'admin', key: 'k-sum', agents: ['claude', 'codex'] };   // 没有 agy
  await refreshWorkspaces(ctx, [{ agent: 'claude', projects: () => [{ id: 'p1', name: 'A', path: projA }] }], []);
  const { runs } = snapshot(ctx);
  assert.deepEqual(runs.map((r) => r.ref), ['claude:c2', 'claude:c1'], 'agy 没开不出现；同 ref 去重；needs-you 在前');
  for (const r of runs) assert.deepEqual(Object.keys(r), FIELDS);
  assert.equal(runs[0].state, 'needs-you');
  assert.equal(runs[1].ws, pathKey(projA), '子目录归到项目那条');
});

test('最近结局：只取完成 / 出错、只留能用的分页、在跑的不重复列、同会话留最新', () => {
  setup();
  liveA = [{ sessionId: 's-live', userText: 'x', startedAt: 1 }];
  liveB = [];
  const key = 'k-recent';
  postNotice(key, { kind: 'done', sessionId: 's-done', title: '旧的', body: '第一次' });
  postNotice(key, { kind: 'error', sessionId: 's-done', title: '整理', body: '出错了' });
  postNotice(key, { kind: 'done', sessionId: 's-live', body: '在跑的' });
  postNotice(key, { kind: 'question', sessionId: 's-q', body: '在问' });
  postNotice(key, { kind: 'done', sessionId: 'g-1', agent: 'agy', body: 'agy 的' });
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  const { recent } = snapshot(ctx);
  assert.equal(recent.length, 1);
  const r = recent[0];
  assert.deepEqual(Object.keys(r), ['ref', 'agent', 'sessionId', 'title', 'cwd', 'ws', 'at', 'outcome', 'unread', 'text']);
  assert.equal(r.ref, 'claude:s-done');
  assert.equal(r.outcome, 'error');
  assert.equal(r.text, '出错了');
  assert.equal(r.unread, true);
  assert.equal(r.cwd, path.join(projA, 'deep'));
  const again = snapshot(ctx).recent[0];
  assert.equal(again.at, r.at, '同一条通知每次算出的 at 一样（rev 不会无故跳）');
});

test('rev：内容不变不涨，变了才涨', () => {
  setup();
  liveA = [{ sessionId: 'r1', userText: 'x', startedAt: 1 }];
  const ctx = { kind: 'admin', key: 'k-rev', agents: ['claude'] };
  const a = currentRuns(ctx).rev;
  assert.equal(currentRuns(ctx).rev, a);
  liveA = [];
  assert.equal(currentRuns(ctx).rev, a + 1);
});

test('总线推送：WATCHED 事件去抖成一次；没人订阅不推；账号隔离', async () => {
  setup();
  const key = 'k-bus', other = 'k-bus-2';
  liveA = [{ sessionId: 'b1', userText: '开跑', startedAt: 1 }];
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  const ctx2 = { kind: 'user', key: other, agents: ['claude'] };
  rememberCtx(ctx); rememberCtx(ctx2);
  rememberCtx({ kind: 'snap', key: 'c:x', snap: {}, agents: ['claude'] });
  const L = listen(key);
  const L2 = listen(other);
  try {
    busPublish(key, { type: 'run.start', sessionId: 'b1' });
    busPublish(key, { type: 'question', sessionId: 'b1' });
    busPublish(key, { type: 'agy.run', sessionId: 'z' });
    busPublish(key, { type: 'session.touch', sessionId: 'b1' });   // 不在旁听表里
    await sleep(DEBOUNCE_MS + 150);
    assert.equal(L.got.length, 1, '三个事件去抖成一次推送');
    assert.equal(L.got[0].runs[0].ref, 'claude:b1');
    assert.ok(L.got[0].rev >= 1);
    assert.deepEqual(L.got[0].recent, []);
    assert.equal(L2.got.length, 0, '别的账号收不到');
    // 内容没变：再来事件也不重复推
    busPublish(key, { type: 'run.end', sessionId: 'b1' });
    await sleep(DEBOUNCE_MS + 150);
    assert.equal(L.got.length, 1);
    // 没人订阅的账号：标脏什么都不做（不建定时器、不抛）
    markDirty('k-nobody');
  } finally { L.off(); L2.off(); }
});

test('最近一步：每账号每秒最多推一次；同类「思考中」「生成回复」只在换类时记', async () => {
  setup();
  const key = 'k-step';
  const gen = { sessionId: 'st1' };
  liveA = [{ sessionId: 'st1', userText: 'x', startedAt: 1, get step() { return gen.collabStep || null; } }];
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  // 先把工作空间表备好：否则第一次推送后旁路补全的表有变化，会另外标脏重推一次（那是另一条测试管的）
  await refreshWorkspaces(ctx, [{ agent: 'claude', projects: () => [{ id: 'p1', name: 'A', path: projA }] }], []);
  rememberCtx(ctx);
  const L = listen(key);
  try {
    recordStep(gen, 'tool', 'Read：a.md', key);   // 第一次：立刻推（距上次推送早超过一秒）
    await sleep(60);
    assert.equal(L.got.length, 1);
    assert.equal(L.got[0].runs[0].step.text, 'Read：a.md');
    recordStep(gen, 'tool', 'Read：b.md', key);
    recordStep(gen, 'tool', 'Grep：x', key);
    recordStep(gen, 'write', null, key);
    const at = gen.collabStep.at;
    recordStep(gen, 'write', null, key);
    assert.equal(gen.collabStep.at, at, '同类不重记');
    await sleep(300);
    assert.equal(L.got.length, 1, '一秒内不再推');
    await sleep(STEP_MIN_MS);
    assert.equal(L.got.length, 2, '到点推一次，带最新那一步');
    assert.equal(L.got[1].runs[0].step.kind, 'write');
    pokeCollab(key);   // 内容没变：不推
    await sleep(STEP_MIN_MS + 100);
    assert.equal(L.got.length, 2);
  } finally { L.off(); }
});

test('rev 跨重启单调：初值是本进程启动时的毫秒时间（不从 0 数），同一账号内每变一次严格 +1', () => {
  setup();
  liveA = [{ sessionId: 'rr', userText: 'x', startedAt: 1 }];
  const ctx = { kind: 'admin', key: 'k-rev-boot', agents: ['claude'] };
  const a = currentRuns(ctx).rev;
  assert.ok(a >= Math.floor(performance.timeOrigin), '不小于进程启动时刻：重启后的号比重启前的大（前端按旧号丢弃不会丢掉重启后的更新）');
  assert.ok(a <= Date.now() + 1);
  liveA = [];
  const b = currentRuns(ctx).rev;
  liveA = [{ sessionId: 'rr2', userText: 'y', startedAt: 2 }];
  const c = currentRuns(ctx).rev;
  assert.deepEqual([b - a, c - b], [1, 1]);
});

test('一次汇总的记忆化作用域：live 与 sessionCwd 拿到同一个按驱动的 Map；同一会话的多条通知只问一次 cwd；下次汇总是新的', () => {
  setup();
  const seen = [];
  let cwdCalls = 0;
  registerCollabDriver({
    agent: 'claude', label: 'Claude',
    live: (ctx, scope) => { seen.push(scope); return []; },
    projects: () => [],
    sessionCwd: (ctx, sid, scope) => { cwdCalls++; seen.push(scope); return projA; },
  });
  const key = 'k-scope';
  postNotice(key, { kind: 'done', sessionId: 'x1', body: '一' });
  postNotice(key, { kind: 'error', sessionId: 'x1', body: '二' });
  postNotice(key, { kind: 'done', sessionId: 'x2', body: '三' });
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  const { recent } = snapshot(ctx);
  assert.equal(recent.length, 2);
  assert.equal(cwdCalls, 2, 'x1 两条通知只问一次');
  assert.ok(seen[0] instanceof Map);
  assert.ok(seen.every((s) => s === seen[0]), '同一次汇总里是同一个作用域');
  snapshot(ctx);
  assert.notEqual(seen[seen.length - 1], seen[0], '下次汇总换新的（不会过期不更新）');
});

test('启动后第一次推送用的是空工作空间表：后台补全、归属变了再推一次；之后不循环', async () => {
  setup();
  const key = 'k-boot-ws';
  liveA = [{ sessionId: 'w1', userText: 'x', cwd: path.join(projA, 'deep'), startedAt: 1 }];
  const ctx = { kind: 'admin', key, agents: ['claude'] };
  rememberCtx(ctx);
  const L = listen(key);
  try {
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.ok(L.got.length >= 1);
    assert.equal(L.got[0].runs[0].ws, pathKey(path.join(projA, 'deep')), '第一次：空表，按 cwd 现造');
    await sleep(DEBOUNCE_MS + 150);
    assert.equal(L.got.length, 2, '补全后归属变了：再推一次');
    assert.equal(L.got[1].runs[0].ws, pathKey(projA), '归到项目那条');
    assert.ok(L.got[1].rev > L.got[0].rev);
    await sleep(DEBOUNCE_MS * 2 + 100);
    assert.equal(L.got.length, 2, '不循环');
  } finally { L.off(); }
});

// 第 3 期 S6：「看过」——最近结局的 unread 跟着看过记录变；变了经 collab.runs 重推（多端同步）
test('看过：unread 由 true 变 false（留在列表里），新结局重新未读；变化推一次 collab.runs；没有数据目录的身份恒为未读', async () => {
  setup();
  _resetSeen();
  liveA = []; liveB = [];
  const key = 'k-seen';
  const ctx = { kind: 'admin', key, agents: ['claude'], dataDir: mkdtempSync(path.join(tmp, 'seen-')) };
  await refreshWorkspaces(ctx, [{ agent: 'claude', projects: () => [{ id: 'p1', name: 'A', path: projA }] }], []);
  postNotice(key, { kind: 'done', sessionId: 's-seen-1', body: '做完了' });
  rememberCtx(ctx);
  const L = listen(key);
  try {
    const first = snapshot(ctx).recent[0];
    assert.deepEqual([first.ref, first.unread], ['claude:s-seen-1', true]);
    markSeen(ctx, [{ ref: first.ref, at: first.at }]);
    markDirty(key);
    await sleep(DEBOUNCE_MS + 100);
    assert.equal(L.got.length, 1, '看过之后重推一次');
    assert.deepEqual(L.got[0].recent.map((r) => [r.ref, r.unread]), [['claude:s-seen-1', false]]);
    await sleep(5);
    postNotice(key, { kind: 'error', sessionId: 's-seen-1', body: '又出错了' });   // notice 事件在旁听表里：自己标脏
    await sleep(DEBOUNCE_MS + 100);
    assert.equal(L.got.length, 2);
    assert.deepEqual(L.got[1].recent.map((r) => [r.ref, r.unread, r.outcome]), [['claude:s-seen-1', true, 'error']], '新的结局重新未读');
    assert.ok(L.got[1].rev > L.got[0].rev);
  } finally { L.off(); }
  // 没有 dataDir：记不了，恒为未读
  const bare = { kind: 'admin', key: 'k-seen-bare', agents: ['claude'] };
  postNotice(bare.key, { kind: 'done', sessionId: 's-bare', body: 'x' });
  assert.equal(snapshot(bare).recent[0].unread, true);
  assert.throws(() => markSeen(bare, [{ ref: 'claude:s-bare-01' }]), (e) => e.status === 400);
});

test('normRun：拉取请求监视叫醒的轮、别的本机 Claude 会话发来的轮，开头那句只留正文（不是一串标签）', () => {
  const ci = normRun('claude', { sessionId: 's1', userText: '<ci-monitor-event>\n拉取请求 #12 的检查失败：lint\n</ci-monitor-event>', startedAt: 1 });
  assert.equal(ci.userText, '拉取请求 #12 的检查失败：lint');
  assert.equal(ci.title, '拉取请求 #12 的检查失败：lint', '没有标题时用开头那句');
  const peer = normRun('claude', { sessionId: 's2', title: '修登录页', userText: '<cross-session-message from="abc" from-name="终端">\n帮我看一下\n</cross-session-message>', startedAt: 1 });
  assert.equal(peer.userText, '帮我看一下');
  assert.equal(peer.title, '修登录页', '有标题的照用标题');
  const user = normRun('claude', { sessionId: 's3', userText: '<note>先读 README</note> 然后改', startedAt: 1 });
  assert.equal(user.userText, '<note>先读 README</note> 然后改', '用户自己写的原样');
});
