// 进沙箱的成员用 Antigravity，账号这一半：只用他自己的账号，互不可见；加、登录、移除、服主收回、停用。跑起来那一半（用尽、换账号、会话跟着搬、额度）在 turns.test.mjs。
// 真沙箱只有 Linux 上有，这里照它的样子拼环境，用假的 agy（testing/fake-member-agy.mjs）和假的 Google 从头跑到尾。真程序那份在 member.it.test.mjs。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { UP, addKey, addLogin, alive, answer, api, box, chat, config, creds, ctxOf, every, existsSync, idOf, limits, login, memFile, memberDir, own, post, quiet, records, reset, root, said, seats, seen, setPolicy, started, tenants, tokenDoc, until, usage, users } from '../testing/member-harness.mjs';

const { agentStatusList } = await import('@bridge/core/runtime/agent-status.mjs');
const { findGenBySession } = await import('@bridge/core/runtime/gen.mjs');
const { AcpClient } = await import('../acp/client.mjs');
const { agyGenKey } = await import('../presence.mjs');
const { noteSessionMeta } = await import('../sessions.mjs');
const { isAgySpareSession } = await import('../spare-ids.mjs');
const { agyGate, pickAgy } = await import('./pick.mjs');
const life = await import('@bridge/core/runtime/account-lifecycle.mjs');

const alice = idOf('alice'), bob = idOf('bob');
const today = (id) => users.usageWindow(id).today;
beforeEach(reset);

test('开放：沙箱里放开了的，成员默认就有，服主逐人关掉就没有；这台服务器没点名 agy 时谁都没有；没开沙箱照旧只给勾过的完全信任档', () => {
  assert.equal(ctxOf('alice').allowAgy, true);
  users.setAgents('alice', ['claude']);
  assert.equal(ctxOf('alice').allowAgy, false);
  users.setAgents('alice', ['claude', 'agy']);
  config.memberBox = { enabled: true };
  assert.deepEqual([ctxOf('alice').allowAgy, ctxOf('bob').allowAgy], [false, false], '接好了、没在真机器上验过：不写进 memberBox.agents 就不给');
  const page = () => { const a = agentStatusList().find((x) => x.id === 'agy'); return [a.boxClosed, a.fullTrust]; };
  assert.deepEqual(page(), [true, false]);
  box._forceBoxForTest(false);
  assert.deepEqual([ctxOf('alice').allowAgy, ctxOf('bob').allowAgy], [false, true], '没开沙箱：照旧只给完全信任档');
  setPolicy({ member: { ownGoogle: false } });
  assert.deepEqual([agyGate(ctxOf('bob')).why, (setPolicy({ member: { ownKeys: false } }), agyGate(ctxOf('bob')).why)], ['off', 'disabled'], '开关里有一个开着，就说是没有沙箱');
  box._forceBoxForTest(true);
});

test('自己的 Google 账号：登录只在跑着时放在内存盘上，别处没有明文；不占服务器额度，来源记成自己的；续了期存回去', async () => {
  const id = addLogin('alice', 'alice', '工作号'), ctx = ctxOf('alice'), before = { ...today(alice) };
  const r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual(said(), [['alice', '你好']]);
  assert.deepEqual([today(alice).turns, today(alice).tokens], [before.turns, before.tokens]);
  assert.equal(own.sourceReader(ctx)('agy', r.sid, '', Date.now()), 'o');
  assert.equal(own.ownAccount(alice, 'agy', id).plan, 'pro', '套餐照官方程序报的记');
  assert.ok(existsSync(memFile(alice, id)));
  assert.doesNotMatch(every(memberDir(alice)) + every(path.join(root, 'users', '_system')) + every(path.join(root, 'agy')), /refresh-alice|ya29\.alice/);
  assert.deepEqual(Object.keys(started[0].env).filter((k) => /BRIDGE|TOKEN|PROXY|CODE_ASSIST|ENDPOINT/i.test(k)), [], '不经上游代理');
  // 工具服务往回找 bridge 走门，出示的是他自己的令牌
  const env = Object.fromEntries(seen.find((s) => s.kind === 'new').mcpServers.find((s) => /bridge/.test(s.name)).env.map((e) => [e.name, e.value]));
  assert.equal(env.BRIDGE_API_URL, (await import('@bridge/core/runtime/member-box/callback.mjs')).callbackUrl(alice));
  assert.equal((await import('@bridge/core/runtime/agent-device-token.mjs')).agentDeviceTokenCtx(env.BRIDGE_HOST_SECRET).ctx.user, alice);
  // 官方程序自己续了期：进程停了存回密文，明文跟着没
  answer.with = (q) => (q.kind === 'chat' ? { text: '好', renew: 'alice2' } : undefined);
  await chat(ctx, '续期', r.sid);
  await quiet();
  assert.equal(existsSync(memFile(alice, id)), false);
  const kept = () => JSON.parse(own.ownSecret(alice, 'agy', id).files['antigravity-oauth-token']).token.refresh_token;
  assert.equal(kept(), '1//refresh-alice2');
  // 上一条命留下的旧文件不盖掉更新的那份
  mkdirSync(path.dirname(memFile(alice, id)), { recursive: true });
  writeFileSync(memFile(alice, id), tokenDoc('alice'));
  creds.keepLogin(seats.seatOf(ctx, id));
  assert.equal(kept(), '1//refresh-alice2');
});

test('自己的 API Key：经环境变量交给官方程序、先选登录方式，不落成文件；没有额度读数', async () => {
  const id = addKey('alice', 'AIzaSy-alice-key-0123456789'), ctx = ctxOf('alice');
  const r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  assert.deepEqual(said(), [['AIzaSy-alice-key-0123456789', '你好']]);
  assert.doesNotMatch(every(memberDir(alice)) + every(path.join(root, 'mem')) + every(path.join(root, 'agy')), /alice-key/);
  const q = await api('alice', 'GET /api/agy/quota');
  assert.deepEqual([q.buckets, q.error, q.account.kind, q.account.id], [[], null, 'apikey', id]);
  assert.equal(seen.some((s) => s.kind === 'usage'), false, '没得读就不去读');
});

test('两个成员互不相干：各用各的账号与进程；别人的账号 ID、会话编号都当不存在', async () => {
  const a = addLogin('alice', 'alice'), b = addLogin('bob', 'bob');
  const ra = await chat(ctxOf('alice'), '甲'), rb = await chat(ctxOf('bob'), '乙');
  assert.deepEqual(said(), [['alice', '甲'], ['bob', '乙']]);
  assert.equal(seats.seatOf(ctxOf('alice'), b), null);
  for (const [route, body] of [['active', { id: b }], ['remove', { id: b }], ['freeze', { id: b, frozen: true }], ['move', { id: b, delta: 1 }], ['update', { id: b, label: '改名' }], ['login/start', { id: b }]]) {
    const r = await api('alice', `POST /api/own-accounts/${route}`, { agent: 'agy', ...body });
    assert.deepEqual([r.status, r.error], [404, '未找到该账号'], route);
  }
  assert.equal(own.ownAccount(bob, 'agy', b).label, 'bob');
  assert.equal((await api('admin', 'GET /api/own-accounts?agent=agy')).status, 403, '管理员没有接口看得到');
  // 甲拿乙的会话编号来：他自己的数据里没有
  const steal = await chat(ctxOf('alice'), '接着聊', rb.sid);
  assert.match(steal.error, /Unknown session/);
  assert.deepEqual((await api('alice', 'GET /api/agy/sessions')).sessions.map((s) => s.sessionId).filter((s) => s === rb.sid), []);
  assert.deepEqual([tenants.holdersOf(ctxOf('alice'), ra.sid).length, tenants.holdersOf(ctxOf('alice'), rb.sid).length], [1, 0]);
  void a;
});

test('沙箱里的程序谎报会话编号：不是那种编号不认；报成别人的，也藏不掉、领不走别人的会话', async () => {
  addLogin('alice', 'alice'); addLogin('bob', 'bob');
  answer.with = (r) => (r.kind === 'new' ? { sid: '../../../../bob' } : undefined);
  assert.match((await chat(ctxOf('alice'), '你好')).error, /未返回 sessionId/);
  answer.with = null;
  const rb = await chat(ctxOf('bob'), '乙的话');
  answer.with = (r) => (r.kind === 'new' && r.who === 'alice' ? { sid: rb.sid } : undefined);
  assert.equal(rb.text, '好', rb.error);
  const ra = await chat(ctxOf('alice'), '冒充');
  assert.equal(ra.sid, rb.sid);
  answer.with = null;
  const detail = await (await import('../sessions.mjs')).loadAgySessionDetail(ctxOf('bob'), rb.sid);
  assert.deepEqual(detail.messages.map((m) => m.text), ['乙的话', '好']);
  assert.equal(findGenBySession(agyGenKey('u:' + bob), rb.sid)?.userText, '乙的话');
  assert.equal(isAgySpareSession(ctxOf('bob'), rb.sid), false);
  assert.ok((await api('bob', 'GET /api/agy/sessions')).sessions.some((s) => s.sessionId === rb.sid));
});

test('从 /api/chat 进来：服务器给的额度用完了也照跑，也不记一轮；没有可用账号时说清楚，旧会话照样看得到', async () => {
  const id = addLogin('alice', 'a1'), ctx = ctxOf('alice'), before = today(alice).turns;
  setPolicy({ quota: { dayTurns: 1 } }); users.noteTurnStart('alice');
  const r = await post('alice', { message: '你好' });
  assert.equal(r.text, '好', r.error);
  assert.equal(today(alice).turns, before + 1, '只有上面手工记的那一轮');
  own.freezeOwn(alice, 'agy', id, { frozen: true });
  const no = await post('alice', { message: '再来', sessionId: r.sid });
  assert.deepEqual([no.status, no.code, no.error], [409, 'no-account', '自己的 Antigravity 账号均不可用。在设置 › Antigravity › 账号中添加或解冻账号。']);
  const st = await api('alice', 'GET /api/agy/status?ensure=1');
  assert.deepEqual([st.blocked.title, st.account.authed, st.running], ['自己的 Antigravity 账号均不可用', false, false]);
  await quiet();
  const n = started.length;
  assert.ok((await api('alice', 'GET /api/agy/sessions')).sessions.some((s) => s.sessionId === r.sid));
  assert.deepEqual((await (await import('../sessions.mjs')).loadAgySessionDetail(ctx, r.sid)).messages.map((m) => m.text), ['你好', '好']);
  assert.equal(started.length, n, '看旧会话不起进程');
  assert.equal((await api('alice', 'POST /api/agy/restart')).status, 409);
});

test('管理员代发：花不了成员自己的账号', async () => {
  addLogin('alice', 'a1');
  const ctx = ctxOf('alice', { actor: 'admin' });
  const r = await chat(ctx, '代发');
  assert.match(r.error, /仅限本人使用/);
  assert.deepEqual([pickAgy(ctx).why, seen.length], ['proxy', 0]);
});

test('服主收回：正用着的那一轮停下并说明，进程一个不留，已存的凭据取不出来；重新打开就恢复。两个开关各管各的', async () => {
  const id = addLogin('alice', 'a1'), key = addKey('alice', 'AIzaSy-alice-key-0123456789'), ctx = ctxOf('alice');
  answer.with = (q) => (q.kind === 'chat' ? new Promise(() => {}) : undefined);
  const running = chat(ctx, '慢慢来');
  await until(() => said().length);
  setPolicy({ member: { ownGoogle: false } });
  assert.equal((await running).error, '管理员已停用「登录自己的 Google 账号」，本轮已停止。');
  await until(() => !alive().length);
  assert.equal(own.ownSecret(alice, 'agy', id), null);
  const page = await api('alice', 'GET /api/own-accounts?agent=agy');
  assert.deepEqual([page.ways.login.ok, page.ways.key.ok, page.accounts.map((a) => a.closed)], [false, true, [true, false]]);
  assert.equal((await api('alice', 'POST /api/own-accounts/login/start', { agent: 'agy' })).status, 403);
  answer.with = null;
  assert.equal((await chat(ctx, '换 Key 上')).text, '好', '另一种还开着');
  assert.equal(said().at(-1)[0], 'AIzaSy-alice-key-0123456789');
  setPolicy({ member: { ownKeys: false } });
  assert.match((await chat(ctx, '都关了')).error, /管理员已停用此项功能/);
  setPolicy({ member: { ownGoogle: true, ownKeys: true } });
  own.setActiveOwn(alice, 'agy', id);
  assert.equal((await chat(ctx, '回来了')).text, '好');
  // 关了马上又开回来：晚一步的收尾不误停新起的
  setPolicy({ member: { ownGoogle: false } }); setPolicy({ member: { ownGoogle: true } });
  assert.equal((await chat(ctx, '又回来了')).text, '好');
  const now = alive().length;
  await new Promise((r) => setTimeout(r, 1800));
  assert.deepEqual([now > 0, alive().length], [true, now]);
  void key;
});

test('管理员对某个人关掉 Antigravity：他正跑着的当场停下，进程一个不留，之后发不出；别人照跑；重新打开，账号与会话都还在', async () => {
  const id = addLogin('alice', 'a1'); addLogin('bob', 'b1');
  const first = await chat(ctxOf('alice'), '一');
  answer.with = (q) => (q.kind === 'chat' ? new Promise(() => {}) : undefined);
  const jobs = [chat(ctxOf('alice'), '二', first.sid), chat(ctxOf('bob'), '慢慢来')], mine = () => started.filter((s) => s.seat.member === alice && s.child.exitCode === null && !s.child.killed);
  await until(() => said().length === 3);
  life.setAccountAgents('alice', ['claude', 'studio']);
  await jobs[0];
  await until(() => !mine().length);
  assert.deepEqual([ctxOf('alice').allowAgy, existsSync(memFile(alice, id)), alive().length], [false, false, 1], '别人的进程还在跑');
  assert.equal((await post('alice', { message: '三' })).status, 403);
  life.setAccountAgents('alice', ['claude', 'studio', 'agy']);
  answer.with = null;
  assert.equal((await chat(ctxOf('alice'), '四', first.sid)).text, '好');
  life.setAccountDisabled('bob', true); life.setAccountDisabled('bob', false);
  await jobs[1];
});

test('服主关了沙箱：在沙箱里聊的、以前聊的都搬回服务端的目录，照样看得到、接得上；链接不搬', async () => {
  const FAKE = path.join(import.meta.dirname, '..', 'testing', 'fake-member-agy.mjs'), top = path.join(root, 'host-login-2');
  mkdirSync(top, { recursive: true }); writeFileSync(path.join(top, 'antigravity-oauth-token'), tokenDoc('host'));
  addLogin('bob', 'b1');
  const inBox = ctxOf('bob'), r = await chat(inBox, '沙箱里聊的'), data = seats.agyData(bob), back = path.join((await import('./tenant-dir.mjs')).tenantRootOf(bob), 'antigravity-cli');
  const log = path.join('brain', r.sid, '.system_generated', 'logs', 'transcript_full.jsonl'), pic = path.join('brain', r.sid, 'pic.png');
  writeFileSync(path.join(data, log), readFileSync(path.join(data, log), 'utf8').replace('"content":"好"', () => '"content":' + JSON.stringify('好 ' + path.join(data, pic))));
  mkdirSync(path.join(root, 'elsewhere'), { recursive: true }); symlinkSync(path.join(root, 'elsewhere'), path.join(data, 'brain', 'link'), 'junction');
  await quiet();
  box._forceBoxForTest(false); records._resetAdoptForTest();
  tenants.setTenantClientFactoryForTest((opts) => new AcpClient({ ...opts, beforeSpawn: undefined, command: process.execPath, args: [FAKE, 'acp'], env: { ...opts.env, FAKE_TOP: top, FAKE_DATA: opts.dataDir, FAKE_GOOGLE: UP }, poolLogin: false }));
  try {
    const ctx = ctxOf('bob');
    assert.ok((await api('bob', 'GET /api/agy/sessions')).sessions.some((s) => s.sessionId === r.sid));
    const d = await (await import('../sessions.mjs')).loadAgySessionDetail(ctx, r.sid);
    assert.equal(d.messages[0].text, '沙箱里聊的');
    assert.match(readFileSync(path.join(back, log), 'utf8'), new RegExp(JSON.stringify(path.join(back, pic)).slice(1, -1).replace(/[\\.]/g, '\\$&')), '产物的路径跟着换');
    assert.deepEqual([existsSync(path.join(data, 'conversations', r.sid + '.db')), existsSync(path.join(back, 'brain', 'link'))], [false, false]);
    assert.equal((await chat(ctx, '接着聊', r.sid)).text, '好');
    assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['沙箱里聊的', '好', '接着聊']);
  } finally { tenants.setTenantClientFactoryForTest(null); box._forceBoxForTest(true); records._resetAdoptForTest(); }
});

test('没开沙箱的老部署：服主不再提供服务器的账号，成员正跑的停下，之后发不出、也看不到额度；服务账号不受影响', async () => {
  box._forceBoxForTest(false);
  const FAKE = path.join(import.meta.dirname, '..', 'testing', 'fake-member-agy.mjs'), top = path.join(root, 'host-login');
  mkdirSync(top, { recursive: true }); writeFileSync(path.join(top, 'antigravity-oauth-token'), tokenDoc('host'));
  tenants.setTenantClientFactoryForTest((opts) => new AcpClient({ ...opts, beforeSpawn: undefined, command: process.execPath, args: [FAKE, 'acp'], env: { ...opts.env, FAKE_TOP: top, FAKE_DATA: opts.dataDir, FAKE_GOOGLE: UP }, poolLogin: false }));
  try {
    const ctx = ctxOf('bob'), r = await chat(ctx, '用服务器的');
    assert.deepEqual([r.text, said()], ['好', [['host', '用服务器的']]], r.error);
    answer.with = (q) => (q.kind === 'chat' ? new Promise(() => {}) : undefined);
    const running = chat(ctx, '慢慢来', r.sid);
    await until(() => said().length === 2);
    setPolicy({ member: { hostAgy: false } });
    assert.match((await running).error, /已停止向成员提供服务器的 Antigravity 账号/);
    answer.with = null;
    assert.equal((await chat(ctx, '再来', r.sid)).res.statusCode, 409);
    const [st, q] = [await api('bob', 'GET /api/agy/status'), await api('bob', 'GET /api/agy/quota')];
    assert.deepEqual([!!st.blocked, q.buckets, q.account], [true, [], undefined]);
    assert.equal((await api('bob', 'GET /api/own-accounts?agent=agy')).shared.available, false);
    assert.equal((await chat(ctxOf('bot'), '服务账号')).text, '好');
  } finally { tenants.setTenantClientFactoryForTest(null); box._forceBoxForTest(true); }
});

test('登录：给官方的授权地址，贴码后加密存好、临时目录删掉；同一个账号再登录是换新；只认官方的地址', async () => {
  const step = (route, body) => api('alice', 'POST /api/own-accounts/login/' + route, { agent: 'agy', ...body });
  await step('start', { label: '工作号' });
  await until(() => login.loginStatus(alice)?.state === 'waiting');
  const f = login.loginStatus(alice);
  assert.match(f.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?client_id=fake/);
  assert.equal((await api('bob', 'POST /api/own-accounts/login/code', { agent: 'agy', flow: f.id, code: 'ok-bob-000000000' })).error, '登录已结束，请重新开始。', '别人的流程编号不认');
  assert.match((await step('code', { flow: f.id, code: '不像' })).error, /授权码格式不正确/);
  await step('code', { flow: f.id, code: 'https://antigravity.google/oauth-callback?state=s1&code=ok-alice-000000' });
  await until(() => login.loginStatus(alice)?.state === 'done');
  const [a] = own.ownAccounts(alice, 'agy');
  assert.deepEqual([a.label, a.kind, a.meta.email], ['工作号', 'google', 'alice@example.test']);
  assert.equal(existsSync(path.join(root, 'mem', alice, 'agy-login', f.id)), false);
  assert.doesNotMatch(every(path.join(root, 'users')), /refresh-alice/);
  assert.equal((await chat(ctxOf('alice'), '你好')).text, '好');
  await step('start', {});
  await until(() => login.loginStatus(alice)?.state === 'waiting');
  await step('code', { flow: login.loginStatus(alice).id, code: 'ok-alice-000000' });
  await until(() => login.loginStatus(alice)?.state === 'done');
  assert.deepEqual([own.ownAccounts(alice, 'agy').length, login.loginStatus(alice).account], [1, a.id]);
  await until(() => !alive().length);   // 拿着旧登录的进程放掉
  await step('start', {});
  await until(() => login.loginStatus(alice)?.state === 'waiting');
  await step('code', { flow: login.loginStatus(alice).id, code: 'wrong-code-000' });
  await until(() => login.loginStatus(alice)?.state === 'failed');
  assert.match(login.loginStatus(alice).error, /授权码无效或已过期/);
  assert.equal(login.authorizeUrl('https://accounts.google.com.evil.test/o/oauth2/auth?client_id=1 '), '');
  assert.equal(login.authorizeUrl('https://accounts.google.com/o/oauth2/auth?client_id=1'), '', '后面还没有空白：可能只到了半截');
});

test('移除账号：凭据没了，会话留在他自己的目录里，换个账号还能接着聊；停用、删除成员时进程与登录都收掉', async () => {
  const [one] = [addLogin('alice', 'a1'), addLogin('alice', 'a2')], ctx = ctxOf('alice'), r = await chat(ctx, '一');
  assert.equal((await api('alice', 'POST /api/own-accounts/remove', { agent: 'agy', id: one })).status, 200);
  assert.deepEqual([own.ownSecret(alice, 'agy', one), limits.quotaOf(one)], [null, null]);
  await until(() => !alive().length && !existsSync(memFile(alice, one)));
  assert.equal((await chat(ctx, '二', r.sid)).text, '好');
  assert.deepEqual([said().at(-1)[0], seen.findLast((s) => s.kind === 'chat').hist], ['a2', ['一', '好', '二']]);
  // 停用时官方程序刚续过期：先存好，再停进程、收明文；重新启用后接着用
  writeFileSync(memFile(alice, own.ownAccounts(alice, 'agy')[0].id), tokenDoc('a2-new', '2027-01-01T00:00:00Z'));
  life.setAccountDisabled('alice', true);
  await until(() => !alive().length);
  assert.doesNotMatch(every(path.join(root, 'mem', alice)), /refresh/);
  life.setAccountDisabled('alice', false);
  assert.match(own.ownSecret(alice, 'agy', own.ownAccounts(alice, 'agy')[0].id).files['antigravity-oauth-token'], /refresh-a2-new/);
});

test('开沙箱以前聊的、从别的服务器迁来的会话：搬进他自己的目录，路径跟着换；没有账号时能看，登录后发一条就接上', async () => {
  const from = path.join(root, 'agy', 'tenants', path.basename((await import('./tenant-dir.mjs')).tenantRootOf(alice)), 'antigravity-cli'), sid = '11111111-2222-4333-8444-555555555555';
  const logs = path.join(from, 'brain', sid, '.system_generated', 'logs'), old = path.join(from, 'brain', sid, 'pic.png'), ctx = ctxOf('alice');
  mkdirSync(logs, { recursive: true }); mkdirSync(path.join(from, 'conversations'), { recursive: true });
  writeFileSync(path.join(from, 'conversations', sid + '.db'), JSON.stringify({ cwd: ctx.cwd, hist: [['user', '旧话'], ['model', '旧答']] }));
  writeFileSync(path.join(logs, 'transcript_full.jsonl'), [{ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n旧话\n</USER_REQUEST>' }, { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '旧答 ' + old }].map((o) => JSON.stringify({ status: 'DONE', created_at: '2026-12-01T00:00:00Z', ...o })).join('\n') + '\n');
  noteSessionMeta(ctx.agyDir, sid, { cwd: ctx.cwd, title: '以前的' });
  records._resetAdoptForTest();
  assert.ok((await api('alice', 'GET /api/agy/sessions')).sessions.some((s) => s.sessionId === sid && s.title === '以前的'));
  const d = await (await import('../sessions.mjs')).loadAgySessionDetail(ctx, sid);
  assert.deepEqual([d.messages[0].text, d.messages[1].text], ['旧话', '旧答 ' + path.join(seats.agyData(alice), 'brain', sid, 'pic.png')]);
  assert.equal(existsSync(path.join(from, 'conversations', sid + '.db')), false);
  assert.match((await chat(ctx, '接着聊', sid)).error, /没有可用的 Antigravity 账号/);
  addLogin('alice', 'a1');
  assert.equal((await chat(ctx, '接着聊', sid)).text, '好');
  assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['旧话', '旧答', '接着聊']);
});
