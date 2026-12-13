// 整分支审查 G-核 / G-模 内核侧第一批：M1（familyAgentSettled、children working 的低频复查）、S1（queue 条目在对方在跑时不插）、
// K6（续跑的后续回执去重）、K7（发起方 / 父会话已删）、约定 ②（sendFor 的 collecting）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-g1-root-'));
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

function fakeDriver(agent) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  const d = {
    agent, label: agent, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true, sessions, log,
    newSession(cwd) { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { st: 'idle', cwd }); return id; },
    state: (ctx, sid) => sessions.get(sid)?.st || 'idle',
    title: () => '', report: () => '', sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    spawn: async () => ({ ok: false }),
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ sid, text, opts });
      const s = sessions.get(sid);
      if (s.st === 'working') return opts.ifBusy === 'steer' ? { ok: true, how: 'inserted' } : { ok: false, busy: true };
      s.st = 'working';
      s.gen = { sessionId: sid, family: opts.family || null };
      return { ok: true, how: 'woke' };
    },
  };
  return d;
}

let dir, ctx, codex, replays, n = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function openSpace() {
  mkdirSync(path.join(dir, 'space'), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: path.join(dir, 'space'), since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  return path.join(dir, 'space');
}
function liveClaude(sid, cwd) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, collabCwd: cwd || dir, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-g1-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'g1-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'codex', 'dimensio'] };
  codex = fakeDriver('codex');
  F._setDriverForTest('codex', codex);
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('M1：子会话后台一直在跑——快速补判用完后转成低频复查（不放弃）；familyAgentSettled 把低频复查换成马上判一次，父会话被唤醒', async () => {
  F._setWakeTiming({ retryMs: 10, retryMax: 2 });
  const G = codex.newSession(dir);
  F.addLink(ctx, G, { parent: A, title: 'g', agent: 'codex' });
  codex.sessions.get(G).st = 'background';
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'spawn', from: [A] } } }, { text: '后台开工了' });
  await wait(1700);
  assert.equal(replays.length, 0, '子会话后台还在跑：父会话不唤醒');
  assert.equal(F._wakeTimerOf(ctx.key, A), 'slow', '快速补判用完，挂着低频复查');
  codex.sessions.get(G).st = 'idle';
  F.familyAgentSettled(ctx, 'codex', G);
  F.familyAgentSettled(ctx, 'codex', G);   // 幂等
  assert.equal(F._wakeTimerOf(ctx.key, A), 'fast', '换成了快判');
  await wait(1700);
  assert.equal(replays.length, 1, '父会话被唤醒');
  assert.match(replays[0].body.message, /后台开工了/);
  assert.doesNotThrow(() => F.familyAgentSettled(null, 'codex', G));
  assert.doesNotThrow(() => F.familyAgentSettled(ctx, 'codex', 'nobody-sess-9'));
});

test('M1：父会话那家收件箱在自己那边（dimensio）——familyAgentSettled 告诉它这个子会话停下了', () => {
  const states = [];
  F._setDriverForTest('dimensio', {
    agent: 'dimensio', live: () => [], caps: { ownInbox: true }, available: () => true, state: () => 'idle',
    spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true }), note: async () => ({ ok: true }),
    childState: async (c, p, s, w) => { states.push([p, s, w]); },
  });
  const E = 'eeeeeeee-0000-4000-8000-00000000000e';
  const G = codex.newSession(dir);
  F.addLink(ctx, G, { parent: E, title: 'g', agent: 'codex', parentAgent: 'dimensio' });
  F.familyAgentSettled(ctx, 'codex', G);
  assert.deepEqual(states, [[E, G, false]]);
});

test('M1：重启后读回的汇报，父会话的子会话还在后台跑——照样走补判梯子，最后挂着低频复查', async () => {
  F._setWakeTiming({ retryMs: 10, retryMax: 2 });
  F._setReplayWakeDelay(0);
  const G = codex.newSession(dir);
  F.addLink(ctx, G, { parent: A, title: 'g', agent: 'codex' });
  codex.sessions.get(G).st = 'background';
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({ v: 1, inbox: { [A]: [{ kind: 'note', from: G, name: '', title: 'g', status: 'done', text: '重启前的汇报', at: Date.now() - 1000 }] }, streak: {} }));
  F._reloadFamily();
  F.ensureFamilyLoaded(ctx);
  await wait(200);
  assert.equal(F._wakeTimerOf(ctx.key, A), 'slow');
  assert.equal(replays.length, 0);
});

test('S1：要排在这一轮之后的（ifBusy:queue）——对方在跑时不插（补判也不插），别的消息照常插；对方收尾后再送', async () => {
  F._setWakeTiming({ retryMs: 10 });
  const space = openSpace();
  const G = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  const q = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(q.how, 'queued');
  await wait(100);
  assert.equal(codex.log.length, 0, '在跑：一直不插');
  assert.equal(F._inbox(ctx.key, G)[0].queue, true);
  const s = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '插话的' });
  assert.equal(s.how, 'inserted');
  assert.equal(codex.log.length, 1);
  assert.match(codex.log[0].text, /插话的/);
  assert.doesNotMatch(codex.log[0].text, /排后面的/, '插话时不把排后面的那条一起带进去');
  assert.deepEqual(F._inbox(ctx.key, G).map((x) => x.text), ['排后面的']);
  // 这一轮收尾：再送（开新一轮）
  codex.sessions.get(G).st = 'idle';
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: null }, { text: 'x' });
  await wait(1700);
  assert.equal(codex.log.length, 2);
  assert.match(codex.log[1].text, /排后面的/);
  assert.equal(codex.sessions.get(G).st, 'working', '开了新一轮');
});

test('S1：Claude 目标在跑时，排后面的那条不被别的条目的「在跑插入」一起带进去', async () => {
  const space = openSpace();
  ctx.cwd = space;
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  F.addLink(ctx, Cc, { parent: A, title: 'c', name: 'sea' });
  const ga = liveClaude(A, space);
  const q = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: space }, { to: 'parent', text: '等你这轮完了再看', ifBusy: 'queue' });
  assert.equal(q.how, 'queued');
  assert.equal(ga.steered.length, 0);
  F.familyTurnEnded(ctx, { sessionId: Cc, events: [{ type: 'done', result: 'C 做完了' }], family: { origin: { kind: 'spawn', from: [A] } } });
  assert.equal(ga.steered.length, 1, '子会话的汇报照常插进去');
  assert.doesNotMatch(ga.steered[0], /等你这轮完了再看/);
  assert.deepEqual(F._inbox(ctx.key, A).map((x) => x.text), ['等你这轮完了再看']);
});

test('K7：发起方已删——结案照做、回执不投；父会话已删——子会话不再汇报', () => {
  const G = codex.newSession(dir);
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: G }, receipt: true, state: 'running' });
  F.forgetSession(ctx, A);
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'inbox', from: [A] }, calls: [c.id] } }, { text: '处理完了' });
  assert.equal(C.callById(ctx, c.id).state, 'done');
  assert.equal(F._inbox(ctx.key, A).length, 0, '不给已删的发起方投回执');
  // 父会话（别家，bridge 这边删不到它的链接）在台账里已标成删掉：子会话不再汇报
  const P = codex.newSession(dir);
  const sp = C.newCall(ctx, { kind: 'spawn', from: { agent: 'codex', sid: P }, to: { agent: 'claude', sid: B }, state: 'running' });
  F.addLink(ctx, B, { parent: P, title: 'b', parentAgent: 'codex', call: sp.id });
  C.markSessionGone(ctx, P);
  F.familyTurnEnded(ctx, { sessionId: B, events: [{ type: 'done', result: '给已删的父会话' }], family: { origin: { kind: 'spawn', from: [P] } } });
  assert.equal(F._inbox(ctx.key, P).length, 0);
});

test('K6：续跑补的后续回执，同一次调用只留最新一条', () => {
  const space = openSpace();
  const G = codex.newSession(space);
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: G }, receipt: true, state: 'running' });
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'inbox', from: [A] }, calls: [c.id] } }, { text: '一' });
  for (const t of ['二', '三']) F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: t });
  assert.deepEqual(F._inbox(ctx.key, A).filter((x) => x.kind === 'receipt').map((x) => [x.text, !!x.followUp]), [['一', false], ['三', true]]);
});

test('约定 ②：sendFor 的 collecting——记调用时就标上「有人在等」，对方秒完也不多发回执', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b', name: 'bee' });
  const gb = liveClaude(B);
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: dir }, { to: `claude:${B}`, text: 'x', direct: true, receipt: true, collecting: true });
  assert.equal(C.isCollecting(ctx, r.callId), true);
  gb.done = true;
  F.familyTurnEnded(ctx, { ...gb, events: [{ type: 'done', result: '秒完' }] });
  assert.equal(F._inbox(ctx.key, A).filter((x) => x.kind === 'receipt').length, 0);
  C.setCollecting(ctx, r.callId, false);
  assert.equal(findGenBySession(ctx.key, B).done, true);
});

test('K5：调用已 collected（发起方等到的是那一轮的结果）→ 对方的续跑轮收尾，发起方照样收到一条后续回执', () => {
  const space = openSpace();
  const G = codex.newSession(space);
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: G }, receipt: true, state: 'running' });
  C.setCollecting(ctx, c.id, true);
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'inbox', from: [A] }, calls: [c.id] } }, { text: '后台开工了' });
  C.setCollecting(ctx, c.id, false);
  C.updateCall(ctx, c.id, { state: 'collected' });   // chat.send(wait) 等到了这一轮
  assert.equal(F._inbox(ctx.key, A).length, 0, '那一轮不回执');
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: '后台做完了：真结果' });
  const rc = F._inbox(ctx.key, A).filter((x) => x.kind === 'receipt');
  assert.deepEqual(rc.map((x) => [x.text, x.followUp]), [['后台做完了：真结果', true]]);
  assert.equal(C.callById(ctx, c.id).state, 'collected', '状态仍是 collected');
});
