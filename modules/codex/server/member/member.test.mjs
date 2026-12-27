// 进沙箱的成员用 Codex：自己的账号直连、服主的账号从门走，互不可见、不悄悄换边，会话跟着账号搬。真沙箱只有 Linux 上有，这里照它的
// 样子拼环境，用假的 Codex 程序（testing/fake-codex.mjs）和假上游从头跑到尾。真程序那份在 member.it.test.mjs。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { UP, addKey, addLogin, answer, box, chat, config, creds, ctxOf, every, fakeEnv, homeOf, host, idOf, lend, limits, login, loginDoc, memberDir, own, pool, post, prefer, quiet, reset, root, seats, seen, setPolicy, sse, users, whoOf } from '../testing/member-harness.mjs';

const { findRollouts, orphansRoot } = await import('../pool/homes.mjs');
const { pickAccount, reachable } = await import('../pool/router.mjs');
const { listAppServers } = await import('../runtime/instances.mjs');
const { poolSnapshot } = await import('../pool/index.mjs');
const { claimThread, threadAccount } = await import('../ownership.mjs');
const { findGenBySession, getLiveGens } = await import('@bridge/core/runtime/gen.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { hubCatalog } = await import('../hub/provider.mjs');
const { codexCollabDriver } = await import('../collab.mjs');
const { deleteCodexThread } = await import('../threads/delete.mjs');
const { createProject } = await import('../codex-projects.mjs');
const { isChatgpt } = await import('../pool/lend.mjs');
const { codexGenKey } = await import('../agents/codex/gen.mjs');
const { forgetOwner, ownerOf, rememberOwner } = await import('../agents/codex/adopt.mjs');
const { fork } = await import('../threads/ops.mjs');
const hist = await import('../codex-history.mjs');
const { codexChatEntry } = await import('../agents/codex/chat-entry.mjs');
const { stopLendingChatgpt, wireAccountLifecycle } = await import('../lifecycle.mjs');
const { codexGate, pickCodex } = await import('./pick.mjs');
const { quotaBlock } = await import('@bridge/core/runtime/quota.mjs');
const { getUsageStats } = await import('@bridge/core/runtime/usage-stats.mjs');
const { memberShare } = await import('@bridge/core/routes/usage-stats.mjs');
const { policyDefaults } = await import('../approvals/index.mjs');
const { knownModel, mergedModels } = await import('../models/catalog.mjs');
const { agentStatusList } = await import('@bridge/core/runtime/agent-status.mjs');

const alice = idOf('alice'), bob = idOf('bob');
const turnsToday = (id) => users.usageWindow(id).today.turns, tokensToday = (id) => users.usageWindow(id).today.tokens;
beforeEach(reset);

test('开放：沙箱里放开了的，成员默认就有，服主逐人关掉就没有；这台服务器没点名 codex 时谁都没有；没开沙箱照旧只给勾过的完全信任档', () => {
  assert.equal(ctxOf('alice').allowCodex, true);
  users.setAgents('alice', ['claude']);
  assert.equal(ctxOf('alice').allowCodex, false);
  users.setAgents('alice', ['claude', 'codex']);
  config.memberBox = { enabled: true };
  assert.deepEqual([ctxOf('alice').allowCodex, ctxOf('bob').allowCodex], [false, false], '接好了、没在真机器上验过：不写进 memberBox.agents 就不给');
  const page = () => { const a = agentStatusList().find((x) => x.id === 'codex'); return [a.boxClosed, a.fullTrust]; };
  assert.deepEqual(page(), [true, false], '管理员那边写明是沙箱里还没开放');
  box._forceBoxForTest(false);
  assert.deepEqual([ctxOf('alice').allowCodex, ctxOf('bob').allowCodex], [false, true], '没开沙箱：照旧只给完全信任档');
  assert.deepEqual(page(), [false, true]);
  // 账号页上写的原因：开关里只要有一个开着，就说是没有沙箱，不说「管理员未开放」
  setPolicy({ member: { ownChatgpt: false } });
  assert.deepEqual([codexGate(ctxOf('bob')).why, (setPolicy({ member: { ownKeys: false } }), codexGate(ctxOf('bob')).why)], ['off', 'disabled']);
  box._forceBoxForTest(true);
  config.memberBox = { enabled: true, agents: ['codex'] };
  assert.deepEqual(page(), [false, false]);
});

test('没有能用的账号：对话页的快照带着怎么引导他', async () => {
  const at = async (n) => (await poolSnapshot(ctxOf(n))).blocked;
  assert.deepEqual([(await at('alice')).title, (await at('alice')).go], ['服务器未提供 Codex 账号', 'add']);
  const a = addLogin('alice', 'alice');
  assert.equal(await at('alice'), undefined);
  own.freezeOwn(alice, 'codex', a, { frozen: true });
  assert.equal((await at('alice')).go, 'fix');
  lend('cx-key', { OPENAI_API_KEY: 'sk-host-0001' }, { kind: 'apikey' });
  assert.equal(await at('bob'), undefined, '服主共享着一个');
});

test('服主的 ChatGPT 订阅借不借另有开关：关着时成员够不着 ChatGPT 登录的号，API Key 的号照用；服务账号与管理员不受影响', () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  lend('cx-key', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-host' }, { kind: 'apikey' });
  const ids = (ctx) => reachable(ctx).map((a) => a.id);
  assert.deepEqual(ids(ctxOf('bob')), ['cx-chat', 'cx-key']);
  setPolicy({ member: { hostChatgpt: false } });
  assert.deepEqual([ids(ctxOf('bob')), ids(ctxOf('bot')), ids({ kind: 'admin' })], [['cx-key'], ['cx-chat', 'cx-key'], ['local', 'cx-chat', 'cx-key']]);
  pool.updateAccount('cx-key', { shared: false });
  assert.equal(pickAccount(ctxOf('bob')).accountId, null);
  assert.equal(pickCodex(ctxOf('bob')).title, '管理员未向成员提供服务器的 ChatGPT 订阅');
  // 本机账号：还不知道用什么登录时按 ChatGPT 算
  pool.updateAccount('local', { shared: true });
  assert.deepEqual(ids(ctxOf('bob')), []);
  pool.noteAccountInfo('local', { authMode: 'apiKey' });
  assert.deepEqual(ids(ctxOf('bob')), ['local']);
  pool.updateAccount('local', { shared: false });
  pool.noteAccountInfo('local', { authMode: null });
});

test('用自己的账号：官方程序拿着自己的登录直连，不经门、不占服务器额度，来源记成自己的；明文只在跑着的时候在内存盘上', async () => {
  const id = addLogin('alice', 'alice', '工作号'), ctx = ctxOf('alice');
  prefer('alice', { source: 'own' });
  const before = [turnsToday(alice), tokensToday(alice)];
  assert.equal(codexChatEntry.selfPaid(ctx, { sessionId: null, parsed: {} }), true);
  const r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual([whoOf(seen[0].token), seen[0].workspace, seen[0].url], ['alice', 'ws-alice', '/responses']);
  assert.deepEqual([turnsToday(alice), tokensToday(alice)], before);
  assert.equal(threadAccount(r.sid), id);
  assert.equal(own.sourceReader(ctx)('codex', r.sid, '', Date.now()), 'o');
  // Codex 自己的命令沙箱在他的沙箱里建不起来：默认档是「只能写工作区」，交给程序的是完全访问，边界在外面那层
  assert.deepEqual([policyDefaults(ctx).sandbox, JSON.parse(seen[0].body.toString()).sandbox], ['workspace-write', 'danger-full-access']);
  // 他的账号有哪些型号只有他看得到
  assert.deepEqual([mergedModels(ctx).map((m) => m.model), knownModel('gpt-t', ctx)], [['gpt-t'], true]);
  for (const other of [ctxOf('bob'), { kind: 'admin' }, null]) assert.deepEqual([mergedModels(other), knownModel('gpt-t', other)], [null, false]);
  const mem = path.join(root, 'mem', alice, 'codex', id, 'auth.json');
  assert.ok(existsSync(mem));
  assert.doesNotMatch(every(memberDir(alice)) + every(path.join(root, 'users', '_system')) + every(path.join(root, 'codex')), /refresh-alice/, '别处一份明文都没有');
  // 官方程序自己续了期：存回密文，进程停了明文就没了
  writeFileSync(mem, JSON.stringify(loginDoc('alice2', { at: '2026-12-24T00:00:00Z' })));
  await quiet();
  assert.equal(existsSync(mem), false);
  assert.equal(own.ownSecret(alice, 'codex', id).auth.tokens.refresh_token, 'refresh-alice2');
  // 上一条命留下的旧文件不盖掉更新的那份
  mkdirSync(path.dirname(mem), { recursive: true });
  writeFileSync(mem, JSON.stringify(loginDoc('alice')));
  creds.keepAuth(seats.seatOf(ctx, id));
  assert.equal(own.ownSecret(alice, 'codex', id).auth.tokens.refresh_token, 'refresh-alice2');
});

test('用服主的账号：沙箱里只有占位登录，门只换凭据、别的头原样过去；用了多少当场记，读数记到服主的号上', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt', plan: 'pro' });
  const ctx = ctxOf('alice'), spent = tokensToday(alice);
  answer.with = () => ({ headers: { 'x-codex-primary-used-percent': '37', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': '4102444800' } });
  const r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual([whoOf(seen[0].token), seen[0].workspace], ['host', 'ws-host']);
  assert.deepEqual([seen[0].headers['session-id'], seen[0].headers.originator, seen[0].headers['user-agent']], [r.sid, 'codex_cli_rs', 'fake-codex/1'], '不是凭据的一个不动');
  assert.equal(tokensToday(alice) - spent, 110);
  assert.equal(own.sourceReader(ctx)('codex', r.sid, '', Date.now()), 's');
  assert.equal(limits.cachedLimits('cx-chat').buckets[0].windows[0].usedPercent, 37);
  const here = every(memberDir(alice)) + every(path.join(root, 'mem'));
  assert.doesNotMatch(here, /refresh-host|ws-host/);
  assert.match(here, /bridge placeholder|YnJpZGdlIHBsYWNlaG9sZGVy|bridge/);
  assert.equal(threadAccount(r.sid), 'cx-chat', '台账里记的是号，不是座位');
  const token = JSON.parse(readFileSync(path.join(root, 'mem', alice, 'codex', 'cx-chat', 'auth.json'), 'utf8')).tokens.access_token;
  const raw = await fetch(box.doorUrl(alice, 'codex', '/cx-chat/responses'), { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' });
  assert.deepEqual([raw.status, raw.headers.get('openai-organization')], [200, null], '服主是谁的，不带出去');
  // API Key 的号：没有工作区编号这个头，门也不替它加
  pool.removeAccount('cx-chat');
  lend('cx-key', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-host-key' }, { kind: 'apikey' });
  const k = await chat(ctx, '再来');
  assert.equal(k.text, '好', k.error);
  assert.deepEqual([seen.at(-1).token, 'chatgpt-account-id' in seen.at(-1).headers], ['sk-host-key', false]);
});

test('门：Codex 没开着、不再共享、路径不对、带的不是占位凭据、额度用完都不给，也不回 401；别人的账号 ID 一律没有', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const mineId = addLogin('bob', 'bob');
  const ask = async (n, acct, { route = '/responses', token = '', method = 'POST', more = {} } = {}) => {
    const real = JSON.parse(readFileSync(path.join(root, 'mem', alice, 'codex', 'cx-chat', 'auth.json'), 'utf8')).tokens.access_token;
    const r = await fetch(box.doorUrl(idOf(n), 'codex', `/${acct}${route}`), { method, headers: { authorization: 'Bearer ' + (token || real), ...more }, ...(method === 'POST' ? { body: '{}' } : {}) });
    return [r.status, await r.text()];
  };
  assert.equal((await chat(ctxOf('alice'), '你好')).text, '好');
  seen.length = 0;
  assert.equal((await ask('alice', 'cx-chat'))[0], 200);
  assert.equal((await ask('alice', 'cx-chat', { route: '/models', method: 'GET' }))[0], 200);
  for (const route of ['/backend/api/codex/usage', '/responses/../../me', '/files', '/v1/responses']) assert.equal((await ask('alice', 'cx-chat', { route }))[0], 404, route);
  assert.match((await ask('bob', 'cx-chat'))[1], /运行时才能使用/, '他自己的 Codex 没开着');
  assert.match((await ask('alice', 'cx-chat', { token: 'sk-something-else' }))[1], /未携带服务器提供的凭据/);
  for (const h of ['openai-organization', 'openai-project']) assert.match((await ask('alice', 'cx-chat', { more: { [h]: 'org-other' } }))[1], /指定了其他组织或项目/, '拿服主的 Key 去花他别的组织的钱');
  // 撞线冷却着：拉一次型号不算恢复，真跑成一次才算
  limits.markLimited('cx-chat', { until: Date.now() + 3600_000 });
  assert.equal((await ask('alice', 'cx-chat', { route: '/models', method: 'GET' }))[0], 200);
  assert.ok(limits.cooling('cx-chat'));
  assert.equal((await ask('alice', 'cx-chat'))[0], 200);
  assert.equal(limits.cooling('cx-chat'), null);
  for (const acct of [mineId, 'cx-nope', 'local']) assert.deepEqual([(await ask('alice', acct))[0], /停止共享/.test((await ask('alice', acct))[1])], [400, true], acct);
  setPolicy({ quota: { dayTurns: 1 } });
  users.noteTurnStart(alice);
  assert.match((await ask('alice', 'cx-chat'))[1], /额度|上限/);
  setPolicy({ quota: { dayTurns: 1000 } });
  pool.updateAccount('cx-chat', { shared: false });
  assert.match((await ask('alice', 'cx-chat'))[1], /停止共享/);
  assert.equal(seen.filter((s) => s.method === 'POST').length, 2, '被拒的一个都没发出去');
});

test('沙箱里的程序谎报线程号：冒用不了别人的会话，也领不走服务器上的记录', async () => {
  const theirs = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff00a1', loose = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff00a2', admin = { kind: 'admin', key: 'admin' };
  addLogin('alice', 'alice'); prefer('alice', { source: 'own' });
  const ctx = ctxOf('alice'), { sid } = await chat(ctx, '你好');
  // 服主的一个会话（台账里有、登记过主人），和他在桌面版里开的一个（台账里没有，只有记录）
  claimThread(admin, theirs, 'local'); rememberOwner(theirs, { ctx: admin, cwd: root, approvalPolicy: 'never', sandbox: 'danger-full-access', accountId: 'local', home: root });
  const desk = path.join(root, 'local-codex', 'sessions', '2026', '12', '01'); mkdirSync(desk, { recursive: true });
  writeFileSync(path.join(desk, `rollout-2026-12-01T08-00-00-${loose}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: loose, text: '服主的悄悄话' } }) + '\n');
  // 自己的进程说「服主那个会话开始了一轮」
  const server = seats.seatServer(seats.seatOf(ctx, threadAccount(sid)));
  server._handleNotification('turn/started', { threadId: theirs, turn: { id: 'x1' } });
  assert.deepEqual([server.turns.size, getLiveGens(codexGenKey('admin')).length], [0, 0]);
  for (const id of [theirs, loose]) {
    await quiet(); fakeEnv.FAKE_THREAD_ID = id; seen.length = 0;
    const fresh = await chat(ctx, '新开一个');
    assert.match(fresh.error, /会话编号无效/, id);
    assert.match((await chat(ctx, '接着说', sid)).error, /会话编号无效/, '续的也得是要的那一条');
    delete fakeEnv.FAKE_THREAD_ID; await quiet(); await chat(ctx, '好了', sid); fakeEnv.FAKE_THREAD_ID = id; await quiet();
    await assert.rejects(() => fork(ctx, { session: sid }), /无效|没有返回/);
    delete fakeEnv.FAKE_THREAD_ID; await quiet();
    assert.deepEqual(seen.map((s) => JSON.parse(s.body.toString()).input), ['好了'], '一轮都没跑');
  }
  assert.deepEqual([threadAccount(theirs), threadAccount(loose), ownerOf(theirs).ctx.key, ownerOf(loose)], ['local', null, 'admin', null]);
  assert.doesNotMatch(every(memberDir(alice)), /悄悄话/);
  forgetOwner(theirs);
  // 编号要完整：报一个日期的话，文件名里带那个日期的全对得上，删会话时会把服主那天的记录都删了
  for (const id of ['2026-12-01', '2027-01-', loose.slice(0, 20)]) {
    fakeEnv.FAKE_THREAD_ID = id; await quiet();
    assert.match((await chat(ctx, '新开一个')).error, /会话编号无效/, id);
    assert.equal(threadAccount(id), null);
    claimThread(ctx, id, 'local'); hist.ensureConversation(id, ctx.codexHist, { titleHint: 'x' });   // 就算混进了台账，删的时候也动不了服务器这边
    await deleteCodexThread(ctx, id);
  }
  delete fakeEnv.FAKE_THREAD_ID; await quiet();
  assert.equal(readdirSync(desk).length, 1);
  assert.deepEqual([findRollouts(desk, loose).length, findRollouts(desk, '2026-12-01').length, findRollouts(desk, '').length], [1, 0, 0]);
});

test('服主的登录过期：叫主机那边的官方程序去续，Bridge 自己不碰；续了还不行就记到这个号上，沙箱里看不到 401', async () => {
  lend('cx-chat', loginDoc('old'), { kind: 'chatgpt' });
  host.renew = () => writeFileSync(path.join(homeOf('cx-chat'), 'auth.json'), JSON.stringify(loginDoc('fresh', { at: '2026-12-25T00:00:00Z' })));
  answer.with = (r) => (whoOf(r.token) === 'old' ? { status: 401, body: '{"error":{"message":"expired"}}' } : null);
  const r = await chat(ctxOf('alice'), '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual([host.asked.filter(([, m, p]) => m === 'account/read' && p.refreshToken).length, seen.map((s) => whoOf(s.token))], [1, ['old', 'fresh']]);
  // 认不出原因的 401（多半是请求头对不上）：照原话报，不算到服主的号上，也不接着催续期
  answer.with = () => ({ status: 401, body: '{"error":{"message":"header should match","code":"mismatched_project"}}' });
  const odd = await chat(ctxOf('alice'), '这句不行', r.sid);
  assert.match(odd.error, /header should match/);
  assert.deepEqual([limits.cooling('cx-chat'), host.asked.filter(([, m, p]) => m === 'account/read' && p.refreshToken).length], [null, 1]);
  answer.with = () => ({ status: 401, body: '{"error":{"message":"invalidated sk-abcd1234","code":"token_revoked"}}' });
  const bad = await chat(ctxOf('alice'), '再来', r.sid);
  assert.equal(bad.error, '服务器的 Codex 账号登录已失效。请联系管理员。');
  const token = JSON.parse(readFileSync(path.join(root, 'mem', alice, 'codex', 'cx-chat', 'auth.json'), 'utf8')).tokens.access_token;
  const raw = await fetch(box.doorUrl(alice, 'codex', '/cx-chat/responses'), { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' });
  assert.deepEqual([raw.status, /sk-abcd/.test(await raw.text())], [400, false], '回 401 的话，官方程序会拿占位的登录去官方续期');
  assert.equal(limits.cooling('cx-chat').reason, 'auth');
});

test('沙箱里的程序说服主的号撞线不算数；门上看到的才算', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const ctx = ctxOf('alice'), r = await chat(ctx, '你好');
  const server = seats.seatServer(seats.seatOf(ctx, 'cx-chat'));
  server._handleNotification('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, resetsAt: 4102444800 }, rateLimitReachedType: 'primary' } });
  assert.equal(limits.cooling('cx-chat'), null);
  answer.with = () => ({ status: 429, body: JSON.stringify({ error: { type: 'usage_limit_reached', resets_at: 4102444800 } }) });
  const hit = await chat(ctx, '再来', r.sid);
  assert.match(hit.error, /usage limit/);
  assert.equal(limits.cooling('cx-chat').until, 4102444800_000);
});

test('服主共享的号之间换过一次，第二个为别的原因没跑成：照实说，不把上一个号的「额度用尽」算到它头上', async () => {
  for (const n of ['h1', 'h2', 'h3']) lend('cx-' + n, loginDoc(n), { kind: 'chatgpt' });
  pool.setActive('cx-h1'); pool.setRouterSettings({ enabled: true, seamless: true, strategy: 'primary' });
  try {
    answer.with = (r) => (whoOf(r.token) === 'h1' ? { status: 429, body: JSON.stringify({ error: { type: 'usage_limit_reached', resets_at: 4102444800 } }) } : { status: 400, body: JSON.stringify({ error: { message: '这个请求不行' } }) });
    const r = await chat(ctxOf('alice'), '你好'), { limit } = r.res.events.find((e) => e.type === 'error');
    assert.deepEqual(seen.map((s) => whoOf(s.token)), ['h1', 'h2'], '不再往第三个号上试');
    assert.match(r.error, /这个请求不行/);
    assert.deepEqual([limit, limits.cooling('cx-h2')], [undefined, null]);
  } finally { pool.setRouterSettings({ enabled: false }); }
});

test('自己的用尽：换自己的下一个接着跑并说明；都用尽了不悄悄用服主的，打开开关才换，那一轮算进服务器额度', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const a = addLogin('alice', 'a1', '甲号'), b = addLogin('alice', 'a2', '乙号'), ctx = ctxOf('alice');
  prefer('alice', { source: 'own' });
  const spent = (r) => (/^a/.test(whoOf(r.token)) && dead.has(whoOf(r.token)) ? { status: 429, body: '{}' } : null), dead = new Set(['a1']);
  answer.with = spent;
  const turns = turnsToday(alice), r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual(seen.map((s) => [whoOf(s.token), JSON.parse(s.body.toString()).model]), [['a1', 'gpt-t'], ['a2', 'gpt-t']], '换到没起过进程的号，型号照旧');
  assert.deepEqual(r.switched.map((e) => [e.from, e.to, e.crossed, e.label, e.because]), [[a, b, '', '乙号', '已达用量上限']]);
  assert.deepEqual([threadAccount(r.sid), pickCodex(ctx).accountId, turnsToday(alice)], [b, b, turns]);
  const { loadConversation } = await import('../codex-history.mjs');
  assert.deepEqual(loadConversation(r.sid, ctx.codexHist).messages.at(-1).record.switches, [{ to: b, because: '已达用量上限', crossed: '', chose: '', back: '', own: true, label: '乙号' }], '重开对话时还说得出换过号');
  // 连着几个都用尽：一路换到能用的那个，不在第二个上就停下
  const c = addLogin('alice', 'a3', '丙号'), d = addLogin('alice', 'a4', '丁号'); dead.add('a2'); dead.add('a3');
  const far = await chat(ctx, '接着', r.sid);
  assert.deepEqual([far.text, far.switched.map((e) => e.to), threadAccount(r.sid)], ['好', [c, d], d], far.error);
  dead.add('a4');
  const none = await chat(ctx, '再来', r.sid);
  assert.match(none.error, /usage limit/);
  const { limit } = none.res.events.find((e) => e.type === 'error');
  assert.deepEqual([limit.accountId, limit.switched, limit.kind, limit.until > Date.now()], [d, false, undefined, true], '界面据此给「改用服务器账号继续」');
  assert.equal(seen.some((s) => whoOf(s.token) === 'host'), false, '没打开开关：一个请求都没到服主的号上');
  prefer('alice', { ownToShared: true });
  const over = await chat(ctx, '再来一次', r.sid);
  assert.equal(over.text, '好', over.error);
  assert.deepEqual([over.switched[0].crossed, over.switched[0].own, over.switched[0].label], ['shared', false, '服主的 cx-chat']);
  assert.deepEqual([threadAccount(r.sid), whoOf(seen.at(-1).token)], ['cx-chat', 'host']);
  assert.equal(own.sourceReader(ctx)('codex', r.sid, '', Date.now()), 's');
});

test('跑到一半自己的用尽、换到服务器的号上：算服务器额度里的一轮，只算一次', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  addLogin('alice', 'a1', '甲号');
  prefer('alice', { source: 'own', ownToShared: true });
  answer.with = (r) => (whoOf(r.token) === 'a1' ? { status: 429, body: '{}' } : null);
  const before = [turnsToday(alice), tokensToday(alice)], r = await chat(ctxOf('alice'), '你好');
  assert.deepEqual([r.text, r.switched.map((e) => e.crossed), turnsToday(alice) - before[0], tokensToday(alice) - before[1]], ['好', ['shared'], 1, 110], r.error);
  // 自己的还没恢复：接着聊一轮、再压缩一次，都留在服务器这一边，不再说一遍。压缩正好用完当天的额度，也还算是换过来的
  setPolicy({ quota: { dayTurns: turnsToday(alice) + 2 } });
  assert.deepEqual((await chat(ctxOf('alice'), '接着聊', r.sid)).switched, []);
  const { compact } = await import('../threads/ops.mjs'), n = seen.length;
  await compact(ctxOf('alice'), { session: r.sid });
  for (let i = 0; i < 250 && (seen.length === n || getLiveGens(codexGenKey('u:' + alice)).length); i++) await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual([whoOf(seen.at(-1).token), !!quotaBlock(alice)], ['host', true]);
  // 自己的又能用了：下一条消息自动换回来，说的是「已恢复」，不是「使用的账号已更改」
  answer.with = null; limits.clearCooldown(own.ownAccounts(alice, 'codex')[0].id);
  const again = await chat(ctxOf('alice'), '回来了', r.sid);
  assert.deepEqual([again.text, whoOf(seen.at(-1).token), again.switched.map((e) => [e.back, e.chose, e.crossed, e.because])], ['好', 'a1', [['own', '', '', '']]]);
});

test('从 /api/chat 进来：额度没了，花自己的照跑、也不记一轮；花服主的在开跑前就拦下', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  addLogin('alice', 'alice');
  setPolicy({ quota: { dayTurns: 1 } }); users.noteTurnStart(alice);
  prefer('alice', { source: 'own' });
  const before = turnsToday(alice), mine = await post('alice', { message: '你好' });
  assert.deepEqual([mine.type, mine.result, whoOf(seen.at(-1).token), turnsToday(alice) - before], ['done', '好', 'alice', 0], mine.message || mine.error);
  prefer('alice', { source: 'shared' });
  const n = seen.length, lent = await post('alice', { message: '你好' });
  assert.deepEqual([lent.type, lent.kind, seen.length], ['error', 'quota', n]);
  setPolicy({ quota: { dayTurns: 1000 } });
  assert.deepEqual([(await post('alice', { message: '你好' })).result, turnsToday(alice) - before], ['好', 1], '花服主的：记一轮，只记一次');
});

test('额度剩最后一轮：开跑前记进服务器额度的，就用服务器的账号跑完，中途换号也不跳到自己的', async () => {
  for (const n of ['h1', 'h2']) lend('cx-' + n, loginDoc(n), { kind: 'chatgpt' });
  pool.setActive('cx-h1'); pool.setRouterSettings({ enabled: true, seamless: true, strategy: 'primary' });
  addLogin('alice', 'a1', '甲号');
  const last = () => setPolicy({ quota: { dayTurns: turnsToday(alice) + 1 } }), who = (n) => seen.slice(n).map((x) => whoOf(x.token));
  try {
    // 选服务器的、额度用尽时改用自己的：最后一轮撞线，换的是服务器的下一个号；再下一轮才改用自己的
    prefer('alice', { source: 'shared', sharedToOwn: true }); last();
    answer.with = (r) => (whoOf(r.token) === 'h1' ? { status: 429, body: JSON.stringify({ error: { type: 'usage_limit_reached', resets_at: 4102444800 } }) } : null);
    const a = await post('alice', { message: '最后一轮' });
    assert.deepEqual([a.type, who(0)], ['done', ['h1', 'h2']], a.message);
    let n = seen.length;
    assert.deepEqual([(await post('alice', { message: '接着', sessionId: a.sessionId })).type, who(n)], ['done', ['a1']]);
    // 选自己的、用尽时改用服务器的：最后一轮照样跑得成；额度没了就停在自己的上，说明原因
    prefer('alice', { source: 'own', sharedToOwn: false, ownToShared: true }); last();
    answer.with = (r) => (whoOf(r.token) === 'a1' ? { status: 429, body: '{}' } : null);
    limits.markLimited(own.ownAccounts(alice, 'codex')[0].id);
    n = seen.length;
    const b = await post('alice', { message: '最后一轮' });
    assert.deepEqual([b.type, who(n)], ['done', ['h2']], b.message);
    const over = await post('alice', { message: '接着', sessionId: b.sessionId });
    assert.deepEqual([over.type, who(n)], ['error', ['h2', 'a1']]);
  } finally { pool.setRouterSettings({ enabled: false }); }
});

test('正在跑的时候排队：接在它后面、用同一个账号，花谁的就跟着它算', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const id = addLogin('alice', 'a1', '甲号'), ctx = ctxOf('alice'), { queueAdd } = await import('../threads/ops.mjs');
  const held = async (text, sid, during, extra = {}) => {
    let go; const n = seen.length, gate = new Promise((r) => { go = r; });
    answer.with = () => gate;
    const turn = chat(ctx, text, sid, extra);
    while (seen.length === n) await new Promise((r) => setTimeout(r, 10));
    try { await during(getLiveGens(codexGenKey(ctx.key))[0].sessionId); } finally { go(null); }
    const r = await turn;
    assert.equal(r.text, '好', r.error);
    return r.sid;
  };
  // 服务器给的最后一轮正跑着：开着「不可用时改用自己的账号」也不先收下，当场说额度没了
  prefer('alice', { source: 'shared', sharedToOwn: true }); setPolicy({ quota: { dayTurns: 1 } });
  users.noteTurnStart(alice); setPolicy({ quota: { dayTurns: turnsToday(alice) + 1 } });
  await held('最后一轮', null, async (sid) => { users.noteTurnStart(alice); await assert.rejects(() => queueAdd(ctx, { session: sid, text: '再排一条' }), /单日上限/); });
  // 自己的账号上正跑着、刚记成冷却：排进去的也还是花自己的，不记服务器一轮
  setPolicy({ quota: { dayTurns: 1000 } }); prefer('alice', { source: 'own', sharedToOwn: false, ownToShared: true });
  await held('自己的', null, async (sid) => { limits.markLimited(id); const n = turnsToday(alice); await queueAdd(ctx, { session: sid, text: '再排一条' }).catch(() => {}); assert.equal(turnsToday(alice), n); });
  // 模型中心的会话：看正在跑的这一轮用的是哪个型号，侧车里还是上一轮的（新会话连侧车都还没有）
  const svc = (sid, o = {}) => ({ id: sid, name: sid, protocol: 'openai', baseUrl: `${UP}/${sid}`, responsesUrl: `${UP}/${sid}`, apiKey: 'sk-' + sid, agents: ['codex'], models: ['m-1'], members: true, ...o });
  const offs = [provideModelService('t', '测试', svc('lent')), provideModelService('t', '测试', svc('mine', { members: false }), { owner: 'u:' + alice })];
  try {
    const model = (name) => ({ codexModel: hubCatalog(ctx).find((s) => s.name === name).models[0].id });
    const cost = async (sid) => { const n = turnsToday(alice); await queueAdd(ctx, { session: sid, text: '再排一条' }); return turnsToday(alice) - n; };
    setPolicy({ quota: { dayTurns: 1 } });
    const hub = await held('用自己的服务', null, async (sid) => assert.equal(await cost(sid), 0, '服务器的额度没了也排得进去，不记轮'), model('mine'));
    setPolicy({ quota: { dayTurns: 1000 } });
    await held('换成共享的服务', hub, async (sid) => assert.equal(await cost(sid), 1), model('lent'));
    await held('又换回自己的', hub, async (sid) => assert.equal(await cost(sid), 0), model('mine'));
  } finally { for (const s of offs) s.dispose(); }
});

const said = (r) => r.switched.map((e) => [e.back, e.chose, e.crossed, e.because]);
test('自己的还没恢复就关掉了「不可用时改用服务器账号」：换回来只说改用了谁的，不说已恢复', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const ctx = ctxOf('alice'), id = addLogin('alice', 'a1', '甲号');
  prefer('alice', { source: 'own', ownToShared: true }); limits.markLimited(id);
  const r = await chat(ctx, '你好');
  assert.deepEqual(said(r), [['', '', 'shared', '已达用量上限']]);
  prefer('alice', { ownToShared: false });
  assert.deepEqual(said(await chat(ctx, '关掉开关以后', r.sid))[0], ['', 'own', '', '']);
});

test('没选过用谁的：服主有共享的就用服主的，撤掉改用自己的，放回来又用服主的；不说是他改选的，也不说已恢复', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const ctx = ctxOf('alice'); addLogin('alice', 'a1', '甲号');
  assert.equal(own.ownPrefs(alice, 'codex').source, '');
  const r = await chat(ctx, '你好');
  pool.updateAccount('cx-chat', { shared: false });
  assert.deepEqual([said(await chat(ctx, '撤掉以后', r.sid)), whoOf(seen.at(-1).token)], [[['', '', '', '原账号已移除或不再提供']], 'a1']);
  pool.updateAccount('cx-chat', { shared: true });
  assert.deepEqual([said(await chat(ctx, '又放回来', r.sid)), whoOf(seen.at(-1).token)], [[['', 'shared', '', '']], 'host']);
});

test('服务器给的额度用完：没打开开关就停下说明，打开了改用自己的', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  addLogin('alice', 'alice', '工作号');
  const ctx = ctxOf('alice');
  prefer('alice', { source: 'shared' });
  setPolicy({ quota: { dayTurns: 1 } });
  users.noteTurnStart(alice); users.noteTurnStart(alice);
  assert.equal(codexChatEntry.selfPaid(ctx, { sessionId: null, parsed: {} }), false);
  prefer('alice', { sharedToOwn: true });
  assert.equal(codexChatEntry.selfPaid(ctx, { sessionId: null, parsed: {} }), true, '会改用自己的：额度闸不拦');
  const r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual([whoOf(seen[0].token), r.switched[0].crossed, r.switched[0].because], ['alice', 'own', '额度已用尽']);
  setPolicy({ quota: { dayTurns: 1000 } });
  const again = await chat(ctx, '恢复了', r.sid);
  assert.deepEqual([again.text, whoOf(seen.at(-1).token), again.switched.map((e) => [e.back, e.chose, e.crossed])], ['好', 'host', [['shared', '', '']]], '额度恢复：换回服务器的，说的是「已恢复」');
});

test('换了「使用的账号」：会话跟着搬过去接着聊，带不过去的推理记录去掉，在对话里说一声；点名留在某个号上的不跟着走', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const ctx = ctxOf('alice'), r = await chat(ctx, '第一句');
  const id = addLogin('alice', 'alice', '工作号');
  prefer('alice', { source: 'own' });
  const next = await chat(ctx, '第二句', r.sid);
  assert.equal(next.text, '好', next.error);
  assert.equal(next.sid, r.sid, '还是同一个会话');
  assert.deepEqual([threadAccount(r.sid), whoOf(seen.at(-1).token), next.switched.map((e) => [e.chose, e.crossed, e.because, e.label])], [id, 'alice', [['own', '', '', '工作号']]]);
  const record = every(path.join(memberDir(alice), '.bridge', 'codex', 'homes', id, 'sessions'));
  assert.match(record, /第一句[\s\S]*第二句/);
  assert.doesNotMatch(record, /sealed-by-bridge/);
  // 点名换回服务器的号：以后就留在那儿
  const { migrate } = await import('../threads/ops.mjs');
  await migrate(ctx, { session: r.sid, toAccount: 'cx-chat' });
  const stay = await chat(ctx, '第三句', r.sid);
  assert.deepEqual([stay.text, whoOf(seen.at(-1).token), stay.switched.length, own.lastSource(ctx, 'codex', r.sid).x], ['好', 'host', 0, false], '是他点名的，不算自动换过来的');
  assert.equal(codexChatEntry.selfPaid(ctx, { sessionId: r.sid, parsed: {} }), false, '这个会话花的是服主的，照样过额度闸');
  await assert.rejects(() => migrate(ctx, { session: r.sid, toAccount: addLogin('bob', 'bob') }), /无法使用/, '别人的号');
});

test('用量：同一个会话先后花了自己的和服主的，各记各的；服主只看得到自己账号那份的总量', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  addLogin('alice', 'alice', '工作号');
  prefer('alice', { source: 'own' });
  const ctx = ctxOf('alice'), share = async () => { const s = await getUsageStats(ctx, { force: true }), m = memberShare(s); return [m.own.all, m.shared.reduce((n, [, t]) => n + t, 0), m.unknown.length, s]; };
  const before = await share(), { sid } = await chat(ctx, '第一句');
  await new Promise((r) => setTimeout(r, 20));   // 来源按时刻分，两句别落在同一毫秒
  prefer('alice', { source: 'shared' });
  answer.with = () => ({ body: sse('好', 510) });
  assert.equal((await chat(ctx, '第二句', sid)).sid, sid);
  const after = await share();
  assert.deepEqual([after[0] - before[0], after[1] - before[1], after[2]], [110, 510, 0]);
  assert.deepEqual([...new Set(after[3].lanes.filter((l) => l.agent === 'codex').map((l) => l.side))].sort(), ['o', 's']);
  assert.deepEqual(Object.keys(memberShare(after[3]).own), ['d1', 'd7', 'd30', 'all'], '服主那份里没有账号名、型号');
  assert.equal((await getUsageStats(ctxOf('bob'), { force: true })).lanes.some((l) => l.agent === 'codex'), false, '别人的用量页里没有');
});

test('压缩、排队这类 Codex 自己开出来的轮：花谁的就按谁的算；换了「使用的账号」先把会话搬过去再跑', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const mine = addLogin('alice', 'alice'), ctx = ctxOf('alice');
  prefer('alice', { source: 'own' });
  const { compact } = await import('../threads/ops.mjs');
  const { sid } = await chat(ctx, '第一句');
  const run = async () => { const n = seen.length; await compact(ctx, { session: sid }); for (let i = 0; i < 250 && (seen.length === n || getLiveGens(codexGenKey(ctx.key)).length); i++) await new Promise((r) => setTimeout(r, 20)); return whoOf(seen.at(-1).token); };
  // 服主给的额度一轮都不剩：花自己的照样能跑，也不记到服主的额度上
  setPolicy({ quota: { dayTurns: 1 } }); users.noteTurnStart(alice);
  const before = [turnsToday(alice), tokensToday(alice)];
  assert.equal(await run(), 'alice');
  assert.deepEqual([[turnsToday(alice), tokensToday(alice)], threadAccount(sid), own.sourceReader(ctx)('codex', sid, '', Date.now())], [before, mine, 'o']);
  prefer('alice', { source: 'shared' });
  await assert.rejects(() => compact(ctx, { session: sid }), /额度|轮/, '改用服主的：额度没了就不让开跑');
  setPolicy({ quota: { dayTurns: 1000 } });
  assert.equal(await run(), 'host');
  assert.equal(threadAccount(sid), 'cx-chat');
  const last = () => findGenBySession(codexGenKey(ctx.key), sid);
  assert.deepEqual(last().events.filter((e) => e.type === 'account-switch').map((e) => [e.from, e.to, e.chose]), [[mine, 'cx-chat', 'shared']], '压缩前换了号也要说；上一次搬过去却没跑成的，留到这一次说');
  assert.equal((await chat(ctx, '第二句', sid)).switched.length, 0, '说过了就不再说');
  assert.deepEqual([turnsToday(alice) - before[0], tokensToday(alice) - before[1]], [2, 220]);
  // Codex 自己接着跑的（目标续跑）没有人替它过闸：开跑时过，过不了就停下说明
  const server = seats.seatServer(seats.seatOf(ctx, 'cx-chat')), self = async (id) => { server._handleNotification('turn/started', { threadId: sid, turn: { id } }); await new Promise((r) => setTimeout(r, 50)); const g = last(); server._handleNotification('turn/completed', { threadId: sid, turn: { id, status: 'completed' } }); await g.settled; return g; };
  assert.equal((await self('g1')).stopText, undefined);
  assert.equal(turnsToday(alice) - before[0], 3, '记一轮');
  setPolicy({ quota: { dayTurns: 1 } });
  assert.match((await self('g2')).stopText, /^今日额度已用尽/);
  assert.equal(turnsToday(alice) - before[0], 3);
  // 压缩没起来：算过的那一次退掉，不留给之后自己续跑的轮当通行证
  setPolicy({ quota: { dayTurns: 1000 } });
  const real = server.request.bind(server);
  server.request = async (m, ...a) => { if (m === 'thread/compact/start') throw new Error('起不来'); return real(m, ...a); };
  await assert.rejects(() => compact(ctx, { session: sid }), /起不来/);
  server.request = real; setPolicy({ quota: { dayTurns: 1 } });
  assert.match((await self('g3')).stopText, /^今日额度已用尽/);
});

test('开跑前算的和实际花的是一回事：会话在服务器的号上，点名自己模型中心的型号也不算花自己的；派发到共享的服务照样过额度闸', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const svc = (id, o = {}) => ({ id, name: id, protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-' + id, agents: ['codex'], models: ['m-1'], responsesUrl: 'http://127.0.0.1:9/r/' + id, members: true, ...o });
  const offs = [provideModelService('t', '测试', svc('lent')), provideModelService('t', '测试', svc('mine', { members: false }), { owner: 'u:' + alice })];
  try {
    const ctx = ctxOf('alice'), name = (id) => hubCatalog(ctx).find((s) => s.name === id).models[0].id;
    mkdirSync(ctx.cwd, { recursive: true });
    const { sid } = await chat(ctx, '你好', null, { codexProject: createProject(ctx.codexProjects, ctx, { path: ctx.cwd }) });
    const selfPaid = (sessionId, id) => codexChatEntry.selfPaid(ctx, { sessionId, parsed: { codexModel: name(id) } });
    assert.deepEqual([selfPaid(sid, 'mine'), selfPaid(null, 'mine'), selfPaid(null, 'lent')], [false, true, false], '已有的会话看它在哪个号上，新会话才看型号');
    setPolicy({ quota: { dayTurns: 1 } });
    const n = seen.length, sly = await post('alice', { message: '再来', sessionId: sid, codexModel: name('mine') });
    assert.deepEqual([sly.kind, seen.length], ['quota', n]);
    // 没有替它过闸的入口（自动修复叫醒会话）：开跑时自己过
    const { deliverToCodex } = await import('../tools/deliver.mjs');
    assert.equal((await deliverToCodex(ctx, sid, 'CI 失败了')).ok, true);
    assert.equal(findGenBySession(codexGenKey(ctx.key), sid).events.find((e) => e.type === 'error')?.kind, 'quota');
    assert.equal(seen.length, n);
    const spawn = (model) => codexCollabDriver.spawn(ctx, { text: '干活', project: ctx.cwd, model, ackMs: 3000 });
    prefer('alice', { source: 'own' }); addLogin('alice', 'alice');
    assert.equal((await spawn(name('lent'))).code, 'quota', '选着用自己的，派到共享的服务：花的是服务器的');
    prefer('alice', { source: 'shared' });
    assert.notEqual((await spawn(name('mine'))).code, 'quota', '选着用服务器的，派到自己的服务：不占服务器额度');
  } finally { for (const s of offs) s.dispose(); }
});

test('本机账号用 API Key、还没问过官方程序：看登录文件就知道，不当成 ChatGPT；删会话连没进沙箱时留在服务器这边的原件一起删', async () => {
  const local = path.join(root, 'local-codex'), file = path.join(local, 'auth.json'), ctx = ctxOf('alice'), old = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff00b1';
  mkdirSync(local, { recursive: true });
  try {
    assert.equal(isChatgpt(pool.getAccount('local')), true, '什么都不知道时按是算');
    writeFileSync(file, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-local' }));
    assert.equal(isChatgpt(pool.getAccount('local')), false);
    pool.updateAccount('local', { shared: true });
    const r = await chat(ctx, '你好');
    assert.deepEqual([r.text, seen.at(-1).token], ['好', 'sk-local'], r.error);
  } finally { rmSync(file, { force: true }); pool.updateAccount('local', { shared: false }); }
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const dir = path.join(homeOf('cx-chat'), 'sessions', '2026', '12', '02'); mkdirSync(dir, { recursive: true });
  const keep = path.join(dir, 'rollout-2026-12-02T08-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff00b2.jsonl'), gone = path.join(dir, `rollout-2026-12-02T08-00-00-${old}.jsonl`);
  for (const f of [keep, gone]) writeFileSync(f, '{}\n');
  hist.ensureConversation(old, ctx.codexHist, { titleHint: '旧' }); claimThread(ctx, old, 'cx-chat');
  assert.equal((await deleteCodexThread(ctx, old)).ok, true);
  assert.deepEqual([existsSync(gone), existsSync(keep)], [false, true]);
});

test('从别的服务器迁来的旧会话、开沙箱以前留在服主目录里的会话：发一条消息就接上', async () => {
  const ctx = ctxOf('alice'), old = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001', earlier = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002';
  const put = (dir, id, text) => { const d = path.join(dir, 'sessions', '2026', '11', '30'); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, `rollout-2026-11-30T08-00-00-${id}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n' + JSON.stringify({ type: 'event_msg', payload: { text } }) + '\n'); };
  put(path.join(orphansRoot(), 'moved-' + alice), old, '旧服务器上聊的');
  for (const id of [old, earlier]) hist.ensureConversation(id, ctx.codexHist, { titleHint: '旧' });
  claimThread(ctx, old, 'moved-' + alice);
  const none = await chat(ctx, '在吗', old);
  assert.match(none.error, /服务器未提供 Codex 账号/, '还没有能用的号：说清楚，不另开新会话');
  const id = addLogin('alice', 'alice');
  const r = await chat(ctx, '接着说', old);
  assert.equal(r.text, '好', r.error);
  assert.deepEqual([r.sid, threadAccount(old), r.switched[0].because], [old, id, '']);
  assert.match(every(path.join(memberDir(alice), '.bridge', 'codex', 'homes', id)), /旧服务器上聊的[\s\S]*接着说/);
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  prefer('alice', { source: 'shared' });
  put(homeOf('cx-chat'), earlier, '没进沙箱时聊的');
  claimThread(ctx, earlier, 'cx-chat');
  const e = await chat(ctx, '还记得吗', earlier);
  assert.deepEqual([e.text, e.switched.length], ['好', 0], e.error);
  assert.ok(readdirSync(path.join(homeOf('cx-chat'), 'sessions'), { recursive: true }).some((f) => String(f).includes(earlier)), '主机那边的不动');
});

test('服主收回：正用着的那一轮停下并说明，进程一个不留，已存的凭据取不出来；重新打开就恢复', async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const mine = addLogin('alice', 'alice'), key = addKey('bob', 'sk-bob-0001'), live = () => listAppServers().filter((s) => s.seat && s.proc).map((s) => s.id).sort();
  answer.with = () => ({ hang: true });
  const run = async (n, off, source) => {
    prefer(n, { source });
    const job = chat(ctxOf(n), '慢慢来');
    for (let i = 0; i < 200 && !seen.length; i++) await new Promise((r) => setTimeout(r, 20));
    seen.length = 0;
    setPolicy({ member: { [off]: false } });
    const r = await job;
    for (let i = 0; i < 200 && live().length; i++) await new Promise((x) => setTimeout(x, 20));
    return r.error;
  };
  assert.match(await run('alice', 'ownChatgpt', 'own'), /^管理员已停用「登录自己的 ChatGPT 账号」/);
  assert.deepEqual([live(), own.ownSecret(alice, 'codex', mine)], [[], null]);
  assert.equal(own.ownSecret(bob, 'codex', key).apiKey, 'sk-bob-0001', 'API Key 是另一个开关');
  assert.match(await run('bob', 'ownKeys', 'own'), /^管理员已停用成员自己的 API Key/);
  assert.match(await run('alice', 'hostChatgpt', 'shared'), /^管理员已停止向成员提供服务器的 ChatGPT 订阅/);
  prefer('alice', { source: 'own' });
  assert.equal(pickCodex(ctxOf('alice')).title, '无法使用自己的 Codex 账号', '选了自己的，不替他换成服主的');
  setPolicy({ member: { ownChatgpt: true } });
  assert.equal(pickCodex(ctxOf('alice')).accountId, mine);
});

test('管理员对某个人关掉 Codex：他正跑着的当场停下，进程一个不留；别人照跑；重新打开，账号与会话都还在', async () => {
  const { setAccountAgents } = await import('@bridge/core/runtime/account-lifecycle.mjs');
  wireAccountLifecycle();   // 正式服在扩展启动时接上
  const mine = addLogin('alice', 'alice'), live = (id) => listAppServers().filter((s) => s.seat?.member === id && s.proc).length;
  addKey('bob', 'sk-bob-0001');
  for (const n of ['alice', 'bob']) prefer(n, { source: 'own' });
  const first = await chat(ctxOf('alice'), '一');
  await chat(ctxOf('bob'), '一');
  seen.length = 0; answer.with = () => ({ hang: true });
  const job = chat(ctxOf('alice'), '二', first.sid);
  for (let i = 0; i < 200 && !seen.length; i++) await new Promise((r) => setTimeout(r, 20));
  setAccountAgents('alice', ['claude', 'studio']);
  await job;
  for (let i = 0; i < 200 && live(alice); i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([ctxOf('alice').allowCodex, live(alice), live(bob)], [false, 0, 1]);
  setAccountAgents('alice', ['claude', 'studio', 'codex']);
  answer.with = null;
  assert.equal(pickCodex(ctxOf('alice')).accountId, mine);
  assert.equal((await chat(ctxOf('alice'), '三', first.sid)).text, '好');
});

test('没开沙箱的老部署：服主不再提供 ChatGPT 订阅，成员在那个号上正跑的停下、排着的清掉；API Key 的号、服务账号不受影响', async () => {
  box._forceBoxForTest(false);
  const gens = [];
  try {
    lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
    lend('cx-key', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-host' }, { kind: 'apikey' });
    const { openCodexGen } = await import('../agents/codex/gen.mjs');
    const ids = ['a', 'b', 'c'].map((x) => `0199aaaa-bbbb-7ccc-8ddd-eeeeffff000${x}`);
    const start = (n, account, sid) => { const ctx = ctxOf(n); assert.ok(claimThread(ctx, sid, account)); host.of(account).loadedThreads.add(sid); const { gen, close } = openCodexGen(null, null, ctx, { sessionId: sid, userText: '在跑', accountId: account }); gens.push(close); return gen; };
    const lent = start('bob', 'cx-chat', ids[0]), key = start('bob', 'cx-key', ids[1]), bot = start('bot', 'cx-chat', ids[2]);
    setPolicy({ member: { hostChatgpt: false } });
    host.asked.length = 0;
    await stopLendingChatgpt();
    assert.match(lent.stopText || '', /^管理员已停止向成员提供服务器的 ChatGPT 订阅/);
    assert.deepEqual([lent, key, bot].map((g) => g.abort.signal.aborted), [true, false, false]);
    assert.deepEqual([...new Set(host.asked.map(([id, , p]) => id + ' ' + p.threadId))], ['cx-chat ' + ids[0]]);
    assert.ok(host.asked.some(([, m]) => m === 'thread/goal/clear'));
  } finally { for (const close of gens) close(); box._forceBoxForTest(true); }
});

test('管理员代发：花不了成员自己的账号', async () => {
  lend('cx-key', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-host-key' }, { kind: 'apikey' });
  addLogin('alice', 'alice');
  prefer('alice', { source: 'own' });
  const lent = ctxOf('alice', { actor: 'admin' });
  assert.deepEqual([pickCodex(lent).side, pickCodex(lent).accountId, pickCodex(ctxOf('alice')).side], ['shared', 'cx-key', 'own']);
});

test('登录：官方程序发验证码，成功后加密存好、临时目录删掉；同一个账号再登录是换新，不多一条；只认官方的地址', async () => {
  const adapter = own.ownAdapter('codex'), settle = async (n) => { for (let i = 0; i < 200; i++) { const s = login.loginStatus(n); if (!s || !['starting', 'waiting'].includes(s.state)) return s; await new Promise((r) => setTimeout(r, 20)); } return null; };
  Object.assign(fakeEnv, { FAKE_LOGIN: JSON.stringify(loginDoc('alice')) });
  const { flow } = await login.startLogin(alice, { label: '' });
  assert.deepEqual([flow.state, flow.url, flow.code], ['waiting', 'https://auth.openai.com/codex/device', 'ABCD-1234']);
  assert.equal((await settle(alice)).state, 'done');
  const list = own.ownAccounts(alice, 'codex');
  assert.deepEqual(list.map((a) => [a.label, a.kind, a.meta.plan]), [['alice@example.test', 'chatgpt', 'plus']]);
  for (let i = 0; i < 50 && every(path.join(root, 'mem', alice, 'login')); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(every(path.join(root, 'mem', alice, 'login')), '');
  const v = await adapter.view(ctxOf('alice'));
  assert.doesNotMatch(JSON.stringify(v), /refresh-|"tokens"|ws-alice|user-alice/);
  assert.deepEqual([v.accounts[0].email, v.ways.login.ok, v.login.state], ['alice@example.test', true, 'done']);
  Object.assign(fakeEnv, { FAKE_LOGIN: JSON.stringify(loginDoc('alice', { at: '2026-12-26T00:00:00Z' })) });
  await login.startLogin(alice, { label: '另起一个' });
  await settle(alice);
  assert.deepEqual([own.ownAccounts(alice, 'codex').length, own.ownSecret(alice, 'codex', list[0].id).auth.last_refresh], [1, '2026-12-26T00:00:00Z']);
  Object.assign(fakeEnv, { FAKE_LOGIN_URL: 'https://auth.openai.com.evil.test/x' });
  assert.equal((await login.startLogin(alice)).flow.state, 'failed');
  assert.equal(adapter.gate(ctxOf('alice'), 'login/start', {}), true);
  setPolicy({ member: { ownChatgpt: false } });
  assert.deepEqual([adapter.gate(ctxOf('alice'), 'login/start', {}), adapter.gate(ctxOf('alice'), 'add', {}), adapter.gate(ctxOf('alice'), 'active', { id: list[0].id })], [false, true, false], '关了官方登录，API Key 照加');
  setPolicy({ member: { ownKeys: false } });
  assert.equal(adapter.open(ctxOf('alice')), false);
});

test('移除账号：凭据没了，会话记录留在他自己的目录里，换个账号还能接着聊；停用、删除成员时进程与登录都收掉', async () => {
  const adapter = own.ownAdapter('codex'), first = addLogin('alice', 'a1'), ctx = ctxOf('alice');
  prefer('alice', { source: 'own' });
  const r = await chat(ctx, '第一句');
  assert.equal((await adapter.remove(bob, first)).error, '未找到该账号');
  assert.equal((await adapter.remove(alice, first)).ok, true);
  assert.deepEqual([own.ownAccounts(alice, 'codex').length, existsSync(path.join(memberDir(alice), '.bridge', 'codex', 'homes', first)), listAppServers().some((s) => s.id === first)], [0, false, false]);
  addLogin('alice', 'a2');
  const next = await chat(ctx, '第二句', r.sid);
  assert.equal(next.text, '好', next.error);
  assert.match(every(path.join(memberDir(alice), '.bridge', 'codex', 'homes')), /第一句[\s\S]*第二句/);
  const { deleteCodexThread } = await import('../threads/delete.mjs'), left = () => every(path.join(memberDir(alice), '.bridge', 'codex')).includes(r.sid);
  assert.equal(left(), true);
  assert.equal((await deleteCodexThread(ctx, r.sid)).ok, true);
  assert.equal(left(), false, '删会话：各处留的底一并删');
  const { endCodexForAccount } = await import('../lifecycle.mjs');
  await endCodexForAccount({ key: 'u:' + alice, reason: 'deleted' });
  assert.equal(listAppServers().some((s) => s.seat?.member === alice), false);
});

test('模型中心：服务器共享的从门走、记账、过额度；他自己的不占额度；别人的、没共享的都看不见；两边都不把 Key 交到沙箱里', async () => {
  const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs'), { hubServices, resolveHubModel } = await import('../hub/provider.mjs');
  const spec = (id, more) => ({ id, name: id, protocol: 'openai', baseUrl: `${UP}/${id}`, responsesUrl: `${UP}/${id}`, apiKey: 'sk-' + id, agents: ['codex'], models: ['m-1'], ...more });
  provideModelService('t', '测试', spec('lent', { members: true }));
  provideModelService('t', '测试', spec('private', {}));
  provideModelService('t', '测试', spec('mine', {}), { owner: 'u:' + alice });
  provideModelService('t', '测试', spec('bobs', {}), { owner: 'u:' + bob });
  const ctx = ctxOf('alice'), name = (id) => { const s = hubServices(ctx).find((x) => x.name === id); return s && `h${serviceHash(s.plugin, s.sid, 10)}/m-1`; }, { serviceHash } = await import('@bridge/core/runtime/model-services.mjs');
  assert.deepEqual([hubServices(ctx).map((s) => s.name), hubServices(ctxOf('alice', { actor: 'admin' })).map((s) => s.name)], [['lent', 'mine'], ['lent']], '代发的那一轮看不到他自己的');
  const spent = tokensToday(alice), use = async (id, sid = null) => chat(ctx, '你好', sid, { codexModel: name(id) });
  const a = await use('lent');
  assert.equal(a.text, '好', a.error);
  assert.deepEqual([seen.at(-1).url, seen.at(-1).token, JSON.parse(seen.at(-1).body).model, tokensToday(alice) - spent], ['/lent/responses', 'sk-lent', 'm-1', 110]);
  assert.equal(own.sourceReader(ctx)('codex', a.sid, '', Date.now()), 's');
  const b = await use('mine');
  assert.deepEqual([b.text, seen.at(-1).token, tokensToday(alice) - spent, own.sourceReader(ctx)('codex', b.sid, '', Date.now())], ['好', 'sk-mine', 110, 'o'], b.error);
  assert.deepEqual([codexChatEntry.selfPaid(ctx, { parsed: { codexModel: name('mine') } }), codexChatEntry.selfPaid(ctx, { parsed: { codexModel: name('lent') } }), codexChatEntry.selfPaid(ctx, { sessionId: b.sid, parsed: {} })], [true, false, true]);
  assert.doesNotMatch(every(memberDir(alice)) + every(path.join(root, 'mem')), /sk-(lent|mine|bobs|private)/);
  const post = (n, model) => fetch(box.doorUrl(idOf(n), 'codex-hub', '/responses'), { method: 'POST', body: JSON.stringify({ model }) });
  assert.equal((await post('bob', name('mine'))).status, 404, '拿别人的服务来问，当没有');
  assert.match(await (await post('bob', name('lent'))).text(), /运行时才能使用/);
  setPolicy({ quota: { dayTurns: 1 } });
  users.noteTurnStart(alice);
  assert.match(await (await post('alice', name('lent'))).text(), /额度|上限/);
  assert.equal((await post('alice', name('mine'))).status, 200);
  assert.equal(resolveHubModel(name('mine'), ctxOf('bob')), null);
});
