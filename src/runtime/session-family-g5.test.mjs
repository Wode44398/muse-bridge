// 复核（G2-核）：排在这一轮之后的消息回 queued（1）、重启读回的补唤醒不被提前（2）、台账过滤只排除没开始处理的（3）、
// familyAgentSettled 对 dimensio 父会话先判空闲（5）、sendFor 的 existsChecked（6）、isClaudeSession 缓存随会话删除清掉（7）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-g5-root-'));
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
const DAY = 24 * 60 * 60_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeDriver(agent) {
  const sessions = new Map();
  const log = [];
  let n = 0;
  return {
    agent, label: agent, live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: SID_RE },
    available: () => true, sessions, log, existsCalls: 0,
    newSession(cwd) { const id = `${agent}-sess-${String(++n).padStart(4, '0')}`; sessions.set(id, { st: 'idle', cwd }); return id; },
    state: (ctx, sid) => sessions.get(sid)?.st || 'idle',
    title: () => '', report: () => '', sessionCwd: (ctx, sid) => sessions.get(sid)?.cwd || '',
    spawn: async () => ({ ok: false }),
    exists(ctx, sid) { this.existsCalls++; return sessions.has(sid); },
    async deliver(ctx, sid, text, opts = {}) {
      log.push({ sid, text, opts });
      const s = sessions.get(sid);
      if (s.st === 'working') return opts.ifBusy === 'steer' ? { ok: true, how: 'inserted' } : { ok: false, busy: true };
      s.st = 'working';
      return { ok: true, how: 'woke' };
    },
  };
}

let dir, ctx, codex, replays, n = 0;
function openSpace() {
  mkdirSync(path.join(dir, 'space'), { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: path.join(dir, 'space'), since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  return path.join(dir, 'space');
}
// 往盘上的收件箱写几条（at 早于补唤醒窗口：读回时不排补唤醒），再读入
function seedInbox(map) {
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({ v: 1, inbox: map, streak: {} }));
  F._reloadFamily();
  F.ensureFamilyLoaded(ctx);
}

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-g5-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'g5-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'codex', 'dimensio'] };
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

test('1：对方在跑、收件箱里只有一条安静通报——排后面的那条回 queued（不是 quiet 失败），调用不标失败，挂着低频复查', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  seedInbox({ [G]: [{ kind: 'note', from: Cc, name: '', title: 'c', status: 'stopped', quiet: true, text: '安静通报', at: Date.now() - 2 * DAY }] });
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(r.ok, true);
  assert.equal(r.how, 'queued');
  assert.notEqual(C.callById(ctx, r.callId).state, 'failed');
  assert.ok(F._inbox(ctx.key, G).some((i) => i.text === '排后面的' && i.queue));
  assert.equal(F._wakeTimerOf(ctx.key, G), 'slow');
  assert.equal(codex.log.length, 0);
});

test('小兜底：对方已挂着快判、收件箱里只剩安静条目——排后面的那条的低频复查因去重没挂上；快判以「只有安静条目」结束时转成低频复查，链不断', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  seedInbox({ [G]: [{ kind: 'note', from: Cc, name: '', title: 'c', status: 'stopped', quiet: true, text: '安静通报', at: Date.now() - 2 * DAY }] });
  F.wakeSoon(ctx, G);
  assert.equal(F._wakeTimerOf(ctx.key, G), 'fast', '先挂着一个快判');
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(r.how, 'queued');
  assert.equal(F._wakeTimerOf(ctx.key, G), 'fast', '去重：低频复查没挂上');
  await wait(1700);
  assert.equal(F._wakeTimerOf(ctx.key, G), 'slow', '快判以安静条目结束后转成低频复查');
  assert.equal(codex.log.length, 0, '对方在跑：照旧不送');
  assert.ok(F._inbox(ctx.key, G).some((i) => i.text === '排后面的' && i.queue));
});

test('小兜底不波及：没有被扣着的条目、只剩安静条目——快判照旧以 quiet 结束，不挂复查', async () => {
  const G = codex.newSession(dir);
  seedInbox({ [G]: [{ kind: 'note', from: Cc, name: '', title: 'c', status: 'stopped', quiet: true, text: '安静通报', at: Date.now() - 2 * DAY }] });
  F.wakeSoon(ctx, G);
  await wait(1700);
  assert.equal(F._wakeTimerOf(ctx.key, G), null);
  assert.equal(codex.log.length, 0);
});

test('1：对方在跑、收件箱里只有一条等子会话的汇报（子会话还在干活）——同样回 queued，调用不标失败', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  const H = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  codex.sessions.get(H).st = 'working';
  F.addLink(ctx, H, { parent: G, title: 'h', agent: 'codex', parentAgent: 'codex' });
  seedInbox({ [G]: [{ kind: 'note', from: Cc, name: '', title: 'c', status: 'done', text: '先到的汇报', at: Date.now() - 2 * DAY }] });
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(r.ok, true);
  assert.equal(r.how, 'queued');
  assert.notEqual(C.callById(ctx, r.callId).state, 'failed');
  assert.equal(F._inbox(ctx.key, G).length, 2, '两条都还在收件箱里');
});

test('1：对方在跑、收件箱里有能插的条目——那条照常插进去，排后面的这条回的仍是 queued（不是 inserted）', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  codex.sessions.get(G).st = 'working';
  seedInbox({ [G]: [{ kind: 'message', from: Cc, fromName: '', fromTitle: 'c', relation: 'linked', text: '能插的', at: Date.now() - 2 * DAY }] });
  const r = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: '排后面的', ifBusy: 'queue' });
  assert.equal(r.how, 'queued');
  assert.equal(codex.log.length, 1);
  assert.match(codex.log[0].text, /能插的/);
  assert.doesNotMatch(codex.log[0].text, /排后面的/);
});

test('2：重启读回的补唤醒（默认 60 秒）——窗口内别的事件来叫同一个会话，不会被换成快判提前唤醒', async () => {
  F.addLink(ctx, B, { parent: A, title: 'b' });
  F.addLink(ctx, Cc, { parent: A, title: 'c' });
  writeFileSync(path.join(dir, 'collab-inbox.json'), JSON.stringify({ v: 1, inbox: { [A]: [{ kind: 'note', from: B, name: '', title: 'b', status: 'done', text: '重启前的汇报', at: Date.now() - 1000 }] }, streak: {} }));
  F._reloadFamily();
  F.ensureFamilyLoaded(ctx);
  assert.equal(F._wakeTimerOf(ctx.key, A), 'fast', '读回排的那次不是低频复查');
  // 窗口内：兄弟会话收尾给 A 汇报、wakeSoon
  F.familyTurnEnded(ctx, { sessionId: Cc, events: [{ type: 'done', result: '兄弟的汇报' }], family: { origin: { kind: 'spawn', from: [A] } } });
  F.wakeSoon(ctx, A);
  await wait(3500);
  assert.equal(replays.length, 0, '60 秒窗口内不唤醒');
  assert.equal(F._inbox(ctx.key, A).length, 2, '汇报都攒着，等补唤醒一起送');
});

test('2：低频复查照样能被快判换掉（显式标的慢档）', async () => {
  F._setWakeTiming({ retryMs: 10, retryMax: 1, slowMs: 60_000 });
  const G = codex.newSession(dir);
  F.addLink(ctx, G, { parent: A, title: 'g', agent: 'codex' });
  codex.sessions.get(G).st = 'background';
  F.familyAgentTurnEnded(ctx, 'codex', { sessionId: G, family: { origin: { kind: 'spawn', from: [A] } } }, { text: '后台开工了' });
  await wait(1700);
  assert.equal(F._wakeTimerOf(ctx.key, A), 'slow');
  codex.sessions.get(G).st = 'idle';
  F.familyAgentSettled(ctx, 'codex', G);
  assert.equal(F._wakeTimerOf(ctx.key, A), 'fast');
});

test('3：台账——别家会话送到了、只是那一轮出错（failed 但有 turns / endedAt）仍认那一家；从没开始处理的 failed 不定归属', () => {
  const G = 'eeeeeeee-0000-4000-8000-0000000000e1';
  const c = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: G }, state: 'running' });
  C.updateCall(ctx, c.id, { state: 'failed', turns: 1, endedAt: Date.now(), result: '那一轮出错' });
  assert.equal(C.callAgentOf(ctx, G), 'codex');
  assert.equal(F.agentOf(ctx, G), 'codex');
  C.flushCallsNow();
  C._reloadCalls();
  assert.equal(C.callAgentOf(ctx, G), 'codex', '读回同样认');
  const P = 'ffffffff-0000-4000-8000-0000000000f1';
  const d = C.newCall(ctx, { kind: 'message', from: { agent: 'claude', sid: A }, to: { agent: 'codex', sid: P }, state: 'running' });
  C.updateCall(ctx, d.id, { state: 'failed', result: '没送到' });
  assert.equal(C.callAgentOf(ctx, P), '');
});

test('5：父会话收件箱在自己那边（dimensio）——子会话后台还在忙时 familyAgentSettled 不报「停了」，真空闲才报', () => {
  const states = [];
  F._setDriverForTest('dimensio', {
    agent: 'dimensio', live: () => [], caps: { ownInbox: true }, available: () => true, state: () => 'idle',
    spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true }), note: async () => ({ ok: true }),
    childState: async (c, p, s, w) => { states.push([p, s, w]); },
  });
  const E = 'eeeeeeee-0000-4000-8000-00000000000e';
  const G = codex.newSession(dir);
  F.addLink(ctx, G, { parent: E, title: 'g', agent: 'codex', parentAgent: 'dimensio' });
  codex.sessions.get(G).st = 'background';
  F.familyAgentSettled(ctx, 'codex', G);
  codex.sessions.get(G).st = 'working';
  F.familyAgentSettled(ctx, 'codex', G);
  assert.deepEqual(states, []);
  codex.sessions.get(G).st = 'idle';
  F.familyAgentSettled(ctx, 'codex', G);
  assert.deepEqual(states, [[E, G, false]]);
});

test('6：sendFor(direct) 带 existsChecked——内核不再问 exists；不带时问一次、明确 false 才拦', async () => {
  const space = openSpace();
  const G = codex.newSession(space);
  const r1 = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: 'x', direct: true, receipt: true, existsChecked: true });
  assert.equal(r1.ok, true);
  assert.equal(codex.existsCalls, 0);
  const r2 = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: `codex:${G}`, text: 'y', direct: true, receipt: true });
  assert.equal(r2.ok, true);
  assert.equal(codex.existsCalls, 1);
  const r3 = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: 'codex:codex-sess-0999', text: 'z', direct: true, receipt: true });
  assert.equal(r3.ok, false);
  // undefined = 没结论：照常往下走
  codex.exists = () => undefined;
  const r4 = await F.sendFor(ctx, { agent: 'claude', sid: A, cwd: space }, { to: 'codex:codex-sess-0998', text: 'w', direct: true, receipt: true });
  assert.notEqual(r4.reason && /找不到会话/.test(r4.reason), true);
});

test('7：isClaudeSession 的缓存——会话删除（forgetSession）时清掉那一条', () => {
  const S = 'dddddddd-0000-4000-8000-0000000000d1';
  F.isClaudeSession(ctx, S);
  assert.equal(F._claudeOwnCached(ctx.key, S), true, '读盘结论缓存住了');
  F.forgetSession(ctx, S);
  assert.equal(F._claudeOwnCached(ctx.key, S), false, '删除时清掉');
  void findGenBySession;
});
