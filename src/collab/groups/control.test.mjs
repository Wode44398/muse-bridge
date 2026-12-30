// 整组操作：全组暂停 / 继续、已有会话入组 / 退组。内核、组模块都是真的，只有开轮那一步打桩。
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const data = process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'groups-ctl-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('../../runtime/session-family.mjs');
const { wake } = await import('../../runtime/session-family/wake.mjs');
const { setQueueReplayer } = await import('../../runtime/claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('../../runtime/gen.mjs');
const C = await import('../calls.mjs');
const { _clearSpacesCache, _setPluginStoreFile, setSpace } = await import('../spaces.mjs');
const { _setTitleResolver } = await import('../claude-driver.mjs');
const G = await import('../groups.mjs');
const { recordById, _reloadGroups } = await import('./store.mjs');

const id = (n) => `aaaaaaaa-0000-4000-8000-0000000000${n}`;
const [P, A, B, K, X, OUT] = ['a1', 'b1', 'b2', 'c1', 'd1', 'e1'].map(id);
let root, ctx, space, replays, n = 0;

function live(sid, { tasks = [] } = {}) {
  const gen = { sessionId: sid, startedAt: Date.now(), events: [], subscribers: new Set(), collabCwd: space, done: false, stopped: 0 };
  gen.collabProbe = () => ({ held: tasks.length > 0, bgTasks: tasks, cutShells: new Set() });
  if (tasks.length) gen.bgWait = { id: 'w', group: '', canRelease: () => false };
  gen.hardStop = () => { if (gen.done) return; gen.stopped++; gen.done = true; gen.events.push({ type: 'interrupted' }); F.familyTurnEnded(ctx, gen); };
  gen.steer = () => null;
  assert.ok(tryStartGen(ctx.key, gen).ok);
  return gen;
}
function spawned(parent, sid, name) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid }, brief: { title: name, text: 'x' }, ws: space, state: 'running' });
  F.addLink(ctx, sid, { parent, title: name, name, kind: 'fresh', call: c.id });
  G.invalidateGroups(ctx);
}
const inboxOf = (sid) => F._inbox(ctx.key, sid);
const send = (from, to, text) => F.sendFor(ctx, { agent: 'claude', sid: from, cwd: space }, { to, text });

beforeEach(() => {
  F._resetFamily(); G._resetDerive(); G._resetBoardMemo(); _clearSpacesCache(); G.registerGroupHooks();
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(path.join(tmpdir(), 'groups-ctl-'));
  space = path.join(root, 'space'); mkdirSync(space, { recursive: true });
  _setPluginStoreFile(path.join(root, 'none')); _setTitleResolver(async () => '');
  ctx = { key: 'ctl' + ++n, kind: 'admin', dataDir: root, cwd: space, configDir: root, claudeProjects: path.join(root, 'projects.json'), agents: ['claude'] };
  writeFileSync(ctx.claudeProjects, JSON.stringify({ v: 1, projects: [] }));
  setSpace(ctx, { path: space, on: true });
  replays = [];
  // 开轮：记下请求，过一会儿那一轮就真的在跑
  setQueueReplayer(async ({ body }) => {
    replays.push(body);
    setTimeout(() => { const g = findGenBySession(ctx.key, body.sessionId); if (!g || g.done) live(body.sessionId); }, 30);
    return { status: 200, res: { writableEnded: false } };
  });
  spawned(P, A, 'alpha'); spawned(P, B, 'beta'); spawned(A, K, 'kid');
});
after(() => { F._resetFamily(); for (const d of [root, data]) rmSync(d, { recursive: true, force: true }); });
const gid = () => G.groupOfSession(ctx, 'claude', P, { sync: true }).id;

test('全组暂停：停下在跑的每个人（含下一层），记下状态与后台任务；规划者自己来停不停它自己', async () => {
  live(P); const a = live(A, { tasks: [{ task_id: 't1', description: '跑回归' }] }); const k = live(K);
  const r = await G.pauseGroup(ctx, gid(), { by: { agent: 'claude', sid: P } });
  assert.equal(r.planner, false);
  assert.equal(findGenBySession(ctx.key, P).done, false);
  assert.deepEqual([a.stopped, k.stopped], [1, 1]);
  const by = Object.fromEntries(r.members.map((m) => [m.name, m]));
  assert.deepEqual([by.alpha.was, by.beta.was, by.kid.was], ['background', 'idle', 'working']);
  assert.deepEqual(by.alpha.tasks, ['跑回归']);
  assert.equal(r.group.paused, true);
  assert.deepEqual(G.groupById(ctx, gid()).members.map((m) => [m.name, m.halted === true]), [['alpha', true], ['beta', false], ['kid', true]]);
  assert.equal((await G.pauseGroup(ctx, gid())).already, true);
  _reloadGroups();
  assert.equal(recordById(ctx, gid()).paused.members.length, 3, '重启后还记得');
});

test('暂停着：发给组员的先存着、不叫醒；规划者只放行直接消息；用户停的连规划者一起停', async () => {
  const p = live(P); live(A);
  const r = await G.pauseGroup(ctx, gid());
  assert.equal(r.planner, true);
  assert.equal(p.stopped, 1);
  const s = await send(P, A, '接着做');
  assert.deepEqual([s.how, s.paused], ['held', true]);
  assert.equal((await wake(ctx, A)).reason, 'paused');
  const m = await F.sendFor(ctx, { agent: 'claude', sid: P, cwd: space }, { to: `${gid()}:members`, text: '注意' });
  assert.match(m.summary, /工作组已暂停，恢复时送/);
  assert.equal(replays.length, 0);
});

test('继续：只叫停下前在干活的，带上要重跑的后台任务；点名的也叫；扣着的消息一起送', async () => {
  live(A, { tasks: [{ task_id: 't1', description: '跑回归' }] });
  await G.pauseGroup(ctx, gid());
  await send(P, A, '停下后补的一句');
  const sent = [];
  const told = [];
  const r = await G.resumeGroup(ctx, gid(), { text: '先交一版', notes: { kid: '你也来' } }, {
    sendFor: async (c, from, q) => { sent.push({ from: from.sid, ...q }); return { ok: true }; }, tellPlanner: async (p, msg) => told.push(msg),
  });
  assert.deepEqual(sent.map((x) => x.to).sort(), [A, K].sort());
  assert.match(sent.find((x) => x.to === A).text, /不是出错[\s\S]*重新跑：跑回归[\s\S]*先交一版/);
  assert.equal(sent.find((x) => x.to === K).from, A, '下一层的由派它的那个会话叫，汇报才回得对');
  assert.deepEqual(r.idle, ['beta']);
  assert.equal(r.group.paused, undefined);
  assert.equal(told.length, 0, '规划者停之前就闲着，不打扰');
  assert.equal(inboxOf(A).length, 1);
  await assert.rejects(G.resumeGroup(ctx, gid()), /没有暂停/);
});

test('权限与参数：组员停不了全组；认不出的点名报错且不解除暂停', async () => {
  await assert.rejects(G.pauseGroup(ctx, gid(), { by: { agent: 'claude', sid: A } }), { status: 403 });
  await G.pauseGroup(ctx, gid());
  await assert.rejects(G.resumeGroup(ctx, gid(), { notes: { 谁: 'x' } }), { status: 400 });
  assert.equal(G.groupById(ctx, gid()).paused, true);
});

test('已有会话入组：收得到组播、出现在看板、汇报方式是分开的；退组回到原样', async () => {
  live(X);   // 目录从在跑的轮取
  const opt = { exists: () => true };
  const r = await G.joinGroup(ctx, gid(), 'claude:' + X, { name: 'sim' }, opt);
  assert.deepEqual([r.member.name, r.member.via, r.member.parent], ['sim', 'joined', 'claude:' + P]);
  assert.equal(F.familyLink(ctx, X).report, 'each');
  const m = await F.sendFor(ctx, { agent: 'claude', sid: P, cwd: space }, { to: `${gid()}:members`, text: '注意' });
  assert.ok(m.results.some((x) => x.to === 'claude:' + X));
  await assert.rejects(G.joinGroup(ctx, gid(), 'claude:' + X, {}, opt), { status: 409 });
  assert.throws(() => G.leaveGroup(ctx, gid(), 'claude:' + A), /不能退组/);
  const l = G.leaveGroup(ctx, gid(), 'claude:' + X, { by: { agent: 'claude', sid: X } });
  assert.ok(!l.group.members.some((x) => x.sessionId === X));
  assert.equal(F.familyLink(ctx, X), null);
});

test('入组的会话用侧栏上的标题，不是开跑时记下的首句原文', async () => {
  const { noticeRunStart } = await import('../../runtime/notices.mjs');
  const g = live(X);
  g.userText = '只回复一句：我是独立会话';
  noticeRunStart(ctx, g);
  await new Promise((r) => setTimeout(r, 30));
  _setTitleResolver(async () => '独立会话确认');
  await G.joinGroup(ctx, gid(), 'claude:' + X, {}, { exists: () => true });
  await new Promise((r) => setTimeout(r, 30));
  G.invalidateGroups(ctx);
  assert.equal(G.groupById(ctx, gid()).members.find((m) => m.sessionId === X).title, '独立会话确认');
});

test('入组的门槛：不在这个协作空间的、别的组里的、上级会话都不行', async () => {
  const opt = { exists: () => true };
  await assert.rejects(G.joinGroup(ctx, gid(), 'claude:' + OUT, {}, opt), { status: 400 });
  live(X); live(id('d2'));
  spawned(X, id('d3'), 'other');
  const { upsertRecord } = await import('./store.mjs');
  const other = G.groupOfSession(ctx, 'claude', X, { sync: true }).id;
  upsertRecord(ctx, other, (r) => { r.goal = '别的'; r.goalBy = 'planner'; }, { space, planner: { agent: 'claude', sid: X }, roots: [{ agent: 'claude', sid: X }] });
  G.invalidateGroups(ctx);
  await assert.rejects(G.joinGroup(ctx, gid(), 'claude:' + X, {}, opt), { status: 409 });
  await assert.rejects(G.joinGroup(ctx, gid(), 'claude:' + id('d3'), {}, opt), { status: 409 });
});

test('组员断网停着、在等自动继续：暂停把那次自动继续取消，恢复时把它叫起来', async () => {
  const N = await import('../../runtime/net-resume.mjs');
  assert.ok(N.noteNetFailure({ key: ctx.key, sid: A, replay: { headers: {}, url: '/api/chat', body: {} }, dataDir: root, cwd: space }));
  assert.equal(G.groupById(ctx, gid()).members.find((m) => m.name === 'alpha').offline, true);
  const r = await G.pauseGroup(ctx, gid());
  assert.equal(r.members.find((m) => m.name === 'alpha').was, 'working');
  assert.equal(N.netWaiting(ctx.key, A), null);
  const sent = [];
  await G.resumeGroup(ctx, gid(), {}, { sendFor: async (c, f, q) => { sent.push(q.to); return { ok: true }; } });
  assert.deepEqual(sent, [A]);
});

const until = async (pred, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (!pred()) { if (Date.now() > end) assert.fail('等不到：' + what); await new Promise((r) => setTimeout(r, 20)); }
};
const joinOpt = { exists: () => true };
const woken = (sid) => replays.some((b) => b.sessionId === sid);
/** 恢复全组，回出被叫起来的会话。 */
const resumed = async () => {
  const sent = [];
  await G.resumeGroup(ctx, gid(), {}, { sendFor: async (c, f, q) => { sent.push(q.to); return { ok: true }; } });
  return sent;
};

test('组员撞了限额、排着自动继续 → 全组暂停 → 限额重置：不自己跑起来，恢复时把它叫起来', async () => {
  const L = await import('../../runtime/limit-resume.mjs');
  L.noteLimitTurn(ctx.key, A, { type: 'five_hour', resetsAt: Date.now() + 3600_000, replay: { headers: {}, url: '/api/chat', body: {} }, defaultOn: true, model: '' });
  try {
    await G.pauseGroup(ctx, gid());
    await L._fireForTest(ctx.key, A);
    assert.equal(woken(A), false, '暂停期间自己跑起来了');
    assert.deepEqual(await resumed(), [A]);
  } finally { L.noteTurnSettled(ctx.key, A); }
});

test('服务重启、组员排着自动继续 → 全组暂停 → 到点：不自己跑起来，恢复时把它叫起来', async () => {
  const R = await import('../../runtime/restart-resume.mjs');
  const { sessionPaths } = await import('../../runtime/paths.mjs');
  const { file } = sessionPaths(A, space, root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '{}\n');
  const now = Date.now();
  assert.equal(R.initRestartResume([{ key: ctx.key, sessionId: A, agent: 'claude', startedAt: now, beat: now, cwd: space, configDir: root, dataDir: root, replay: { headers: {}, url: '/api/chat', body: {} } }], { delayMs: 3600_000, enabledFor: () => true }), 1);
  try {
    await G.pauseGroup(ctx, gid());
    await R._fireForTest(ctx.key, A);
    assert.equal(woken(A), false, '暂停期间自己跑起来了');
    assert.deepEqual(await resumed(), [A]);
  } finally { R._resetForTest(); }
});

test('消息正在把组员叫起来、那一轮还没占到位 → 全组暂停：算在干活，不当成闲着漏过去', async () => {
  F.rememberReplay(ctx, { headers: {}, url: '/api/chat', body: {} });
  const s = send(P, A, '开工');
  await until(() => woken(A), '开轮请求发出');
  const r = await G.pauseGroup(ctx, gid());
  await s;
  assert.notEqual(r.members.find((m) => m.name === 'alpha').was, 'idle');
});

test('组员的连续自动续到了上限 → 暂停 → 继续：真的叫起来，不是扣着还回「成了」', async () => {
  const { setStreak, K: key } = await import('../../runtime/session-family/state.mjs');
  setSpace(ctx, { path: space, on: true, limits: { maxStreak: 1 } });
  F.rememberReplay(ctx, { headers: {}, url: '/api/chat', body: {} });
  live(A);
  setStreak(key(ctx.key, A), 1);
  await G.pauseGroup(ctx, gid());
  const r = await G.resumeGroup(ctx, gid());
  const m = r.members.find((x) => x.name === 'alpha');
  assert.ok(woken(A) || !m.ok, '没叫起来却报成功');
  assert.equal(woken(A), true);
});

test('暂停中发给入组会话的消息扣着 → 它退组：不再扣，送得进去', async () => {
  F.rememberReplay(ctx, { headers: {}, url: '/api/chat', body: {} });
  live(X).done = true;
  await G.joinGroup(ctx, gid(), 'claude:' + X, {}, joinOpt);
  await G.pauseGroup(ctx, gid());
  assert.equal((await send(P, X, '等恢复再看')).paused, true);
  G.leaveGroup(ctx, gid(), 'claude:' + X);
  await until(() => woken(X), '扣着的消息送进去');
});

test('会话入组 → 规划者被删 → 换人接任：它仍算加入进来的，随时能退', async () => {
  live(X); live(A);
  const g = gid();
  await G.joinGroup(ctx, g, 'claude:' + X, {}, joinOpt);
  F.forgetSession(ctx, P);
  await G.handover(ctx, g, 'claude:' + A, joinOpt);
  assert.equal(F.familyLink(ctx, X).parent, A);
  const l = G.leaveGroup(ctx, g, 'claude:' + X);
  assert.ok(!l.group.members.some((x) => x.sessionId === X));
});

test('组员答「需要你定」→ 别的组员又给它发了消息、规划者还没回：看板上仍写着等规划者处理', async () => {
  const g = live(A);
  g.family = { origin: { kind: 'spawn', from: [P] }, calls: [F.familyLink(ctx, A).call] };
  g.done = true;
  g.events.push({ type: 'done', result: '【需要你定】用方案一还是方案二' });
  F.familyTurnEnded(ctx, g);
  const view = () => { G.invalidateGroups(ctx); const m = G.groupById(ctx, gid()).members.find((x) => x.name === 'alpha'); return [m.answer?.kind, m.todo]; };
  assert.deepEqual(view(), ['ask', true]);
  live(A);
  await send(B, A, '借一个文件');
  assert.deepEqual(view(), ['ask', true]);
});

test('别的账号拿着组 id 也动不了这个组；会话间「新开」出来的组员一样叫得起来', async () => {
  const other = { ...ctx, key: ctx.key + '-other', dataDir: path.join(root, 'other') };
  mkdirSync(other.dataDir);
  await assert.rejects(G.pauseGroup(other, gid()), { status: 404 });
  F.rememberReplay(ctx, { headers: {}, url: '/api/chat', body: {} });
  C.newCall(ctx, { kind: 'open', from: { agent: 'claude', sid: P }, to: { agent: 'claude', sid: X }, brief: { title: '新开', text: 'x' }, ws: space, state: 'running' });
  G.invalidateGroups(ctx);
  live(X);
  await G.pauseGroup(ctx, gid());
  const r = await G.resumeGroup(ctx, gid());
  assert.equal(r.members.find((m) => m.ref === 'claude:' + X).ok, true);
  assert.equal(woken(X), true);
});

test('组没有暂停：用户单独停下的会话退组后，扣着的消息仍然扣着', async () => {
  live(X);
  await G.joinGroup(ctx, gid(), 'claude:' + X, {}, { exists: () => true });
  const { push, haltInbox } = await import('../../runtime/session-family/wake.mjs');
  findGenBySession(ctx.key, X).done = true;
  push(ctx, X, { kind: 'message', from: P, text: '停下前的话', at: Date.now() });
  haltInbox(ctx, X);
  G.leaveGroup(ctx, gid(), 'claude:' + X);
  assert.equal((await wake(ctx, X)).reason, 'halted');
});

test('把派出去的组员移出会话树（人工移出，不经退组）：记进组的历史；组暂停时扣着的消息照常送；没有组的会话照旧只摘链接', async () => {
  F.rememberReplay(ctx, { headers: {}, url: '/api/chat', body: {} });
  const g = gid();
  const { push } = await import('../../runtime/session-family/wake.mjs');
  live(A);
  push(ctx, A, { kind: 'message', from: P, text: '停下时还没处理的话', at: Date.now() });
  await G.pauseGroup(ctx, g);
  assert.ok(inboxOf(A).every((i) => i.halted), '前提：停下时一起扣住了');
  assert.equal(F.removeFromTree(ctx, A).ok, true);
  assert.ok(!G.groupById(ctx, g).members.some((m) => m.sessionId === A || m.sessionId === K), '它名下的跟着它走');
  assert.deepEqual(recordById(ctx, g).history.at(-1).before, `-claude:${A}`);
  await until(() => woken(A), '扣着的消息送进去');
  const len = recordById(ctx, g).history.length;
  F.addLink(ctx, OUT, { parent: X, title: '不在组里' });
  assert.equal(F.removeFromTree(ctx, OUT).ok, true);
  assert.equal(recordById(ctx, g).history.length, len);
});

test('接任之后移出组员：锚点里也摘掉，不再算组里的人', async () => {
  live(A); live(B);
  const g = gid();
  F.forgetSession(ctx, P);
  await G.handover(ctx, g, 'claude:' + A, joinOpt);
  assert.ok(G.groupById(ctx, g).members.some((m) => m.sessionId === B));
  assert.equal(F.removeFromTree(ctx, B).ok, true);
  assert.ok(!G.groupById(ctx, g).members.some((m) => m.sessionId === B));
});

const noGroupOf = (sid) => {
  assert.equal(G.groupOfSession(ctx, 'claude', sid, { sync: true }), null);
  assert.ok(!G.listGroups(ctx, { archived: true }).some((g) => g.planner.sessionId === sid));
};

test('没写过看板的组，组员逐个移出会话树：还有人时照常记历史；最后一个走了，组随之解散，不留 0 人的空壳', () => {
  const g = gid();
  assert.equal(recordById(ctx, g), null, '前提：没有组记录');
  assert.equal(F.removeFromTree(ctx, B).ok, true);
  assert.deepEqual(G.groupById(ctx, g).members.map((m) => m.name), ['alpha', 'kid']);
  assert.equal(recordById(ctx, g).history.at(-1).before, `-claude:${B}`);
  assert.equal(F.removeFromTree(ctx, A).ok, true);
  noGroupOf(P);
  _reloadGroups(); G.invalidateGroups(ctx);
  assert.equal(recordById(ctx, g), null);
  noGroupOf(P);
  assert.equal(G.groupOfSession(ctx, 'claude', A, { sync: true }).role, 'planner', '移出的那个带着下一层自成一组');
});

test('移出过一个组员，其余的随后被删除：最后一个删掉，组一样解散；删的那个还有下一层时，组留着', () => {
  const g = gid();
  assert.equal(F.removeFromTree(ctx, B).ok, true);
  assert.ok(recordById(ctx, g), '前提：移出那一笔建了组记录');
  F.sessionGone(ctx, A);
  assert.deepEqual(G.groupById(ctx, g).members.map((m) => m.name), ['kid'], '它派的那个改挂上来，组还在');
  F.sessionGone(ctx, K);
  assert.equal(recordById(ctx, g), null);
  noGroupOf(P);
});

test('组暂停期间组员都移出去了：继续之后组随之解散', async () => {
  const g = gid();
  await G.pauseGroup(ctx, g);
  for (const s of [A, B]) F.removeFromTree(ctx, s);
  assert.deepEqual(G.groupById(ctx, g).members, [], '前提：暂停着，记录留着');
  const r = await G.resumeGroup(ctx, g, {}, { sendFor: async () => ({ ok: true }) });
  assert.equal(r.group, null);
  assert.equal(recordById(ctx, g), null);
  noGroupOf(P);
});

test('唯一的组员移出会话树：不为记这一笔建组记录', () => {
  const Q = id('f1'), M = id('f2');
  spawned(Q, M, 'only');
  const g = G.groupOfSession(ctx, 'claude', Q, { sync: true }).id;
  let wrote = 0;
  const off = G.onGroupsChange(() => { wrote++; });
  try { assert.equal(F.removeFromTree(ctx, M).ok, true); } finally { off(); }
  assert.deepEqual([wrote, recordById(ctx, g)], [0, null]);
  noGroupOf(Q);
});

test('最后一个组员是「加入」进来的，组还暂停又恢复过：走了一样解散；退组回执里 group 为空', async () => {
  live(X);
  const g = gid();
  await G.joinGroup(ctx, g, 'claude:' + X, {}, joinOpt);
  await G.pauseGroup(ctx, g);
  await resumed();
  for (const s of [A, B]) F.removeFromTree(ctx, s);
  assert.equal(G.groupById(ctx, g).members.length, 1);
  assert.deepEqual(G.leaveGroup(ctx, g, 'claude:' + X), { ok: true, group: null });
  assert.equal(recordById(ctx, g), null);
  noGroupOf(P);
});

test('最后一个组员走了，但组里写过东西、归档过、暂停着或换过规划者：组和记录都留着', async () => {
  const { upsertRecord, _resetGroups } = await import('./store.mjs');
  const kept = {
    目标: (r) => { r.goal = '做完'; r.goalBy = 'user'; },
    看板: (r) => { r.board.plan = '一二三'; r.board.rev = 1; },
    严格模式: (r) => { r.strict = true; },
    归档: (r) => { r.archived = true; },
    暂停着: (r) => { r.paused = { at: Date.now(), by: 'user', planner: false, members: [] }; },
    换过规划者: (r) => { r.formerPlanners.push({ agent: 'claude', sid: OUT, until: 1 }); },
  };
  F.removeFromTree(ctx, B);
  for (const [what, set] of Object.entries(kept)) {
    _resetGroups(); G.invalidateGroups(ctx);
    if (!F.familyLink(ctx, A)) spawned(P, A, 'alpha');
    const g = gid();
    upsertRecord(ctx, g, set, { space, planner: { agent: 'claude', sid: P }, roots: [{ agent: 'claude', sid: P }] });
    assert.equal(F.removeFromTree(ctx, A).ok, true, what);
    assert.equal(G.groupById(ctx, g)?.members.length, 0, what);
    assert.equal(recordById(ctx, g).history.at(-1).before, `-claude:${A}`, what);
  }
});
