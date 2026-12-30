// 会话协作内核对四家对称（协作第 3 期 S4）：用两份内存假驱动 agy、codex 测外部会话那一侧的通用路径。
// 覆盖落地方案第 7 节列的九类：开外部会话（含 pending + onSession 补登）、外部子会话收工汇报、Claude 子会话的汇报唤醒外部父会话
//（streak 加一）、两端都不是 Claude 的父子、回执、用户插手通报、在跑插入、resolveTarget 的 call_xxx 与 <agent>:<id>、上限。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setBuiltinLimits } from '../collab/spaces.mjs';
// 12-13 起内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-agents-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const C = await import('../collab/calls.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen, findGenBySession, isBackgroundSession, markBackgroundSession, clearBackgroundSession } = await import('./gen.mjs');
const { setClaudeSettings } = await import('./claude-settings.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';   // Claude
const B = 'bbbbbbbb-0000-4000-8000-000000000002';   // Claude
const Cc = 'cccccccc-0000-4000-8000-000000000003';  // Claude
const D = 'dddddddd-0000-4000-8000-000000000004';   // Claude
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;

// 内存假驱动：会话 = { working, cwd, title, last, gen }。spawn 回新 id（pending 模式下先回 pending、稍后 onSession）；
// deliver：在跑且 ifBusy=steer → inserted（from 并进 familyTouched、calls 并进 familyCalls）；空闲 → 开一轮（gen.family = opts.family）= woke。
function fakeDriver(agent, label) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  const d = {
    agent, label, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true,
    pending: false,
    sessions, log,
    newSession(cwd, title = '') { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { working: false, cwd, title, last: '', gen: null }); return id; },
    state: (ctx, sid) => (sessions.get(sid)?.working ? 'working' : 'idle'),
    title: (ctx, sid) => sessions.get(sid)?.title || '',
    report: (ctx, sid, max = 6000) => String(sessions.get(sid)?.last || '').slice(0, max),
    sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    async spawn(ctx, req) {
      log.push({ op: 'spawn', req });
      const id = d.newSession(req.cwd, req.title);
      const s = sessions.get(id);
      s.working = true;
      s.gen = { sessionId: id, family: req.family };
      if (d.pending) { setTimeout(() => req.onSession(id), 5); return { ok: true, id: null, pending: true }; }
      req.onSession(id);
      return { ok: true, id };
    },
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ op: 'deliver', sid, text, opts });
      const s = sessions.get(sid);
      if (!s) return { ok: false, gone: true, reason: 'gone' };
      if (s.working) {
        if (opts.ifBusy !== 'steer') return { ok: false, busy: true, reason: 'busy' };
        (s.gen.familyTouched ||= new Set());
        for (const f of opts.from || []) s.gen.familyTouched.add(f);
        // 约定（drivers.mjs 文件头）：插话带的调用并进 gen.familyCalls，不给用户发起的轮补 gen.family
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
// 外部会话这一轮收工：交给内核的轮边界回调
function endTurn(ctx, d, sid, text, { status = 'done', user = false, userTouched = false } = {}) {
  const s = d.sessions.get(sid);
  const gen = user ? { sessionId: sid, family: null } : (s.gen || { sessionId: sid, family: null });
  if (userTouched) gen.userTouched = true;
  s.working = false;
  s.last = text;
  F.familyAgentTurnEnded(ctx, d.agent, gen, { status, text });
  return gen;
}

let dir, ctx, agy, codex, replays, keyN = 0;
const space = () => path.join(dir, 'space');
function openSpace(limits = null) {
  mkdirSync(space(), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space(), since: 1, askFirst: false, agents: null, memoryDir: '', limits }] }));
  _clearSpacesCache();
}
// 一个在跑的 Claude 轮（gen 表里，steer 记下插进来的话）
function liveClaude(sid, { family = null, cwd } = {}) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family, collabCwd: cwd ?? dir, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-agents-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'ag' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude', 'agy', 'codex'] };
  agy = fakeDriver('agy', 'Antigravity');
  codex = fakeDriver('codex', 'Codex');
  F._setDriverForTest('agy', agy);
  F._setDriverForTest('codex', codex);
  replays = [];
  // 重放口：登记一个在跑的 Claude gen（startTurn 认为开起来了）
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    tryStartGen(ctx.key, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('① Claude → agy 开会话：登记链接、记调用、首条信封带 agent="claude" call=；pending 时之后经 onSession 补登', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '查资料', prompt: '查一下 X', background: '背景' });
  assert.equal(r.ok, true);
  assert.match(r.id, SID_RE);
  assert.match(r.callId, /^call_[0-9a-f]{8}$/);
  assert.equal(r.agent, 'agy');
  const link = F.familyLink(ctx, r.id);
  assert.deepEqual([link.parent, link.agent, link.parentAgent, link.call], [A, 'agy', undefined, r.callId]);
  const call = C.callById(ctx, r.callId);
  assert.deepEqual([call.kind, call.state, call.from.sid, call.to.sid, call.to.agent], ['spawn', 'running', A, r.id, 'agy']);
  const req = agy.log[0].req;
  assert.match(req.text, new RegExp(`^<session-message from="${A}" name="" title="" relation="parent" agent="claude" call="${r.callId}" kind="brief" nonce="([0-9a-f]{12})">`));
  assert.deepEqual(req.family, { origin: { kind: 'spawn', from: [A] }, calls: [r.callId] });
  assert.equal(req.parent.sid, A);
  assert.ok(call.nonces.length === 1 && req.text.includes(`nonce="${call.nonces[0]}"`), '调用里记下了这次的 nonce');
  assert.equal(F.agentOf(ctx, r.id), 'agy');
  // pending：先回 pending，id 稍后补登
  agy.pending = true;
  const p = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '慢的', prompt: 'p' });
  assert.deepEqual([p.ok, p.id, p.pending], [true, null, true]);
  assert.equal(C.callById(ctx, p.callId).to.sid, null);
  await wait(20);
  const kid = C.callById(ctx, p.callId).to.sid;
  assert.match(kid, SID_RE);
  assert.equal(F.familyLink(ctx, kid).call, p.callId);
  assert.equal(F.familyLink(ctx, kid).name, p.name, '名字是事先占好的那个');
  assert.equal(F.resolveTarget(ctx, A, p.callId), kid, 'call_xxx 能认');
});

test('② agy 子会话收工 → 汇报进 Claude 父会话的收件箱（信封带 agent="agy" call=）', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '查', prompt: 'p' });
  endTurn(ctx, agy, r.id, 'AGY 查完了');
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 1);
  assert.deepEqual([box[0].kind, box[0].fromAgent, box[0].call, box[0].text], ['note', 'agy', r.callId, 'AGY 查完了']);
  assert.equal(C.callById(ctx, r.callId).state, 'done');
  const extra = F.familyTurnStart(ctx, A, null, null);
  assert.match(extra, new RegExp(`<note from="${r.id}" name="[^"]*" title="查" status="done" agent="agy" call="${r.callId}" nonce="[0-9a-f]{12}">\\nAGY 查完了\\n</note>`));
});

test('③ Claude 子会话的汇报送到 agy 父会话：唤醒时调用驱动的 deliver（ifBusy steer），连续自动续计数加一', async () => {
  const G = agy.newSession(dir, 'agy 父');
  F.addLink(ctx, B, { parent: G, title: 'claude 子', name: 'kid', parentAgent: 'agy' });
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '做完了' }], family: { origin: { kind: 'spawn', from: [G] } } });
  assert.equal(F._inbox(ctx.key, G).length, 1);
  await wait(1700);   // WAKE_DELAY_MS = 1500
  const dl = agy.log.find((x) => x.op === 'deliver');
  assert.ok(dl, '唤醒交给了 agy 驱动');
  assert.equal(dl.sid, G);
  assert.equal(dl.opts.ifBusy, 'steer');
  assert.deepEqual(dl.opts.family.origin, { kind: 'inbox', from: [B] });
  assert.match(dl.text, /<side-sessions-event>/);
  assert.match(dl.text, new RegExp(`<note from="${B}" name="kid" title="claude 子" status="done" agent="claude" nonce=`), '收信的是 agy：Claude 发的也标 agent="claude"');
  assert.equal(F._inbox(ctx.key, G).length, 0);
  await tick();
  const disk = JSON.parse(readFileSync(path.join(dir, 'collab-inbox.json'), 'utf8'));
  assert.equal(disk.streak[G].n, 1, '外部会话被唤醒（woke）也计数');
});

test('④ agy → Codex 开会话：两端都不是 Claude；信封 agent="agy"；Codex 子会话的汇报进 agy 父会话的收件箱', async () => {
  const G = agy.newSession(dir, 'agy 规划');
  const r = await F.openSessionFor(ctx, null, { agent: 'agy', sid: G, cwd: dir, title: 'agy 规划' }, { agent: 'codex', title: '写代码', prompt: '实现 Y' });
  assert.equal(r.ok, true);
  const link = F.familyLink(ctx, r.id);
  assert.deepEqual([link.parent, link.agent, link.parentAgent], [G, 'codex', 'agy']);
  assert.match(codex.log[0].req.text, /relation="parent" agent="agy" call="call_[0-9a-f]{8}" kind="brief"/);
  assert.equal(F.agentOf(ctx, G), 'agy');
  endTurn(ctx, codex, r.id, 'Codex 写好了');
  const box = F._inbox(ctx.key, G);
  assert.deepEqual([box[0].kind, box[0].fromAgent, box[0].text], ['note', 'codex', 'Codex 写好了']);
});

test('⑤ 回执：协作空间里兄弟之间发消息有；协作空间外 Claude ⇄ Claude 没有；这一轮里对方已经主动回过消息的不重复发', async () => {
  // 空间外：B → C（C 在跑，插话进去），C 收工 → B 收不到回执
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  let gc = liveClaude(Cc);
  let r = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: dir }, { to: 'sea', text: '帮我看看' });
  assert.deepEqual([r.ok, r.how], [true, 'inserted']);
  assert.equal(C.callById(ctx, r.callId).receipt, false);
  gc.done = true;
  F.familyTurnEnded(ctx, { ...gc, events: [{ type: 'done', result: '看过了' }] });
  assert.equal(F._inbox(ctx.key, B).filter((i) => i.kind === 'receipt').length, 0, '空间外没有回执');
  assert.equal(C.callById(ctx, r.callId).state, 'done', '调用照样结案');
  // 空间里：同样的往来有回执
  openSpace();
  ctx.cwd = space();
  gc = liveClaude(Cc, { cwd: space() });
  r = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space() }, { to: 'sea', text: '再看看' });
  assert.equal(C.callById(ctx, r.callId).receipt, true);
  gc.done = true;
  F.familyTurnEnded(ctx, { ...gc, events: [{ type: 'done', result: '看完：没问题' }] });
  const rc = F._inbox(ctx.key, B).filter((i) => i.kind === 'receipt');
  assert.equal(rc.length, 1);
  assert.deepEqual([rc[0].from, rc[0].call, rc[0].text], [Cc, r.callId, '看完：没问题']);
  const extra = F.familyTurnStart(ctx, B, null, null);
  assert.match(extra, /你发出的消息，对方这一轮处理完了/);
  assert.match(extra, new RegExp(`<note from="${Cc}" name="sea" title="c" status="done" receipt="1" nonce="[0-9a-f]{12}">`), 'Claude ⇄ Claude 的回执不带 agent / call');
  // 这一轮里对方已经主动回过消息：不重复发回执
  gc = liveClaude(Cc, { cwd: space() });
  r = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space() }, { to: 'sea', text: '第三次' });
  await F.sendFor(ctx, { agent: 'claude', sid: Cc, cwd: space(), gen: gc }, { to: 'bee', text: '我直接回你：好' });
  gc.done = true;
  F.familyTurnEnded(ctx, { ...gc, events: [{ type: 'done', result: '处理完' }] });
  assert.equal(F._inbox(ctx.key, B).filter((i) => i.kind === 'receipt').length, 0, '主动回过的不再补回执');
});

test('⑥ 用户插手：用户自己在外部子会话里聊的一轮 → 父会话一条安静通报（driver="user"，不唤醒）；父会话派的那轮被用户插过话 → 汇报带 driver="user"', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'codex', title: '改', prompt: 'p' });
  endTurn(ctx, codex, r.id, '第一轮做完');
  F.familyTurnStart(ctx, A, null, null);   // 用户在父会话发话，收件箱清掉
  endTurn(ctx, codex, r.id, '用户让我改了方向', { user: true });
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 1);
  assert.deepEqual([box[0].quiet, box[0].driver, box[0].fromAgent], [true, 'user', 'codex']);
  await wait(1700);
  assert.equal(replays.length, 0, '安静通报不唤醒父会话');
  const extra = F.familyTurnStart(ctx, A, null, null);
  assert.match(extra, /status="done" agent="codex" call="call_[0-9a-f]{8}" driver="user" nonce=/);
  // 父会话派的那一轮，用户中途插过话
  codex.sessions.get(r.id).gen = { sessionId: r.id, family: { origin: { kind: 'inbox', from: [A] } } };
  endTurn(ctx, codex, r.id, '按你和用户说的做了', { userTouched: true });
  const n2 = F._inbox(ctx.key, A).at(-1);
  assert.deepEqual([n2.quiet, n2.driver], [false, 'user']);
  // 空间外的 Claude ⇄ Claude：用户自己在子会话里聊不通报（老规矩）
  F.addLink(ctx, D, { parent: B, title: 'd' });
  F.familyTurnEnded(ctx, { sessionId: D, events: [{ type: 'done', result: 'hi' }] });
  assert.equal(F._inbox(ctx.key, B).length, 0);
});

test('⑦ 在跑插入：协作空间里父会话正在跑 → 子会话的汇报插进当前这一轮；协作空间外不插（留收件箱等它收尾）', async () => {
  // 空间外
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  let ga = liveClaude(A);
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '外面' }], family: { origin: { kind: 'spawn', from: [A] } } });
  assert.equal(ga.steered.length, 0, '空间外不插');
  assert.equal(F._inbox(ctx.key, A).length, 1);
  ga.done = true;
  F.familyTurnStart(ctx, A, null, null);
  // 空间里：父会话的工作目录在协作空间
  openSpace();
  ga = liveClaude(A, { cwd: space() });
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '里面' }], family: { origin: { kind: 'spawn', from: [A] } } });
  assert.equal(ga.steered.length, 1, '插进去了');
  assert.match(ga.steered[0], /<side-sessions-event>[\s\S]*里面/);
  assert.equal(F._inbox(ctx.key, A).length, 0);
  // 外部父会话（agy）在跑：跨 agent 也插（经驱动 deliver steer）
  const G = agy.newSession(dir, 'agy 父');
  agy.sessions.get(G).working = true;
  agy.sessions.get(G).gen = { sessionId: G, family: null };
  F.addLink(ctx, D, { parent: G, title: 'd', parentAgent: 'agy' });
  F.familyTurnEnded(ctx, { sessionId: D, events: [{ type: 'done', result: '给 agy' }], family: { origin: { kind: 'spawn', from: [G] } } });
  await tick(); await tick();
  const dl = agy.log.find((x) => x.op === 'deliver' && x.sid === G);
  assert.ok(dl, '插给在跑的 agy 父会话');
  assert.equal(dl.opts.ifBusy, 'steer');
});

test('⑧ resolveTarget：call_xxx 与有往来的会话在跨 agent 时认；<agent>:<id> 只在协作空间里认', async () => {
  const X = codex.newSession(path.join(dir, 'elsewhere'));
  const c1 = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: X } });
  assert.equal(F.resolveTarget(ctx, A, c1.id), X, 'call_xxx（跨 agent）');
  assert.equal(F.resolveTarget(ctx, A, X), X, '有往来的会话（跨 agent）');
  assert.equal(F.resolveTarget(ctx, X, c1.id), A, '反过来也认');
  // Claude ⇄ Claude、空间外、不在一棵树里：原来是 null，仍是 null
  const c2 = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'claude', sid: D } });
  assert.equal(F.resolveTarget(ctx, A, c2.id), null);
  assert.equal(F.resolveTarget(ctx, A, D), null);
  // <agent>:<id>：空间外不认；空间里同一协作空间的认、空间外的会话不认
  const Y = codex.newSession(path.join(dir, 'space', 'pkg'));
  assert.equal(F.resolveTarget(ctx, B, `codex:${Y}`), null, '空间外不认');
  openSpace();
  ctx.cwd = space();
  assert.equal(F.resolveTarget(ctx, B, `codex:${Y}`), Y, '同一协作空间');
  assert.equal(F.resolveTarget(ctx, B, `codex:${X}`), null, '对方不在这个空间');
  assert.equal(F.resolveTarget(ctx, B, `nope:${Y}`), null, '没有这一家');
  assert.equal(F.resolveTarget(ctx, A, c2.id), D, '在空间里 Claude ⇄ Claude 的 call_xxx 也认');
  // 按 <agent>:<id> 发过去的消息：外部会话、进它的收件箱再经驱动送
  const s = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space() }, { to: `codex:${Y}`, text: '你好' });
  assert.deepEqual([s.ok, s.how, s.agent], [true, 'woke', 'codex']);
  assert.match(codex.log.at(-1).text, new RegExp(`<session-message from="${B}" name="" title="[^"]*" relation="linked" agent="claude" call="${s.callId}" nonce=`));
});

test('⑨ 上限：协作空间里按空间配的（子会话数、层数）；不在协作空间时等于原常量、Claude ⇄ Claude 不加层数', async () => {
  const L = F.limitsFor(ctx, A, 'claude', dir);
  assert.deepEqual(L, { maxLive: F._limits.MAX_LIVE, maxChildren: F._limits.MAX_CHILDREN, maxStreak: F._limits.MAX_STREAK, maxDepth: null });
  assert.deepEqual([F._limits.MAX_LIVE, F._limits.MAX_CHILDREN, F._limits.MAX_STREAK], [6, 8, 10]);
  // 空间外 Claude ⇄ Claude：五层深也不拦
  F.addLink(ctx, B, { parent: A, title: 'b' });
  F.addLink(ctx, Cc, { parent: B, title: 'c' });
  F.addLink(ctx, D, { parent: Cc, title: 'd' });
  assert.equal(F.spawnLimit(ctx, D), null);
  // 跨 agent（空间外）：默认 3 层
  const deep = F.spawnLimit(ctx, D, { agent: 'agy', parentAgent: 'claude', cwd: dir });
  assert.equal(deep.code, 'depth');
  assert.match(deep.reason, /最多 3 层/);
  assert.equal(F.spawnLimit(ctx, A, { agent: 'agy', parentAgent: 'claude', cwd: dir }), null);
  // 空间里：按配置
  openSpace({ maxChildren: 1, maxDepth: 2, maxStreak: 2 });
  ctx.cwd = space();
  assert.deepEqual(F.limitsFor(ctx, A, 'claude', space()), { maxLive: 6, maxChildren: 1, maxStreak: 2, maxDepth: 2 });
  const full = F.spawnLimit(ctx, A);
  assert.equal(full.code, 'children');
  assert.match(full.reason, /子会话数已达上限（1 个）/);
  const E = 'eeeeeeee-0000-4000-8000-000000000005';
  F.addLink(ctx, E, { parent: A, title: 'e' });
  assert.equal(F.spawnLimit(ctx, E).code, 'depth', 'E 在第 2 层，再派就是第 3 层');
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: E, cwd: space() }, { agent: 'codex', title: 't', prompt: 'p' });
  assert.deepEqual([r.ok, r.code], [false, 'depth']);
  // 连续自动续：空间里的会话按空间的 maxStreak
  const G = agy.newSession(space(), 'agy');
  for (let i = 0; i < 2; i++) {
    F.addLink(ctx, `aaaaaaaa-0000-4000-8000-00000000010${i}`, { parent: G, title: 'k' + i, parentAgent: 'agy' });
  }
  const msg = (t) => F.sendFor(ctx, { agent: 'claude', sid: 'aaaaaaaa-0000-4000-8000-000000000100', cwd: space() }, { to: G, text: t });
  assert.equal((await msg('1')).how, 'woke');
  agy.sessions.get(G).working = false;
  assert.equal((await msg('2')).how, 'woke');
  agy.sessions.get(G).working = false;
  assert.equal((await msg('3')).how, 'held', 'maxStreak = 2');
});

test('toolUseId / auto / task（前端落地方案补丁 5）：开会话那次工具调用的 id、直接开始档、卡片台账号落进链接、随总线 family 事件带出；没有就不带', async () => {
  const { busSubscribe } = await import('./bus.mjs');
  const got = [];
  const res = { writableEnded: false, write(x) { const m = /^data: (.*)\n\n$/s.exec(x); if (m) { const o = JSON.parse(m[1]); if (o.type === 'family') got.push(o); } }, end() { this.writableEnded = true; } };
  const off = busSubscribe(ctx.key, res);
  try {
    // Claude → agy（start_session 带 toolUseId）
    const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '查资料', prompt: 'p', toolUseId: 'toolu_agy1', auto: true, task: 'task_0123abcd' });
    assert.equal(F.familyLink(ctx, r.id).toolUseId, 'toolu_agy1');
    const ev = got.find((e) => e.child === r.id);
    assert.deepEqual([ev.sessionId, ev.agent, ev.toolUseId, ev.auto, ev.task], [A, 'agy', 'toolu_agy1', true, 'task_0123abcd']);
    assert.deepEqual([F.familyLink(ctx, r.id).auto, F.familyLink(ctx, r.id).task], [true, 'task_0123abcd']);
    // agy → Claude（别家给得出调用 id 时）
    const k = await F.openSessionFor(ctx, null, { agent: 'agy', sid: r.id, cwd: dir }, { agent: 'claude', title: '回头查', prompt: 'p', toolUseId: 'agy-call-7' });
    assert.equal(k.ok, true);
    assert.equal(F.familyLink(ctx, k.id).toolUseId, 'agy-call-7');
    assert.equal(got.find((e) => e.child === k.id).toolUseId, 'agy-call-7');
    // 没有就不带
    const n = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'codex', title: '不带', prompt: 'p' });
    assert.equal('toolUseId' in F.familyLink(ctx, n.id), false);
    const evN = got.find((e) => e.child === n.id);
    assert.deepEqual(['toolUseId' in evN, 'auto' in evN, 'task' in evN], [false, false, false]);
    // 超长的截到 128
    const long = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'codex', title: '长', prompt: 'p', toolUseId: 'x'.repeat(300) });
    assert.equal(F.familyLink(ctx, long.id).toolUseId.length, 128);
  } finally { off(); }
});

// —— 12-09 协作反馈的修复 ——
test('12-09 追问之后那一轮的汇报：信封上是追问那次的调用号，不是开它的那次', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '查', prompt: 'p' });
  endTurn(ctx, agy, r.id, '第一轮查完');
  assert.equal(F._inbox(ctx.key, A).at(-1).call, r.callId, '派活那一轮：开它的那次');
  F.familyTurnStart(ctx, A, null, null);   // 父会话收下第一轮的汇报
  const s = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: r.id, text: '再查一下 Y' });
  assert.equal(s.ok, true);
  assert.notEqual(s.callId, r.callId);
  endTurn(ctx, agy, r.id, '第二轮查完');
  const note = F._inbox(ctx.key, A).at(-1);
  assert.deepEqual([note.kind, note.call, note.text], ['note', s.callId, '第二轮查完']);
  assert.match(F.familyTurnStart(ctx, A, null, null), new RegExp(`agent="agy" call="${s.callId}"`));
});

test('12-09 跨家开会话不给 name：自动名带上那一家，标题开头相同也分得清', async () => {
  const a = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'codex', title: 'dimensio personal agent 升级方案', prompt: 'p' });
  const b = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: 'dimensio personal agent 升级方案', prompt: 'p' });
  assert.match(a.name, /^codex-dimensio-/);
  assert.match(b.name, /^agy-dimensio-/);
  const c = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '另一件', prompt: 'p', name: 'mine' });
  assert.equal(c.name, 'mine', '给了 name 照用');
});

test('12-09 跨 agent 的汇报：引用约 1200 字，截掉的后半截里提到的文件链接补在末尾', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '写方案', prompt: 'p' });
  const long = '结论：方案写完了。' + '调研细节。'.repeat(400) + '\n产物：[方案](design/方案-agy.md)、[反馈](<design/协作 反馈.md>)、[官网](https://example.com)';
  endTurn(ctx, agy, r.id, long);
  const t = F._inbox(ctx.key, A).at(-1).text;
  assert.ok(t.startsWith('结论：方案写完了。'));
  assert.ok(t.length < 1200 + 200, `长度 ${t.length}`);
  assert.match(t, /…\n（后文还提到：\[方案\]\(design\/方案-agy\.md\)、\[反馈\]\(<design\/协作 反馈\.md>\)）$/);
  assert.doesNotMatch(t, /example\.com/, '网址不算产物');
});

test('后台会话派出的会话也在后台：开跑前就记上，没开成就撤掉；用户亲手点开的、关了后台会话的、普通会话派出的都不算', async () => {
  // 开跑那一刻（重放口）新会话是不是已经记上了
  const marks = [];
  let refuse = false;
  setQueueReplayer(async (rq) => {
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    marks.push([sid, isBackgroundSession(sid)]);
    if (refuse) return { status: 409, detail: '{"error":"忙"}' };
    tryStartGen(ctx.key, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  const job = { title: '整理', prompt: '整理一下' };
  markBackgroundSession(A);
  try {
    const kid = await F.spawnChild(ctx, A, job);
    assert.equal(kid.ok, true, kid.reason);
    assert.deepEqual(marks.at(-1), [kid.id, true]);
    const away = await F.spawnChild(ctx, A, { ...job, project: { id: 'p-1', name: '别的项目', path: dir } });
    assert.deepEqual(marks.at(-1), [away.id, true], '开在别的项目里也一样');
    assert.equal((await F.spawnChild(ctx, A, { ...job, agent: 'agy' })).ok, true);
    assert.equal(agy.log.at(-1).req.quiet, true, '别家的由驱动开成后台');

    const mine = await F.spawnChild(ctx, A, { ...job, byUser: true });
    assert.deepEqual(marks.at(-1), [mine.id, false]);
    const plain = await F.spawnChild(ctx, B, job);
    assert.deepEqual(marks.at(-1), [plain.id, false]);
    await F.spawnChild(ctx, B, { ...job, agent: 'agy' });
    assert.equal(agy.log.at(-1).req.quiet, false);

    // 前面开的都收工，免得先撞上「同时在跑」的上限
    for (const [sid] of marks) findGenBySession(ctx.key, sid).done = true;
    for (const s of agy.sessions.values()) s.working = false;
    refuse = true;
    assert.equal((await F.spawnChild(ctx, A, job)).code, 'start');
    assert.equal(marks.at(-1)[1], true);
    assert.equal(isBackgroundSession(marks.at(-1)[0]), false, '没开成的不留标记');
    refuse = false;

    // 别家的后台会话开 Claude 会话：问它的驱动
    const p = agy.newSession(dir);
    agy.inBackground = (c, sid) => sid === p;
    const fromAgy = await F.openSessionFor(ctx, null, { agent: 'agy', sid: p, cwd: dir }, { agent: 'claude', ...job });
    assert.deepEqual(marks.at(-1), [fromAgy.id, true]);

    setClaudeSettings(ctx, { backgroundSessions: false });
    const off = await F.spawnChild(ctx, A, job);
    assert.deepEqual(marks.at(-1), [off.id, false], '用户关闭了后台会话');
  } finally { clearBackgroundSession(A); }
});
