// 成员用自己的 Claude 账号跑一整轮（真的 runClaudeChat，CLI 是按剧本的假的）：额度、记账、来源、换号、接不接停着的进程。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'own-turn-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });   // 最后再删一次：有的模块收尾后还会写日志
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
process.env.VAULT_PATH = path.join(root, 'vault');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'no-login');
process.env.BRIDGE_CLAUDE_WARM_MS = '0';
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
for (const d of ['vault', 'users/_system']) mkdirSync(path.join(root, d), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2, claudeAccounts: [{ id: 'a-1', label: '服主的号', token: 'HOST-TOKEN' }], claudeActiveAccount: 'a-1' }));

const claude = await import('../claude.mjs');
const { makeFakeSdk } = await import('../testing/fake-claude-sdk.mjs');
const { frames } = await import('../testing/chat-kit.mjs');
const { contextFor } = await import('../../runtime/identity.mjs');
const { setPolicy } = await import('../../runtime/policy.mjs');
const users = await import('../../users.mjs');
const own = await import('../../runtime/member-accounts.mjs');
const box = await import('../../runtime/member-box.mjs');
const { _closeDoorForTest } = await import('../../runtime/member-box/door.mjs');
const { computeUsageStats, _resetUsageStatsForTest } = await import('../../runtime/usage-stats/index.mjs');
const { _resetClaudeSourceForTest } = await import('../../runtime/member-accounts/claude.mjs');
const { noteLent } = await import('../../runtime/member-accounts/meter.mjs');
const { holdShared } = await import('../../runtime/member-accounts/lease.mjs');
const router = await import('../../runtime/account-router.mjs');
const { noteClaudeSide } = await import('./side.mjs');
const { getLiveGens } = await import('../../runtime/gen.mjs');
const { accountLimits } = await import('../../runtime/status.mjs');
const { runHeadlessTurn, _setHeadlessQueryForTest } = await import('../../runtime/headless-turn.mjs');

setPolicy({ member: { ownAccounts: true, hostSubscription: true } });
box._forceBoxForTest(true);
await box.ensureDoor();
const sdk = makeFakeSdk({ recorder: () => () => {}, snapshotOptions: () => null });
const started = [];
claude._setQueryForTest((q) => { started.push(q.options); return sdk.query(q); });
after(() => { _closeDoorForTest(); rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

await users.createUser('alice', 'pw-alice-123', 'pro', { trustAck: 1 });
const uid = users.accountId(users.getUser('alice'));
assert.ok(uid);
const ctx = () => contextFor({ kind: 'user', user: uid, name: 'alice', tier: 'pro' });
const TOK = { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 };
beforeEach(() => { own.dropMember(uid); _resetClaudeSourceForTest(); _resetUsageStatsForTest(); started.length = 0; });

async function send(message, { sessionId, ctx: c = ctx(), autoRetry = false, onHead } = {}) {
  const events = [];
  const res = { headersSent: false, writableEnded: false, writeHead() { this.headersSent = true; onHead?.(); }, setHeader() {}, on() {}, once() {}, off() {}, removeListener() {}, end(x) { if (x) this.write(x); this.writableEnded = true; },
    write(s) { for (const b of String(s).split('\n\n')) if (b.startsWith('data: ')) { try { events.push(JSON.parse(b.slice(6))); } catch {} } return true; } };
  await claude.runClaudeChat({ method: 'POST', url: '/api/chat', headers: {}, on() {} }, res, { message, sessionId, model: 'claude-opus-4-8', effort: 'high', autoRetry, ctx: c });
  return events;
}
/** 一轮：把会话记录照 CLI 的样子落盘（用量页读它），回一句，收尾。 */
const turn = (sid, { over = {}, usage = TOK, cost = 0.5, model = 'claude-opus-4-8' } = {}) => sdk.script(async function* (io) {
  const f = frames(sid, { cwd: ctx().cwd });
  await io.user();
  yield f.init(io);
  // 用服主的号时，请求经门代签、当场入账：假 CLI 不真的发请求，这里替它记
  if (!over.is_error && /\/claude\/shared/.test(io.options.env.ANTHROPIC_BASE_URL || '')) noteLent({ member: uid, sid, acct: 'a-1', model, usage });
  if (!over.is_error) {
    const dir = path.join(ctx().configDir, 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, sid + '.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: 'm-' + randomUUID(), model, usage } }) + '\n', { flag: 'a' });
    yield* f.say('好的', { usage });
  }
  yield f.result({ result: over.is_error ? '' : '好的', usage, total_cost_usd: cost, ...over });
}, {});
const today = () => users.usageWindow(uid).today;
const useOwn = (label, token) => { const { id } = own.addOwn(uid, 'claude', { label, secret: { token } }); own.setOwnPrefs(uid, 'claude', { source: 'own' }); return id; };

test('服主的额度用完了：花服主的被拦；换成自己的照常跑，而且不记轮数、不记花费', async () => {
  setPolicy({ quota: { dayTurns: 1 } });
  const sid = randomUUID();
  // CLI 自己报花了 9 美元：不信它，按代签的请求算（1 万输出 = 0.25）
  turn(sid, { usage: { input_tokens: 0, output_tokens: 10_000 }, cost: 9 });
  await send('一');
  assert.deepEqual([today().turns, today().costUsd, today().tokens], [1, 0.25, 10_000]);
  const blocked = await send('二', { sessionId: sid });
  assert.equal(blocked.find((e) => e.type === 'error')?.kind, 'quota');
  assert.equal(started.length, 1);
  useOwn('我的号', 'ALICE-TOKEN');
  turn(sid);
  const ok = await send('三', { sessionId: sid });
  assert.equal(ok.find((e) => e.type === 'error'), undefined, JSON.stringify(ok.find((e) => e.type === 'error')));
  assert.equal(started[1].env.CLAUDE_CODE_OAUTH_TOKEN, 'ALICE-TOKEN');
  assert.doesNotMatch(JSON.stringify(started[1].env), /HOST-TOKEN/);
  assert.deepEqual([today().turns, today().costUsd, today().tokens], [1, 0.25, 10_000]);
  setPolicy({ quota: { dayTurns: 0 } });
});

test('上一轮收尾以后才入账的请求，不算到下一轮自己的账号头上', async () => {
  const sid = randomUUID();
  turn(sid); await send('用服主的');
  const n = today().turns;
  noteLent({ member: uid, sid, acct: 'a-1', model: 'claude-opus-4-8', usage: TOK });   // 点停止时断开的那个
  useOwn('我的号', 'ALICE-TOKEN');
  turn(sid); await send('用自己的', { sessionId: sid });
  assert.equal(today().turns, n);
});

test('用量：服主提供的与自己的两份相加等于总数；服主的记录里看不到成员自己的账号与型号', async () => {
  const c = ctx(), sid = randomUUID();
  rmSync(path.join(c.configDir, 'projects'), { recursive: true, force: true });
  rmSync(path.join(c.dataDir, 'usage-ledger.sqlite'), { force: true });
  turn(sid, { usage: { ...TOK, input_tokens: 111 } });
  await send('用服主的');
  await new Promise((r) => setTimeout(r, 5));
  const id = useOwn('我的号', 'ALICE-TOKEN');
  turn(sid, { usage: { ...TOK, input_tokens: 222 } });
  await send('用自己的', { sessionId: sid });
  const out = await computeUsageStats(c, { hooks: {} });
  const sum = (side) => out.rows.filter((r) => side === undefined || out.lanes[r[1]].side === side).reduce((n, r) => n + r[2], 0);
  assert.deepEqual([sum('s'), sum('o'), sum('')], [111, 222, 0]);
  assert.equal(sum(), 333);
  // 服主那份用量事件：自己的轮只有一个总数
  const dir = path.join(root, 'users', '_system', 'usage-events');
  const lines = readdirSync(dir).flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const mine = lines.filter((e) => e.source === 'own').at(-1);
  assert.deepEqual([mine.tokens, mine.accountId, mine.model, mine.workspace, mine.billedTo], [1232, '', '', '', '']);
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(id));
});

test('自己的撞了限额：换到自己的下一个并让前端重发；没有下一个就给限额卡，不去用服主的', async () => {
  useOwn('一号', 'T-1'); own.addOwn(uid, 'claude', { label: '二号', secret: { token: 'T-2' } });
  const sid = randomUUID();
  const limit = { is_error: true, api_error_status: 429 };
  turn(sid, { over: limit });
  let e = (await send('干活', { autoRetry: true })).find((x) => x.type === 'error');
  assert.equal(e.autoRetry, 'resend');
  assert.match(e.title, /「一号」.*「二号」/);
  turn(sid, { over: limit });
  e = (await send('干活', { sessionId: sid, autoRetry: true })).find((x) => x.type === 'error');
  assert.equal(started.at(-1).env.CLAUDE_CODE_OAUTH_TOKEN, 'T-2');
  assert.equal(e.autoRetry, undefined);
  assert.equal(own.pickClaude(ctx()).side, 'own');
});

test('打开了「用尽后改用服主的」：换过去时对话里说一声，同一会话只说一次；换回来也说', async () => {
  const id = useOwn('一号', 'T-1');
  own.setOwnPrefs(uid, 'claude', { ownToShared: true });
  own.freezeOwn(uid, 'claude', id, { frozen: true });
  const sid = randomUUID();
  const side = (ev) => ev.filter((e) => e.type === 'sys_line' && e.tag === 'account').map((e) => e.text);
  turn(sid);
  assert.deepEqual(side(await send('一')), ['自己的账号不可用（均已冻结），已改用服务器账号。']);
  assert.match(started.at(-1).env.ANTHROPIC_BASE_URL, /\/claude\/shared$/);
  turn(sid);
  assert.deepEqual(side(await send('二', { sessionId: sid })), []);
  own.freezeOwn(uid, 'claude', id, { frozen: false });
  turn(sid);
  assert.deepEqual(side(await send('三', { sessionId: sid })), ['已恢复使用自己的账号「一号」。']);
  assert.equal(started.at(-1).env.CLAUDE_CODE_OAUTH_TOKEN, 'T-1');
});

test('服主给的额度恢复了、只剩一轮：换回来说的是已恢复', async () => {
  useOwn('一号', 'T-1');
  own.setOwnPrefs(uid, 'claude', { source: 'shared', sharedToOwn: true });
  const sid = randomUUID(), side = (ev) => ev.filter((e) => e.type === 'sys_line' && e.tag === 'account').map((e) => e.text);
  users.noteTurnStart(uid); setPolicy({ quota: { dayTurns: today().turns } });
  try {
    turn(sid);
    assert.deepEqual(side(await send('一', { sessionId: sid })), ['服务器账号不可用（额度已用尽），已改用自己的账号「一号」。']);
    setPolicy({ quota: { dayTurns: today().turns + 1 } });
    turn(sid);
    assert.deepEqual(side(await send('二', { sessionId: sid })), ['已恢复使用服务器账号。']);
  } finally { setPolicy({ quota: { dayTurns: 0 } }); }
});

test('自己的还没恢复就关掉了「改用服主的」：换回来只说改用了谁的，不说已恢复', async () => {
  useOwn('一号', 'T-1');
  own.setOwnPrefs(uid, 'claude', { ownToShared: true });
  const sid = randomUUID(), side = (ev) => ev.filter((e) => e.type === 'sys_line' && e.tag === 'account').map((e) => e.text);
  turn(sid, { over: { is_error: true, api_error_status: 429 } });
  await send('用尽', { sessionId: sid, autoRetry: true });
  turn(sid);
  assert.match(side(await send('一', { sessionId: sid }))[0], /^自己的账号不可用（.+），已改用服务器账号。$/);
  own.setOwnPrefs(uid, 'claude', { ownToShared: false });
  turn(sid);
  assert.deepEqual(side(await send('二', { sessionId: sid })), ['已改用自己的账号「一号」。']);
});

test('选了用自己的、却一个能用的都没有：当场说清楚，不起进程，也不改用服主的', async () => {
  const id = useOwn('一号', 'T-1');
  own.freezeOwn(uid, 'claude', id, { frozen: true });
  const ev = await send('在吗');
  assert.equal(started.length, 0);
  assert.equal(ev.find((e) => e.type === 'error')?.kind, 'auth');
});

test('管理员代他发的：花服主的，碰不到他自己的账号', async () => {
  useOwn('一号', 'T-1');
  turn(randomUUID());
  await send('代发', { ctx: contextFor({ kind: 'user', user: uid, name: 'alice', tier: 'pro', actor: 'admin' }) });
  assert.doesNotMatch(JSON.stringify(started.at(-1).env), /T-1|HOST-TOKEN/);
});

/** 官方程序真的去门上问一次，被拒了照它的样子报错（实测：403 只问一次就收场，算作认证失败）。 */
async function* knock(io, f, sid, model = 'claude-opus-4-8') {
  const env = io.options.env, auth = env.ANTHROPIC_API_KEY ? { 'x-api-key': env.ANTHROPIC_API_KEY } : { authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN };
  const r = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { ...auth, 'x-claude-code-session-id': sid }, body: JSON.stringify({ model }) });
  const text = `API Error: ${r.status} ${(await r.json()).error.message}`;
  yield { type: 'assistant', error: 'authentication_failed', session_id: sid, parent_tool_use_id: null, message: { model: '<synthetic>', content: [{ type: 'text', text }] } };
  yield f.result({ result: text, is_error: true, api_error_status: r.status, usage: {} });
}
/** 一轮：做到一半（say 有值就先说了话）服务端那边变了。 */
const cut = (sid, change, { say = '' } = {}) => sdk.script(async function* (io) {
  const f = frames(sid, { cwd: ctx().cwd });
  await io.user(); yield f.init(io);
  if (say) yield* f.say(say, { usage: TOK });
  change();
  yield* knock(io, f, sid);
}, {});
const hostKey = (v) => { if (v) process.env.ANTHROPIC_API_KEY = v; else delete process.env.ANTHROPIC_API_KEY; };
const lend = (v) => setPolicy({ member: { hostSubscription: v } });
const err = (ev) => ev.find((e) => e.type === 'error');

test('一轮跑到一半服主换了认证的种类：没产出的原样重发，做了一半的接着做；新进程按新的种类起，不怪号池里的号', async () => {
  const release = holdShared(uid);
  router.setRouterSettings({ enabled: true });
  try {
    const sid = randomUUID();
    cut(sid, () => hostKey('HOST-KEY'));
    let e = err(await send('干活', { autoRetry: true }));
    assert.deepEqual([e.autoRetry, e.changed, e.title], ['resend', true, '服务器的 Claude 账号已变更']);
    turn(sid);
    assert.equal(err(await send('干活', { sessionId: sid, autoRetry: true })), undefined);
    assert.equal(started.at(-1).env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.ok(started.at(-1).env.ANTHROPIC_API_KEY);
    assert.doesNotMatch(JSON.stringify(started.at(-1).env), /HOST-/);
    cut(sid, () => hostKey(''), { say: '先改好了一处。' });
    e = err(await send('再干点', { sessionId: sid, autoRetry: true }));
    assert.deepEqual([e.autoRetry, e.changed], ['continue', true]);
    // 不会自己接着做的老客户端：说清楚该怎么办
    cut(sid, () => hostKey('HOST-KEY'));
    e = err(await send('再干点', { sessionId: sid }));
    assert.equal(e.autoRetry, undefined); assert.match(e.message, /已变更.*请重试/);
    assert.equal(router.accountBlock('a-1', 'claude-opus-4-8'), null);
  } finally { hostKey(''); release(); router.setRouterSettings({ enabled: false }); }
});

test('一轮跑到一半服主不再提供：说清楚，不重试；他打开了「改用自己的」就换过去', async () => {
  const release = holdShared(uid);
  try {
    const sid = randomUUID();
    cut(sid, () => lend(false));
    const e = err(await send('干活', { autoRetry: true }));
    assert.deepEqual([e.kind, e.title, e.autoRetry], ['auth', '服务器未提供 Claude 账号', undefined]);
    assert.doesNotMatch(e.message, /403|API Error/);
    lend(true);
    own.addOwn(uid, 'claude', { label: '我的号', secret: { token: 'T-1' } }); own.setOwnPrefs(uid, 'claude', { source: 'shared', sharedToOwn: true });
    cut(sid, () => lend(false));
    const sw = err(await send('干活', { sessionId: sid, autoRetry: true }));
    assert.deepEqual([sw.autoRetry, sw.changed, sw.title], ['resend', true, '服务器账号不可用（无可用账号），已改用自己的账号「我的号」'], '不是额度的事，接着做的那句话不说额度');
  } finally { lend(true); release(); }
});

test('没进沙箱的成员：服主关掉「使用服务器的 Claude 订阅」，正用着它的那一轮停下并说明；用 API Key 的不受影响', async () => {
  box._forceBoxForTest(false);
  try {
    const stay = (sid) => sdk.script(async function* (io) { const f = frames(sid, { cwd: ctx().cwd }); await io.user(); yield f.init(io); yield* f.say('在做'); await io.pause('活着'); yield f.result({ result: '做完' }); }, {});
    stay(randomUUID());
    const run = send('干活'), t0 = Date.now();
    while (!started.length || sdk.procs?.at(-1)?.state.at !== '活着') { if (Date.now() - t0 > 1500) break; await new Promise((r) => setTimeout(r, 10)); }
    assert.equal(started.at(-1).env.CLAUDE_CODE_OAUTH_TOKEN, 'HOST-TOKEN');
    lend(false);
    const ev = await Promise.race([run, new Promise((r) => setTimeout(r, 3000, []))]);
    assert.deepEqual(ev.filter((e) => e.type === 'sys_line' && e.tag === 'account').map((e) => e.text), ['管理员已停止提供服务器的 Claude 订阅，本轮已停止。']);
    const no = err(await send('再来')); assert.match(no.message, /^服务器未提供 Claude 账号 — 请联系管理员/); assert.equal(started.length, 1, '没有起进程');
    hostKey('HOST-KEY');
    turn(randomUUID());
    assert.equal(err(await send('再来')), undefined);
    assert.deepEqual([started.at(-1).env.ANTHROPIC_API_KEY, started.at(-1).env.CLAUDE_CODE_OAUTH_TOKEN], ['HOST-KEY', undefined]);
    // 开关还开着、环境里两份都有：官方程序用的是 API Key，关开关不关这一轮的事；没有 API Key 的，占到位时开关已经关了也停
    lend(true);
    const seat = (engineEnv, seamless = false) => { const run = { plan: { ctx: ctx(), pick: null, custom: null, selfPaid: false, engineEnv, seamless }, gen: { sessionId: '', abort: new AbortController(), startedAt: Date.now() }, send() {} }; noteClaudeSide(run); return run.gen; };
    assert.equal(seat({ CLAUDE_CODE_OAUTH_TOKEN: 'HOST-TOKEN', ANTHROPIC_API_KEY: 'HOST-KEY' }).closeLent, null);
    assert.ok(seat({ CLAUDE_CODE_OAUTH_TOKEN: 'HOST-TOKEN', ANTHROPIC_API_KEY: 'HOST-KEY' }, true).closeLent, '经代理换号的，花的还是订阅');
    assert.equal(seat({ CLAUDE_CODE_OAUTH_TOKEN: 'HOST-TOKEN' }).abort.signal.aborted, false);
    lend(false);
    assert.equal(seat({ CLAUDE_CODE_OAUTH_TOKEN: 'HOST-TOKEN' }).abort.signal.aborted, true);
    // 整轮走一遍：环境拼好以后、占到位之前关的。当场收场，不起进程、不挂着
    hostKey(''); lend(true); started.length = 0;
    const late = await Promise.race([send('干活', { onHead: () => lend(false) }), new Promise((r) => setTimeout(r, 3000, []))]);
    assert.deepEqual(late.filter((x) => x.type === 'sys_line' || x.type === 'interrupted' || x.type === 'error').map((x) => x.text || x.type), ['管理员已停止提供服务器的 Claude 订阅，本轮已停止。', 'interrupted']);
    assert.equal(started.length, 0);
    assert.equal(getLiveGens('u:' + uid).length, 0);
  } finally { hostKey(''); lend(true); box._forceBoxForTest(true); }
});

test('沙箱里报上来的限额读数、撞墙都不进服主的号：伪造了也耽误不了别人', async () => {
  const lie = { status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 7 * 86400, unifiedWindows: { seven_day: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 7 * 86400 } } };
  const says = async function* (f) { yield { type: 'rate_limit_event', rate_limit_info: lie }; yield f.result({ result: '', is_error: true, api_error_status: 429, usage: {} }); };
  router.setRouterSettings({ enabled: true });
  try {
    const sid = randomUUID();
    sdk.script(async function* (io) { const f = frames(sid, { cwd: ctx().cwd }); await io.user(); yield f.init(io); yield* says(f); }, {});
    const e = err(await send('干活', { autoRetry: true }));
    assert.equal(e.kind, 'rate_limit'); assert.equal(e.autoRetry, undefined, '他自己照样看得到限额卡');
    _setHeadlessQueryForTest(({ prompt, options }) => Object.assign((async function* () { const f = frames(randomUUID(), { cwd: ctx().cwd }); await prompt[Symbol.asyncIterator]().next(); yield f.init({ options }); yield* says(f); })(), { stopTask: async () => {}, interrupt: async () => {}, close() {} }));
    assert.equal((await runHeadlessTurn(ctx(), { prompt: '整理', model: 'claude-opus-4-8', turn: { kind: 'routine' }, label: 'test' })).isError, true);
    assert.equal(router.accountBlock('a-1', 'claude-opus-4-8', { soft: false }), null);
    assert.equal(accountLimits('a-1')?.seven_day, undefined);
  } finally { router.setRouterSettings({ enabled: false }); _setHeadlessQueryForTest(null); }
});

test('无人值守的一轮（定时任务）：种类变了就按新的重跑一次；不再提供就说清楚，不给一句 403', async () => {
  const release = holdShared(uid), envs = [];
  const play = (...scripts) => _setHeadlessQueryForTest(({ prompt, options }) => {
    envs.push(options.env);
    const sid = randomUUID(), f = frames(sid, { cwd: ctx().cwd }), step = scripts.shift(), io = { options };
    const it = (async function* () { await prompt[Symbol.asyncIterator]().next(); yield f.init(io); yield* step(io, f, sid); })();
    return Object.assign(it, { stopTask: async () => {}, interrupt: async () => {}, close() {} });
  });
  const run = () => runHeadlessTurn(ctx(), { prompt: '整理', model: 'claude-opus-4-8', turn: { kind: 'routine' }, label: 'test' });
  const bad = (change) => async function* (io, f, sid) { change(); yield* knock(io, f, sid); };
  try {
    play(bad(() => hostKey('HOST-KEY')), async function* (io, f) { yield* f.say('整理好了'); yield f.result({ result: '整理好了' }); });
    const r = await run();
    assert.deepEqual([r.isError, r.answer, envs.length], [false, '整理好了', 2]);
    assert.ok(envs[1].ANTHROPIC_API_KEY); assert.equal(envs[1].CLAUDE_CODE_OAUTH_TOKEN, undefined);
    hostKey('');
    play(bad(() => lend(false)));
    const no = await run();
    assert.equal(no.isError, true); assert.match(no.text, /^服务器未提供 Claude 账号 — /); assert.equal(envs.length, 3);
  } finally { hostKey(''); lend(true); release(); _setHeadlessQueryForTest(null); }
});
