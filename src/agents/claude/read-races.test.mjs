// 等读会话转录的那一会儿里，用户又动了一下：接力、停止、插话、重发。
// 转录可以到几百 MB，清理、回滚锚点、换号重发的分叉点都是异步读的；读的时候读循环停着，控制口照样能进来。
// 每个用例用 hold 把对转录的下一次打开停住，在停住的时候动手，再放行。
//
// 不能静态 import bridge 的运行时模块：隔离用的环境变量要先于它们设好（同 claude-collab.test.mjs）。
import { syncBuiltinESMExports } from 'node:module';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, realpathSync, promises as fsp } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'bridge-read-races-')));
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
const { getUsage } = await import('../../users.mjs');
const { newCall, callById } = await import('../../collab/calls.mjs');
const { pendingRewindAnchor } = await import('../claude-rewind.mjs');
const { sessionQuestions } = await import('../../runtime/questions.mjs');
const { registerSessionRoutes } = await import('../../routes/sessions.mjs');
const { registerChatRoutes } = await import('../../routes/chat.mjs');
const { enqueue, listQueue } = await import('../../runtime/claude-queue.mjs');
const { addAccount, deleteAccount, setActive, activeAccountId } = await import('../../runtime/claude-account.mjs');
const { setRouterSettings } = await import('../../runtime/account-router.mjs');
const harness = makeChatHarness({ dirs });

test.after(() => {
  harness.shutdown();
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  // runClaudeChat 留着几个不 unref 的兜底定时器；结果都已输出，不等它们
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});

const loop = (name, fn) => test(name, { timeout: 30_000 }, () => harness.run(name, async (h) => {
  try { await fn(h); } finally { mock.restoreAll(); }
}));

/** 停住 by 这个函数对 file 的下一次打开（读同一份转录的还有取标题的，按调用方认）。hit() = 它已经等在那儿了；release() 放行。 */
function hold(file, by) {
  const real = fsp.open;
  let hit = false, release;
  const gate = new Promise((r) => { release = r; });
  const m = mock.method(fsp, 'open', async function (p, ...rest) {
    if (!hit && path.resolve(String(p)) === path.resolve(file) && new Error().stack.includes(by)) { hit = true; await gate; }
    return real.call(this, p, ...rest);
  });
  return { hit: () => hit, release: () => { m.mock.restore(); release(); } };
}

const ask = (uuid, text, parentUuid = null) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content: text } });
const say = (uuid, text, parentUuid) => ({ type: 'assistant', uuid, parentUuid, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const dead = (uuid, parentUuid) => ({ type: 'assistant', uuid, parentUuid, message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig' }] } });
const started = (u) => ({ type: 'command_lifecycle', command_uuid: u.uuid, state: 'started' });
const wakeUp = { origin: { kind: 'task-notification' } };
const bgGone = async function* (f) {
  yield f.sys('task_notification', { task_id: 'bg1', tool_use_id: 'toolu_bg1', status: 'completed', output_file: 'bg1.output', summary: 'ok' });
  yield f.bgChanged([]);
};
const uuids = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).uuid);

function room(h, who) {
  const ctx = h.ctx(who), sid = h.sid(), tr = h.transcript(ctx, sid);
  const of = (call, ...types) => h.events('sse', (e, tag) => tag === call.tag && types.includes(e.type));
  return {
    ctx, sid, tr, of, f: frames(sid, { cwd: ctx.cwd }),
    chat: (text) => h.chat(chatArgs(ctx, text, { sessionId: sid })),
    gen: () => h.gen(ctx.key, sid),
    anchors: (call) => of(call, 'anchor').map((e) => e.uuid),
    /** 说完停在等下一条消息上 → 关掉停放的 CLI，收干净。 */
    async close(cli, ...calls) {
      await h.until(() => /^user#/.test(cli.proc.state.at) || cli.proc.dead, 'CLI 停下来');
      await h.idle(40);
      await h.releaseWarm(ctx.key, sid);
      for (const c of calls) await h.done(c);
    },
  };
}

// ---- 读回滚锚点 ------------------------------------------------------------------------------

/** 挂着后台任务 → 被叫醒又答了一段（结果为 result）→ 读锚点时用户接力 → 放行 → rest 答用户那条。 */
async function relayWhileReading(h, w, result, rest, before = () => {}) {
  w.tr.append(ask('u-1', '先开后台'));
  const cli = h.script(async function* (io) {
    await io.user();
    yield w.f.init(io);
    yield* startBackground(io, w.f);
    await io.pause('held');
    yield w.f.init(io);
    yield* closing(io, w.f, '后台有进展。', { bg: [BG_SHELL_INFO], result });
    const v = await io.user();
    await io.pause('relayed');
    yield* rest(io, v);
    await io.user();
  }, CONTROL);
  const first = w.chat('先开后台');
  await h.at(cli, 'held');
  before();
  const read = hold(w.tr.file, 'lastRealUserUuid');
  h.resume(cli, 'held');
  await h.until(read.hit, '开始读锚点');
  const second = w.chat('接着做');
  await h.until(() => first.res.writableEnded, '上一轮收尾');
  read.release();
  await h.at(cli, 'relayed');
  w.tr.append(ask('u-2', '接着做', 'u-1'));
  return { cli, first, second, finish: async () => { h.resume(cli, 'relayed'); await w.close(cli, first, second); } };
}
const answer = (w) => async function* (io, v) {
  yield started(v);
  yield w.f.init(io);
  yield* bgGone(w.f);
  yield* closing(io, w.f, '用户要的答复。', { result: { user_message_uuids: [v.uuid] } });
};

loop('后台叫醒的一段出了结果 → 读锚点时用户接力：旧锚点不进新一轮，新一轮照常答完，三段用量各记一次', async (h) => {
  const w = room(h, { kind: 'user', user: 'u-relay', name: 'alice', tier: 'pro' });
  const { first, second, finish } = await relayWhileReading(h, w, wakeUp, answer(w));
  assert.deepEqual(w.of(second, 'anchor', 'context', 'done', 'error'), [], '旧那一段的帧不许落进新一轮');
  await finish();
  assert.deepEqual(w.anchors(first), ['u-1']);
  assert.deepEqual(w.anchors(second), ['u-2']);
  assert.deepEqual(w.of(second, 'done', 'error').map((e) => [e.type, e.result]), [['done', '用户要的答复。']]);
  const one = Object.values(w.f.result().usage).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
  assert.equal(getUsage('u-relay').tokens, one * 3);
});

loop('后台叫醒的一段在答别的会话的消息 → 读锚点时用户接力：答复照样交回去，不拿用户那条的答复顶替', async (h) => {
  const w = room(h);
  let asked;
  const { finish } = await relayWhileReading(h, w, wakeUp, answer(w), () => {
    asked = newCall(w.ctx, { kind: 'message', from: { agent: 'claude', sid: randomUUID() }, to: { agent: 'claude', sid: w.sid }, brief: { title: '问', text: '问一句' }, state: 'running' });
    w.gen().familyCalls = new Set([asked.id]);
  });
  await finish();
  const c = callById(w.ctx, asked.id);
  assert.deepEqual([c.state, c.result], ['done', '后台有进展。']);
});

loop('后台叫醒的一段以出错收场 → 读锚点时用户接力：错误卡不落到新一轮，刚接进来的消息和后台任务都还在', async (h) => {
  const w = room(h);
  const bad = { ...wakeUp, is_error: true, api_error_status: 500, result: 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"boom"}}' };
  const { cli, second, finish } = await relayWhileReading(h, w, bad, answer(w));
  assert.equal(cli.proc.dead, '');
  await finish();
  assert.deepEqual(w.of(second, 'done', 'error').map((e) => [e.type, e.result]), [['done', '用户要的答复。']]);
});

loop('旧一段的结果没带消息 uuid → 读锚点时用户接力：不能算成答了刚接进来的那条', async (h) => {
  const w = room(h);
  const { second, finish } = await relayWhileReading(h, w, {}, async function* (io, v) {
    yield* bgGone(w.f);
    yield w.f.init(io);
    yield* closing(io, w.f, '后台跑完了。', { result: wakeUp });   // 用户那条还排着
    yield* answer(w)(io, v);
  });
  await finish();
  assert.deepEqual(w.of(second, 'done').map((e) => e.result), ['用户要的答复。']);
});

/** 一轮开着后台任务，停在它的结果上读锚点。 */
async function readingFirst(h, w, body, result) {
  w.tr.append(ask('u-1', '开工'));
  const cli = h.script(async function* (io) {
    const u = await io.user();
    yield w.f.init(io);
    await io.pause('ready');
    yield* body(io, u);
    await io.user();
  }, CONTROL);
  const call = w.chat('开工');
  await h.at(cli, 'ready');
  const read = hold(w.tr.file, 'lastRealUserUuid');
  h.resume(cli, 'ready');
  await h.until(read.hit, '开始读锚点');
  return { cli, call, read };
}

loop('读锚点时用户硬停止：只有一个收场帧，不再当成挂起接着等，CLI 当场收掉，用量照记', async (h) => {
  const w = room(h, { kind: 'user', user: 'u-stop', name: 'bob', tier: 'pro' });
  const { cli, call, read } = await readingFirst(h, w, async function* (io) { yield* startBackground(io, w.f); });
  w.gen().hardStop();
  read.release();
  await h.until(() => cli.proc.dead, 'CLI 收掉', 1500);
  assert.equal(cli.proc.dead, 'return', '走正常收尾，不是等 3 秒兜底的 abort');
  await h.done(call);
  assert.deepEqual(w.of(call, 'interrupted', 'done', 'error', 'bg_hold', 'anchor').map((e) => e.type), ['interrupted']);
  assert.ok(getUsage('u-stop').tokens > 0);
});

loop('读锚点时按停止、后台任务还在跑 → 10 秒内发来下一条：停止留下的兜底计时器不掐断新一轮', async (h) => {
  const w = room(h);
  const { cli, call, read } = await readingFirst(h, w, async function* (io) {
    yield* startBackground(io, w.f);
    const v = await io.user();
    await io.pause('relayed');
    yield* answer(w)(io, v);
  });
  // 兜底计时器 10 秒，拨成 0.3 秒，不真等
  const real = globalThis.setTimeout;
  const quick = mock.method(globalThis, 'setTimeout', (fn, ms, ...a) => real(fn, ms === 10_000 ? 300 : ms, ...a));
  assert.deepEqual(h.stop(w.ctx.key, w.sid), { released: false, held: true });
  quick.mock.restore();
  read.release();
  await h.until(() => w.of(call, 'bg_hold').length, '转入挂起');
  const next = w.chat('接着做');
  await h.at(cli, 'relayed');
  await new Promise((r) => real(r, 500));
  assert.equal(cli.proc.dead, '');
  h.resume(cli, 'relayed');
  await w.close(cli, call, next);
  assert.deepEqual(w.of(next, 'done', 'error', 'interrupted').map((e) => [e.type, e.result]), [['done', '用户要的答复。']]);
});

loop('按停止后结果到了、锚点读了很久：兜底计时器不把已经出了结果的一轮掐掉', async (h) => {
  const w = room(h);
  w.tr.append(ask('u-1', '开工'));
  const cli = h.script(async function* (io) {
    await io.user();
    yield w.f.init(io);
    yield* w.f.call([{ id: 'toolu_bg1', name: 'Bash', input: { command: 'npm run build', run_in_background: true } }]);
    yield w.f.sys('task_started', { task_id: 'bg1', tool_use_id: 'toolu_bg1', task_type: 'local_bash', description: '构建', is_backgrounded: true });
    yield w.f.bgChanged([{ task_id: 'bg1', task_type: 'local_bash', description: '构建' }]);
    await io.interrupted();
    yield* closing(io, w.f, '写到一半。', { bg: [BG_SHELL_INFO] });
    await io.pause('held');
  }, CONTROL);
  const call = w.chat('开工');
  await h.at(cli, 'interrupt');
  const read = hold(w.tr.file, 'lastRealUserUuid');
  const real = globalThis.setTimeout;
  const quick = mock.method(globalThis, 'setTimeout', (fn, ms, ...a) => real(fn, ms === 10_000 ? 300 : ms, ...a));
  h.stop(w.ctx.key, w.sid);
  quick.mock.restore();
  await h.until(read.hit, '开始读锚点');
  await new Promise((r) => real(r, 500));
  assert.equal(cli.proc.dead, '');
  read.release();
  await h.at(cli, 'held');
  assert.equal(w.of(call, 'bg_hold').length, 1);
  w.gen().hardStop();
  await h.done(call);
});

loop('读锚点时用户插话：插的那句得到回答，这一次的锚点不发（会挂到插话的气泡上）', async (h) => {
  const w = room(h);
  const { cli, call, read } = await readingFirst(h, w, async function* (io, u) {
    yield* closing(io, w.f, '第一段。', { result: { user_message_uuids: [u.uuid] } });
    const v = await io.user();
    w.tr.append(ask('u-2', '再补一句', 'u-1'));
    yield started(v);
    yield w.f.init(io);
    yield* closing(io, w.f, '插话的答复。', { result: { user_message_uuids: [v.uuid] } });
  });
  assert.ok(h.steer(w.ctx.key, w.sid, { message: '再补一句' }));
  read.release();
  await w.close(cli, call);
  assert.deepEqual(w.anchors(call), ['u-2']);
  assert.deepEqual(w.of(call, 'done', 'error').map((e) => [e.type, e.result]), [['done', '插话的答复。']]);
});

// ---- 换号重发的分叉点、暂停卡 ----------------------------------------------------------------

loop('撞限额换了号、正在找重发的分叉点时用户停止：不留下待回滚，也不再让前端自动重发', async (h) => {
  const w = room(h);
  const first = activeAccountId();
  const a = addAccount({ label: '备用号 A', token: 'tok-a-not-real' }), b = addAccount({ label: '备用号 B', token: 'tok-b-not-real' });
  setActive(a.id);
  setRouterSettings({ enabled: true, strategy: 'fill' });
  try {
    w.tr.append(ask('u-0', '早先的问题'), say('a-0', '早先的回答', 'u-0'), ask('u-1', '开工', 'a-0'));
    const cli = h.script(async function* (io) {
      await io.user();
      yield w.f.init(io);
      await io.pause('ready');
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.round(Date.now() / 1000) + 3600 } };
      yield w.f.result({ result: '', is_error: true, api_error_status: 429, total_cost_usd: 0 });
      await io.user();
    }, CONTROL);
    const call = w.chat('开工');
    await h.at(cli, 'ready');
    const read = hold(w.tr.file, 'findResendAnchor');
    h.resume(cli, 'ready');
    await h.until(read.hit, '开始找分叉点');
    w.gen().hardStop();
    read.release();
    await h.done(call);
    assert.equal(pendingRewindAnchor(w.sid), null);
    assert.deepEqual(w.of(call, 'interrupted', 'done', 'error').map((e) => e.type), ['interrupted']);
  } finally {
    setRouterSettings({ enabled: false });
    setActive(first);
    deleteAccount(a.id); deleteAccount(b.id);
  }
});

loop('暂停卡弹出前正在读锚点时用户停止：不再弹卡，按取消回给 CLI', async (h) => {
  const w = room(h);
  let said;
  const { call, read } = await readingFirst(h, w, async function* (io) {
    said = io.options.onUserDialog({ dialogKind: 'refusal_fallback_prompt', payload: { originalModel: 'claude-a', fallbackModel: 'claude-b' } }, { signal: io.signal });
    await io.interrupted();
    yield w.f.result({ is_error: true, subtype: 'error_during_execution' });
  });
  const asked = mock.method(sessionQuestions, 'set');
  w.gen().hardStop();
  read.release();
  assert.deepEqual(await said, { behavior: 'cancelled' });
  assert.equal(asked.mock.callCount(), 0, '会话列表不亮「待回答」');
  await h.done(call);
  assert.deepEqual(w.of(call, 'refusal_prompt', 'refusal_answer', 'anchor'), []);
});

// ---- 续聊前的清理 ----------------------------------------------------------------------------

const OLD = [ask('u-1', '早先的问题'), dead('t-1', 'u-1'), say('a-1', '早先的回答', 't-1')];

loop('清理会话记录时用户按停止：不起 CLI，报「已中断」，会话记录一行不少', async (h) => {
  const w = room(h);
  w.tr.append(...OLD);
  const before = readFileSync(w.tr.file, 'utf8');
  const read = hold(w.tr.file, 'scanDeadThinking');
  const call = w.chat('接着说');
  await h.until(read.hit, '开始清理');
  h.stop(w.ctx.key, w.sid);
  read.release();
  await h.done(call);
  assert.deepEqual(w.of(call, 'interrupted', 'done', 'error').map((e) => e.type), ['interrupted']);
  assert.equal(readFileSync(w.tr.file, 'utf8'), before);
});

loop('清理刚做完、读费用起点时用户按停止：同样不起 CLI', async (h) => {
  const w = room(h, { kind: 'user', user: 'u-cost', name: 'carol', tier: 'pro' });
  w.tr.append(ask('u-1', '早先的问题'), say('a-1', '早先的回答', 'u-1'));
  const real = fsp.open;
  let cleaned = false, reading = false, release;
  const gate = new Promise((r) => { release = r; });
  // 起会话时读这份转录的不止一处，按调用方认
  mock.method(fsp, 'open', async function (p, ...rest) {
    const from = path.resolve(String(p)) === path.resolve(w.tr.file) ? new Error().stack : '';
    if (from.includes('scanDeadThinking')) cleaned = true;
    if (from.includes('sessionCostBaseline')) { reading = true; await gate; }
    return real.call(this, p, ...rest);
  });
  syncBuiltinESMExports();   // 那一处是具名导入的 open
  const call = w.chat('接着说');
  await h.until(() => reading, '开始读费用起点');
  assert.ok(cleaned, '先清理再读费用起点');
  h.stop(w.ctx.key, w.sid);
  release();
  mock.restoreAll();
  syncBuiltinESMExports();
  await h.done(call);
  assert.deepEqual(w.of(call, 'interrupted', 'done', 'error').map((e) => e.type), ['interrupted']);
});

loop('清理会话记录时用户重发同一会话：前一条收成「已中断」，后一条清干净再起，只起一个 CLI', async (h) => {
  const w = room(h);
  w.tr.append(...OLD);
  const read = hold(w.tr.file, 'scanDeadThinking');
  const first = w.chat('第一次');
  await h.until(read.hit, '开始清理');
  const cli = h.script(async function* (io) {
    const u = await io.user();
    assert.match(u.message.content.map((b) => b.text || '').join(''), /第二次/);
    assert.deepEqual(uuids(w.tr.file), ['u-1', 'a-1'], '起 CLI 之前死块已经清掉');
    yield w.f.init(io);
    yield* closing(io, w.f, '第二次的答复。');
    await io.user();
  }, CONTROL);
  const second = w.chat('第二次');
  await h.idle(20);
  assert.equal(cli.proc, null, '前一条还没收干净，不许先起');
  read.release();
  await h.at(cli, 'user#2');
  await w.close(cli, first, second);
  assert.deepEqual(w.of(first, 'interrupted', 'done', 'error').map((e) => e.type), ['interrupted']);
  assert.deepEqual(w.of(second, 'done', 'error').map((e) => [e.type, e.result]), [['done', '第二次的答复。']]);
});

/** 以管理员身份调一次对话路由，回 [状态码, 响应体]。 */
async function post(url, data) {
  const routes = new Map();
  registerChatRoutes({ on: (m, p, fn) => routes.set(`${m} ${p}`, fn) }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), { headers: {}, method: 'POST', url });
  let code, body;
  await routes.get(`POST ${url}`)(req, { writeHead: (c) => { code = c; }, setHeader() {}, end: (b) => { body = JSON.parse(b); } });
  return [code, body];
}

// 登记在跑和挂上插话口之间隔着清理：这时来的插话要等口子挂上，不能当成「没在跑」打发回去——
// 发送方会改成普通发送，把正在准备的一轮整个顶掉，前一条消息就丢了
for (const [how, send] of [
  ['插话', (w) => post('/api/chat', { sessionId: w.sid, message: '第二条', priority: 'next' })],
  ['排队里的「立即发送」', (w) => {
    const { item } = enqueue(w.ctx.key, w.sid, { message: '第二条', attachments: [], body: { sessionId: w.sid, message: '第二条' }, headers: {} });
    return post('/api/claude/queue', { op: 'promote', session: w.sid, id: item.id });
  }],
]) {
  loop(`清理会话记录时来了${how}：等 CLI 起好插进同一轮，前一条不丢`, async (h) => {
    const w = room(h);
    w.tr.append(...OLD);
    const read = hold(w.tr.file, 'scanDeadThinking');
    const heard = [];
    const cli = h.script(async function* (io) {
      const text = (u) => u.message.content.map((b) => b.text || '').join('');
      const u = await io.user();
      heard.push(text(u));
      yield w.f.init(io);
      const v = await io.user();
      heard.push(text(v));
      yield started(v);
      yield* closing(io, w.f, '两条一起答。', { result: { user_message_uuids: [v.uuid] } });
      await io.user();
    }, CONTROL);
    const call = w.chat('第一条');
    await h.until(read.hit, '开始清理');
    const asked = send(w);
    await h.idle(20);
    assert.equal(cli.proc, null, '还在清理');
    read.release();
    const [code, body] = await asked;
    assert.deepEqual([code, body.steered], [200, true]);
    await h.at(cli, 'user#3');
    await w.close(cli, call);
    assert.deepEqual(heard.map((t) => t.match(/第.条/)?.[0]), ['第一条', '第二条']);
    assert.deepEqual(w.of(call, 'interrupted', 'done', 'error').map((e) => [e.type, e.result]), [['done', '两条一起答。']]);
    assert.equal(listQueue(w.ctx.key, w.sid).length, 0);
  });
}

loop('清理会话记录时来了插话、随后用户按停止：回「没在跑」，由发送方改走普通发送', async (h) => {
  const w = room(h);
  w.tr.append(...OLD);
  const read = hold(w.tr.file, 'scanDeadThinking');
  const call = w.chat('第一条');
  await h.until(read.hit, '开始清理');
  const asked = post('/api/chat', { sessionId: w.sid, message: '第二条', priority: 'next' });
  await h.idle(20);
  h.stop(w.ctx.key, w.sid);
  read.release();
  const [code, body] = await asked;
  assert.deepEqual([code, body.code], [409, 'not_running']);
  await h.done(call);
  assert.deepEqual(w.of(call, 'interrupted', 'done', 'error').map((e) => e.type), ['interrupted']);
});

for (const large of [true, false]) loop(large ? '大会话续聊：清理期间台账标着「启动准备」，清理完、起 CLI 时已经撤下' : '小会话续聊：清理期间台账上不标', async (h) => {
  const w = room(h);
  const prep = () => 'prep' in JSON.parse(readFileSync(path.join(dirs.data, 'inflight-runs.json'), 'utf8')).find((r) => r.sessionId === w.sid);
  const image = say('p-1', 'x'.repeat(1024 * 1024), 'u-1');
  w.tr.append(OLD[0], ...(large ? Array(64).fill(image) : []), ...OLD.slice(1));
  const read = hold(w.tr.file, 'scanDeadThinking');
  const cli = h.script(async function* (io) {
    await io.user();
    assert.ok(!uuids(w.tr.file).includes('t-1'));
    assert.equal(prep(), false, '起 CLI 时标记已撤下');
    yield w.f.init(io);
    yield* closing(io, w.f, '好。');
    await io.user();
  }, CONTROL);
  const call = w.chat('接着说');
  await h.until(read.hit, '开始清理');
  assert.equal(prep(), large);
  read.release();
  await h.at(cli, 'user#2');
  await w.close(cli, call);
  assert.deepEqual(w.of(call, 'done', 'error').map((e) => e.type), ['done']);
});

loop('思考块损坏报错后立刻重发：等旧 CLI 退干净才清理、才起新的', async (h) => {
  const w = room(h);
  w.tr.append(ask('u-1', '早先的问题'), say('a-1', '早先的回答', 'u-1'));
  const cli1 = h.script(async function* (io) {
    await io.user();
    yield w.f.init(io);
    w.tr.append(ask('u-2', '开工', 'a-1'), dead('t-2', 'u-2'), say('a-2', '半截', 't-2'));
    await io.pause('ready');
    yield w.f.result({ is_error: true, api_error_status: 400, result: 'API Error: 400 messages.1.content.0: thinking blocks in the latest assistant message cannot be modified.' });
  }, CONTROL);
  const first = w.chat('开工');
  await h.at(cli1, 'ready');
  // 旧 CLI 退得慢：return() 要等放行才算退干净
  let exit;
  const exited = new Promise((r) => { exit = r; });
  const { handle } = cli1.proc, ret = handle.return.bind(handle);
  handle.return = async (v) => { await exited; return ret(v); };
  h.resume(cli1, 'ready');
  await h.until(() => w.of(first, 'error').length, '报思考块损坏');
  const cli2 = h.script(async function* (io) {
    await io.user();
    assert.ok(!uuids(w.tr.file).includes('t-2'));
    yield w.f.init(io);
    yield* closing(io, w.f, '重发的答复。');
    await io.user();
  }, CONTROL);
  const second = w.chat('开工');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(cli2.proc, null, '旧 CLI 还在退，不许起新的');
  assert.ok(uuids(w.tr.file).includes('t-2'), '旧 CLI 还可能在写，这时不许改会话记录');
  exit();
  await h.at(cli2, 'user#2');
  await w.close(cli2, first, second);
  assert.equal(w.of(first, 'error')[0].kind, 'thinking');
  assert.deepEqual(w.of(second, 'done').map((e) => e.result), ['重发的答复。']);
});

// ---- 回滚路由 --------------------------------------------------------------------------------

loop('回滚正在读会话记录时又发来一条：按「正在生成」拒绝，不留下待回滚', async (h) => {
  const w = room(h);
  const [q1, a1, q2] = [randomUUID(), randomUUID(), randomUUID()];
  w.tr.append(ask(q1, '第一问'), say(a1, '第一答', q1), ask(q2, '第二问', a1), say(randomUUID(), '第二答', q2));
  const routes = new Map();
  registerSessionRoutes({ on: (m, p, fn) => routes.set(`${m} ${p}`, fn) }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const rewind = async () => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ sessionId: w.sid, uuid: q2, mode: 'chat' }))]), { headers: {}, method: 'POST', url: '/api/claude/rewind' });
    let code, body;
    await routes.get('POST /api/claude/rewind')(req, { writeHead: (c) => { code = c; }, end: (b) => { body = JSON.parse(b); } });
    return [code, body.ok === true];
  };
  const cli = h.script(async function* (io) {
    await io.user();
    yield w.f.init(io);
    await io.pause('busy');
    yield* closing(io, w.f, '第三答。');
    await io.user();
  }, CONTROL);
  const read = hold(w.tr.file, 'findRewindAnchors');
  const asked = rewind();
  await h.until(read.hit, '回滚开始读会话记录');
  const call = w.chat('第三问');
  await h.at(cli, 'busy');
  read.release();
  assert.deepEqual(await asked, [409, false]);
  assert.equal(pendingRewindAnchor(w.sid), null);
  h.resume(cli, 'busy');
  await w.close(cli, call);
  assert.deepEqual(await rewind(), [200, true]);
  assert.equal(pendingRewindAnchor(w.sid), a1);
});
