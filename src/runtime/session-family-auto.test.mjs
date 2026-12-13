// 集成修补 E1：「本体停了、后台还在跑」（驱动的 state = 'background'）与自动续跑的轮（family.origin.kind = 'auto'）。
// 外部 agent 用内存假驱动；Claude 父会话的轮由重放口打桩。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-auto-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const C = await import('../collab/calls.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;

// 假驱动：会话的 state 可以设成 working / idle / background；deliver 空闲（含 background）就开一轮
function fakeDriver(agent) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  const d = {
    agent, label: agent, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true, sessions, log,
    newSession(cwd) { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { st: 'idle', cwd, gen: null }); return id; },
    state: (ctx, sid) => sessions.get(sid)?.st || 'idle',
    title: () => '', report: () => '', sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    async spawn(ctx, req) {
      const id = d.newSession(req.cwd);
      const s = sessions.get(id);
      s.st = 'working';
      s.gen = { sessionId: id, family: req.family };
      req.onSession(id);
      return { ok: true, id };
    },
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ sid, text, opts });
      const s = sessions.get(sid);
      if (s.st === 'working') return { ok: true, how: 'inserted' };
      s.st = 'working';
      s.gen = { sessionId: sid, family: opts.family || null };
      return { ok: true, how: 'woke' };
    },
  };
  return d;
}

let dir, ctx, agy, replays, keyN = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 外部会话这一轮收尾：state 改成给的值，交给内核
function end(sid, text, { st = 'idle', family } = {}) {
  const s = agy.sessions.get(sid);
  const gen = { sessionId: sid, family: family === undefined ? s.gen?.family || null : family };
  s.st = st;
  F.familyAgentTurnEnded(ctx, 'agy', gen, { status: 'done', text });
}

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-auto-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'au' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'agy'] };
  agy = fakeDriver('agy');
  F._setDriverForTest('agy', agy);
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family?.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('本体说完、后台还在跑（background）：父会话不被当成「子会话都停下」唤醒；后台干完自动续跑的那一轮接上 family，真结果再汇报、两条一起送', async () => {
  const r = await F.openSessionFor(ctx, null, { agent: 'claude', sid: A, cwd: dir }, { agent: 'agy', title: '查', prompt: 'p' });
  const G = r.id;
  end(G, '后台开工了', { st: 'background' });
  assert.equal(F._inbox(ctx.key, A).length, 1);
  await wait(1700);
  assert.equal(replays.length, 0, '子会话还在后台干活：父会话不唤醒');
  // 后台干完，agy 自己续跑的一轮（family.origin = auto，没有 from）收尾
  end(G, '真结果：查完了', { family: { origin: { kind: 'auto' } } });
  const box = F._inbox(ctx.key, A);
  assert.deepEqual(box.map((x) => [x.kind, x.text]), [['note', '后台开工了'], ['note', '真结果：查完了']]);
  const c = C.callById(ctx, r.callId);
  assert.deepEqual([c.state, c.turns, c.result], ['done', 2, '真结果：查完了'], '已结案的调用只更新结果与轮数');
  await wait(5300);   // 前一次「子会话还在跑」排的补判
  assert.equal(replays.length, 1, '两条汇报一起送');
  assert.match(replays[0].body.message, /后台开工了[\s\S]*真结果：查完了/);
});

test('续跑的轮继承一次接一次；真人在那边发话后断开；没有内核挂过 family 的续跑不算「父会话派的」', () => {
  const G = agy.newSession(dir);
  F.addLink(ctx, G, { parent: A, title: 'g', agent: 'agy' });
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: '没人派过' });
  assert.equal(F._inbox(ctx.key, A).length, 0, '上一轮不是内核发起的：不继承');
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: G, family: { origin: { kind: 'inbox', from: [A] } } }, { text: '一' });
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: '二' });
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: '三' });
  assert.deepEqual(F._inbox(ctx.key, A).map((x) => x.text), ['一', '三'], '一次接一次（同一个子会话续跑接上来的汇报只留最新一条，审查 K6）');
  F.familyAgentTurnStart(ctx, 'agy', G, { user: true });   // 真人发话（含 Codex D9 认出的用户排队消息）
  F.familyAgentTurnEnded(ctx, 'agy', { sessionId: G, family: { origin: { kind: 'auto' } } }, { text: '四' });
  assert.deepEqual(F._inbox(ctx.key, A).map((x) => x.text), ['一', '三'], '断开了');
});

test('带回执的调用：续跑的轮收尾补一条后续回执', async () => {
  mkdirSync(path.join(dir, 'space'), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: path.join(dir, 'space'), since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  const G = agy.newSession(path.join(dir, 'space'));
  const s = await F.sendFor(ctx, { agent: 'claude', sid: B, cwd: path.join(dir, 'space') }, { to: `agy:${G}`, text: '帮我查' });
  assert.equal(s.how, 'woke');
  end(G, '先回一句', { st: 'background' });
  end(G, '后台查完了', { family: { origin: { kind: 'auto' } } });
  const rc = F._inbox(ctx.key, B).filter((x) => x.kind === 'receipt');
  assert.deepEqual(rc.map((x) => x.text), ['先回一句', '后台查完了']);
  assert.equal(C.callById(ctx, s.callId).turns, 2);
});

test('background 不是能插话的在跑轮、不占「同时在跑」名额：送东西按空闲处理（无头开一轮），连续上限照常扣', async () => {
  mkdirSync(path.join(dir, 'space'), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: path.join(dir, 'space'), since: 1, askFirst: false, agents: null, limits: { maxLive: 1, maxStreak: 1 } }] }));
  _clearSpacesCache();
  const G = agy.newSession(path.join(dir, 'space'));
  const H = agy.newSession(path.join(dir, 'space'));
  agy.sessions.get(H).st = 'background';
  const send = (to) => F.sendFor(ctx, { agent: 'claude', sid: A, cwd: path.join(dir, 'space') }, { to: `agy:${to}`, text: 'x' });
  assert.equal((await send(G)).how, 'woke');
  agy.sessions.get(G).st = 'background';
  assert.equal((await send(H)).how, 'woke', 'G 只剩后台在跑：不占名额（maxLive 1）');
  agy.sessions.get(H).st = 'background';
  assert.equal((await send(H)).how, 'held', '后台在跑不算能插话：要开新一轮，照常受连续上限扣');
});
