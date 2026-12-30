// Codex 接入协作内核（第 3 期 S5b）：驱动写侧（spawn / deliver / stop / normalize）、会话工具经内核通用口开别家会话、
// pending 与补登、插话 / busy / 空闲唤醒、轮边界回调接内核（认领与崩溃只一次、D9 用户排队算真人发话）、「先问我」、
// 每轮 bridge.collab 与新线程的协作说明、老线程的老参数、来源标记与改口不碰信封；
// 12-13 管自己开的子会话：驱动 configure（侧车、在跑时 gen.nextConfig、唤醒沿用）、configure_session / stop_session 两个工具。
// 不起真 app-server：无头开轮走 deliver.mjs 的 _setRunnerForTest，插话 / 认领 / 发消息那条路照 hub.test.mjs、codex-turn-hooks.test.mjs
// 给本机 app-server 实例打桩。号池注册表、会话归属台账、协作数据都在临时目录。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-collab-write-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
mkdirSync(process.env.BRIDGE_DATA_ROOT, { recursive: true });
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const { _setRegistryFileForTest, registryDir } = await import('./pool/accounts.mjs');
_setRegistryFileForTest(path.join(tmp, 'pool', 'accounts.json'));
const { _resetOwnershipForTest, claimThread, forgetThread } = await import('./ownership.mjs');
const F = await import('@bridge/core/runtime/session-family.mjs');
const { registerCollabDriver } = await import('@bridge/core/collab/drivers.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('@bridge/core/collab/spaces.mjs');
const { messageBlock } = await import('@bridge/core/runtime/session-family/envelopes.mjs');
const { setQueueReplayer } = await import('@bridge/core/runtime/claude-queue.mjs');
const { tryStartGen, genFinish, clearCurrentGenIfMatches, findGenBySession } = await import('@bridge/core/runtime/gen.mjs');
const { pendingQuestions } = await import('@bridge/core/runtime/questions.mjs');
const { codexCollabDriver, _setCodexInstalledForTest, _resetCodexCollabCache } = await import('./collab.mjs');
const { RELAY_NOTE, _setRunnerForTest, sourceOf } = await import('./tools/deliver.mjs');
const { codexWording } = await import('./tools/wording.mjs');
const hub = await import('./tools/hub.mjs');
const tools = await import('./tools/index.mjs');
const { onCodexTurnStart, onCodexUserTurn } = await import('./tools/turn-hooks.mjs');
const { getAppServer } = await import('./runtime/instances.mjs');
const { codexGenKey } = await import('./agents/codex/gen.mjs');
const { runCodexChat } = await import('./agents/codex.mjs');
const { installAdopter, rememberOwner, forgetOwner, takeUserQueued, _resetUserQueuedForTest } = await import('./agents/codex/adopt.mjs');
const ops = await import('./threads/ops.mjs');
const codexHist = await import('./codex-history.mjs');
const codexProjects = await import('./codex-projects.mjs');
const { _resetCatalogForTest, _setCatalogForTest } = await import('./models/catalog.mjs');
const { busTap } = await import('@bridge/core/runtime/bus.mjs');

_setPluginStoreFile(path.join(tmp, 'no-plugin-store.json'));
after(() => { hub._clearHubCacheForTest(); _setRunnerForTest(null); _setCodexInstalledForTest(null); try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} });

const A = 'aaaaaaaa-0000-4000-8000-0000000000a1';        // Claude 父会话
const THREAD = '01a20999-0000-7000-8000-00000000cc01';   // 发起方 Codex 会话
const NEW_T = '01a20999-0000-7000-8000-00000000cc02';    // 新开的 Codex 会话
const IDLE_T = '01a20999-0000-7000-8000-00000000cc03';
const AGY_RE = /^agy-sess-[0-9]{4}$/;

let n = 0, ctx, dir, work, space, replays;
const server = getAppServer('local');

function mkCtx() {
  dir = mkdtempSync(path.join(tmp, 'case-'));
  work = path.join(dir, 'work');
  space = path.join(dir, 'space');
  mkdirSync(work, { recursive: true });
  mkdirSync(space, { recursive: true });
  return {
    kind: 'admin', key: 'cw' + (++n), user: null, sandbox: false, shell: false, agents: ['claude', 'agy', 'codex'], allowCodex: true,
    cwd: work, configDir: path.join(dir, 'claude-config'), dataDir: dir, uploads: path.join(dir, 'up'),
    codexHist: path.join(dir, 'hist'), codexProjects: path.join(dir, 'codex-projects.json'), claudeProjects: path.join(dir, 'claude-projects.json'),
  };
}
function openSpace(cwd, { askFirst = false } = {}) {
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: cwd, since: 1, askFirst, agents: null, memoryDir: '', limits: null }] }));
  _clearSpacesCache();
}
// 这个身份名下的一个 Codex 会话（sidecar + 归属台账），项目 = dirPath
function ownThread(id, dirPath, title = '测试') {
  const p = codexProjects.createProject(ctx.codexProjects, ctx, { path: dirPath });
  codexHist.ensureConversation(id, ctx.codexHist, { projectId: p.id, projectName: p.name, titleHint: title });
  claimThread(ctx, id, 'local');
  return p;
}
function codexGen(over = {}) {
  return {
    agent: 'codex', sessionId: THREAD, turnId: 'turn-1', ctxKey: ctx.key, cwd: work, approvalPolicy: 'never',
    events: [], subscribers: new Set(), abort: new AbortController(), done: false, startedAt: Date.now(), ...over,
  };
}
function liveCodex(over = {}) {
  const g = codexGen(over);
  assert.equal(tryStartGen(codexGenKey(ctx.key), g, { singleSession: true }).ok, true);
  return g;
}
const endGen = (g) => { genFinish(g); clearCurrentGenIfMatches(codexGenKey(ctx.key), g); };
const textOf = (r) => r.result.contentItems.filter((x) => x.type === 'inputText').map((x) => x.text).join('\n');
const call = (ns, t, args = {}, over = {}) => ({ id: ++n, method: 'item/tool/call', params: { threadId: THREAD, turnId: 'turn-1', callId: 'c' + n, namespace: ns, tool: t, arguments: args, ...over } });
const waitFor = async (pred, ms = 3000) => { const until = Date.now() + ms; while (!pred()) { if (Date.now() > until) throw new Error('等待超时'); await new Promise((r) => setTimeout(r, 5)); } };
const BG = '背景：这是一段足够长的背景说明，交代整体目标、已经定下的事和约束，以及这一块在整件事里的位置，至少八十个字符才算数。'.repeat(2);

// 内存假 agy 驱动（登记进核心表：spawnTargets 与内核都认它）
function fakeAgy() {
  const sessions = new Map();
  let k = 0;
  const d = {
    agent: 'agy', label: 'Antigravity', hint: '适合 UI 活', live: () => [], projects: () => [],
    caps: { steer: true, stop: true, ownInbox: false, idRe: AGY_RE }, available: () => true, pending: false, spawned: [], sessions,
    state: (c, sid) => (sessions.get(sid)?.working ? 'working' : 'idle'),
    title: (c, sid) => sessions.get(sid)?.title || '', report: () => '', sessionCwd: (c, sid) => sessions.get(sid)?.cwd || '',
    normalize: (c, { model, effort }) => ({ model, effort }),
    async spawn(c, req) {
      d.spawned.push(req);
      const id = `agy-sess-${String(++k).padStart(4, '0')}`;
      sessions.set(id, { working: true, cwd: req.cwd, title: req.title });
      if (d.pending) { setTimeout(() => req.onSession(id), 30); return { ok: true, id: null, pending: true }; }
      req.onSession(id);
      return { ok: true, id };
    },
    async deliver() { return { ok: true, how: 'woke' }; },
  };
  return d;
}

let agy, offAgy;
beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  // 归属台账是号池目录里的一个文件：每个用例换一个身份，同一个线程 id 要重新登记
  rmSync(path.join(tmp, 'pool', 'threads.json'), { force: true });
  _resetOwnershipForTest();
  _resetCodexCollabCache();
  _resetUserQueuedForTest();
  _setCodexInstalledForTest(true);
  _setRunnerForTest(null);
  hub._clearHubCacheForTest();
  ctx = mkCtx();
  // 每个用例一份号池注册表与归属台账（同一个线程 id 在不同用例里属不同身份）
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  if (offAgy) offAgy();
  agy = fakeAgy();
  offAgy = registerCollabDriver(agy);
  replays = [];
  // Claude 的重放口：登记一个在跑的 Claude gen（开 Claude 会话 = startTurn 认为开起来了）
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    tryStartGen(ctx.key, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  delete server.activeTurnId; delete server.request; delete server.runTurn; delete server.ensureStarted;
});

// ———————————————————— 驱动：能力、spawn ————————————————————

test('驱动：caps 声明 steer / stop；available 看 allowCodex 与装没装；normalize 认 Codex 的模型与档位', () => {
  const d = codexCollabDriver;
  assert.equal(d.caps.steer, true);
  assert.equal(d.caps.stop, true);
  assert.ok(d.caps.idRe.test(THREAD));
  for (const k of ['state', 'title', 'report', 'read', 'spawn', 'deliver', 'stop', 'normalize', 'available']) assert.equal(typeof d[k], 'function', k);
  assert.equal(d.available(ctx), true);
  assert.equal(d.available({ ...ctx, allowCodex: false }), false);
  _setCodexInstalledForTest(false);
  assert.equal(d.available(ctx), false);
  const ok = d.normalize(ctx, { model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(ok, { model: 'gpt-6.1-sol', effort: 'high' });
  const bad = d.normalize(ctx, { model: 'claude-opus-9', effort: 'turbo' });
  assert.equal(bad.model, undefined);
  assert.equal(bad.effort, undefined);
  assert.match(bad.note, /不是 Codex 认的模型/);
  assert.match(bad.note, /不是 Codex 的档位/);
});

// 无头跑一轮的替身：占 gen 槽、过 delay 毫秒后拿到线程 id（tid 为 null = 一直拿不到）、再过一会儿收尾
function fakeRunner({ tid = NEW_T, delay = 5, failMsg = '', reject = null } = {}) {
  const seen = [];
  _setRunnerForTest(async (o) => {
    seen.push(o);
    if (reject) throw reject;
    const g = codexGen({ sessionId: o.sessionId || null, family: o.family, userText: o.message });
    tryStartGen(codexGenKey(ctx.key), g, { singleSession: true });
    o.onGen?.(g);
    await new Promise((r) => setTimeout(r, delay));
    if (tid) { g.sessionId = tid; o.onSession?.(tid); }
    else if (failMsg) g.events.push({ type: 'error', message: failMsg });
    await new Promise((r) => setTimeout(r, 5));
    // 收尾的轮同真代码一样留在 gen 表里（KEEP_DONE_MS），投递口据此认出「开起来了」；每个用例换身份，互不影响
    genFinish(g);
  });
  return seen;
}

test('spawn：开在发起方目录（没有就建 Codex 项目），首条带 RELAY_NOTE，gen.family 原样挂上，拿到 id 就 onSession', async () => {
  const seen = fakeRunner();
  const ids = [];
  const family = { origin: { kind: 'spawn', from: [A] }, calls: ['call_0000abcd'] };
  const r = await codexCollabDriver.spawn(ctx, {
    callId: 'call_0000abcd', text: '<session-message from="x" kind="brief" nonce="n">做 mcp__bridge__call 的事</session-message>', title: '新活', cwd: work,
    parent: { agent: 'claude', sid: A, title: '父会话' }, family, ackMs: 2000, onSession: (id) => ids.push(id), onFail: () => assert.fail('不该失败'),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.id, NEW_T);
  assert.deepEqual(ids, [NEW_T]);
  assert.equal(seen[0].sessionId, null);
  assert.ok(seen[0].message.startsWith(RELAY_NOTE + '\n\n'));
  assert.match(seen[0].message, /bridge\.call/, '照 Claude 写的工具名改口');
  assert.equal(seen[0].family, family);
  assert.equal(seen[0].titleHint, '新活');
  assert.equal(seen[0].codexProject.path.toLowerCase(), path.resolve(work).toLowerCase());
  assert.match(seen[0].turnOrigin.detail, /来自 Claude 会话「父会话」/);
  assert.equal(r.project.path.toLowerCase(), path.resolve(work).toLowerCase());
});

test('spawn：约定时限内拿不到 id 回 pending，之后经 onSession 补登；一直拿不到就 onFail', async () => {
  fakeRunner({ delay: 80 });
  const ids = [];
  const r = await codexCollabDriver.spawn(ctx, { text: 'x', title: '慢', cwd: work, parent: { agent: 'claude', sid: A }, family: { origin: { kind: 'spawn', from: [A] } }, ackMs: 20, onSession: (id) => ids.push(id), onFail: () => assert.fail('不该失败') });
  assert.deepEqual([r.ok, r.id, r.pending], [true, null, true]);
  await waitFor(() => ids.length === 1);
  assert.equal(ids[0], NEW_T);

  fakeRunner({ tid: null, delay: 40, failMsg: 'Codex 调用失败：thread/start 出错' });
  const fails = [];
  const r2 = await codexCollabDriver.spawn(ctx, { text: 'x', title: '坏', cwd: work, parent: { agent: 'claude', sid: A }, ackMs: 10, onSession: () => assert.fail('不该补登'), onFail: (why) => fails.push(why) });
  assert.equal(r2.pending, true);
  await waitFor(() => fails.length === 1);
  assert.match(fails[0], /thread\/start 出错/);
});

test('spawn：时限内就失败回 { ok:false }；项目名认不出回 code:project', async () => {
  fakeRunner({ reject: Object.assign(new Error('成员没有共享号'), { status: 403 }) });
  const r = await codexCollabDriver.spawn(ctx, { text: 'x', title: 't', cwd: work, parent: { agent: 'claude', sid: A }, ackMs: 2000, onSession: () => {}, onFail: () => {} });
  assert.deepEqual([r.ok, r.code], [false, 'start']);
  assert.match(r.reason, /没有共享号/);
  const p = await codexCollabDriver.spawn(ctx, { text: 'x', title: 't', project: '不存在的项目', cwd: work, parent: { agent: 'claude', sid: A }, ackMs: 2000 });
  assert.deepEqual([p.ok, p.code], [false, 'project']);
  // 按名字认已有项目
  fakeRunner();
  ownThread(IDLE_T, space);
  const byName = await codexCollabDriver.spawn(ctx, { text: 'x', title: 't', project: path.basename(space), cwd: work, parent: { agent: 'claude', sid: A }, ackMs: 2000 });
  assert.equal(byName.ok, true);
  assert.equal(byName.project.path.toLowerCase(), path.resolve(space).toLowerCase());
});

// ———————————————————— 驱动：deliver / stop ————————————————————

function stubSteer({ fail = false } = {}) {
  const sent = [];
  server.activeTurnId = () => 'turn-1';
  server.request = async (method, params) => { sent.push({ method, params }); if (fail) throw new Error('turn already completing'); return {}; };
  return sent;
}

test('deliver：在跑插话 = inserted，from 并进 familyTouched、calls 并进 familyCalls，不给用户的轮补 gen.family；relay 事件带 source', async (t) => {
  ownThread(THREAD, work);
  const live = liveCodex();
  t.after(() => endGen(live));
  const sent = stubSteer();
  const env = messageBlock({ from: A, fromAgent: 'claude', toAgent: 'codex', fromName: 'boss', fromTitle: '总控', relation: 'parent', call: 'call_1234abcd', text: '加个测试' }, 'n0nce');
  const r = await codexCollabDriver.deliver(ctx, THREAD, env, { ifBusy: 'steer', from: [A], family: { origin: { kind: 'inbox', from: [A] }, calls: ['call_1234abcd'] } });
  assert.deepEqual(r, { ok: true, how: 'inserted' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'turn/steer');
  assert.ok(sent[0].params.input[0].text.startsWith(RELAY_NOTE));
  assert.ok(live.familyTouched.has(A));
  assert.ok(live.familyCalls.has('call_1234abcd'));
  assert.equal(live.family, undefined, '用户自己发起的轮不能被补上 gen.family');
  const ev = live.events.find((e) => e.type === 'relay');
  assert.deepEqual(ev.source, { agent: 'claude', sessionId: A, title: '总控', name: 'boss', relation: 'parent', callId: 'call_1234abcd', kind: 'message' });
});

test('deliver：插不进回 busy；ifBusy:queue 在跑时不插、不用 Codex 自己的排队，直接回 busy', async (t) => {
  ownThread(THREAD, work);
  const live = liveCodex();
  t.after(() => endGen(live));
  const sent = stubSteer({ fail: true });
  const r = await codexCollabDriver.deliver(ctx, THREAD, 'x', { ifBusy: 'steer', from: [A], family: { origin: { kind: 'inbox', from: [A] } } });
  assert.deepEqual([r.ok, r.busy], [false, true]);
  assert.equal(live.familyTouched, undefined, '没插进去就不记');
  const q = await codexCollabDriver.deliver(ctx, THREAD, 'x', { ifBusy: 'queue', from: [A], family: { origin: { kind: 'message', from: [A] } } });
  assert.deepEqual([q.ok, q.busy], [false, true]);
  assert.equal(sent.length, 1, 'queue 不发 turn/steer');
  assert.ok(!sent.some((s) => String(s.method).startsWith('thread/queue')), '不用 Codex 的排队');
});

test('deliver：空闲就无头开一轮 = woke，gen.family 原样挂上，发起端写清来自谁', async () => {
  ownThread(IDLE_T, work);
  const seen = fakeRunner({ tid: IDLE_T });
  const family = { origin: { kind: 'inbox', from: [A] }, calls: ['call_5678abcd'] };
  const env = messageBlock({ from: A, fromAgent: 'claude', toAgent: 'codex', fromTitle: '总控', relation: 'parent', call: 'call_5678abcd', text: '醒醒' }, 'n0nce');
  const r = await codexCollabDriver.deliver(ctx, IDLE_T, env, { ifBusy: 'steer', from: [A], family });
  assert.deepEqual(r, { ok: true, how: 'woke' });
  assert.equal(seen[0].sessionId, IDLE_T);
  assert.equal(seen[0].family, family);
  assert.match(seen[0].turnOrigin.detail, /来自 Claude 会话「总控」/);
  assert.equal(seen[0].turnOrigin.source.callId, 'call_5678abcd');
});

test('deliver：ifBusy:queue 遇到空闲会话 = 直接无头开一轮（woke）', async () => {
  ownThread(IDLE_T, work);
  const seen = fakeRunner({ tid: IDLE_T });
  const r = await codexCollabDriver.deliver(ctx, IDLE_T, '排在后面的一条', { ifBusy: 'queue', from: [A], family: { origin: { kind: 'message', from: [A] } } });
  assert.deepEqual(r, { ok: true, how: 'woke' });
  assert.equal(seen.length, 1);
});

test('stop / state / read：在跑的轮 abort；没在跑回 wasRunning:false', async (t) => {
  ownThread(THREAD, work);
  assert.equal(codexCollabDriver.state(ctx, THREAD), 'idle');
  const live = liveCodex();
  t.after(() => endGen(live));
  assert.equal(codexCollabDriver.state(ctx, THREAD), 'working');
  const r = await codexCollabDriver.read(ctx, THREAD, { limit: 5 });
  assert.equal(r.running, true);
  assert.deepEqual(await codexCollabDriver.stop(ctx, THREAD), { ok: true, wasRunning: true });
  assert.equal(live.abort.signal.aborted, true);
  assert.deepEqual(await codexCollabDriver.stop(ctx, IDLE_T), { ok: true, wasRunning: false });
});

// ———————————————————— 会话工具（经工具中枢调） ————————————————————

test('start_session agent:"agy"：经内核开别家会话（假驱动），登记链接、记调用，结果带 Antigravity 与调用号', async () => {
  ownThread(THREAD, work);
  const gen = codexGen();
  const r = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: '画界面', prompt: '做个按钮', background: BG, agent: 'agy', effort: 'high' }));
  assert.equal(r.result.success, true, textOf(r));
  const text = textOf(r);
  assert.match(text, /已开出 Antigravity 会话「画界面」/);
  assert.match(text, /call_[0-9a-f]{8}/);
  assert.match(text, /bridge_sessions\.send_message/, '工具名是 Codex 这边的');
  const req = agy.spawned[0];
  assert.equal(req.parent.agent, 'codex');
  assert.equal(req.parent.sid, THREAD);
  assert.equal(req.cwd, work);
  assert.equal(req.effort, 'high');
  assert.match(req.text, /agent="codex"/);
  const id = [...agy.sessions.keys()][0];
  const link = F.familyLink(ctx, id);
  assert.equal(link.parent, THREAD);
  assert.equal(link.agent, 'agy');
  assert.equal(link.parentAgent, 'codex');
});

test('start_session pending：先把 call_xxx 交给模型、说清怎么指代；之后 onSession 补登', async () => {
  ownThread(THREAD, work);
  agy.pending = true;
  const gen = codexGen();
  const r = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: '慢慢开', prompt: '做', background: BG, agent: 'agy' }));
  const text = textOf(r);
  assert.equal(r.result.success, true, text);
  const m = /调用号 (call_[0-9a-f]{8}) 指代它/.exec(text);
  assert.ok(m, text);
  await waitFor(() => agy.sessions.size === 1 && F.familyLink(ctx, [...agy.sessions.keys()][0]));
  const link = F.familyLink(ctx, [...agy.sessions.keys()][0]);
  assert.equal(link.call, m[1]);
});

test('老线程按老参数（没有 agent / effort）调进来：照常开 Claude 子会话，结果形状不变', async () => {
  ownThread(THREAD, work);
  const gen = codexGen();
  const r = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: '老活', prompt: '做', background: BG, model: 'gpt-x' }));
  const text = textOf(r);
  assert.equal(r.result.success, true, text);
  assert.match(text, /^已开出 Claude 会话「老活」（id: [0-9a-f-]{36}，name: /);
  assert.match(text, /用户能在 Claude 分页的侧栏里点开它/);
  assert.match(text, /model「gpt-x」不是 Claude 认的模型/);
  assert.equal(replays.length, 1);
  const child = replays[0].family.newSessionId;
  const link = F.familyLink(ctx, child);
  assert.equal(link.parent, THREAD);
  assert.equal(link.parentAgent, 'codex');
  assert.equal(link.agent, undefined, 'Claude 子会话的链接不带 agent');
  assert.equal(agy.spawned.length, 0);
});

test('12-13 转来的轮（汇报 / 会话间消息叫醒）：「直接开始」档照开；「先问我」档照旧不开', async () => {
  const { setClaudeSettings, _resetClaudeSettingsCache } = await import('@bridge/core/runtime/claude-settings.mjs');
  ownThread(THREAD, work);
  const relay = () => codexGen({ userText: RELAY_NOTE + '\n\n<note>组员交回来了</note>' });
  let gen = relay();
  const no = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: '派下一件', prompt: '做', background: BG, agent: 'agy' }));
  assert.match(textOf(no), /这一轮是 bridge 转来的消息/);
  assert.equal(agy.spawned.length, 0);
  // 这一项只给有命令行的身份：写的时候临时打开 shell，写完还原（会话工具读设置时不看 shell）
  ctx.shell = true;
  setClaudeSettings(ctx, { newSessionPolicy: 'direct' });
  ctx.shell = false;
  _resetClaudeSettingsCache?.();
  hub._clearHubCacheForTest();
  gen = relay();
  const yes = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: '派下一件', prompt: '做', background: BG, agent: 'agy', initiation: 'own_initiative' }));
  assert.equal(yes.result.success, true, textOf(yes));
  assert.match(textOf(yes), /已开出 Antigravity 会话「派下一件」/);
  assert.equal(agy.spawned.length, 1);
});

test('agent 枚举来自 spawnTargets；不能用的那家被参数表挡住', async () => {
  const spec = await hub.namespaceSpec(hub.allGroups(ctx).find((g) => g.key === 'sessions'), ctx, work);
  const start = spec.tools.find((t) => t.name === 'start_session');
  assert.ok(start.inputSchema.properties.agent.enum.includes('claude'));
  assert.ok(start.inputSchema.properties.agent.enum.includes('agy'));
  assert.match(start.inputSchema.properties.agent.description, /Antigravity/);
  assert.ok(start.inputSchema.properties.effort);
  ownThread(THREAD, work);
  const gen = codexGen();
  const r = await hub.callHandler(ctx, () => gen)(call('bridge_sessions', 'start_session', { title: 't', prompt: 'p', background: BG, agent: 'dimensio' }));
  assert.equal(r.result.success, false);
  assert.equal(agy.spawned.length, 0);
});

test('send_message / list_sessions / read_session 走内核通用口：发给 agy 子会话、列出来带家名', async () => {
  ownThread(THREAD, work);
  const gen = codexGen();
  const h = hub.callHandler(ctx, () => gen);
  await h(call('bridge_sessions', 'start_session', { title: '画界面', prompt: '做', background: BG, agent: 'agy', name: 'ui' }));
  const id = [...agy.sessions.keys()][0];
  agy.sessions.get(id).working = false;
  const s = await h(call('bridge_sessions', 'send_message', { to: 'ui', message: '再加个暗色' }));
  assert.equal(s.result.success, true, textOf(s));
  assert.match(textOf(s), /唤醒|插进|收件箱/);
  assert.ok(gen.familySent?.has(id), '记下这一轮主动给谁发过消息（对方收尾时不补回执）');
  const l = await h(call('bridge_sessions', 'list_sessions', {}));
  assert.match(textOf(l), /\[child，Antigravity\] 画界面 — id: agy-sess-0001，name: ui/);
  const rd = await h(call('bridge_sessions', 'read_session', { to: 'ui' }));
  assert.equal(rd.result.success, true);
});

// ———————————————————— 「先问我」 ————————————————————

async function answerCard(gen, value) {
  await waitFor(() => gen.events.some((e) => e.type === 'perm_request'));
  const card = gen.events.find((e) => e.type === 'perm_request');
  pendingQuestions.get(card.qid).settle(value);
  return card;
}

test('先问我：协作空间开着 askFirst 时 start_session / send_message / bridge.call chat.send 先弹卡（策略 never 也问、不给始终允许）', async () => {
  ownThread(THREAD, space);
  openSpace(space, { askFirst: true });
  const gen = codexGen({ cwd: space, approvalPolicy: 'never' });
  const h = hub.callHandler(ctx, () => gen);
  const p = h(call('bridge_sessions', 'start_session', { title: 't', prompt: 'p', background: BG, agent: 'agy' }));
  const card = await answerCard(gen, { decision: 'deny' });
  assert.equal(card.canAlways, false);
  const r = await p;
  assert.equal(r.result.success, false);
  assert.match(textOf(r), /没有批准/);
  assert.equal(agy.spawned.length, 0);
  // 点了「始终允许」也只算这一次：下一次照样问
  gen.events.length = 0;
  const p2 = h(call('bridge_sessions', 'send_message', { to: 'nobody', message: 'hi' }));
  await answerCard(gen, { decision: 'always' });
  await p2;
  gen.events.length = 0;
  const p3 = h(call('bridge_sessions', 'send_message', { to: 'nobody', message: 'hi' }));
  await answerCard(gen, { decision: 'deny' });
  assert.match(textOf(await p3), /没有批准/);
  gen.events.length = 0;
  const p4 = h(call('bridge', 'call', { op: 'chat.send', args: { message: 'x' } }));
  await answerCard(gen, { decision: 'deny' });
  assert.match(textOf(await p4), /没有批准/);
});

test('先问我：协作空间外（或 askFirst 关着）会话工具照旧免卡', async () => {
  ownThread(THREAD, work);
  const gen = codexGen({ approvalPolicy: 'on-request' });
  const h = hub.callHandler(ctx, () => gen);
  const r = await h(call('bridge_sessions', 'start_session', { title: 't', prompt: 'p', background: BG, agent: 'agy' }));
  assert.equal(r.result.success, true, textOf(r));
  assert.equal(gen.events.filter((e) => e.type === 'perm_request').length, 0);
  openSpace(work, { askFirst: false });
  const r2 = await h(call('bridge_sessions', 'send_message', { to: 'nobody', message: 'hi' }));
  assert.doesNotMatch(textOf(r2), /没有批准/);
  assert.equal(gen.events.filter((e) => e.type === 'perm_request').length, 0);
});

// ———————————————————— 协作说明：新线程与每一轮 ————————————————————

test('每轮 bridge.collab：协作空间里给（≤600 字，对老线程同样生效）；空间外没有；被唤醒的轮说清是谁派来的', () => {
  const g = codexGen({ cwd: space });
  assert.equal(tools.turnContext(ctx, g, hub.TOOLING)?.['bridge.collab'], undefined);
  openSpace(space);
  const c = tools.turnContext(ctx, g, hub.TOOLING);
  const v = c['bridge.collab'].value;
  assert.ok(v.length <= 600, String(v.length));
  assert.match(v, /bridge_sessions\.start_session/);
  const woke = tools.turnContext(ctx, codexGen({ cwd: space, family: { origin: { kind: 'inbox', from: [A] } } }), hub.TOOLING);
  assert.match(woke['bridge.collab'].value, /别的会话的汇报或消息唤醒的/);
  assert.equal(tools.turnContext(ctx, codexGen({ cwd: work }), hub.TOOLING)?.['bridge.collab'], undefined);
});

test('新线程的 developerInstructions 末尾拼协作说明（空间外不拼）', async () => {
  const outside = await hub.threadSpec(ctx, { cwd: work });
  assert.doesNotMatch(outside.instructions, /跨 agent 协作/);
  openSpace(space);
  hub._clearHubCacheForTest();
  const inside = await hub.threadSpec(ctx, { cwd: space });
  assert.match(inside.instructions, /【跨 agent 协作】/);
  // 说明的文字只有一个来源（src/collab/instructions.mjs），这里不钉具体措辞：末尾就是 collabBrief 给 Codex 的那一段
  const { collabBrief } = await import('../../../src/collab/instructions.mjs');
  const brief = collabBrief(ctx, { agent: 'codex', cwd: space }).trimEnd();
  assert.ok(brief.length > 0 && inside.instructions.trimEnd().endsWith(brief), '协作说明在末尾');
  assert.doesNotMatch(inside.instructions, /mcp__sessions__/);
});

// ———————————————————— 来源标记与改口 ————————————————————

test('RELAY_NOTE 逐字不变；codexWording 不改写信封属性；sourceOf 认回执与汇报', () => {
  assert.equal(RELAY_NOTE, '（这条由 bridge 自动转来，不是用户本人发的。）');
  const env = messageBlock({ from: A, fromAgent: 'agy', toAgent: 'codex', fromName: 'ui-1', fromTitle: '画界面 <x>', relation: 'sibling', call: 'call_00ff00ff', brief: true, text: '用 mcp__bridge__call 调' }, 'abcdef123456');
  const head = env.split('\n')[0];
  assert.equal(codexWording(head), head, '信封属性一个字都不动');
  assert.match(codexWording(env), /用 bridge\.call 调/, '正文照常改口');
  assert.equal(sourceOf(env).kind, 'brief');
  assert.equal(sourceOf(env).agent, 'agy');
  assert.equal(sourceOf('<side-sessions-event>\n…\n<note from="x" name="" title="t" status="done" agent="claude" call="call_00ff00ff" receipt="1" nonce="n">hi</note>').kind, 'receipt');
  assert.equal(sourceOf('<side-sessions-event>\n<note from="x" name="" title="t" status="done" nonce="n">hi</note>').kind, 'report');
  assert.equal(sourceOf('<ci-monitor-event>…'), null);
});

// ———————————————————— 轮边界回调接内核 ————————————————————

function fakeRes() {
  const res = { events: [], writableEnded: false, on() {}, once() {}, off() {}, removeListener() {}, emit() {} };
  res.writeHead = () => {};
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = () => { res.writableEnded = true; };
  return res;
}

test('崩溃的轮：内核收工回调只一次（Codex 子会话给 Claude 父会话的汇报只一条，status=failed）', async () => {
  const family = { origin: { kind: 'spawn', from: [A] }, calls: [] };
  F.addLink(ctx, NEW_T, { parent: A, parentTitle: '父', title: '子', name: 'kid', kind: 'fresh', agent: 'codex' });
  server.ensureStarted = async () => {};
  server.runTurn = async (o) => { o.onSession(NEW_T); return null; };   // 收尾时读字段抛错 → 崩溃分支
  await runCodexChat(null, null, {
    message: RELAY_NOTE + '\n\n活', sessionId: null, codexModel: 'gpt-test', codexEffort: 'medium', family,
    codexProject: { id: 'p1', name: '项目', path: work }, attachments: [], attachmentMeta: [], ctx,
  });
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 1, JSON.stringify(box));
  assert.equal(box[0].status, 'failed');
  assert.equal(box[0].fromAgent, 'codex');
});

// 假 app-server：只有认领用到的 adoptTurn；回调由测试手动推
function fakeAdoptServer(result) {
  const s = { adopted: [] };
  s.adoptTurn = (threadId, turnId, handlers) => { s.adopted.push({ threadId, turnId, handlers }); return result; };
  installAdopter(s);
  return s;
}
const userMsg = (text) => ({ item: { type: 'userMessage', content: [{ type: 'text', text }] } });

test('认领的轮（目标续跑）：收工回调只一次，不算真人发话（父会话不收「用户插手」通报）', async (t) => {
  F.addLink(ctx, NEW_T, { parent: A, parentTitle: '父', title: '子', name: 'kid', kind: 'fresh', agent: 'codex' });
  rememberOwner(NEW_T, { ctx, histDir: ctx.codexHist, project: null, cwd: work, approvalPolicy: 'never', sandbox: 'read-only', accountId: 'local', home: work });
  t.after(() => forgetOwner(NEW_T));
  const users = [];
  const off = onCodexUserTurn((c, g) => { if (c.key === ctx.key) users.push(g); });
  t.after(off);
  let finish;
  const s = fakeAdoptServer(new Promise((r) => { finish = r; }));
  s.onUnsolicitedTurn(NEW_T, { id: 'turn-a' });
  await waitFor(() => findGenBySession(codexGenKey(ctx.key), NEW_T));
  s.adopted[0].handlers.onNotification('item/started', userMsg('继续推进目标'));
  finish({ text: '推进了一步', status: 'completed', isError: false, errorMsg: '', usage: null });
  await waitFor(() => findGenBySession(codexGenKey(ctx.key), NEW_T)?.done);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(users.length, 0);
  assert.equal(F._inbox(ctx.key, A).length, 0, '自动续跑的轮不给父会话发通报');
});

test('D9：用户在 Codex 里排队的那条开出来的轮算真人发话（开工后认出补一次回调；父会话收到「用户插手」通报）', async (t) => {
  F.addLink(ctx, NEW_T, { parent: A, parentTitle: '父', title: '子', name: 'kid', kind: 'fresh', agent: 'codex' });
  ownThread(NEW_T, work);
  rememberOwner(NEW_T, { ctx, histDir: ctx.codexHist, project: null, cwd: work, approvalPolicy: 'never', sandbox: 'read-only', accountId: 'local', home: work });
  t.after(() => forgetOwner(NEW_T));
  // 用户本人排一条（路由认出不是内部请求 → human:true）；agent 代排的不算
  server.activeTurnId = () => 'turn-x';
  server.request = async () => ({});
  server.loadedThreads?.add?.(NEW_T);
  await ops.queueAdd(ctx, { session: NEW_T, text: '顺便把 README 也改了' }, { human: true });
  await ops.queueAdd(ctx, { session: NEW_T, text: 'agent 排的' }, { human: false });
  assert.equal(takeUserQueued(NEW_T, 'agent 排的'), false);
  const users = [];
  const starts = [];
  const offU = onCodexUserTurn((c, g) => { if (c.key === ctx.key) users.push(g); });
  const offS = onCodexTurnStart((c, g, info) => { if (c.key === ctx.key) starts.push(info); });
  t.after(() => { offU(); offS(); });
  let finish;
  const s = fakeAdoptServer(new Promise((r) => { finish = r; }));
  s.onUnsolicitedTurn(NEW_T, { id: 'turn-q' });
  await waitFor(() => starts.length === 1);
  assert.equal(starts[0].relay, true, '开工时还不知道，先按自动轮');
  s.adopted[0].handlers.onNotification('item/started', userMsg('顺便把  README 也改了'));
  assert.equal(users.length, 1, '认出后补一次真人发话');
  const gen = users[0];
  assert.equal(gen.family, undefined, '去掉 auto 标记');
  finish({ text: '改好了', status: 'completed', isError: false, errorMsg: '', usage: null });
  await waitFor(() => gen.done);
  await new Promise((r) => setTimeout(r, 30));
  const box = F._inbox(ctx.key, A);
  assert.equal(box.length, 1, JSON.stringify(box));
  assert.equal(box[0].driver, 'user');
  assert.equal(box[0].quiet, true);
});

test('D9：排队的那条在认领开工前就读到了 → 直接按真人开工（只一次开工回调，relay=false）', async (t) => {
  rememberOwner(NEW_T, { ctx, histDir: ctx.codexHist, project: null, cwd: work, approvalPolicy: 'never', sandbox: 'read-only', accountId: 'local', home: work });
  t.after(() => forgetOwner(NEW_T));
  ownThread(NEW_T, work);
  server.activeTurnId = () => 'turn-x';
  server.request = async () => ({});
  server.loadedThreads?.add?.(NEW_T);
  await ops.queueAdd(ctx, { session: NEW_T, text: '早到的那条' }, { human: true });
  const starts = [];
  const users = [];
  const offS = onCodexTurnStart((c, g, info) => { if (c.key === ctx.key) starts.push(info); });
  const offU = onCodexUserTurn((c, g) => { if (c.key === ctx.key) users.push(g); });
  t.after(() => { offS(); offU(); });
  // 上一轮还没收完（同会话占着槽）：认领要等它，期间到的通知先攒着（early），开 gen 时先回放、再开工
  let settlePrev;
  const prev = codexGen({ sessionId: NEW_T, settled: new Promise((r) => { settlePrev = r; }) });
  assert.equal(tryStartGen(codexGenKey(ctx.key), prev, { singleSession: true }).ok, true);
  let finish;
  const s = fakeAdoptServer(new Promise((r) => { finish = r; }));
  s.onUnsolicitedTurn(NEW_T, { id: 'turn-e' });
  s.adopted[0].handlers.onNotification('item/started', userMsg('早到的那条'));
  assert.equal(starts.length, 0, '上一轮没收完之前不开工');
  genFinish(prev);
  settlePrev();
  await waitFor(() => starts.length === 1);
  assert.equal(starts[0].relay, false);
  assert.equal(users.length, 0, '开工前认出的不另补');
  finish({ text: 'ok', status: 'completed', isError: false, errorMsg: '', usage: null });
  await new Promise((r) => setTimeout(r, 30));
});

test('用户插话写 userTouched；agent 经内部请求代插的不写', async (t) => {
  ownThread(THREAD, work);
  const live = liveCodex();
  t.after(() => endGen(live));
  stubSteer();
  await ops.steer(ctx, { session: THREAD, text: '代插' }, { human: false });
  assert.equal(live.userTouched, undefined);
  await ops.steer(ctx, { session: THREAD, text: '我自己插一句' }, { human: true });
  assert.equal(live.userTouched, true);
});

test('集成修补 E5：relayText = RELAY_NOTE + 空行 + 措辞改写（spawn 与 chat.send 新开会话共用），不改写信封属性', () => {
  const env = messageBlock({ from: 'aaaaaaaa-0000-4000-8000-000000000001', fromName: 'n', fromTitle: 't', relation: 'linked', text: '用 mcp__sessions__send_message 回我', call: 'call_0000000a', fromAgent: 'claude' }, 'abcdef012345', 'codex');
  const out = codexCollabDriver.relayText(env);
  assert.equal(out, `${RELAY_NOTE}\n\n${codexWording(env)}`);
  assert.ok(out.includes('call="call_0000000a"'));
});

// ———————————————————— D9 排队记录：改写 / 删除时清掉旧记录 ————————————————————

// 本机 app-server 打桩：队列按 method 回，返回照 app-server v2 协议的真形状（codex-cli 0.173.0-alpha.4.1 核实）：
//   add / update → { queuedSubmission: QueuedSubmission }；list → { data: QueuedSubmission[], nextCursor }。
// addId：add 回的排队项 id（不给就现编一个）；addId === false = 返回认不出（走兜底）；list 可以设成抛错
let subN = 0;
const submission = (id, input, clientUserMessageId = 'cum-' + (++subN)) => ({ id, input, clientUserMessageId, responsesapiClientMetadata: null });
const queued = (id, text) => submission(id, [{ type: 'text', text, text_elements: [] }]);
function stubQueue({ addId = null, list = [], listFails = false } = {}) {
  const sent = [];
  server.activeTurnId = () => 'turn-x';
  server.loadedThreads?.add?.(NEW_T);
  server.request = async (method, params) => {
    sent.push({ method, params });
    if (method === 'thread/queue/add') return addId === false ? {} : { queuedSubmission: submission(addId || 'q-auto-' + (++subN), params.input, params.clientUserMessageId) };
    if (method === 'thread/queue/update') return { queuedSubmission: submission(params.queuedSubmissionId, params.input) };
    if (method === 'thread/queue/list') { if (listFails) throw new Error('list 超时'); return { data: list, nextCursor: null }; }
    return {};
  };
  return sent;
}

test('D9 记录：用户改写排队项（add 回了 id）→ 旧正文的记录清掉、新正文记上；删除同样清掉，不多发请求', async () => {
  ownThread(NEW_T, work);
  const sent = stubQueue({ addId: 'q1' });
  await ops.queueAdd(ctx, { session: NEW_T, text: '旧的那句' }, { human: true });
  await ops.queueUpdate(ctx, { session: NEW_T, id: 'q1', text: '改过的那句' }, { human: true });
  assert.ok(!sent.some((s) => s.method === 'thread/queue/list'), '按 id 记过的不用再查队列');
  assert.equal(takeUserQueued(NEW_T, '旧的那句'), false, '旧正文不再算真人');
  await ops.queueDelete(ctx, { session: NEW_T, id: 'q1' });
  assert.equal(takeUserQueued(NEW_T, '改过的那句'), false, '删掉的那条不再算真人');
});

test('D9 记录：要改删的 id 没记过（add 的返回认不出）时，改删前查一次队列拿旧正文再清；agent 代改的新正文不记', async () => {
  ownThread(NEW_T, work);
  stubQueue({ addId: false, list: [queued('q2', '没 id 的那句')] });
  await ops.queueAdd(ctx, { session: NEW_T, text: '没 id 的那句' }, { human: true });
  await ops.queueUpdate(ctx, { session: NEW_T, id: 'q2', text: 'agent 改的' }, { human: false });
  assert.equal(takeUserQueued(NEW_T, '没 id 的那句'), false);
  assert.equal(takeUserQueued(NEW_T, 'agent 改的'), false);
  // add 回了别的 id（q-auto-*），要删的 q3 没按 id 记过：同样查队列按旧正文清
  stubQueue({ list: [queued('q3', '要删的')] });
  await ops.queueAdd(ctx, { session: NEW_T, text: '要删的' }, { human: true });
  await ops.queueAdd(ctx, { session: NEW_T, text: '留着的' }, { human: true });
  await ops.queueDelete(ctx, { session: NEW_T, id: 'q3' });
  assert.equal(takeUserQueued(NEW_T, '要删的'), false);
  assert.equal(takeUserQueued(NEW_T, '留着的'), true, '别的记录不受影响');
});

test('D9 记录：查队列失败不影响删除 / 改写本身，记录照旧留着', async () => {
  ownThread(NEW_T, work);
  const sent = stubQueue({ listFails: true });
  await ops.queueAdd(ctx, { session: NEW_T, text: '查不到的那句' }, { human: true });
  assert.deepEqual(await ops.queueDelete(ctx, { session: NEW_T, id: 'q9' }), { ok: true });
  assert.ok(sent.some((s) => s.method === 'thread/queue/delete'), '删除照常发出');
  assert.deepEqual(await ops.queueUpdate(ctx, { session: NEW_T, id: 'q9', text: '新' }, { human: false }), { ok: true });
  assert.equal(takeUserQueued(NEW_T, '查不到的那句'), true, '查不到旧正文就留着');
});

test('D9 记录：这个线程没有用户排队的记录时，改删不去查队列', async () => {
  ownThread(NEW_T, work);
  const sent = stubQueue();
  await ops.queueDelete(ctx, { session: NEW_T, id: 'q7' });
  await ops.queueUpdate(ctx, { session: NEW_T, id: 'q7', text: 'x' }, { human: false });
  assert.ok(!sent.some((s) => s.method === 'thread/queue/list'));
});

test('约定 ①（整分支审查 K1）：exists——这个身份名下的线程为 true，别的 / 不存在的为 false', () => {
  const id = 'aaaa0000-0000-4000-8000-0000000e0001';
  assert.equal(codexCollabDriver.exists(ctx, id), false, '还没有这个线程');
  ownThread(id, work);
  assert.equal(codexCollabDriver.exists(ctx, id), true);
  assert.equal(codexCollabDriver.exists({ ...ctx, key: 'u:someone-else', kind: 'user' }, id), false, '别人的线程');
  assert.equal(codexCollabDriver.exists(ctx, 'not-a-uuid'), false);
});

// ———————————————————— 12-13 管自己开的子会话：驱动 configure ————————————————————

const metaOf = (id) => codexHist.readThreadMeta(id, ctx.codexHist) || {};
function tapBus() {
  const seen = [];
  const off = busTap((key, ev) => { if (key === ctx.key && ev?.type === 'codex.config') seen.push(ev); });
  return { seen, off };
}

test('驱动 configure：空闲线程写进侧车、发总线 codex.config、回 next；只改给了的键；default 回默认；换模型时原档位新模型不认就回它的默认档', async (t) => {
  _resetCatalogForTest();   // 静态表：gpt-6-luna 没有 ultra，默认 gpt-6.2-sol / medium
  const bus = tapBus();
  t.after(bus.off);
  ownThread(THREAD, work);
  codexHist.updateThreadMeta(THREAD, ctx.codexHist, { model: 'gpt-6.2-sol', effort: 'ultra', serviceTier: 'fast' });
  const r = await codexCollabDriver.configure(ctx, THREAD, { model: 'gpt-6-luna' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.applied, 'next');
  assert.equal(r.model, 'gpt-6-luna');
  assert.equal(r.effort, 'medium');
  assert.match(r.note, /原来的推理强度「ultra」gpt-6-luna 不认，改回它的默认档 medium/);
  assert.deepEqual([metaOf(THREAD).model, metaOf(THREAD).effort, metaOf(THREAD).serviceTier], ['gpt-6-luna', 'medium', 'fast'], '速度档不动');
  assert.deepEqual(bus.seen.at(-1), { type: 'codex.config', sessionId: THREAD, model: 'gpt-6-luna', effort: 'medium' });

  const e = await codexCollabDriver.configure(ctx, THREAD, { effort: 'high' });
  assert.equal(e.ok, true, JSON.stringify(e));
  assert.equal(e.model, undefined, '没给模型：不回、不改');
  assert.equal(e.effort, 'high');
  assert.equal(e.note, undefined);
  assert.deepEqual([metaOf(THREAD).model, metaOf(THREAD).effort], ['gpt-6-luna', 'high']);
  assert.deepEqual(bus.seen.at(-1), { type: 'codex.config', sessionId: THREAD, effort: 'high' });

  const d = await codexCollabDriver.configure(ctx, THREAD, { model: null, effort: null });
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.deepEqual([d.model, d.effort], ['gpt-6.2-sol', 'medium'], '回默认 = 这个号上的默认模型与档位（按 runCodexChat 同样夹紧）');
  assert.deepEqual([metaOf(THREAD).model, metaOf(THREAD).effort], ['gpt-6.2-sol', 'medium']);
});

test('驱动 configure 拒绝（什么都没改）：档位这个模型没有、号的目录里没有的模型、不是自己的线程、什么都没给', async (t) => {
  _resetCatalogForTest();
  t.after(() => _resetCatalogForTest());
  ownThread(THREAD, work);
  codexHist.updateThreadMeta(THREAD, ctx.codexHist, { model: 'gpt-6.2-sol', effort: 'high' });
  const before = JSON.stringify(metaOf(THREAD));
  const noTier = await codexCollabDriver.configure(ctx, THREAD, { model: 'gpt-6-luna', effort: 'ultra' });
  assert.equal(noTier.ok, false);
  assert.match(noTier.reason, /模型 gpt-6-luna 没有「ultra」这一档（可选：low \/ medium \/ high \/ xhigh \/ max）/);
  const odd = await codexCollabDriver.configure(ctx, THREAD, { model: 'svc/whatever' });
  assert.equal(odd.ok, false);
  assert.match(odd.reason, /所在的号没有模型「svc\/whatever」/);
  assert.equal(JSON.stringify(metaOf(THREAD)), before);
  // 这个号拉到了目录：按目录认（目录外的模型拒，目录里的档位照目录夹）
  _setCatalogForTest('local', [{ model: 'gpt-cat', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }]);
  const off = await codexCollabDriver.configure(ctx, THREAD, { model: 'gpt-6.2-sol' });
  assert.equal(off.ok, false);
  assert.match(off.reason, /所在的号没有模型「gpt-6\.2-sol」/);
  const okCat = await codexCollabDriver.configure(ctx, THREAD, { model: 'gpt-cat' });
  assert.equal(okCat.ok, true, JSON.stringify(okCat));
  assert.deepEqual([okCat.model, okCat.effort], ['gpt-cat', undefined], '原档位新模型也有：留着，不算改了');
  assert.deepEqual([metaOf(THREAD).model, metaOf(THREAD).effort], ['gpt-cat', 'high']);
  assert.equal((await codexCollabDriver.configure(ctx, IDLE_T, { effort: 'high' })).reason, '找不到这个 Codex 会话（可能已删除）');
  assert.match((await codexCollabDriver.configure(ctx, THREAD, {})).reason, /没有要改的/);
});

test('驱动 configure 在跑：回 next 并说明；记到 gen.nextConfig，这一轮收尾写完它实际用的之后再盖上（runCodexChat）', async () => {
  _resetCatalogForTest();
  ownThread(THREAD, work);
  codexHist.updateThreadMeta(THREAD, ctx.codexHist, { model: 'gpt-6.2-sol', effort: 'medium' });
  let mid = null, ran = null;
  server.ensureStarted = async () => {};
  server.runTurn = async (o) => {
    ran = { model: o.model, effort: o.effort };
    // 跑到一半，父会话改模型与档位
    mid = await codexCollabDriver.configure(ctx, THREAD, { model: 'gpt-6.1-sol', effort: 'xhigh' });
    return { text: '好了', threadId: THREAD, status: 'completed', usage: null };
  };
  await runCodexChat(null, null, {
    message: '接着做', sessionId: THREAD, codexProject: { id: 'p1', name: '项目', path: work }, attachments: [], attachmentMeta: [], ctx,
  });
  assert.deepEqual(ran, { model: 'gpt-6.2-sol', effort: 'medium' }, '这一轮照开跑时的设置（侧车里的）');
  assert.equal(mid.ok, true, JSON.stringify(mid));
  assert.equal(mid.applied, 'next');
  assert.match(mid.note, /它正在跑：Codex 不能给跑到一半的一轮换模型 \/ 推理强度/);
  assert.deepEqual([metaOf(THREAD).model, metaOf(THREAD).effort], ['gpt-6.1-sol', 'xhigh'], '收尾没被这一轮用的设置盖回去');
});

test('唤醒沿用：空闲时投进去的消息按侧车（configure 改过的）开轮，不按缓冲里改之前的 session 事件', async (t) => {
  _resetCatalogForTest();
  ownThread(THREAD, work);
  codexHist.updateThreadMeta(THREAD, ctx.codexHist, { model: 'gpt-6.2-sol', effort: 'low' });
  const prev = codexGen({ events: [{ type: 'session', sessionId: THREAD, model: 'gpt-6.2-sol', effort: 'low', serviceTier: null }] });
  assert.equal(tryStartGen(codexGenKey(ctx.key), prev, { singleSession: true }).ok, true);
  genFinish(prev);
  t.after(() => clearCurrentGenIfMatches(codexGenKey(ctx.key), prev));
  assert.equal((await codexCollabDriver.configure(ctx, THREAD, { effort: 'max' })).ok, true);
  const seen = fakeRunner({ tid: THREAD });
  const r = await codexCollabDriver.deliver(ctx, THREAD, '<session-message from="x" kind="message" nonce="n">继续</session-message>', {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seen[0].codexModel, 'gpt-6.2-sol');
  assert.equal(seen[0].codexEffort, 'max');
});

// ———————————————————— 12-13 configure_session / stop_session（经工具中枢调） ————————————————————

const KID = NEW_T;
function codexKid() {
  ownThread(THREAD, work);
  ownThread(KID, work, '子活');
  codexHist.updateThreadMeta(KID, ctx.codexHist, { model: 'gpt-6.2-sol', effort: 'medium' });
  F.addLink(ctx, KID, { parent: THREAD, parentTitle: '父', title: '子活', name: 'kid', kind: 'fresh', agent: 'codex', parentAgent: 'codex' });
  return registerCollabDriver(codexCollabDriver);
}

test('configure_session：改自己开的 Codex 子会话（下一轮生效）；default 回默认；认不出的写法、不是自己开的什么都没改', async (t) => {
  _resetCatalogForTest();
  t.after(codexKid());
  const gen = codexGen();
  const h = hub.callHandler(ctx, () => gen);
  const r = await h(call('bridge_sessions', 'configure_session', { to: 'kid', model: 'gpt-6-luna', effort: 'high' }));
  assert.equal(r.result.success, true, textOf(r));
  assert.match(textOf(r), /^已把 Codex 子会话「子活」改成：模型 [^（]*（gpt-6-luna）、推理强度 [^（]*（high）。它下一轮开跑时生效（被你的 send_message 唤醒、或用户在那里发话时）。$/);
  assert.deepEqual([metaOf(KID).model, metaOf(KID).effort], ['gpt-6-luna', 'high']);

  const bad = await h(call('bridge_sessions', 'configure_session', { to: 'kid', effort: 'turbo' }));
  assert.equal(bad.result.success, false);
  assert.match(textOf(bad), /^没有改：Codex 不认 effort「turbo」/);
  const noTier = await h(call('bridge_sessions', 'configure_session', { to: 'kid', effort: 'ultra' }));
  assert.equal(noTier.result.success, false);
  assert.match(textOf(noTier), /^没有改：模型 gpt-6-luna 没有「ultra」这一档/);
  assert.deepEqual([metaOf(KID).model, metaOf(KID).effort], ['gpt-6-luna', 'high']);

  // 自己名下、但和这个会话没有往来：裸 id 认不出；写 codex:<id> 就能改（账号下任意会话）
  ownThread(IDLE_T, work);
  const notMine = await h(call('bridge_sessions', 'configure_session', { to: IDLE_T, effort: 'low' }));
  assert.equal(notMine.result.success, false);
  assert.match(textOf(notMine), /找不到会话「/);
  const direct = await h(call('bridge_sessions', 'configure_session', { to: `codex:${IDLE_T}`, effort: 'low' }));
  assert.equal(direct.result.success, true, textOf(direct));
  assert.equal(metaOf(IDLE_T).effort, 'low');

  const def = await h(call('bridge_sessions', 'configure_session', { to: 'kid', model: 'default', effort: 'Default' }));
  assert.equal(def.result.success, true, textOf(def));
  assert.match(textOf(def), /改成：模型 [^（]*（gpt-6\.2-sol）、推理强度 [^（]*（medium）。/);
  assert.equal(gen.events.filter((e) => e.type === 'perm_request').length, 0);
});

test('stop_session：停自己开的 Codex 子会话这一轮；没在跑照实说；不是自己开的报找不到', async (t) => {
  t.after(codexKid());
  const gen = codexGen();
  const h = hub.callHandler(ctx, () => gen);
  const idle = await h(call('bridge_sessions', 'stop_session', { to: 'kid' }));
  assert.equal(idle.result.success, true, textOf(idle));
  assert.equal(textOf(idle), 'Codex 子会话「子活」现在没在跑，不用停。');
  const live = codexGen({ sessionId: KID, turnId: 'turn-k' });
  assert.equal(tryStartGen(codexGenKey(ctx.key), live, { singleSession: true }).ok, true);
  t.after(() => endGen(live));
  const r = await h(call('bridge_sessions', 'stop_session', { to: 'kid' }));
  assert.equal(r.result.success, true, textOf(r));
  assert.match(textOf(r), /^已停下 Codex 子会话「子活」这一轮。/);
  assert.equal(live.abort.signal.aborted, true);
  const no = await h(call('bridge_sessions', 'stop_session', { to: 'nobody' }));
  assert.equal(no.result.success, false);
  assert.match(textOf(no), /^找不到会话「nobody」/);
});

test('「先问我」开着时 configure_session（不动权限类设置）/ stop_session 也不弹卡；清单里有管会话的三件', async (t) => {
  ownThread(THREAD, space);
  ownThread(KID, space, '子活');
  F.addLink(ctx, KID, { parent: THREAD, parentTitle: '父', title: '子活', name: 'kid', kind: 'fresh', agent: 'codex', parentAgent: 'codex' });
  t.after(registerCollabDriver(codexCollabDriver));
  openSpace(space, { askFirst: true });
  const gen = codexGen({ cwd: space, approvalPolicy: 'on-request' });
  const h = hub.callHandler(ctx, () => gen);
  const r = await h(call('bridge_sessions', 'configure_session', { to: 'kid', effort: 'low' }));
  assert.equal(r.result.success, true, textOf(r));
  const s = await h(call('bridge_sessions', 'stop_session', { to: 'kid' }));
  assert.equal(s.result.success, true, textOf(s));
  assert.equal(gen.events.filter((e) => e.type === 'perm_request').length, 0);
  const spec = await hub.namespaceSpec(hub.allGroups(ctx).find((g) => g.key === 'sessions'), ctx, space);
  const names = spec.tools.map((x) => x.name);
  for (const n of ['configure_session', 'stop_session', 'manage_session']) assert.ok(names.includes(n), n);
  const cfg = spec.tools.find((x) => x.name === 'configure_session');
  assert.deepEqual(Object.keys(cfg.inputSchema.properties).sort(), ['effort', 'model', 'settings', 'to']);
  const mng = spec.tools.find((x) => x.name === 'manage_session');
  assert.ok(mng.inputSchema.properties.action && mng.inputSchema.properties.answers, 'manage_session 收 action 与答卡参数');
  assert.match(cfg.inputSchema.properties.model.description, /auto:top/);
});

test('归属台账与备份都读坏：会话树里的线程不当成删了，delete 仍要用户点头；台账好着、确实删了的不问就移出', async () => {
  const offDriver = registerCollabDriver(codexCollabDriver);
  _setCodexInstalledForTest(true);
  const id = 'aaaa0000-0000-4000-8000-0000000e0002', kid = 'aaaa0000-0000-4000-8000-0000000e0003';
  const member = { ...ctx, kind: 'user', key: 'u:traces' + n };
  codexHist.ensureConversation(id, member.codexHist, { titleHint: 'x' });
  claimThread(member, id, 'local');
  F.addLink(member, id, { parent: A, title: '子', agent: 'codex' });
  F.addLink(member, kid, { parent: id, title: '孙', parentAgent: 'codex' });
  const pool = registryDir();
  const files = ['threads.json', 'threads.json.bak'].map((f) => path.join(pool, f));
  const saved = files.map((f) => { try { return readFileSync(f); } catch { return null; } });
  let asked = 0;
  const del = () => F.manageSession(member, 'codex', id, 'delete', {}, { confirm: async () => { asked++; return false; } });
  try {
    for (const f of files) writeFileSync(f, '{坏');
    _resetOwnershipForTest();
    assert.equal(codexCollabDriver.exists(member, id), false, '前提：读坏时回的是明确的 false');
    assert.deepEqual([(await del()).code, asked], ['declined', 1]);
    assert.ok(F.familyLink(member, id) && F.familyLink(member, kid));
  } finally {
    files.forEach((f, i) => { if (saved[i]) writeFileSync(f, saved[i]); else rmSync(f, { force: true }); });
    _resetOwnershipForTest();
  }
  codexHist.removeConversation(id, member.codexHist);
  forgetThread(id);
  assert.deepEqual([(await del()).ok, asked], [true, 1]);
  assert.equal(F.familyLink(member, id), null);
  offDriver();
});
