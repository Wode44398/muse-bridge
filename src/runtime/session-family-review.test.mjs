// S0–S4 审查记录（design/全agent协作-第3期审查记录.md）里要改的几条与「缺的测试」：每条一个场景。
// 外部 agent 用内存假驱动（_setDriverForTest），Claude 的轮用 gen 表里的假 gen，重放口打桩。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from '../collab/spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-review-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const C = await import('../collab/calls.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const Cc = 'cccccccc-0000-4000-8000-000000000003';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;
const kid = (i) => `aaaaaaaa-0000-4000-8000-${String(100 + i).padStart(12, '0')}`;

function fakeDriver(agent, { steer = true, pending = false } = {}) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  const d = {
    agent, label: agent, live: () => [], projects: () => [],
    caps: { ...(steer ? { steer: true } : {}), stop: true, ownInbox: false, idRe: SID_RE },
    available: () => d.on !== false,
    on: true, pending, sessions, log, reqs: [],
    newSession(cwd, title = '') { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { working: false, cwd, title, gen: null }); return id; },
    state: (ctx, sid) => (sessions.get(sid)?.working ? 'working' : 'idle'),
    title: (ctx, sid) => sessions.get(sid)?.title || '',
    report: () => '',
    sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    async spawn(ctx, req) {
      d.reqs.push(req);
      if (d.pending) return { ok: true, id: null, pending: true };
      const id = d.newSession(req.cwd, req.title);
      sessions.get(id).working = true;
      req.onSession(id);
      return { ok: true, id };
    },
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ sid, text, opts });
      const s = sessions.get(sid);
      if (!s) return { ok: false, gone: true, reason: 'gone' };
      if (s.working) {
        if (opts.ifBusy !== 'steer' || !steer) return { ok: false, busy: true, reason: 'busy' };
        s.gen ||= { sessionId: sid, family: null };
        for (const c of opts.family?.calls || []) (s.gen.familyCalls ||= new Set()).add(c);
        return { ok: true, how: 'inserted' };
      }
      s.working = true;
      s.gen = { sessionId: sid, family: opts.family || null };
      return { ok: true, how: 'woke' };
    },
  };
  return d;
}

let dir, ctx, agy, codex, replays, keyN = 0;
const space = () => path.join(dir, 'space');
function openSpace(extra = {}) {
  mkdirSync(space(), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space(), since: 1, askFirst: false, agents: null, memoryDir: '', limits: null, ...extra }] }));
  _clearSpacesCache();
  ctx.cwd = space();
}
function liveClaude(sid, { cwd } = {}) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, collabCwd: cwd ?? ctx.cwd, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}
const endClaude = (g, result = 'ok') => { g.done = true; F.familyTurnEnded(ctx, { ...g, events: [{ type: 'done', result }] }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-review-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'rv' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude', 'agy', 'codex'] };
  agy = fakeDriver('agy');
  codex = fakeDriver('codex');
  F._setDriverForTest('agy', agy);
  F._setDriverForTest('codex', codex);
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family, collabCwd: rq.family?.cwd || ctx.cwd };
    tryStartGen(ctx.key, g);
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

// —— A 组 ——
test('A1：在跑插入的引言不说「都停下了」；不会插话的驱动（老垫片）不在跑插入，照旧等子会话都停下再一起送', async () => {
  openSpace();
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  const ga = liveClaude(A);
  const gc = liveClaude(Cc);
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: 'B 好了' }], family: { origin: { kind: 'spawn', from: [A] } } });
  assert.equal(ga.steered.length, 1);
  assert.match(ga.steered[0], /有子会话这一轮收工了（你开的其余子会话可能还在跑）/);
  assert.doesNotMatch(ga.steered[0], /都停下了/);
  ga.done = true; gc.done = true;
  // 没声明会插话（没有 caps）的驱动当父会话（原来的老垫片，E4 删了）：在跑时子会话收工不插，等另一个子会话停下后一起送一次
  const sent = [];
  let working = true;
  F._setDriverForTest('agy', { agent: 'agy', live: () => [], state: () => (working ? 'working' : 'idle'), title: () => '', report: () => '', deliver: async (c, sid, text) => { sent.push(text); return { ok: true, how: 'queued' }; } });
  const G = 'agy-sess-0099';
  F.addLink(ctx, kid(1), { parent: G, title: 'k1', parentAgent: 'agy' });
  F.addLink(ctx, kid(2), { parent: G, title: 'k2', parentAgent: 'agy' });
  const g2 = liveClaude(kid(2));
  F.familyTurnEnded(ctx, { sessionId: kid(1), events: [{ type: 'done', result: '一号好了' }], family: { origin: { kind: 'spawn', from: [G] } } });
  await wait(1700);
  assert.equal(sent.length, 0, '另一个子会话还在跑：不送（垫片不插话）');
  working = false;
  g2.done = true;
  F.familyTurnEnded(ctx, { ...g2, events: [{ type: 'done', result: '二号好了' }], family: { origin: { kind: 'spawn', from: [G] } } });
  await wait(5300);   // 前一次「子会话还在跑」排的 5 秒补判
  assert.equal(sent.length, 1, '都停下后合成一次送');
  assert.match(sent[0], /你开的子会话现在都停下了[\s\S]*一号好了[\s\S]*二号好了/);
});

test('A2：子会话给父会话发消息 → 父会话处理完的回执唤醒子会话，那一轮不算「父会话派的」、不再汇报回去', async () => {
  openSpace();
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  const gb = liveClaude(B);
  const r = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space(), gen: gb }, { to: 'parent', text: '父会话，帮我看下' });
  assert.equal(r.how, 'woke');
  endClaude(gb, '我先停在这');
  F._inbox(ctx.key, A).splice(0);   // B 那轮是它自己的（用户发起），清掉不相干的
  const ga = findGenBySession(ctx.key, A);
  endClaude(ga, '父会话看完了');
  assert.equal(F._inbox(ctx.key, B).filter((x) => x.kind === 'receipt').length, 1, '回执进了子会话');
  await wait(1700);
  const wakeB = replays.find((x) => x.body.sessionId === B);
  assert.ok(wakeB, '回执唤醒了子会话');
  assert.deepEqual(wakeB.family.origin, { kind: 'inbox', from: [] }, '只有回执：origin.from 为空');
  const gb2 = findGenBySession(ctx.key, B);
  endClaude(gb2, '收到');
  assert.equal(F._inbox(ctx.key, A).filter((x) => x.kind === 'note' && x.from === B).length, 0, '不再给父会话汇报');
});

test('A3：用户插手的通报同一个子会话只留最新一条；收件箱封顶时先丢通报、不丢真条目', () => {
  openSpace();
  // A 不在内存表里：它在不在协作空间按开 B 的那次调用记下的 ws 判
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: A }, to: { agent: 'claude', sid: B }, ws: space() });
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee', call: c.id });
  for (const t of ['一', '二', '三']) F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '用户聊了' + t }] });
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 1);
  assert.deepEqual([box[0].notice, box[0].quiet, box[0].text], [true, true, '用户聊了三']);
  // 连续上限扣着（不唤醒）时再来 30 条真汇报：被挤掉的是通报
  for (let i = 0; i < 6; i++) F.familyTurnStart(ctx, A, { origin: { kind: 'inbox', from: [B] } }, null);
  for (let i = 0; i < 30; i++) {
    F.addLink(ctx, kid(i), { parent: A, title: 'k' + i });
    F.familyTurnEnded(ctx, { sessionId: kid(i), events: [{ type: 'done', result: '汇报' + i }], family: { origin: { kind: 'spawn', from: [A] } } });
  }
  const box2 = F._inbox(ctx.key, A);
  assert.equal(box2.length, 30);
  assert.equal(box2.filter((x) => x.notice).length, 0, '通报先被挤掉');
  assert.equal(box2[0].text, '汇报0', '真条目一条没丢');
});

test('A4-a：pending 期间子会话名额一直占着（到 onSession / onFail）；B15：同标题的 pending 拿到不同的名字', async () => {
  agy.pending = true;
  const rs = [];
  for (let i = 0; i < 9; i++) rs.push(await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '同一个标题', prompt: 'p' }));
  assert.deepEqual(rs.slice(0, 8).map((r) => r.pending), Array(8).fill(true));
  assert.equal(rs[8].ok, false);
  assert.equal(rs[8].code, 'children', '上限 8：第 9 个被拦');
  assert.equal(new Set(rs.slice(0, 8).map((r) => r.name)).size, 8, '名字各不相同');
  agy.reqs[0].onFail('没起来');
  const again = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: 't', prompt: 'p' });
  assert.equal(again.ok, true, 'onFail 放掉了一个名额');
  // onFail 晚到：调用落成 failed，给发起方补一条汇报
  assert.equal(C.callById(ctx, rs[0].callId).state, 'failed');
  const n = F._inbox(ctx.key, A).find((x) => x.call === rs[0].callId);
  assert.deepEqual([n.kind, n.status, n.fromAgent], ['note', 'failed', 'agy']);
  // onSession 到了：用的就是先占的名字
  agy.reqs[1].onSession('agy-sess-0500');
  assert.equal(F.familyLink(ctx, 'agy-sess-0500').name, rs[1].name);
});

test('A4-a / B12：pending 超时判失败、放掉名额；A5：老口 spawnChild 等最终结果，不把 id:null 当成功交出去', async () => {
  F._setOpenForeignTimes({ pendingMax: 30, waitFinal: 200 });
  agy.pending = true;
  const p = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: 't', prompt: 'p' });
  assert.equal(p.pending, true);
  await wait(60);
  assert.equal(C.callById(ctx, p.callId).state, 'failed', 'pending 超时判失败');
  // 老口：onSession 稍后到 → 拿到真 id
  F._setOpenForeignTimes({ pendingMax: 5000, waitFinal: 2000 });
  const pr = F.spawnChild(ctx, A, { title: '老口', prompt: 'p', background: 'b', agent: 'agy' });
  await wait(20);
  agy.reqs.at(-1).onSession('agy-sess-0601');
  const r = await pr;
  assert.deepEqual([r.ok, r.id, r.pending], [true, 'agy-sess-0601', undefined]);
  // 老口：onFail → 没开成
  const pf = F.spawnChild(ctx, A, { title: '老口2', prompt: 'p', background: 'b', agent: 'agy' });
  await wait(20);
  agy.reqs.at(-1).onFail('额度不够');
  const f = await pf;
  assert.deepEqual([f.ok, f.code], [false, 'start']);
  assert.match(f.reason, /额度不够/);
  // 老口：等超时 → 按没开成回；随后开起来照样登记
  F._setOpenForeignTimes({ pendingMax: 5000, waitFinal: 50 });
  const g = await F.spawnChild(ctx, A, { title: '老口3', prompt: 'p', background: 'b', agent: 'agy' });
  assert.equal(g.ok, false);
  assert.match(g.reason, /随后开起来，会出现在 list_sessions 里/);
  agy.reqs.at(-1).onSession('agy-sess-0602');
  assert.equal(F.familyLink(ctx, 'agy-sess-0602').parent, A);
  assert.equal(C.callById(ctx, g.callId).state, 'running');
  assert.equal(F._inbox(ctx.key, A).filter((x) => x.status === 'failed').length, 1, '只有 pending 超时那条补了汇报（老口的失败已经当场告诉了调用方）');
});

test('A4-b：给空闲的外部会话发消息、要开新一轮时先比同时在跑的上限，超了留收件箱（queued）；B13：外部那一轮收尾后不再算', async () => {
  openSpace({ limits: { maxLive: 2 } });
  const ids = [0, 1, 2].map(() => codex.newSession(path.join(space(), 'w')));
  const send = (to) => F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space() }, { to: `codex:${to}`, text: 'hi' });
  assert.equal((await send(ids[0])).how, 'woke');
  assert.equal((await send(ids[1])).how, 'woke');
  const third = await send(ids[2]);
  assert.equal(third.how, 'queued', '同时在跑已到 2');
  assert.equal(F._inbox(ctx.key, ids[2]).length, 1);
  // ids[0] 那一轮收尾（真人随后又在那边开了一轮：驱动仍说在跑，但不是内核开的，不算）
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: ids[0], family: codex.sessions.get(ids[0]).gen.family }, { status: 'done', text: '好' });
  // 那一轮的回执会唤醒 A（也是会话间发起的一轮、也占名额）：等它开起来再让它收尾
  await wait(1700);
  const ga = findGenBySession(ctx.key, A);
  assert.ok(ga && ga.family, '回执唤醒了 A');
  ga.done = true;
  await wait(3600);   // 'live' 排的 5 秒后再试
  assert.equal(codex.sessions.get(ids[2]).working, true, '名额空出来后送到了');
});

test('A4-c：目标会话的轮不在内存表里时，协作空间的上限照样按它的目录取（调用台账里它发起调用时记的 ws）', () => {
  openSpace({ limits: { maxStreak: 2, maxLive: 3 } });
  const X = 'dddddddd-0000-4000-8000-000000000004';
  assert.equal(F.limitsFor(ctx, X).maxStreak, 10, '什么都查不到：默认值');
  C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: X }, to: { agent: 'claude', sid: A }, ws: space() });
  F._resetFamily();
  F._setDriverForTest('codex', codex);
  _clearSpacesCache();
  C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: X }, to: { agent: 'claude', sid: A }, ws: space() });
  assert.deepEqual([F.limitsFor(ctx, X).maxStreak, F.limitsFor(ctx, X).maxLive], [2, 3]);
  const Y = codex.newSession(space());
  assert.equal(F.limitsFor(ctx, Y, 'codex').maxStreak, 2, '外部会话问驱动的 sessionCwd');
});

// —— B / C 组 ——
test('B9：用户发话时附上的消息，这一轮收尾时调用照常结案、发回执', async () => {
  openSpace();
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  for (let i = 0; i < 10; i++) F.familyTurnStart(ctx, Cc, { origin: { kind: 'inbox', from: [B] } }, null);
  const r = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space() }, { to: 'sea', text: '有空看看' });
  assert.equal(r.how, 'held');
  const extra = F.familyTurnStart(ctx, Cc, null, null);   // 用户在 C 里发话：消息附上
  assert.match(extra, /有空看看/);
  F.familyTurnEnded(ctx, { sessionId: Cc, events: [{ type: 'done', result: '看完了' }] });
  assert.equal(C.callById(ctx, r.callId).state, 'done');
  assert.equal(F._inbox(ctx.key, B).filter((x) => x.kind === 'receipt' && x.call === r.callId).length, 1);
});

test('B12：极短的一轮在 to.sid 补上前收尾也按 callId 结案；删会话后台账里它不可寻址', () => {
  const c = C.newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: A }, to: { agent: 'claude', sid: null } });
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '秒完' }], family: { origin: { kind: 'spawn', from: [A] }, calls: [c.id] } });
  const done = C.callById(ctx, c.id);
  assert.deepEqual([done.state, done.to.sid, done.turns], ['done', B, 1]);
  const G = agy.newSession(dir);
  const c2 = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'agy', sid: G } });
  assert.equal(F.resolveTarget(ctx, A, c2.id), G);
  F.forgetSession(ctx, G);
  assert.equal(F.resolveTarget(ctx, A, c2.id), null, '删掉的会话按 call_xxx 找不到');
  assert.equal(F.resolveTarget(ctx, A, G), null, '也不再算有往来的会话');
});

test('B14：对方在跑、驱动会插话时，插进它这一轮不受连续上限扣', async () => {
  openSpace({ limits: { maxStreak: 1 } });
  const G = codex.newSession(space());
  const send = () => F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space() }, { to: `codex:${G}`, text: 'x' });
  assert.equal((await send()).how, 'woke');
  assert.equal((await send()).how, 'inserted', '在跑：插进去，不是 held');
  codex.sessions.get(G).working = false;
  assert.equal((await send()).how, 'held', '空闲、要开新一轮：才受连续上限扣');
});

test('C1：<agent>:<id> 的对方那家这个身份得能用、而且在空间的 agents 名单里', () => {
  openSpace({ agents: ['claude', 'agy'] });
  const X = codex.newSession(space());
  const Y = agy.newSession(space());
  assert.equal(F.resolveTarget(ctx, A, `codex:${X}`), null, '空间名单里没有 codex');
  assert.equal(F.resolveTarget(ctx, A, `agy:${Y}`), Y);
  agy.on = false;
  assert.equal(F.resolveTarget(ctx, A, `agy:${Y}`), null, '这个身份用不了 agy');
});

test('infoFor 与 linked 段：只答有关系的；跨 agent 往来过的会话进 linked', async () => {
  const G = agy.newSession(dir, 'agy 那边');
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'agy', sid: G, title: 'agy 那边' } });
  const f = await F.linkedSessions(ctx, A, { reports: true });
  assert.deepEqual(f.linked.map((r) => [r.id, r.agent, r.callId, r.relation]), [[G, 'agy', c.id, 'linked']]);
  const info = await F.infoFor(ctx, { agent: 'claude', sid: A }, { ids: [G, B] });
  assert.deepEqual(Object.keys(info), [G]);
  assert.deepEqual([info[G].agent, info[G].title, info[G].state], ['agy', 'agy 那边', 'idle']);
  const list = await F.infoFor(ctx, { agent: 'claude', sid: A }, {});
  assert.equal(list.linked.length, 1, '不给 ids = 相关会话列表');
  // 外部 agent 整体来问：只答跟它有父子关系或调用往来的
  F.addLink(ctx, B, { parent: 'agy-sess-0777', title: 'b', parentAgent: 'agy' });
  assert.deepEqual(Object.keys(await F.infoFor(ctx, { agent: 'agy' }, { ids: [A, B, Cc] })).sort(), [A, B].sort());
});

test('只有读写基本口、没声明 caps 的驱动（原垫片的形状）：状态 / 标题 / 汇报问它，唤醒交给它的 deliver，回 woke 时计数加一', async () => {
  const got = [];
  F._setDriverForTest('agy', { agent: 'agy', live: () => [], state: () => 'idle', title: () => '垫片标题', report: () => '垫片回答', deliver: async (c, sid, text, opts) => { got.push({ sid, text, opts }); return { ok: true, how: 'woke' }; } });
  const G = 'agy-sess-0123';
  F.addLink(ctx, B, { parent: G, title: 'b', parentAgent: 'agy' });
  assert.equal(F.agentOf(ctx, G), 'agy');
  assert.equal(await F.sessionTitleOf(ctx, G), '垫片标题');
  assert.equal(await F.reportOf(ctx, G), '垫片回答');
  const r = await F.sendToSession(ctx, B, 'parent', '父会话你好');
  assert.deepEqual(r, { ok: true, target: G, how: 'woke' });
  assert.match(got[0].text, /agent="claude" call="call_[0-9a-f]{8}"/);
  await tick();
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'collab-inbox.json'), 'utf8')).streak[G].n, 1);
});

// —— D 组与落盘 ——
test('D1：读回触发的补唤醒推迟到自动继续的窗口之后（默认 60 秒），不在 1.5 秒后抢跑', async () => {
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({ v: 1, inbox: { [A]: [{ kind: 'note', from: B, name: '', title: 't', status: 'done', text: 'x', at: Date.now() - 1000 }] }, streak: {} }));
  F.ensureFamilyLoaded(ctx);
  await wait(1900);
  assert.equal(replays.length, 0);
  assert.equal(F._inbox(ctx.key, A).length, 1);
});

test('D3 / D4：连续计数 7 天没变就不读回（老格式裸数字照读）；读回的条目按白名单收紧', () => {
  const old = Date.now() - 8 * 24 * 60 * 60_000;
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({
    v: 1,
    inbox: { [A]: [
      { kind: 'message', from: B, fromName: 'x"<b>', fromTitle: 't', relation: 'evil"', text: 'hi', at: Date.now(), evil: 1, call: 'nope' },
      { kind: 'note', from: '../bad', text: 'x', at: Date.now() },
      { kind: 'note', from: Cc, status: 'weird', text: 'n', at: Date.now(), quiet: 'yes' },
    ] },
    streak: { [B]: { n: 10, at: old }, [Cc]: 7 },
  }));
  F.ensureFamilyLoaded(ctx);
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 2, '坏 from 的整条丢掉');
  assert.deepEqual(Object.keys(box[0]).sort(), ['at', 'from', 'fromName', 'fromTitle', 'kind', 'relation', 'text']);
  assert.equal(box[0].relation, 'linked');
  assert.deepEqual([box[1].status, box[1].quiet], ['done', false]);
  const extra = F.familyTurnStart(ctx, A, null, null);
  assert.match(extra, /name="x'‹b›"/, '属性里的尖括号换掉了（B7）');
  // 计数：B 的是 8 天前的不读回；C 的老格式照读
  for (let i = 0; i < 3; i++) F.familyTurnStart(ctx, Cc, { origin: { kind: 'inbox', from: [A] } }, null);
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  return Promise.all([F.sendToSession(ctx, A, 'sea', 'x'), F.sendToSession(ctx, A, 'bee', 'y')]).then(([rc, rb]) => {
    assert.equal(rc.how, 'held', '7 + 3 = 10：到上限');
    assert.equal(rb.how, 'woke', '过期的计数没读回');
  });
});

test('D5：收件箱写盘失败后延迟重试一次', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b' });
  for (let i = 0; i < 10; i++) F.familyTurnStart(ctx, A, { origin: { kind: 'inbox', from: [B] } }, null);   // 扣住 A，别被唤醒消费掉
  await tick();
  mkdirSync(path.join(dir, 'collab-inbox.json.tmp'));   // 让写临时文件失败
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '汇报' }], family: { origin: { kind: 'spawn', from: [A] } } });
  await tick();
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'collab-inbox.json'), 'utf8')).inbox[A], undefined, '这次没写成');
  rmSync(path.join(dir, 'collab-inbox.json.tmp'), { recursive: true });
  await wait(5300);
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'collab-inbox.json'), 'utf8')).inbox[A].length, 1);
});

test('wake 途中挂掉：送出去还没出结果的条目照算在盘上，重读后还在', async () => {
  setQueueReplayer(() => new Promise(() => {}));   // 重放口永远不回
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.sendToSession(ctx, A, 'bee', '途中的消息');      // 不等它
  await tick(); await tick();
  F._reloadFamily();
  F.ensureFamilyLoaded(ctx);
  const box = F._inbox(ctx.key, B);
  assert.equal(box.length, 1);
  assert.equal(box[0].text, '途中的消息');
});

test('多账号各写各的文件；损坏的文件读入不崩、当空的', async () => {
  const d2 = mkdtempSync(path.join(tmpdir(), 'family-review-2-'));
  try {
    const ctx2 = { ...ctx, key: 'u:other', dataDir: d2 };
    F.addLink(ctx, B, { parent: A, title: 'b' });
    F.addLink(ctx2, B, { parent: A, title: 'b' });
    F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '一号账号' }], family: { origin: { kind: 'spawn', from: [A] } } });
    F.familyTurnEnded(ctx2, { sessionId: B, events: [{ type: 'done', result: '二号账号' }], family: { origin: { kind: 'spawn', from: [A] } } });
    await tick();
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'collab-inbox.json'), 'utf8')).inbox[A][0].text, '一号账号');
    assert.equal(JSON.parse(readFileSync(path.join(d2, 'collab-inbox.json'), 'utf8')).inbox[A][0].text, '二号账号');
    const d3 = mkdtempSync(path.join(tmpdir(), 'family-review-3-'));
    writeFileSync(path.join(d3, 'collab-inbox.json'), '{ 这不是 json');
    writeFileSync(path.join(d3, 'collab-calls.json'), '[[[');
    const ctx3 = { ...ctx, key: 'u:broken', dataDir: d3 };
    assert.doesNotThrow(() => F.ensureFamilyLoaded(ctx3));
    assert.deepEqual(F._inbox('u:broken', A), []);
    assert.deepEqual(C.callsOf(ctx3, { sid: A }), []);
    rmSync(d3, { recursive: true, force: true });
  } finally { rmSync(d2, { recursive: true, force: true }); }
});

test('汇报送不到收件箱在自己那边的那一家：退避重试，送到为止（最多 5 次）', async () => {
  let n = 0;
  const notes = [];
  F._setDriverForTest('dimensio', {
    agent: 'dimensio', live: () => [], caps: { ownInbox: true, idRe: /^[A-Za-z0-9_-]{8,100}$/ }, available: () => true,
    state: () => 'idle', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true, how: 'queued' }),
    async note(c, sid, item) { n++; if (n === 1) throw new Error('实例在重启'); notes.push([sid, item.text]); return { ok: true }; },
    childState: async () => {},
  });
  const E = 'eeeeeeee-0000-4000-8000-00000000000e';
  F.addLink(ctx, B, { parent: E, title: 'b', parentAgent: 'dimensio' });
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '给 dimensio' }], family: { origin: { kind: 'spawn', from: [E] } } });
  await wait(5300);
  assert.equal(n, 2);
  assert.deepEqual(notes, [[E, '给 dimensio']]);
});
