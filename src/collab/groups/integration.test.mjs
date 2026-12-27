// 工作组 × 会话协作内核：真的 session-family + 真的组模块（钩子由 groups.mjs 导入时登记），不用假内核。
// 开轮那一步照内核测试（session-family-groups.test.mjs）的办法打桩：重放口只登记一个在跑的 gen。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'groups-int-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('../../runtime/session-family.mjs');
const { setQueueReplayer } = await import('../../runtime/claude-queue.mjs');
const { tryStartGen } = await import('../../runtime/gen.mjs');
const C = await import('../calls.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../spaces.mjs');
const { _setTitleResolver } = await import('../claude-driver.mjs');
const { registerCollabDriver } = await import('../drivers.mjs');
const G = await import('../groups.mjs');

const P = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const C1 = 'cccccccc-0000-4000-8000-0000000000c1';
const C2 = 'cccccccc-0000-4000-8000-0000000000c2';
const K1 = 'cccccccc-0000-4000-8000-0000000000k1'.replace('k', 'e');
const R = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const R1 = 'bbbbbbbb-0000-4000-8000-0000000000b2';
const Q = 'dddddddd-0000-4000-8000-0000000000d1';
const Q1 = 'dddddddd-0000-4000-8000-0000000000d2';
const Q2 = 'dddddddd-0000-4000-8000-0000000000d3';
const NEWP = 'ffffffff-0000-4000-8000-0000000000f1';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeCodex() {
  const sessions = new Map();
  const log = [];
  let n = 0;
  const d = {
    agent: 'codex', label: 'Codex', live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE }, available: () => true, log, sessions,
    newSession(cwd) { const id = `codex-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { st: 'idle', cwd }); return id; },
    state: (ctx, sid) => sessions.get(sid)?.st || 'idle', title: () => '', report: () => '', sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    exists: (ctx, sid) => sessions.has(sid),
    async spawn(ctx, req) { log.push({ op: 'spawn', req }); const id = d.newSession(req.cwd); req.onSession(id); return { ok: true, id }; },
    async deliver(ctx, sid, text, opts = {}) { log.push({ op: 'deliver', sid, text, opts }); const s = sessions.get(sid); if (!s) return { ok: false, gone: true }; s.st = 'working'; return { ok: true, how: 'woke' }; },
  };
  return d;
}

let root, dir, ctx, space, outside, replays, codex, n = 0;
const titles = new Map();   // 会话 id → 标题（没设的回 T-<前 4 位>）
// Claude 驱动的标题是带缓存的异步链：第一次问回空、随后补上。先问一遍，等一拍
async function warmTitles(...sids) { for (const sid of sids) G.groupById(ctx, G.groupOfSession(ctx, 'claude', sid)?.id || ''); for (const sid of sids) G.memberHeader(ctx, { agent: 'claude', sid, cwd: space }, ''); await wait(20); }
function setup() {
  F._resetFamily();
  G._resetDerive();
  G._resetBoardMemo();
  _clearSpacesCache();
  assert.equal(G.registerGroupHooks(), true, '内核有 setGroupHooks：组模块的钩子真的登进去');
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(path.join(tmpdir(), 'groups-int-'));
  dir = path.join(root, 'data');
  space = path.join(root, 'space');
  outside = path.join(root, 'outside');
  for (const p of [dir, space, outside]) mkdirSync(p, { recursive: true });
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  titles.clear();
  _setTitleResolver(async (c, sid) => titles.get(sid) || 'T-' + sid.slice(0, 4));
  ctx = { key: 'gint-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: outside, agents: ['claude', 'codex'] };
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space, since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  codex = fakeCodex();
  F._setDriverForTest('codex', codex);
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
}
beforeEach(setup);

// 一个 Claude 会话（gen 表里有、工作目录 cwd；done = 这一轮已收尾，只用来让内核认出它在哪）
function liveClaude(sid, cwd, { done = true } = {}) {
  const g = { sessionId: sid, done, events: [], subscribers: new Set(), family: null, collabCwd: cwd };
  tryStartGen(ctx.key, g);
  return g;
}
// 父会话 parent 开出子会话 child（台账记一条带发起方目录的调用，链接带调用号，同内核开会话时的样子）
// 照内核真开会话的先后：先记调用（to 还没有会话 id）→ 登记父子链接 → 拿到 id 后补上（updateCall 发总线 collab.call）。
// 不手动作废组的索引：靠这条总线事件（审查的测试缺口：这样才测得到失效时机）
function spawned(parent, child, { ws = space, title = '子活' } = {}) {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'claude', sid: null, title }, brief: { title, text: 't' }, ws, state: 'starting' });
  F.addLink(ctx, child, { parent, title, kind: 'fresh', call: c.id });
  C.updateCall(ctx, c.id, { to: { sid: child }, state: 'running' });
  return c;
}
const endTurn = (sid, text, from) => F.familyTurnEnded(ctx, { sessionId: sid, done: true, events: [{ type: 'done', result: text }], family: { origin: { kind: 'spawn', from: [from] } } });
const user = { callOp: async () => ({}), env: {}, exists: () => true };

test('1 协作空间里顶层会话开了子会话 → 成组；空间外同样的链接不成组', () => {
  spawned(P, C1);
  spawned(C1, K1);
  spawned(Q, Q1, { ws: outside });
  const list = G.listGroups(ctx);
  assert.equal(list.length, 1);
  assert.equal(list[0].planner.ref, 'claude:' + P);
  assert.deepEqual(list[0].members.map((m) => [m.sessionId, m.depth]), [[C1, 2], [K1, 3]]);
  assert.equal(G.groupOfSession(ctx, 'claude', Q), null);
  assert.equal(G.groupOfSession(ctx, 'claude', Q1), null);
});

test('2 grp_ 寻址：空间里解析成规划者、发得到；规划者空缺时 sendFor 说「规划者被删了、还没人接任」；空间外解析不到', async () => {
  liveClaude(P, space);
  liveClaude(R, space);
  spawned(P, C1);
  spawned(R, R1);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  assert.equal(F.resolveTarget(ctx, R, id, { agent: 'claude', cwd: space }), P);
  const ok = await F.sendFor(ctx, { agent: 'claude', sid: R, cwd: space }, { to: id, text: '跨组：契约定了吗' });
  assert.equal(ok.ok, true);
  assert.equal(ok.target, P);
  assert.equal(F.resolveTarget(ctx, R, id, { agent: 'claude', cwd: outside }), null, '发起方在空间外：不换');
  assert.equal(F.resolveTarget(ctx, R, 'grp_00000000', { agent: 'claude', cwd: space }), null, '没有这个组：解析不到');
  const none = await F.sendFor(ctx, { agent: 'claude', sid: R, cwd: space }, { to: 'grp_00000000', text: 'x' });
  assert.equal(none.ok, false);
  F.forgetSession(ctx, P);
  const r = await F.sendFor(ctx, { agent: 'claude', sid: R, cwd: space }, { to: id, text: 'x' });
  assert.equal(r.ok, false);
  assert.match(r.reason, new RegExp(`${id}.*规划者被删了、还没人接任`));
});

test('3 删规划者 → 组空着（记录、orphans、formerPlanners）；接任给现存会话 → 真的 reparentChildren 把孤儿挂到接任者下、带 prevParent', async () => {
  spawned(P, C1, { title: '审契约' });
  spawned(P, C2, { title: '补词条' });
  const id = G.groupOfSession(ctx, 'claude', P).id;
  F.forgetSession(ctx, P);
  assert.equal(F.familyLink(ctx, C1), null, '内核照旧删掉了子会话的链接（升为顶层）');
  const rec = G.groupRecordById(ctx, id);
  assert.ok(rec);
  assert.equal(rec.planner, null);
  assert.deepEqual(rec.orphans.map((o) => o.sid).sort(), [C1, C2].sort());
  assert.equal(rec.formerPlanners.at(-1).sid, P);
  const v = G.groupById(ctx, id);
  assert.equal(v.planner.vacant, true);
  assert.deepEqual(v.members.map((m) => m.sessionId).sort(), [C1, C2].sort(), '孤儿仍是这个组的组员');

  liveClaude(NEWP, space);
  const sent = [];
  const r = await G.handover(ctx, id, 'claude:' + NEWP, { ...user, callOp: async (c, name, args) => { sent.push(args); return {}; } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.moved.sort(), [C1, C2].sort());
  for (const sid of [C1, C2]) {
    const l = F.familyLink(ctx, sid);
    assert.equal(l.parent, NEWP);
    assert.equal(l.prevParent, P);
  }
  assert.equal(F.familyLink(ctx, C1).title, '审契约', '标题照留');
  const after = G.groupById(ctx, id);
  assert.equal(after.planner.ref, 'claude:' + NEWP);
  assert.equal(after.members.length, 2);
  assert.deepEqual(G.groupRecordById(ctx, id).orphans, []);
  assert.equal(sent[0].sessionId, NEWP);
  assert.match(sent[0].message, /<group-board/);
});

test('3b 接任给某个孤儿名下的深层组员：孤儿在 orphans 里 → 内核认得出它本来是组员，摘下它的父链接', async () => {
  spawned(P, C1);
  spawned(C1, K1);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  F.forgetSession(ctx, P);
  liveClaude(K1, space);
  const r = await G.handover(ctx, id, 'claude:' + K1, user);
  assert.equal(r.ok, true);
  assert.equal(F.familyLink(ctx, K1), null, 'K1 变成顶层');
  assert.equal(F.familyLink(ctx, C1).parent, K1, 'C1 挂到 K1 下');
  assert.equal(G.groupById(ctx, id).planner.sessionId, K1);
});

test('3c 内核拒了（接任者那一家收件箱在自己那边）→ handover 按 409 抛出、带内核的原因；记录与链接不变', async () => {
  // 一家收件箱在自己那边、又不叫 dimensio 的（组模块不按名字先拦），让失败真的从内核 reparentChildren 回来
  const zeta = {
    agent: 'zeta', label: 'Zeta', live: () => [], projects: () => [], caps: { ownInbox: true, idRe: /^zeta-[0-9]{4}$/ }, available: () => true,
    state: () => 'idle', title: () => '', sessionCwd: () => space, exists: () => true,
    spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true }), note: async () => ({ ok: true }),
  };
  const undo = registerCollabDriver(zeta);
  try {
    spawned(P, C1);
    const id = G.groupOfSession(ctx, 'claude', P).id;
    const direct = F.reparentChildren(ctx, P, { agent: 'zeta', sid: 'zeta-0001' }, {});
    assert.equal(direct.ok, false);
    await assert.rejects(G.handover(ctx, id, 'zeta:zeta-0001', user), (e) => e.status === 409 && e.message.includes(direct.reason));
    assert.equal(G.groupById(ctx, id).planner.sessionId, P);
    assert.equal(F.familyLink(ctx, C1).parent, P);
    await assert.rejects(G.handover(ctx, id, 'dimensio:dim-session-0001', user), (e) => e.status === 400, 'dimensio 组模块自己先拦');
  } finally { undo(); }
});

test('4 规划者还在时接任给它的组员：组员的父链接摘掉、其余直属组员改挂到它下、原规划者收件箱里它们的汇报搬过去', async () => {
  liveClaude(C1, space);
  spawned(P, C1);
  spawned(P, C2);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  endTurn(C2, 'C2 做完了', P);            // 汇报进了 P 的收件箱（唤醒排在 1.5 秒后）
  assert.equal(F._inbox(ctx.key, P).length, 1);
  const r = await G.handover(ctx, id, 'claude:' + C1, user);
  assert.equal(r.ok, true);
  assert.equal(F.familyLink(ctx, C1), null, '接任者本来是组员：摘下它的父链接');
  assert.equal(F.familyLink(ctx, C2).parent, C1);
  assert.equal(F.familyLink(ctx, C2).prevParent, P);
  assert.equal(F._inbox(ctx.key, P).length, 0, '原规划者那里来自它们的汇报搬走了');
  assert.equal(F._inbox(ctx.key, C1).filter((it) => it.from === C2).length, 1);
  const v = G.groupById(ctx, id);
  assert.equal(v.planner.sessionId, C1);
  assert.deepEqual(v.members.map((m) => m.sessionId), [C2]);
  assert.equal(G.groupOfSession(ctx, 'claude', P), null, '原规划者不在组里了');
  await wait(1700);   // 让 P 那次排好的唤醒跑完（收件箱已空，不开轮）
  assert.equal(replays.filter((x) => x.body.sessionId === P).length, 0);
});

test('5 删中间层组员：空间里它的子会话改挂到它的父会话下（链接还在、parent 变了）；空间外照旧升为顶层', () => {
  spawned(P, C1);
  spawned(C1, K1);
  F.forgetSession(ctx, C1);
  const l = F.familyLink(ctx, K1);
  assert.ok(l, '链接还在');
  assert.equal(l.parent, P);
  assert.equal(l.prevParent, C1);
  assert.deepEqual(G.groupById(ctx, G.groupOfSession(ctx, 'claude', P).id).members.map((m) => m.sessionId), [K1]);
  spawned(Q, Q1, { ws: outside });
  spawned(Q1, Q2, { ws: outside });
  F.forgetSession(ctx, Q1);
  assert.equal(F.familyLink(ctx, Q2), null, '空间外：照旧升为顶层');
});

test('5b 删中间层组员、内核拒了改挂（它的父会话那家收件箱在自己那边）→ 钩子不抛，退回把子会话记成锚点：仍是这个组的组员', () => {
  const zeta = {
    agent: 'zeta', label: 'Zeta', live: () => [], projects: () => [], caps: { ownInbox: true, idRe: /^zeta-[0-9]{4}$/ }, available: () => true,
    state: () => 'idle', title: () => '', sessionCwd: () => space, exists: () => true,
    spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true }), note: async () => ({ ok: true }), childState: async () => {},
  };
  const undo = registerCollabDriver(zeta);
  try {
    const Z = 'zeta-0002';
    const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'zeta', sid: Z }, to: { agent: 'claude', sid: C1, title: '中间层' }, brief: { title: '中间层', text: 't' }, ws: space, state: 'running' });
    F.addLink(ctx, C1, { parent: Z, parentAgent: 'zeta', title: '中间层', kind: 'fresh', call: c.id });
    spawned(C1, K1);
    const id = G.groupOfSession(ctx, 'zeta', Z).id;
    assert.equal(G.groupOfSession(ctx, 'claude', K1).id, id);
    assert.doesNotThrow(() => F.forgetSession(ctx, C1));
    assert.equal(F.familyLink(ctx, K1), null, '内核没改挂：照旧升为顶层');
    assert.ok(G.groupRecordById(ctx, id).roots.some((x) => x.sid === K1), '记成了锚点');
    assert.equal(G.groupOfSession(ctx, 'claude', K1).id, id, '仍是这个组的组员');
  } finally { undo(); }
});

test('6 唤醒规划者：整包末尾带 <group-board>；组员被唤醒时不带', async () => {
  spawned(P, C1, { title: '审契约' });
  spawned(C1, K1, { title: '核对英文' });
  endTurn(C1, '契约有 2 处要改', P);   // P 是规划者
  endTurn(K1, '英文核完了', C1);      // C1 是组员
  await wait(1800);
  const toP = replays.find((x) => x.body.sessionId === P);
  const toC1 = replays.find((x) => x.body.sessionId === C1);
  assert.ok(toP && toC1, `两个都被唤醒了（${replays.map((x) => x.body.sessionId).join(', ')}）`);
  assert.match(toP.body.message, /<\/side-sessions-event>\n\n<group-board group="grp_[0-9a-f]{8}" rev="0">/);
  assert.match(toP.body.message, /<\/group-board>$/);
  assert.match(toP.body.message, /审契约/);
  assert.doesNotMatch(toC1.body.message, /group-board/);
});

test('7 开子会话：背景前面有组头、只加一次（Claude 子会话与别家子会话各一次）；空间外不加', async () => {
  liveClaude(P, space);
  const r1 = await F.spawnChild({ ...ctx, cwd: space }, P, { title: '子活一', prompt: '做 X', background: '背景 X' });
  const r2 = await F.spawnChild({ ...ctx, cwd: space }, P, { title: '子活二', prompt: '做 Y', background: '背景 Y', agent: 'codex' });
  assert.deepEqual([r1.ok, r2.ok], [true, true]);
  const count = (s) => (String(s).match(/【工作组】/g) || []).length;
  const first = replays.find((x) => x.family?.newSessionId === r1.id);
  assert.equal(count(first.body.message), 1);
  assert.match(first.body.message, /【工作组】你是工作组 grp_[0-9a-f]{8}「[^」]*」的组员（规划者：Claude/);
  assert.match(first.body.message, /背景 X/);
  const sp = codex.log.find((x) => x.op === 'spawn');
  assert.equal(count(sp.req.background), 1);
  assert.match(sp.req.background, /\n\n背景 Y$/);
  // 两次派活后它是这个组的规划者，组员两个
  const g = G.groupById(ctx, G.groupOfSession(ctx, 'claude', P).id);
  assert.equal(g.members.length, 2);
  // 空间外的顶层会话开子会话：不加
  liveClaude(Q, outside);
  replays.length = 0;
  const r3 = await F.spawnChild({ ...ctx, cwd: outside }, Q, { title: '空间外', prompt: '做 Z', background: '背景 Z' });
  assert.equal(r3.ok, true);
  assert.equal(count(replays[0].body.message), 0);
});

test('8 规划者在跑、汇报插不进去（这一轮在收尾）→ 之后唤醒时拿到的仍是带计划的完整看板块（「附过了」要等真送出去才算）', async () => {
  spawned(P, C1, { title: '审契约' });
  spawned(P, C2, { title: '补词条' });
  G.setBoard(ctx, { by: { agent: 'claude', sid: P }, plan: '先审契约，再补词条', decide: '用总线推送' });
  const g = liveClaude(P, space, { done: false });
  g.steer = () => null;   // 这一轮在收尾：插不进去
  endTurn(C1, '契约有 2 处要改', P);
  assert.equal(F._inbox(ctx.key, P).length, 1, '条目留在收件箱');
  g.done = true;          // 规划者这一轮收尾、空闲了
  await wait(1800);
  const toP = replays.find((x) => x.body.sessionId === P);
  assert.ok(toP, '规划者被唤醒');
  assert.match(toP.body.message, /<group-board /);
  assert.match(toP.body.message, /计划：先审契约，再补词条/);
  assert.match(toP.body.message, /新定的事：用总线推送/);
});

test('9 没写过目标的组：接任后目标仍是原规划者的标题（记进 goal、goalBy 留空，规划者之后还能改）', async () => {
  titles.set(P, '给主页加协作通览');
  titles.set(C1, '甲活');
  liveClaude(C1, space);
  spawned(P, C1, { title: '甲活' });
  spawned(P, C2, { title: '乙活' });
  await warmTitles(P, C1);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  assert.equal(G.groupById(ctx, id).goal, '给主页加协作通览');
  await G.handover(ctx, id, 'claude:' + C1, user);
  const v = G.groupById(ctx, id);
  assert.equal(v.planner.sessionId, C1);
  assert.equal(v.goal, '给主页加协作通览', '没变成「甲活」');
  assert.equal(G.groupRecordById(ctx, id).goal, '给主页加协作通览');
  assert.equal(G.groupRecordById(ctx, id).goalBy, '');
  const r = G.setBoard(ctx, { by: { agent: 'claude', sid: C1 }, goal: '主页协作通览（新规划者定）' });
  assert.equal(r.board.goalBy, 'planner', '规划者仍然能改');
});

test('9b 规划者被删、组变空缺：趁还拿得到，把它的标题记进 goal', async () => {
  titles.set(P, '整件事的标题');
  spawned(P, C1);
  await warmTitles(P);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  F.forgetSession(ctx, P);
  const v = G.groupById(ctx, id);
  assert.equal(v.planner.vacant, true);
  assert.equal(v.goal, '整件事的标题');
  assert.equal(G.groupRecordById(ctx, id).goalBy, '');
});

test('10 取自会话标题的目标截到 40 字（GroupView.goal、组头、摘要块头一句）；明确写下的目标不截', async () => {
  const long = '这是一次 bridge 工作组功能的自动化测试。请依次调用两次工具 mcp__sessions__start_session 开两个子会话，然后等它们回报';
  titles.set(P, long);
  spawned(P, C1);
  await warmTitles(P);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  // 标题链自己会把标题规整一下（比如空白），按它给的那份算
  const shown = G.groupById(ctx, id).planner.title;
  assert.ok(shown.length > G.TITLE_GOAL_MAX, shown);
  const clipped = G.clipTitle(shown);
  assert.equal(clipped.length, G.TITLE_GOAL_MAX + 1);
  assert.ok(clipped.endsWith('…'));
  assert.equal(G.groupById(ctx, id).goal, clipped);
  const header = G.memberHeader(ctx, { agent: 'claude', sid: P }, 'bg');
  assert.ok(header.includes('「' + clipped + '」'), header.slice(0, 120));
  assert.ok(!header.includes(long));
  assert.ok(G.boardBlock(ctx, 'claude', P, { force: true }).includes('你是工作组「' + clipped + '」的规划者'));
  const own = '目标'.repeat(60);   // 120 字，明确写下的
  G.setBoard(ctx, { by: { agent: 'claude', sid: P }, goal: own });
  assert.equal(G.groupById(ctx, id).goal, own);
  assert.ok(G.memberHeader(ctx, { agent: 'claude', sid: P }, 'bg').includes('「' + own + '」'));
  assert.ok(G.boardBlock(ctx, 'claude', P, { force: true }).includes('你是工作组「' + own + '」'));
});

// —— 汇报唤醒规划者时，这一包的看板摘要里报告的那个组员算已回报（前端实装后的真模型端到端发现）——
// 照真实时序：成员那一轮收尾的钩子里先送汇报（插进在跑的那一轮 / 排唤醒），之后才结案调用；驱动的在跑表此刻也还没摘掉它
// 组视图的 live 取自协作驱动登记表（内核的 _setDriverForTest 只管内核那一侧），所以这两条把假 Codex 也登进登记表
function codexMember(parent, title, { working = true } = {}) {
  const id = codex.newSession(space);
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent }, to: { agent: 'codex', sid: null, title }, brief: { title, text: 't' }, ws: space, state: 'starting' });
  F.addLink(ctx, id, { parent, title, kind: 'fresh', agent: 'codex', call: c.id });
  C.updateCall(ctx, c.id, { to: { sid: id }, state: 'running' });
  codex.sessions.get(id).st = working ? 'working' : 'idle';
  return { id, call: c.id };
}
const memberEnds = (m, parent, text) => F.familyAgentTurnEnded(ctx, 'codex', { sessionId: m.id, family: { origin: { kind: 'spawn', from: [parent] }, calls: [m.call] } }, { status: 'done', text });
const boardOfMsg = (msg) => { const i = String(msg).indexOf('<group-board'); return i < 0 ? '' : String(msg).slice(i); };

test('11 规划者空闲被唤醒：成员的调用记录还是 running 时，这一包的摘要里它已是「已回报」、等规划者处理；下一次唤醒（状态已正常更新）不重复附分工表', async () => {
  const undo = registerCollabDriver(codex);
  try {
  // 空闲那条路要等子会话都停下才唤醒（官方规矩），所以两个成员此刻都不在跑；看的是「调用记录还是 running」那一刻
  const m = codexMember(P, '审契约', { working: false });
  codexMember(P, '补词条', { working: false });
  G.setBoard(ctx, { by: { agent: 'claude', sid: P }, plan: '先审契约' });
  memberEnds(m, P, '契约有 2 处要改');
  C.updateCall(ctx, m.call, { state: 'running', endedAt: 0, result: '' });   // 回到「还没结案」：模拟结案落后于拼包
  await wait(1800);
  const toP = replays.find((x) => x.body.sessionId === P);
  assert.ok(toP, '规划者被唤醒');
  const b = boardOfMsg(toP.body.message);
  assert.match(b, /分工（有答复等你处理 1，在干活 1）/);
  assert.match(b, /Codex「审契约」— 已回报/);
  assert.match(b, /Codex「补词条」— 还没回报/);
  assert.doesNotMatch(b, /Codex「审契约」— 还没回报/);
  // 状态正常更新之后（调用结案、在跑表摘掉它）：分工表的「档」没变，下一次唤醒不再附摘要
  C.updateCall(ctx, m.call, { state: 'done', result: '契约有 2 处要改', endedAt: Date.now() });
  codex.sessions.get(m.id).st = 'idle';
  G.invalidateGroups(ctx);
  replays.length = 0;
  // 上一次唤醒开的那一轮收尾（重放桩登记的 gen 没人收尾，这里替它收）
  const { findGenBySession } = await import('../../runtime/gen.mjs');
  for (let g = findGenBySession(ctx.key, P); g && !g.done; g = findGenBySession(ctx.key, P)) g.done = true;
  const sent = await F.sendFor(ctx, { agent: 'claude', sid: R, cwd: space }, { to: 'claude:' + P, text: '随便问一句', direct: true, receipt: true });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  await wait(100);
  const again = replays.find((x) => x.body.sessionId === P);
  assert.ok(again, '规划者又被唤醒了一次');
  assert.equal(boardOfMsg(again.body.message), '', '分工表的档没变（强制写的「已回报」和正常推导的「已回报：结果」同一档）：不重复附');
  } finally { undo(); }
});

test('12 规划者正在跑、汇报插进当前这一轮：这一包的摘要里报告的组员已是「已回报」（插入时调用还没结案、在跑表还是 working）', async () => {
  const undo = registerCollabDriver(codex);
  try {
  const m = codexMember(P, '审契约');
  codexMember(P, '补词条');
  const g = liveClaude(P, space, { done: false });
  const steered = [];
  g.steer = (x) => { steered.push(x.message); return true; };
  memberEnds(m, P, '契约有 2 处要改');
  assert.equal(steered.length, 1, '插进了在跑的那一轮');
  const b = boardOfMsg(steered[0]);
  assert.match(b, /分工（有答复等你处理 1，在干活 1）/);
  assert.match(b, /Codex「审契约」— 已回报/);
  assert.match(b, /Codex「补词条」— 运行中/);
  assert.equal(codex.sessions.get(m.id).st, 'working', '插入那一刻它在跑表里还是 working');
  } finally { undo(); }
});

// —— 12-09 协作反馈的修复 ——
test('12-09 组播：规划者 to=grp_…:members / members 逐个发给直属组员（各记一条调用）；组员 / 组外发不了', async () => {
  liveClaude(P, space);
  liveClaude(R, space);
  spawned(P, C1, { title: '审契约' });
  spawned(P, C2, { title: '补词条' });
  spawned(C1, K1, { title: '孙子' });
  spawned(R, R1);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  const r = await F.sendFor(ctx, { agent: 'claude', sid: P, cwd: space }, { to: `${id}:members`, text: '进入阶段 2：交叉评审' });
  assert.equal(r.ok, true);
  assert.equal(r.multicast, true);
  assert.deepEqual(r.results.map((x) => x.target).sort(), [C1, C2].sort(), '只发直属组员，孙子不发');
  assert.ok(r.results.every((x) => x.ok && /^call_[0-9a-f]{8}$/.test(x.callId)));
  assert.equal(new Set(r.results.map((x) => x.callId)).size, 2, '每人一条调用');
  assert.match(r.summary, /组播给工作组 grp_[0-9a-f]{8} 的 2 位直属组员，送到 2 位/);
  const short = await F.sendFor(ctx, { agent: 'claude', sid: P, cwd: space }, { to: 'members', text: '同上' });
  assert.equal(short.ok, true, 'members = 自己规划的组');
  const byMember = await F.sendFor(ctx, { agent: 'claude', sid: C1, cwd: space }, { to: `${id}:members`, text: 'x' });
  assert.equal(byMember.ok, false);
  assert.match(byMember.reason, /只有工作组 .* 的规划者能发组播/);
  const byOther = await F.sendFor(ctx, { agent: 'claude', sid: R, cwd: space }, { to: `${id}:members`, text: 'x' });
  assert.equal(byOther.ok, false, '别的组的规划者也不行');
});

test('12-09 组视图：active 在看板里也按在跑算；早于调用台账的老组员不计入派了 / 交了；strictEnforced 按规划者那一家', () => {
  spawned(P, C1);
  // 一个没有调用记录的老子会话（12-06 之前开的）
  F.addLink(ctx, C2, { parent: P, title: '老的', kind: 'fresh' });
  const id = G.groupOfSession(ctx, 'claude', P).id;
  let v = G.groupById(ctx, id);
  assert.equal(v.active, false, '谁都没在跑');
  const old = v.members.find((m) => m.sessionId === C2);
  assert.equal(old.noCall, true);
  assert.deepEqual([v.counts.sent, v.counts.reported], [1, 0], '老组员不计入');
  assert.equal(v.strict, false);
  assert.equal(v.strictEnforced, true, 'Claude 规划者：开了严格模式能拦');
  liveClaude(P, space, { done: false });   // 规划者在跑
  G.invalidateGroups(ctx);
  v = G.groupById(ctx, id);
  assert.equal(v.active, true, '规划者在跑：active');
  const b = G.boardOf(ctx, id);
  assert.equal(b.group.active, true, '看板里的 group 也是');
});

test('12-09 看板 phase：规划者写、组员不能；组头里带当前阶段、仍以「不要自己改计划。」收尾', async () => {
  liveClaude(P, space);
  spawned(P, C1);
  const id = G.groupOfSession(ctx, 'claude', P).id;
  const w = G.setBoard(ctx, { by: { agent: 'claude', sid: P }, phase: '阶段 2：\n交叉评审' });
  assert.equal(w.board.phase, '阶段 2： 交叉评审', '换行压成空格');
  assert.throws(() => G.setBoard(ctx, { by: { agent: 'claude', sid: C1 }, phase: '组员改阶段' }), (e) => e.status === 403);
  assert.throws(() => G.setBoard(ctx, { by: { agent: 'claude', sid: P }, phase: 'x'.repeat(81) }), (e) => e.status === 400);
  assert.equal(G.groupById(ctx, id).board.phase, '阶段 2： 交叉评审');
  await warmTitles(P);
  const head = G.memberHeader(ctx, { agent: 'claude', sid: P, cwd: space }, '原背景');
  assert.match(head, /^【工作组】你是工作组 grp_[0-9a-f]{8}「[^」]*」的组员（规划者：[^）]*）。这一轮的结论写在最后一条回复开头/);
  assert.match(head, /当前阶段：阶段 2： 交叉评审。/);
  assert.match(head, /不用另发消息/);
  assert.match(head, /不要自己改计划。\n\n原背景$/);
  assert.ok(head.indexOf('不要自己改计划。') + '不要自己改计划。'.length <= G.HEADER_MAX);
  G.setBoard(ctx, { by: 'user', group: id, phase: '' });
  assert.equal(G.groupById(ctx, id).board.phase, '', '空串清掉');
});
