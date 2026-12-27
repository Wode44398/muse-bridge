// 挂着后台任务的会话在几件事撞在一起时的先后：会话间消息、后台结果、用户接力、停止、CLI 意外退出。
// 每个用例钉住一种先后。前半跑真的 runClaudeChat（CLI 由 testing/fake-claude-sdk.mjs 顶替），后半只搭 run / gen，直接驱动收件箱与挂起那几个模块。
//
// 不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好（同 claude-collab.test.mjs）。
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-hold-races-')));
const dirs = { tmp, ...Object.fromEntries(['data', 'vault', 'users', 'claude', 'home'].map((k) => [k, path.join(tmp, k)])) };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|_CLAUDE_|CLAUDE|BRIDGE_|VERTEX_|GEMINI_|OPENROUTER_|GIT_)/i.test(k) || k === 'PORT') delete process.env[k];
}
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data, VAULT_PATH: dirs.vault, BRIDGE_USERS_ROOT: dirs.users, CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home, HOME: dirs.home, APPDATA: path.join(dirs.home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(dirs.home, 'AppData', 'Local'),
  BRIDGE_MODULES_SKIP: 'all', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1', BRIDGE_DESKTOP_MIRROR: '0', BRIDGE_CLAUDE_CLI_DOWNLOAD: '0',
  BRIDGE_PLUGINS_STATE: path.join(dirs.data, 'plugins.json'), BRIDGE_PLUGINS_DIR: path.join(dirs.data, 'plugins'),
});

const { makeChatHarness } = await import('../testing/chat-harness.mjs');
const { frames, closing, startBackground, chatArgs, CONTROL, BG_SHELL_INFO } = await import('../testing/chat-kit.mjs');
const F = await import('../../runtime/session-family.mjs');
const { push, wake, haltInbox } = await import('../../runtime/session-family/wake.mjs');
const { tryStartGen } = await import('../../runtime/gen.mjs');
const { newCall, callById } = await import('../../collab/calls.mjs');
const { setSpace, _setPluginStoreFile } = await import('../../collab/spaces.mjs');
const { invalidateGroups } = await import('../../collab/groups.mjs');
const { registerCollabDriver } = await import('../../collab/drivers.mjs');
const { _setTitleResolver } = await import('../../collab/claude-driver.mjs');
const { sendFromSession } = await import('../../agent-api/ops/chat-collab.mjs');
const { armGen } = await import('./controls.mjs');
const { deferResult, onBgTasksChanged } = await import('./bg-hold.mjs');
const { onFrame } = await import('./frames.mjs');
_setPluginStoreFile(path.join(tmp, 'no-plugins'));
_setTitleResolver(async () => '');
const harness = makeChatHarness({ dirs });

test.after(() => {
  harness.shutdown();
  F._resetFamily();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  // runClaudeChat 留着几个不 unref 的兜底定时器；结果都已输出，不等它们
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const until = async (pred, what, ms = 4000) => {
  const end = performance.now() + ms;
  while (!pred()) { if (performance.now() > end) assert.fail('等不到：' + what); await new Promise((r) => setTimeout(r, 20)); }
};
const texts = (sent) => sent.map((x) => (typeof x === 'string' ? x : x.text));
/** 收到过的汇报 / 回执：[{ status, text }]，按先后。 */
const notesIn = (sent) => texts(sent).flatMap((t) => [...t.matchAll(/<note ([^>]*)>\n([\s\S]*?)\n<\/note>/g)].map((m) => ({ status: /status="(\w+)"/.exec(m[1])[1], text: m[2] })));
const withText = (sent, s) => notesIn(sent).filter((n) => n.text.includes(s));

// ---- 真读循环 --------------------------------------------------------------------------------
// 组长是一个收得到插话的假会话；组员跑真的 runClaudeChat，由组长派活开轮
const HELD = '已在后台开始构建。';
function team(h) {
  const ctx = h.ctx();
  setSpace(ctx, { path: ctx.cwd, on: true });
  const lead = randomUUID(), sid = h.sid(), got = [];
  tryStartGen(ctx.key, { sessionId: lead, startedAt: Date.now(), events: [], subscribers: new Set(), collabCwd: ctx.cwd, done: false, steer: (m) => { got.push(m.message); return randomUUID(); } });
  const call = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: lead }, to: { agent: 'claude', sid }, brief: { title: '活', text: '干活' }, ws: ctx.cwd, state: 'running' });
  F.addLink(ctx, sid, { parent: lead, title: '组员', name: 'kid', kind: 'fresh', call: call.id });
  invalidateGroups(ctx);
  return {
    ctx, sid, got, f: frames(sid, { cwd: ctx.cwd }),
    start: () => h.chat(chatArgs(ctx, '活', { sessionId: sid, family: { origin: { kind: 'spawn', from: [lead] }, calls: [call.id] } })),
    say: (text) => F.sendFor(ctx, { agent: 'claude', sid: lead, cwd: ctx.cwd }, { to: 'claude:' + sid, text }),
    inbox: () => F._inbox(ctx.key, sid),
  };
}
const loop = (name, fn) => test(name, { timeout: 30_000 }, () => harness.run(name, fn));
const started = (u) => ({ type: 'command_lifecycle', command_uuid: u.uuid, state: 'started' });
const bgDone = (f) => f.sys('task_notification', { task_id: 'bg1', tool_use_id: 'toolu_bg1', status: 'completed', output_file: 'bg1.output', summary: 'ok' });
const opening = async function* (io, f) { await io.user(); yield f.init(io); yield* startBackground(io, f, HELD); await io.pause('held'); };
const quietEnd = async (h, cli, call) => { await h.until(() => /^user#/.test(cli.proc.state.at) || cli.proc.dead || call.settled, 'CLI 停下来'); await h.idle(40); };

loop('挂起 → 组长发消息 → CLI 没读就退出：消息回到收件箱，调用不算处理过', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) { yield* opening(io, w.f); }, CONTROL);
  const call = w.start();
  await h.at(cli, 'held');
  const r = await w.say('改用方案 B');
  h.resume(cli, 'held');
  await h.done(call);
  assert.deepEqual(w.inbox().map((i) => i.text), ['改用方案 B']);
  assert.notEqual(callById(w.ctx, r.callId).state, 'done');
});

loop('挂起 → 组长发消息 → CLI 读到了、没答就退出：调用不拿旧答复记成做完', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    const u = await io.user();
    yield started(u); yield w.f.init(io);
  }, CONTROL);
  const call = w.start();
  await h.at(cli, 'held');
  const r = await w.say('改用方案 B');
  h.resume(cli, 'held');
  await h.done(call);
  assert.notEqual(callById(w.ctx, r.callId).state, 'done');
});

const relay = async (h, w) => {
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    const u = await io.user(), v = await io.user();
    await io.pause('both');
    yield started(u); yield w.f.init(io);
    yield* closing(io, w.f, '给组长的答复。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [u.uuid] } });
    yield started(v); yield w.f.init(io);
    yield* closing(io, w.f, '给用户的答复。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [v.uuid] } });
    await io.pause('end');
  }, CONTROL);
  const calls = [w.start()];
  await h.at(cli, 'held');
  const r = await w.say('方案 B 可行吗？');
  calls.push(h.chat(chatArgs(w.ctx, '用户的话', { sessionId: w.sid })));
  await h.idle(30);
  h.resume(cli, 'held');
  await h.at(cli, 'both');
  return { cli, calls, r };
};

loop('挂起 → 组长发消息 → 没读到时用户发话接力 → 两条先后答完：给组长的那份交回组长', async (h) => {
  const w = team(h), { cli, calls, r } = await relay(h, w);
  assert.equal(callById(w.ctx, r.callId).state, 'running', '接力那一刻还没人答它');
  h.resume(cli, 'both');
  await h.at(cli, 'end');
  assert.equal(withText(w.got, '给组长的答复').length, 1);
  h.gen(w.ctx.key, w.sid).hardStop();
  for (const c of calls) await h.done(c);
});

loop('挂起 → 组长发消息 → 没读到时用户发话接力 → 用户按停止：消息还回收件箱并扣住', async (h) => {
  const w = team(h), { calls, r } = await relay(h, w);
  h.gen(w.ctx.key, w.sid).hardStop();
  await h.idle(20);
  assert.deepEqual(w.inbox().map((i) => [i.text, i.halted]), [['方案 B 可行吗？', true]]);
  assert.equal(callById(w.ctx, r.callId).state, 'held');
  for (const c of calls) await h.done(c);
});

loop('正在答组长的消息 → 后台任务结束 → 答完收轮 → CLI 为后台通知另开一轮：后台结果照样交给组长', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    const u = await io.user();
    yield started(u); yield w.f.init(io);
    yield bgDone(w.f); yield w.f.bgChanged([]);
    yield* closing(io, w.f, '收到，构建好了告诉你。', { result: { user_message_uuids: [u.uuid] } });
    yield w.f.init(io);
    yield* closing(io, w.f, '构建失败 3 项。', { result: { origin: { kind: 'task-notification' } } });
    await io.user();
  }, CONTROL);
  const call = w.start();
  await h.at(cli, 'held');
  await w.say('构建完说一声');
  h.resume(cli, 'held');
  await quietEnd(h, cli, call);
  assert.deepEqual(withText(w.got, '构建失败 3 项').map((n) => n.status), ['done']);
  await h.releaseWarm(w.ctx.key, w.sid);
  await h.done(call);
});

loop('后台结束、正在写结果 → 组长发消息排着 → 先出结果再答消息：两份都交给组长', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    yield bgDone(w.f); yield w.f.bgChanged([]); yield w.f.init(io);
    await io.pause('writing');
    yield* closing(io, w.f, '构建失败 3 项。', { result: { origin: { kind: 'task-notification' } } });
    const u = await io.user();
    yield started(u); yield w.f.init(io);
    yield* closing(io, w.f, '好的，会提交。', { result: { user_message_uuids: [u.uuid] } });
    await io.user();
  }, CONTROL);
  const call = w.start();
  await h.at(cli, 'held');
  h.resume(cli, 'held');
  await h.at(cli, 'writing');
  await w.say('记得提交');
  h.resume(cli, 'writing');
  await quietEnd(h, cli, call);
  assert.equal(withText(w.got, '构建失败 3 项').length, 1);
  assert.deepEqual(withText(w.got, '好的，会提交').map((n) => n.status), ['done']);
  await h.releaseWarm(w.ctx.key, w.sid);
  await h.done(call);
});

loop('后台结果已出、组长的消息还排着 → CLI 退出：以新出的结果定局，不是挂起时那份旧的', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    yield bgDone(w.f); yield w.f.bgChanged([]); yield w.f.init(io);
    await io.pause('writing');
    yield* closing(io, w.f, '构建失败 3 项。', { result: { origin: { kind: 'task-notification' } } });
  }, CONTROL);
  const call = w.start();
  await h.at(cli, 'held');
  h.resume(cli, 'held');
  await h.at(cli, 'writing');
  await w.say('记得提交');
  h.resume(cli, 'writing');
  await h.done(call);
  const last = notesIn(w.got).at(-1);
  assert.equal(last.status, 'done');
  assert.match(last.text, /构建失败 3 项/);
  assert.deepEqual(w.inbox().map((i) => i.text), ['记得提交']);
});

loop('前台工具跑着 → 组长发消息、还没读 → 用户重发顶掉这一轮：消息还回收件箱，不当成被停下的扣住', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    await io.user(); yield w.f.init(io);
    yield* w.f.call([{ id: 'toolu_1', name: 'Read', input: { file_path: 'a.md' } }]);
    await io.pause('tool');
  }, CONTROL);
  const next = h.script(async function* (io) {
    await io.user(); yield w.f.init(io);
    yield* closing(io, w.f, '答用户。');
    await io.user();
  }, CONTROL);
  const first = w.start();
  await h.at(cli, 'tool');
  await w.say('换个写法');
  const second = h.chat(chatArgs(w.ctx, '先停一下，回答我', { sessionId: w.sid }));
  await h.done(first);
  await h.at(next, 'user#2');
  assert.deepEqual(w.inbox().map((i) => [i.text, !!i.halted]), [['换个写法', false]]);
  await h.releaseWarm(w.ctx.key, w.sid);
  await h.done(second);
});

// ---- 收件箱与挂起（不起读循环）----------------------------------------------------------------
const JOB = { task_id: 'job1', task_type: 'local_bash', description: '跑测试' };
function world({ limits = null, space = true } = {}) {
  const key = randomUUID(), dir = path.join(tmp, key);
  mkdirSync(dir);
  const ctx = { key, kind: 'admin', dataDir: dir, cwd: dir, configDir: dir, claudeProjects: path.join(dir, 'projects.json'), agents: ['claude', 'codex'] };
  if (space) setSpace(ctx, { path: dir, on: true, ...(limits ? { limits } : {}) });
  // 一个正在跑的 Claude 会话：gen 与控制口是真的，送进 CLI 的消息记到 pushed
  const session = (tasks = [JOB]) => {
    const sid = randomUUID(), pushed = [];
    const gen = { sessionId: sid, startedAt: Date.now(), events: [], subscribers: new Set(), collabCwd: dir, done: false, family: null };
    const run = {
      gen, plan: { ctx, turnInput: { push: (text, blocks, uuid) => { pushed.push({ text, uuid }); return true; } } },
      abort: new AbortController(), send: (e) => gen.events.push(e), awaitingUser: new Set(), steerUuids: new Set(), steerItems: new Map(), peerSeen: new Set(),
      bgTasks: tasks, bgEver: new Set(), taskTypes: new Map(), stoppedByUser: new Set(), bgInfo: new Map(), cutShells: new Set(),
      heldBusy: false, lastMsgAt: Date.now(), holdStirAt: 0, userDrainAt: 0,
    };
    gen.collabProbe = () => ({ held: !!run.heldResult && !run.heldBusy, bgTasks: run.bgTasks, cutShells: run.cutShells });
    armGen(run, gen);
    tryStartGen(key, gen);
    return {
      sid, gen, run, pushed,
      caller: { agent: 'claude', sid, cwd: dir, gen },
      /** 这一段答完（后台任务还在就挂起；还有消息排着就是中间那一份）。 */
      answer: (result) => deferResult(run, { session_id: sid, result }),
      /** CLI 读到排着的消息、开始作答。 */
      read: () => { for (const p of pushed) if (run.awaitingUser.has(p.uuid)) onFrame(run, { type: 'command_lifecycle', command_uuid: p.uuid, state: 'started' }); },
      /** CLI 自己开了一段（后台任务完成通知）。 */
      stir: () => onFrame(run, { type: 'command_lifecycle', command_uuid: randomUUID(), state: 'started' }),
      end: (type, result) => { gen.done = true; gen.events.push({ type, ...(result ? { result } : {}) }); F.familyTurnEnded(ctx, gen); },
    };
  };
  const adopt = (kid, parent) => {
    const c = newCall(ctx, { kind: 'spawn', from: { agent: 'claude', sid: parent.sid }, to: { agent: 'claude', sid: kid.sid }, brief: { title: '活', text: '干活' }, ws: dir, state: 'running' });
    F.addLink(ctx, kid.sid, { parent: parent.sid, title: '组员', name: 'kid', kind: 'fresh', call: c.id });
    kid.gen.family = { origin: { kind: 'spawn', from: [parent.sid] }, calls: [c.id] };
    invalidateGroups(ctx);
  };
  const say = (a, b, text, opts = {}) => F.sendFor(ctx, a.caller, { to: 'claude:' + b.sid, text, ...opts });
  return { ctx, session, adopt, say, inbox: (x) => F._inbox(key, x.sid) };
}

test('别家会话被停下、扣住了消息 → 用户在那边发话 → 那一轮结束：消息送到', async () => {
  F._setWakeTiming({ retryMs: 100 });
  try {
    const { ctx, session, inbox } = world(), a = session();
    const got = [], sid = randomUUID();
    let state = 'working';
    registerCollabDriver({
      agent: 'codex', label: 'Codex', caps: { steer: false, stop: true, ownInbox: false, idRe: /^[0-9a-f-]{36}$/ },
      live: () => [], available: () => true, exists: () => true, title: () => '', state: () => state, stop: async () => ({ ok: true }),
      deliver: async (c, s, text) => { if (state === 'working') return { ok: false, busy: true }; got.push(text); return { ok: true, how: 'woke' }; },
    });
    assert.equal((await F.sendFor(ctx, a.caller, { to: 'codex:' + sid, text: '请看一下', direct: true })).how, 'queued');
    F.familyAgentTurnEnded(ctx, 'codex', { sessionId: sid }, { status: 'stopped', text: '' });
    state = 'idle';
    assert.equal((await wake(ctx, sid)).reason, 'halted', '用户还没发话：不自己开轮');
    F.familyAgentTurnStart(ctx, 'codex', sid, { user: true });
    state = 'working';
    await new Promise((r) => setTimeout(r, 50));
    state = 'idle';
    F.familyAgentTurnEnded(ctx, 'codex', { sessionId: sid }, { status: 'done', text: '答用户' });
    await until(() => got.length, '扣住的消息送进去');
    assert.match(got[0], /heldByStop="1"[^>]*>\n请看一下/);
    assert.equal(inbox({ sid }).length, 0);
  } finally { F._setWakeTiming(); }
});

test('会话被停下、扣住了汇报 → 项目或工作组恢复（wakeSoon）：不再扣着；再停一次又扣住', async () => {
  const { ctx, session, inbox } = world(), a = session();
  push(ctx, a.sid, { kind: 'note', from: randomUUID(), status: 'done', text: '讨论串的汇报', at: Date.now() });
  a.end('interrupted');
  assert.equal((await wake(ctx, a.sid)).reason, 'halted');
  F.wakeSoon(ctx, a.sid);
  assert.notEqual((await wake(ctx, a.sid)).reason, 'halted');
  assert.equal(inbox(a).length, 1);
  haltInbox(ctx, a.sid);
  assert.equal((await wake(ctx, a.sid)).reason, 'halted');
});

test('chat.send 带 wait → 对方答了一段就挂起等后台 → 后台跑完给出结果：不拿阶段答复当最终结果', async () => {
  for (const space of [false, true]) {
    const { ctx, session } = world({ space }), a = session(), b = session();
    const waiting = sendFromSession(ctx, { agent: 'claude', sessionId: b.sid, message: '跑完测试告诉我结果', wait: 10 }, { signal: null }, a.caller, { turnResult: (c, id, g) => (g.done ? { sessionId: id, status: 'done', reply: g.events.findLast((e) => e.type === 'done').result } : null) });
    await until(() => b.pushed.length, '消息送进去');
    b.read();
    b.answer('已在后台开始跑测试');
    await new Promise((r) => setTimeout(r, 600));
    b.stir();
    b.end('done', '测试全部通过');
    const r = await waiting;
    // 两种都算对：等到底拿最终结果；或先拿阶段答复、写明后台还在跑
    if (!r.background) assert.equal(r.reply, '测试全部通过');
  }
});

test('这一轮前面某一段主动给对方发过消息 → 挂起 → 对方来问 → 答完这一段：对方收到回执', async () => {
  const { session, say } = world(), a = session([]), b = session();
  b.stir();
  await say(b, a, '顺便说一声进度');
  b.answer('先挂起');
  const r = await say(a, b, '那个接口叫什么？');
  assert.equal(r.receipt, true);
  b.read();
  b.answer('叫 fooBar');
  assert.equal(withText(a.pushed, '叫 fooBar').length, 1);
});

test('两个会话都挂着后台任务、互相发消息：到连续自动续上限就停，不会没完没了', async () => {
  const { session, say } = world({ limits: { maxStreak: 2 } }), a = session(), b = session();
  a.answer('a 挂起'); b.answer('b 挂起');
  const how = [];
  for (let i = 0; i < 5; i++) {
    how.push((await say(a, b, 'm' + i)).how); b.read(); b.answer('r' + i);
    how.push((await say(b, a, 'n' + i)).how); a.read(); a.answer('s' + i);
  }
  assert.ok(how.includes('held'), how.join(','));
  assert.ok(b.pushed.length <= 3 && a.pushed.length <= 3, `送进去 ${b.pushed.length} / ${a.pushed.length} 次`);
});

test('以排队方式发给说完话、只在等后台的会话：当场送进去', async () => {
  const { session, say, inbox } = world(), a = session(), b = session();
  b.answer('先挂起');
  await say(a, b, '排队的', { ifBusy: 'queue' });
  await until(() => b.pushed.length, '送进去');
  assert.equal(inbox(b).length, 0);
});

test('续跑中、前台工具一声不吭 → 用户停掉最后一个后台任务：十几秒后也不掐断正在写的回答', () => {
  const { session } = world(), b = session();
  b.answer('先挂起');
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    b.stir();
    mock.timers.tick(20);
    b.run.stoppedByUser.add('job1');
    onBgTasksChanged(b.run, { tasks: [] });
    mock.timers.tick(15_000);
    assert.equal(!!b.run.bgFinalized, false);
    assert.equal(b.run.abort.signal.aborted, false);
  } finally { mock.timers.reset(); }
});

test('对方闲着等后台 → chat.send 带 wait 问它一句 → 它当场答完这一段 → 后台跑完另有结果：问的那一方拿得到那句答复', async () => {
  const { ctx, session } = world(), a = session([]), b = session();
  b.answer('先挂起');
  const waiting = sendFromSession(ctx, { agent: 'claude', sessionId: b.sid, message: '那个接口叫什么？', wait: 10 }, { signal: null }, a.caller, { turnResult: (c, id, g) => (g.done ? { sessionId: id, status: 'done', reply: g.events.findLast((e) => e.type === 'done').result } : null) });
  await until(() => b.pushed.length, '消息送进去');
  b.read();
  b.answer('叫 fooBar');
  await new Promise((r) => setTimeout(r, 600));
  b.stir();
  b.end('done', '构建完成');
  const r = await waiting;
  assert.match([r.reply, ...texts(a.pushed)].join('\n'), /叫 fooBar/);
});

test('组长、组员都在等后台 → 组员的一个后台任务出结果时组长的消息正排着 → 组员还挂着另一个任务：这份结果当时就交给组长', async () => {
  const { session, adopt, say } = world(), lead = session(), kid = session([JOB, { ...JOB, task_id: 'job2' }]);
  adopt(kid, lead);
  lead.answer('组长先挂起');
  kid.answer('两个任务都在跑');
  await until(() => lead.pushed.length, '第一份阶段答复');
  lead.read(); lead.answer('知道了');
  kid.stir();
  kid.run.bgTasks = [JOB];
  await say(lead, kid, '记得提交');
  kid.answer('构建失败 3 项');
  kid.read();
  kid.answer('好的，会提交');
  await until(() => withText(lead.pushed, '构建失败 3 项').length, '组长收到构建结果', 8000);
});

loop('正在答组长的第一条 → 第二条排着时用户发话接力 → 逐条答完：两份都交回组长', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    const u1 = await io.user();
    yield started(u1); yield w.f.init(io);
    await io.pause('answering');
    const u2 = await io.user(), v = await io.user();
    await io.pause('queued');
    yield* closing(io, w.f, '答第一条。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [u1.uuid] } });
    yield started(u2); yield w.f.init(io);
    yield* closing(io, w.f, '答第二条。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [u2.uuid] } });
    yield started(v); yield w.f.init(io);
    yield* closing(io, w.f, '给用户的答复。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [v.uuid] } });
    await io.pause('end');
  }, CONTROL);
  const calls = [w.start()];
  await h.at(cli, 'held');
  await w.say('第一条');
  h.resume(cli, 'held');
  await h.at(cli, 'answering');
  await w.say('第二条');
  calls.push(h.chat(chatArgs(w.ctx, '用户的话', { sessionId: w.sid })));
  await h.idle(30);
  h.resume(cli, 'answering');
  await h.at(cli, 'queued');
  h.resume(cli, 'queued');
  await h.at(cli, 'end');
  const got = ['答第一条', '答第二条'].map((t) => withText(w.got, t).length);
  h.gen(w.ctx.key, w.sid).hardStop();
  for (const c of calls) await h.done(c);
  assert.deepEqual(got, [1, 1]);
});

loop('组长的消息被用户接力带到新一轮 → 先答组长、再答用户、收轮：组长那条结案，用户的答复不当回执发给组长', async (h) => {
  const w = team(h);
  const cli = h.script(async function* (io) {
    yield* opening(io, w.f);
    const u = await io.user(), v = await io.user();
    yield started(u); yield w.f.init(io);
    yield* closing(io, w.f, '给组长的答复。', { bg: [BG_SHELL_INFO], result: { user_message_uuids: [u.uuid] } });
    yield started(v); yield w.f.init(io);
    yield bgDone(w.f); yield w.f.bgChanged([]);
    yield* closing(io, w.f, '给用户的答复。', { result: { user_message_uuids: [v.uuid] } });
    await io.user();
  }, CONTROL);
  const calls = [w.start()];
  await h.at(cli, 'held');
  const r = await w.say('方案 B 可行吗？');
  calls.push(h.chat(chatArgs(w.ctx, '用户的话', { sessionId: w.sid })));
  await h.idle(30);
  h.resume(cli, 'held');
  await quietEnd(h, cli, calls[0]);
  await h.releaseWarm(w.ctx.key, w.sid);
  for (const c of calls) await h.done(c);
  assert.equal(withText(w.got, '给组长的答复').length, 1);
  assert.equal(withText(w.got, '给用户的答复').length, 0);
  assert.equal(callById(w.ctx, r.callId).state, 'done');
});

test('组员报进展没叫醒组长 → 后台停滞的提醒到了：进展正文还在，和提醒一起送', () => {
  const { ctx, session, inbox } = world(), lead = session([]), from = randomUUID();
  const base = { kind: 'note', from, waitId: 'w1', group: 'grp_00000001', at: Date.now() };
  push(ctx, lead.sid, { ...base, status: 'background', quiet: true, text: '【进展】等显卡，中间结论写在 a.md' });
  push(ctx, lead.sid, { ...base, status: 'stalled', text: '后台连续 5 分钟未观察到新进展' });
  assert.deepEqual(inbox(lead).map((i) => i.status), ['background', 'stalled']);
});

// 全组暂停时，用户在组员那里聊着、别的会话的消息存着；这一轮撞限额或服务重启后到点自动继续：被拦，存着的消息不能跟着没了
for (const [what, extra] of [['额度重置', { limitResume: true }], ['服务重启', { limitResume: true, restartResume: 1 }]]) {
  loop(`全组暂停、收件箱里存着消息 → ${what}后自动继续到点：开不了轮，消息还在；用户本人发话照常`, async (h) => {
    const w = team(h);
    const { pauseGroup, groupOfSession } = await import('../../collab/groups.mjs');
    await pauseGroup(w.ctx, groupOfSession(w.ctx, 'claude', w.sid, { sync: true }).id);
    const { parent } = F.familyLink(w.ctx, w.sid);
    const r = await F.sendFor(w.ctx, { agent: 'claude', sid: parent, cwd: w.ctx.cwd }, { to: w.sid, text: '暂停期间的话' });
    assert.equal(r.paused, true);
    await h.done(h.chat(chatArgs(w.ctx, '继续', { sessionId: w.sid, ...extra })));
    assert.deepEqual(w.inbox().map((i) => i.text), ['暂停期间的话']);
    const seen = [];
    h.script(async function* (io) { const u = await io.user(); seen.push(JSON.stringify(u)); yield w.f.init(io); yield* closing(io, w.f, '好'); }, CONTROL);
    await h.done(h.chat(chatArgs(w.ctx, '我来说', { sessionId: w.sid })));
    assert.match(seen.join(), /我来说/);
    assert.match(seen.join(), /暂停期间的话/, '用户在那边发话时，存着的一起附上');
  });
}
