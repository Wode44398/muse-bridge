// 管理员代成员发起的那一轮，和成员本人的，各走各的（runtime/principal.mjs laneKey）：开子会话、会话间消息、插话、排队、停放的进程、定时任务都不混。
// 混了，代发的会花到他自己的 Key；反过来，他本人的会话会变成代发、用不了自己的 Key。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = mkdtempSync(path.join(os.tmpdir(), 'lent-lane-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), CLAUDE_CONFIG_DIR: path.join(root, 'no-login'), BRIDGE_CLAUDE_WARM_MS: '60000', BRIDGE_CLAUDE_IN_CHROME: '0' });
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
for (const d of ['vault', 'users/_system']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2, claudeAccounts: [{ id: 'a-1', label: '服主的号', token: 'HOST-TOKEN' }], claudeActiveAccount: 'a-1',
  policy: { member: { hostSubscription: true } } }));

const claude = await import('./agents/claude.mjs');
const { makeFakeSdk } = await import('./agents/testing/fake-claude-sdk.mjs');
const { closing, frames } = await import('./agents/testing/chat-kit.mjs');
const { INTERNAL_IDENTITY, REPLAY_AS_HEADER, contextFor, userIdentity } = await import('./runtime/identity.mjs');
const { drain, enqueue, listQueue, setQueueReplayer } = await import('./runtime/claude-queue.mjs');
const { findGenBySession, tryStartGen } = await import('./runtime/gen.mjs');
const F = await import('./runtime/session-family.mjs');
const { wake } = await import('./runtime/session-family/wake.mjs');
const { runRoutine } = await import('./runtime/routines-runner.mjs');
const routines = await import('./routines.mjs');
const { registerRoutineRoutes } = await import('./routes/routines.mjs');
const { registerChatRoutes } = await import('./routes/chat.mjs');
const users = await import('./users.mjs');

await users.createUser('alice', 'pw-alice-123', 'pro', { trustAck: 1 }); users.setAgents('alice', ['claude', 'studio']);
const uid = users.accountId(users.getUser('alice')), KEY = 'u:' + uid, LENT = KEY + '#lent';
const self = userIdentity(uid), proxy = { ...self, actor: 'admin' };
const own = () => contextFor(self), lent = () => contextFor(proxy);
const COOKIE = { cookie: 'bridge_user=alice-session' };   // 本人在网页上发话时记下的登录
/** 这一条重放算谁的：本人的登录 / 本人 / 代发 */
const whose = (rq) => rq.headers.cookie || rq.headers[REPLAY_AS_HEADER];

const routes = {};
const router = { on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, identify = (req) => req[INTERNAL_IDENTITY];
registerRoutineRoutes(router, { authOk: () => false, identify });
registerChatRoutes(router, { authOk: () => false, identify });
const call = (route, who, body) => new Promise((resolve) => {
  let code = 0;
  const res = { writeHead(c) { code = c; return this; }, setHeader() {}, on() {}, once() {}, write() { return true; }, end(s) { let j = {}; try { j = JSON.parse(s); } catch {} resolve({ code, ...j }); } };
  routes[route](Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {}, method: 'POST', url: route.split(' ')[1], [INTERNAL_IDENTITY]: who }), res);
});

let replays = [];
/** 正在跑的一轮；steered = 插进来的话 */
function live(sid, more = {}) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, steered: [], ...more };
  g.steer = (m) => { g.steered.push(m.message); return randomUUID(); };
  tryStartGen(KEY, g);
  return g;
}
const ended = [];
beforeEach(() => {
  for (const g of ended.splice(0)) g.done = true;
  F._resetFamily();
  replays = [];
  setQueueReplayer(async (rq) => { replays.push(rq); ended.push(live(rq.body.sessionId || rq.family.newSessionId, { family: rq.family })); return { status: 200, res: { writableEnded: false, chunks: [] } }; });
});
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

test('开子会话：代发的那一轮不拿本人的登录去开；代发过以后，本人开的照样是本人', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  F.rememberReplay(own(), { headers: COOKIE, url: '/api/chat', body: {} });
  assert.equal((await F.spawnChild(lent(), a, { title: '查一下', prompt: '查' })).ok, true);
  F.rememberReplay(lent(), { headers: { [REPLAY_AS_HEADER]: LENT }, url: '/api/chat', body: {} });   // 代发的那一轮里 agent 又发了话
  assert.equal((await F.spawnChild(own(), b, { title: '再查', prompt: '查' })).ok, true);
  assert.deepEqual(replays.map(whose), [LENT, COOKIE.cookie]);
});

test('会话间消息：代发的不插进本人正在跑的那一轮，等它收尾另按代发开；本人的照旧插进去。重启读回来仍是代发的', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const { name } = F.addLink(own(), b, { parent: a, title: 'b' }), g = live(b);
  assert.equal((await F.sendToSession(lent(), a, name, '代发的话')).how, 'queued');
  assert.deepEqual(g.steered, []);
  assert.equal((await F.sendToSession(own(), a, name, '本人的话')).how, 'inserted');
  assert.equal(g.steered.length, 1);
  await new Promise((r) => setTimeout(r));   // 收件箱落盘
  F._reloadFamily();
  F.ensureFamilyLoaded(own());
  assert.deepEqual(F._inbox(KEY, b).map((i) => [i.text, i.lent]), [['代发的话', true]]);
  g.done = true;
  assert.equal((await wake(own(), b, {})).ok, true);
  assert.deepEqual(replays.map(whose), [LENT]);
  assert.match(replays[0].body.message, /代发的话/);
});

test('会话间消息：代发的和本人的攒在一个收件箱里，先按本人送本人的；代发的开不起来，不挡着后来的本人的', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const { name } = F.addLink(own(), b, { parent: a, title: 'b' }), g = live(b);
  g.steer = () => null;
  await F.sendToSession(lent(), a, name, '代发的话');
  await F.sendToSession(own(), a, name, '本人的话');
  g.done = true;
  setQueueReplayer(async (rq) => { replays.push(rq); if (whose(rq) === LENT) return { status: 400, detail: '{"error":"该模型不可用"}' }; ended.push(live(rq.body.sessionId, { family: rq.family })); return { status: 200, res: { writableEnded: false, chunks: [] } }; });
  const turn = async () => { const r = await wake(own(), b, {}); for (const x of ended.splice(0)) x.done = true; return r.ok; };
  assert.equal(await turn(), true);
  assert.deepEqual([whose(replays[0]), /本人的话/.test(replays[0].body.message), /代发的话/.test(replays[0].body.message)], [KEY, true, false]);
  assert.equal(await turn(), false);
  assert.equal(whose(replays[1]), LENT);
  const h = live(b); h.steer = () => null;
  await F.sendToSession(own(), a, name, '本人又一句');
  h.done = true;
  assert.equal(await turn(), true);
  assert.deepEqual([whose(replays[2]), /本人又一句/.test(replays[2].body.message)], [KEY, true]);
  assert.deepEqual(F._inbox(KEY, b).map((i) => i.text), ['代发的话']);
});

test('断网最后放弃续跑：补给父会话的那份失败汇报，还记得那一轮是代发的', async () => {
  const net = await import('./runtime/net-resume.mjs');
  net._setDepsForTest({ setTimeout: () => 0, clearTimeout() {} });   // 不真去探网络
  const report = async (headers) => {
    const [a, b] = [randomUUID(), randomUUID()];
    F.addLink(own(), b, { parent: a, title: 'b' });
    net.noteNetFailure({ key: KEY, sid: b, replay: { headers, url: '/api/chat', body: {} }, family: { from: [a], calls: [] }, dataDir: own().dataDir, cwd: own().cwd });
    assert.equal(net.holdNetReport(KEY, b, { text: '断网了' }), true);
    net.cancelNetResume(KEY, b);
    return F._inbox(KEY, a).map((i) => [i.text, i.lent]);
  };
  assert.deepEqual(await report({ [REPLAY_AS_HEADER]: LENT }), [['断网了', true]]);
  assert.deepEqual(await report(COOKIE), [['断网了', undefined]]);
});

test('会话间消息：代发的那一轮顺手叫醒的会话，收件箱里全是本人的，就按本人开', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const { name } = F.addLink(own(), b, { parent: a, title: 'b' }), g = live(b);
  g.steer = () => null;   // 此刻插不进：留在收件箱
  assert.equal((await F.sendToSession(own(), a, name, '本人的话')).how, 'queued');
  g.done = true;
  assert.equal((await wake(lent(), b, {})).ok, true);
  assert.deepEqual(replays.map(whose), [KEY]);
});

test('插话与排队：代发的不插进本人的那一轮，排在后面；和本人排着的不合成一条', async () => {
  const sid = randomUUID(), g = live(sid);
  const say = (who, message, priority) => call('POST /api/chat', who, { agent: 'claude', message, sessionId: sid, priority });
  assert.deepEqual([(await say(self, '本人插话', 'next')).steered, g.steered], [true, ['本人插话']]);
  await say(self, '本人一', 'later');
  await say(self, '本人二', 'later');
  const r = await say(proxy, '代发', 'next');
  assert.deepEqual([r.queued, r.steered, g.steered.length], [true, undefined, 1]);
  const promote = (who) => call('POST /api/claude/queue', who, { op: 'promote', session: sid, id: listQueue(KEY, sid).at(-1).id });
  assert.deepEqual([(await promote(proxy)).deferred, g.steered.length], [true, 1], '代发的那一轮自己点「立即发送」也插不进去');
  // 上面注册聊天路由时换掉了重放口，这里换回来只看它发出去的是什么
  setQueueReplayer(async (rq) => { replays.push(rq); return { status: 200 }; });
  g.done = true;
  await drain(KEY, sid);
  assert.deepEqual(listQueue(KEY, sid).length, 1);
  await drain(KEY, sid);
  assert.deepEqual(replays.map((x) => [x.body.message, whose(x)]), [['本人一\n\n本人二', KEY], ['代发', LENT]]);
  const h = live(sid, { lent: true });
  await say(proxy, '代发的接着说', 'next');
  assert.deepEqual(h.steered, ['代发的接着说'], '代发的那一轮里自己人照旧插话');
  h.done = true;
});

test('停放着的进程：里面的工具绑着起它的那份身份，两边不互相接着用', async () => {
  const sdk = makeFakeSdk({ recorder: () => () => {}, snapshotOptions: () => null }), sid = randomUUID(), f = frames(sid, { cwd: own().cwd });
  let started = 0;
  claude._setQueryForTest((q) => { started++; return sdk.query(q); });
  for (let n = 0; n < 3; n++) sdk.script(async function* (io) { for (;;) { await io.user(); yield f.init(io); yield* closing(io, f, '好的'); } });
  const running = [];
  const send = async (ctx, message, sessionId) => {
    let done = false;
    const res = { headersSent: false, writableEnded: false, writeHead() { this.headersSent = true; }, setHeader() {}, on() {}, once() {}, off() {}, removeListener() {}, write(s) { if (/"type":"(?:done|error)"/.test(String(s))) done = true; return true; }, end(x) { if (x) this.write(x); this.writableEnded = true; } };
    running.push(claude.runClaudeChat({ method: 'POST', url: '/api/chat', headers: {}, on() {} }, res, { message, sessionId, model: 'claude-opus-4-8', effort: 'high', ctx }));
    for (let i = 0; i < 300 && !done; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done, message);
    return started;
  };
  assert.deepEqual([await send(own(), '一'), await send(own(), '二', sid)], [1, 1], '本人的接着用');
  assert.deepEqual([await send(lent(), '代发一', sid), await send(lent(), '代发二', sid)], [2, 2]);
  assert.equal(await send(own(), '三', sid), 3);
  await claude.releaseWarmOf(KEY);
  await Promise.all(running);
});

test('定时任务：代发的一轮里建的、改过内容的，到点按代发跑；本人自己改过又归他；代发的点「立即运行」也按代发', async () => {
  const run = async (ctx, id, trigger) => { setQueueReplayer(async (rq) => { replays.push(rq); return { status: 503, detail: '' }; }); replays = []; await runRoutine(ctx, id, trigger); return whose(replays[0]); };
  const input = { prompt: '写早报', schedule: { type: 'daily', time: '08:00' }, model: 'claude-opus-4-8' };
  const { routine: mine } = await call('POST /api/routines', self, input), { routine: his } = await call('POST /api/routines', proxy, input);
  assert.deepEqual([mine.lent, his.lent], [undefined, true]);
  assert.deepEqual([await run(own(), mine.id, 'schedule'), await run(own(), his.id, 'schedule'), await run(lent(), mine.id, 'manual')], [KEY, LENT, LENT]);
  await call('POST /api/routines/update', proxy, { id: mine.id, enabled: false });
  assert.equal(routines.get(own().dataDir, mine.id).lent, undefined, '只是停用，内容还是他写的');
  await call('POST /api/routines/update', proxy, { id: mine.id, prompt: '改写成周报' });
  await call('POST /api/routines/update', self, { id: his.id, prompt: '我自己改过了' });
  assert.deepEqual([await run(own(), mine.id, 'schedule'), await run(own(), his.id, 'schedule')], [LENT, KEY]);
});
