// 进沙箱的成员用 Antigravity，跑起来这一半：用尽了不悄悄换、打开开关才换自己的下一个，会话跟着账号搬、只在一处开着，额度怎么读。
// 账号那一半与环境的说明见 member.test.mjs。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { USAGE, addKey, addLogin, alive, answer, api, chat, ctxOf, every, idOf, limits, own, post, prefer, quiet, reset, said, seats, seen, started, tenants, until, usage } from '../testing/member-harness.mjs';

const { clearCurrentGenIfMatches, getLiveGens, setCurrentGen } = await import('@bridge/core/runtime/gen.mjs');
const { memberShare } = await import('@bridge/core/routes/usage-stats.mjs');
const { getUsageStats } = await import('@bridge/core/runtime/usage-stats.mjs');
const { agyGenKey } = await import('../presence.mjs');
const { getSessionMeta } = await import('../sessions.mjs');
const { reasonOf, waitOf } = await import('./lane.mjs');
const { runningLane } = await import('./running.mjs');
const { AGY_MOVED_PROMPT, isWakePrompt } = await import('../wake-prompt.mjs');

const alice = idOf('alice');
const LIMIT = { notice: 'You have exhausted your quota on this model.' };
/** 这几个账号的用量到顶：说「用不了」，读数也是 0 */
const dry = (...who) => (r) => (who.includes(r.who || r.key) ? (r.kind === 'chat' ? LIMIT : r.kind === 'usage' ? { text: USAGE(0) } : undefined) : undefined);
beforeEach(reset);

test('用尽，关着「用尽后切换到下一个」：停下说明，排队的话退回，重开对话还看得到原因；读数还有余量的不算用尽', async () => {
  const first = addLogin('alice', 'a1', '甲号'); addLogin('alice', 'a2', '乙号');
  prefer('alice', { autoNext: false });
  const ctx = ctxOf('alice'), r = await chat(ctx, '第一句');
  answer.with = dry('a1');
  const l = await chat(ctx, '第二句', r.sid);
  assert.equal(l.error, '此账号的用量已达上限。');
  assert.deepEqual([l.limit.accountId, l.limit.kind, l.limit.until], [first, 'limit', Date.UTC(2027, 0, 1, 9)], '恢复时间照官方的读数');
  assert.deepEqual([l.switched, l.shown], [[], ''], '不自动换到乙号；官方那句英文不当成回答显示');
  assert.deepEqual(said().map((s) => s[0]), ['a1', 'a1']);
  const open = async () => (await api('alice', 'GET /api/agy/active?session=' + r.sid), (await import('../sessions.mjs')).loadAgySessionDetail(ctx, r.sid));
  const why = (d) => [d.messages.length, d.messages.at(-1).status, d.messages.at(-1).error, d.messages.at(-1).text];
  assert.deepEqual(why(await open()), [4, 'error', '此账号的用量已达上限。', '']);
  await quiet();
  assert.deepEqual(why(await open()), [4, 'error', '此账号的用量已达上限。', ''], '进程没了、照磁盘上的记录也一样');
  // 恢复了：再发一句就过去，原因不再挂着
  answer.with = null; limits._resetLimitsForTest();
  assert.equal((await chat(ctx, '第三句', r.sid)).text, '好');
  assert.equal(getSessionMeta(ctx.agyDir, r.sid).ownTurns.length, 1);
  // 之后同一句话又发了一遍、跑成了：两次各是各的，原因留在没跑成的那次后面
  await chat(ctx, '第二句', r.sid);
  for (const cold of [false, true]) {
    if (cold) await quiet();
    assert.deepEqual((await open()).messages.map((m) => [m.role[0], m.text, m.error || '']), [['u', '第一句', ''], ['a', '好', ''], ['u', '第二句', ''], ['a', '', '此账号的用量已达上限。'], ['u', '第三句', ''], ['a', '好', ''], ['u', '第二句', ''], ['a', '好', '']], cold ? '照磁盘上的记录' : '照内存里的历史');
  }
  // 只是一时拥堵：官方的读数还有余量，原话照说，账号不停用
  answer.with = (q) => (q.kind === 'chat' ? LIMIT : undefined);
  const busy = await chat(ctx, '第四句', r.sid);
  assert.deepEqual([busy.error, busy.text.trim()], [undefined, '⚠ ' + LIMIT.notice]);
  assert.equal(limits.cooling(first, 'gemini'), null);
  // 读数没带数字：说不准，照官方那句话算用尽，过半小时再试
  answer.with = (q) => (q.kind === 'chat' ? LIMIT : q.kind === 'usage' ? { text: USAGE(0).replace('Five-Hour Limit: 0%', 'Five-Hour Limit: quota info unavailable') } : undefined);
  assert.equal((await chat(ctx, '第五句', r.sid)).error, '此账号的用量已达上限。');
  const wait = limits.cooling(first, 'gemini').until - Date.now();
  assert.ok(wait > 29 * 60_000 && wait <= 30 * 60_000, String(wait));
});

test('用尽后切换到下一个（默认开）：换自己的下一个接着做，会话跟过去，说明换到了哪个；都用尽才停', async () => {
  const [one, two] = [addLogin('alice', 'a1', '甲号'), addLogin('alice', 'a2', '乙号')], ctx = ctxOf('alice');
  assert.equal(own.ownPrefs(alice, 'agy').autoNext, true, '默认就换');
  const r = await chat(ctx, '第一句');
  let n = 0;
  answer.with = (q) => (q.who !== 'a1' ? undefined : q.kind === 'chat' ? { text: '做了一半', ...LIMIT } : q.kind === 'usage' ? { text: USAGE(0) } : void n++);
  const m = await chat(ctx, '第二句', r.sid);
  assert.equal(m.error, undefined, m.error);
  assert.equal(m.text, '做了一半\n\n好');
  assert.deepEqual(m.switched.map((s) => [s.own, s.from, s.to, s.fromLabel, s.toLabel, s.reason]), [[true, one, two, '甲号', '乙号', '原账号已达用量上限']]);
  // 原话已经在会话里了：不重发，只请它接着做；换过去以后历史是全的
  assert.deepEqual(said(), [['a1', '第一句'], ['a1', '第二句'], ['a2', AGY_MOVED_PROMPT]]);
  assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['第一句', '好', '第二句', '做了一半', AGY_MOVED_PROMPT]);
  assert.equal(isWakePrompt(AGY_MOVED_PROMPT), true);
  assert.equal(own.ownAccounts(alice, 'agy').find((a) => a.active).id, two, '当前账号跟着换');
  assert.deepEqual(tenants.holdersOf(ctx, r.sid).map((c) => c.label), [`member:${alice}|${two}`], '原来那个进程里已经关掉');
  const shown = (await (await import('../sessions.mjs')).loadAgySessionDetail(ctx, r.sid)).messages;
  assert.deepEqual(shown.map((x) => x.text), ['第一句', '好', '第二句', '做了一半\n\n好'], '续接的那句提示不显示，官方那句英文也不留');
  assert.deepEqual([shown.at(-1).moves, shown.at(-1).status], [[{ to: '乙号', reason: '原账号已达用量上限' }], undefined], '重开对话还看得到换到了哪个');
  // 当前账号没恢复：下一轮一开始就换，也说一声
  own.setActiveOwn(alice, 'agy', one);
  const start = await chat(ctx, '第三句', r.sid);
  assert.deepEqual([start.text, start.switched.map((s) => [s.from, s.to]), said().at(-1)], ['好', [[one, two]], ['a2', '第三句']]);
  // 连会话都没建起来的，原样重发
  answer.with = dry('a2'); limits.clearCooling(one);
  const fresh = await chat(ctx, '新对话');
  assert.deepEqual([fresh.text, said().slice(-2)], ['好', [['a2', '新对话'], ['a1', AGY_MOVED_PROMPT]]]);
  answer.with = dry('a1', 'a2');
  const none = await chat(ctx, '还有吗');
  assert.equal(none.error, '此账号的用量已达上限。');
  assert.equal((await api('alice', 'GET /api/own-accounts?agent=agy')).accounts.every((a) => a.block?.type === 'limit' || a.usage), true);
});

test('说到一半用尽、核对用量又慢：已经说出来的不在历史里重复，也不冒出一个「后台运行」；这时打开会话看到的是这一轮之前的', async () => {
  const { loadAgySessionDetail } = await import('../sessions.mjs'), rest = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const autoNext of [false, true]) {
    await reset();
    addLogin('alice', 'a1', '甲号'); addLogin('alice', 'a2', '乙号');
    prefer('alice', { autoNext });
    const ctx = ctxOf('alice'), r = await chat(ctx, '第一句'), open = async () => { const d = await loadAgySessionDetail(ctx, r.sid); return [!!d.live, d.messages.map((m) => m.text)]; };
    let go;
    answer.with = async (q) => {
      if (q.who === 'a2' && q.kind === 'chat') { await new Promise((ok) => { go = ok; }); return undefined; }
      if (q.who !== 'a1') return undefined;
      if (q.kind === 'usage') await rest(900);
      return q.kind === 'chat' ? { text: '做了一半', ...LIMIT } : q.kind === 'usage' ? { text: USAGE(0) } : undefined;
    };
    const running = chat(ctx, '第二句', r.sid), before = [true, ['第一句', '好']];
    await until(() => seen.some((s) => s.kind === 'usage'));
    await rest(500);
    assert.deepEqual(await open(), before, '正在核对用量');
    // 这时监视器为子代理的审批另开了一个被动的：还认得出这一轮
    const key = agyGenKey(ctx.key), passive = { sessionId: r.sid, backgroundWake: true, done: false };
    setCurrentGen(key, passive);
    try { assert.equal(runningLane(ctx, r.sid)?.running, true); } finally { clearCurrentGenIfMatches(key, passive); }
    if (autoNext) { await until(() => go); await rest(300); assert.deepEqual(await open(), before, '在第二个账号上接着做'); go(); }
    await running;
    await rest(700);
    const last = autoNext ? '做了一半\n\n好' : '做了一半';
    assert.deepEqual(await open(), [false, ['第一句', '好', '第二句', last]], autoNext ? '换了账号接着做完' : '停下说明');
  }
});

test('Gemini 与 Claude / GPT 两组模型的额度各算各的：一组用尽，另一组照跑', async () => {
  const id = addLogin('alice', 'a1'), ctx = ctxOf('alice');
  answer.with = (r) => (r.kind === 'chat' && r.model.startsWith('gemini') ? LIMIT : r.kind === 'usage' ? { text: USAGE(0, 80) } : undefined);
  assert.match((await chat(ctx, '一', null, { model: 'gemini-4-carbon' })).error, /用量已达上限/);
  assert.equal((await chat(ctx, '二', null, { model: 'claude-sonnet-5-6' })).text, '好');
  assert.deepEqual([!!limits.cooling(id, 'gemini'), !!limits.cooling(id, '3p'), limits.cooling(id)], [true, false, null], '账号页上不说整个账号用不了');
});

test('登录失效、要验证、被停用：各说各的，这个账号先停用一阵；自己换上新登录就恢复', async () => {
  const id = addLogin('alice', 'a1'), ctx = ctxOf('alice');
  prefer('alice', { autoNext: false });
  for (const [notice, kind, text] of [
    ['agent executor error: generating and executing: oauth2: "invalid_grant" "Token has been expired or revoked."', 'auth', /登录已失效/],
    ['Verification Required', 'verify', /要求验证此账号/],
    ['PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service.', 'gone', /已停用此账号/],
  ]) {
    limits._resetLimitsForTest();
    answer.with = (r) => (r.kind === 'chat' ? { notice } : undefined);
    const r = await chat(ctx, '你好');
    assert.match(r.error, text); assert.deepEqual([r.limit.kind, limits.cooling(id).reason], [kind, kind]);
  }
  const page = await api('alice', 'GET /api/own-accounts?agent=agy');
  assert.equal(page.accounts[0].block.type, 'gone');
  answer.with = null;
  await api('alice', 'POST /api/own-accounts/active', { agent: 'agy', id });
  assert.equal((await chat(ctx, '再试')).text, '好');
  // Key 换一把就恢复
  const key = addKey('alice', 'AIzaSy-old-key-0123456789'); own.setActiveOwn(alice, 'agy', key);
  answer.with = (r) => (r.key === 'AIzaSy-old-key-0123456789' && r.kind === 'chat' ? { notice: 'agent executor error: Error 400, Message: API key not valid. Please pass a valid API key.' } : undefined);
  assert.match((await chat(ctx, '用 Key')).error, /API Key 无效或已停用/);
  assert.equal((await api('alice', 'POST /api/own-accounts/update', { agent: 'agy', id: key, token: 'AIzaSy-new-key-0123456789' })).status, 200);
  assert.deepEqual([(await chat(ctx, '再用 Key')).text, said().at(-1)[0]], ['好', 'AIzaSy-new-key-0123456789']);
});

test('认得官方的几种写法；多久恢复照它写的算', () => {
  for (const [text, kind] of [
    ['You have exhausted your quota on this model.', 'limit'], ['You have exhausted your capacity on this model. Your quota will reset after 3h0m0s.', 'limit'],
    ['RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).', 'limit'],
    ['Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): The model is overloaded. Please try again later.)', ''],
    ['Verification Required', 'verify'], ['agent executor error: … Error 400, Message: API key not valid. Please pass a valid API key.', 'auth'], ['Authentication required', 'auth'],
    ['PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service.', 'gone'], ['file not found', ''],
  ]) assert.equal(reasonOf(text), kind, text);
  assert.deepEqual([waitOf('reset after 3h0m0s.'), waitOf('retry in 41.9s'), waitOf('soon')], [3 * 3600e3, 41900, 0]);
});

test('会话只在一处开着：换了账号接着聊、切配置、看历史，都不会接着旧状态说话', async () => {
  const [one, two] = [addLogin('alice', 'a1'), addLogin('alice', 'a2')], ctx = ctxOf('alice');
  const r = await post('alice', { message: '一' }), next = (message) => post('alice', { message, sessionId: r.sid });
  own.setActiveOwn(alice, 'agy', two);
  await next('二');
  own.setActiveOwn(alice, 'agy', one);
  // 切模型也会把会话挂到当前账号上：另一处先关掉
  assert.equal((await api('alice', 'POST /api/agy/config', { sessionId: r.sid, configId: 'model', value: 'gemini-4-carbon' })).ok, true);
  assert.deepEqual(tenants.holdersOf(ctx, r.sid).map((c) => c.label), [`member:${alice}|${one}`]);
  await next('三');
  assert.deepEqual(said(), [['a1', '一'], ['a2', '二'], ['a1', '三']]);
  assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['一', '好', '二', '好', '三']);
  // 隐藏：两处都不留
  await api('alice', 'POST /api/agy/session/delete', { id: r.sid });
  assert.deepEqual(tenants.holdersOf(ctx, r.sid), []);
});

test('正在跑的时候换了账号、又看这个会话：还在原来那个进程上；跑完了才换', async () => {
  const [, two] = [addLogin('alice', 'a1'), addLogin('alice', 'a2')], ctx = ctxOf('alice'), r = await chat(ctx, '一');
  let go; answer.with = (q) => (q.kind === 'chat' && q.text === '二' ? new Promise((done) => { go = () => done({ text: '二的回答' }); }) : undefined);
  const running = chat(ctx, '二', r.sid);
  await until(() => go);
  own.setActiveOwn(alice, 'agy', two);
  assert.match(tenants.seatFor(ctx, r.sid).label, /a1/);
  // 别处硬要接过去也不行：几个账号的进程共用一张锁表，正在跑的不让抢
  const other = tenants.seatClient(ctx, seats.seatOf(ctx, two));
  assert.equal(other.sessionLocks, tenants.seatClient(ctx, tenants.seatFor(ctx, r.sid)).sessionLocks);
  await assert.rejects(tenants.claimSession(ctx, other, r.sid), /正在生成回复/);
  const d = await (await import('../sessions.mjs')).loadAgySessionDetail(ctx, r.sid);
  assert.deepEqual([d.live, d.messages.map((m) => m.text)], [true, ['一', '好']]);
  // 排着的下一条接在它后面，跑到当前账号上
  await post('alice', { message: '三', sessionId: r.sid, queue: true });
  go(); assert.equal((await running).text, '二的回答');
  await until(() => said().length === 3 && !getLiveGens(agyGenKey(ctx.key)).some((g) => !g.done));
  assert.deepEqual(said().map((s) => s[0]), ['a1', 'a1', 'a2']);
});

test('换账号时原来那边关不掉：没有别的事就把那个进程整个停掉再接过来；正忙着就让他稍后再试，不在两边各开一份', async () => {
  const [one, two] = [addLogin('alice', 'a1'), addLogin('alice', 'a2')], ctx = ctxOf('alice'), r = await chat(ctx, '一'), other = await chat(ctx, '另一个');
  const from = tenants.seatClient(ctx, seats.seatOf(ctx, one)), real = from.request.bind(from);
  from.request = (method, ...a) => (method === 'session/close' ? Promise.reject(new Error('session/close 请求超时')) : real(method, ...a));
  let go; answer.with = (q) => (q.kind === 'chat' && q.text === '拖着' ? new Promise((done) => { go = () => done({ text: '好' }); }) : undefined);
  const busy = chat(ctx, '拖着', other.sid);
  await until(() => go);
  own.setActiveOwn(alice, 'agy', two);
  // 会话还挂在原来那边（没有的话先挂上），那边又在忙另一个会话
  assert.equal(from.mountedSessions.has(r.sid), true);
  for (let i = 0; i < 2; i++) assert.match((await chat(ctx, '二', r.sid)).error, /未能关闭，请稍后重试/);
  assert.equal(said().some((s) => s[0] === 'a2'), false);
  go(); await busy;
  assert.equal((await chat(ctx, '二', r.sid)).text, '好');
  assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['一', '好', '二']);
  await until(() => alive().length === 1);
  assert.deepEqual(alive(), [two]);
});

test('额度：官方写什么认什么；没开着进程时临时起一个问完就停、什么都不留；五分钟内不重问', async () => {
  const q = usage.parseUsage(USAGE());
  assert.deepEqual(q.map((b) => [b.id, b.usedPct, b.resetAt]), [['gemini-weekly', 60, Date.UTC(2027, 0, 5, 9)], ['gemini-5h', 25, Date.UTC(2027, 0, 1, 9)], ['3p-5h', 40, Date.UTC(2027, 0, 1, 10)]]);
  assert.deepEqual([usage.parseUsage('### Quota\nNot available for this account.\n'), usage.parseUsage('别的'), usage.parseUsage('### Quota\n- **Gemini Models**\n  - Weekly Limit: quota info unavailable\n')[0].usedPct], [[], null, 0]);
  addLogin('alice', 'a1');
  const kept = every(path.join(seats.agyData(alice), 'conversations'));
  const page = () => api('alice', 'GET /api/own-accounts?agent=agy');
  assert.equal((await page()).accounts[0].usage, null, '先回手上有的，后台去读');
  await until(() => limits.quotaOf(own.ownAccounts(alice, 'agy')[0].id));
  assert.deepEqual([(await page()).accounts[0].usage.gemini_5h.usedPct, (await page()).accounts[0].usage.tp_5h.usedPct], [25, 40]);
  await until(() => !alive().length);
  assert.deepEqual([started.map((s) => s.seat.temp), seen.filter((s) => s.kind === 'usage').length], [[true], 1]);
  assert.equal(every(path.join(seats.agyData(alice), 'conversations')), kept, '临时那个什么都没留下');
  // 有空闲的会话开着：就在里面问，不另起
  limits._resetLimitsForTest();
  await chat(ctxOf('alice'), '你好');
  const n = started.length;
  assert.equal((await api('alice', 'GET /api/agy/quota')).buckets.length, 3);
  assert.equal(started.length, n);
  // 登录失效了读不出来：账号页说明，不当成读数坏了
  limits._resetLimitsForTest(); usage._resetUsageForTest(); await quiet();
  const id = own.ownAccounts(alice, 'agy')[0].id;
  own.replaceOwnSecret(alice, 'agy', id, { files: { 'antigravity-oauth-token': JSON.stringify({ token: { access_token: '', refresh_token: 'x' } }) } });
  await api('alice', 'GET /api/agy/quota');
  assert.equal(limits.cooling(id)?.reason, 'auth');
});

test('正在临时起进程读额度时移除账号：那个进程一并停，不等它问完，也不留下读数', async () => {
  const id = addLogin('alice', 'a1'), ctx = ctxOf('alice');
  answer.with = (q) => (q.kind === 'usage' ? new Promise(() => {}) : undefined);
  const reading = usage.readQuota(seats.seatOf(ctx, id), { open: tenants.withSeat });
  await until(() => seen.some((s) => s.kind === 'usage'));
  assert.deepEqual(alive(), ['usage-' + id]);
  assert.equal((await api('alice', 'POST /api/own-accounts/remove', { agent: 'agy', id })).status, 200);
  await until(() => !alive().length);
  assert.deepEqual([await reading, limits.quotaOf(id)], [null, null]);
});

test('用量：记成他自己的，服主只看得到总量；别人的用量页里没有', async () => {
  addLogin('alice', 'a1');
  const ctx = ctxOf('alice'), share = async () => { const s = await getUsageStats(ctx, { force: true }), m = memberShare(s); return [m.own.all, m.shared.length, m.unknown.length, s]; };
  const other = async () => memberShare(await getUsageStats(ctxOf('bob'), { force: true })).own.all;
  const before = await share(), his = await other(), r = await chat(ctx, '一');
  await chat(ctx, '二', r.sid);
  const after = await share();
  assert.deepEqual([after[0] - before[0], after[1], after[2]], [220, 0, 0]);
  assert.equal(after[3].lanes.some((l) => l.agent === 'agy' && l.side === 'o'), true);
  assert.equal(await other(), his);
});

test('后台续接不去撞一个已知用不了的账号', async () => {
  const id = addLogin('alice', 'a1'), ctx = ctxOf('alice'), r = await chat(ctx, '一');
  limits.markCooling(id, { group: '*', until: Date.now() + 60_000, reason: 'limit' });
  const n = said().length;
  await (await import('../agents/agy.mjs')).runAgyChat(null, null, { message: '（续接）', sessionId: r.sid, cwd: ctx.cwd, internalWake: true, ctx });
  assert.equal(said().length, n);
});

test('预建的新会话、点开时的预挂载：都落在当前账号的进程上；换了账号，备着的那个作废，不进会话列表', async () => {
  const [one, two] = [addLogin('alice', 'a1'), addLogin('alice', 'a2')], ctx = ctxOf('alice'), on = (id) => [`member:${alice}|${id}`];
  Object.assign(process.env, { AGY_SPARE_SESSION: '1', AGY_PREMOUNT: '1' });
  try {
    const { prewarmAgyNewChat } = await import('../spare.mjs'), { premountAgySession } = await import('../premount.mjs');
    const spare = await prewarmAgyNewChat(ctx, {});
    assert.equal(spare.ok, true, spare.reason);
    assert.deepEqual((await api('alice', 'GET /api/agy/sessions')).sessions.filter((s) => s.sessionId === spare.sessionId), []);
    const r = await post('alice', { message: '一' });
    assert.deepEqual([r.sid, seen.filter((s) => s.kind === 'new').length], [spare.sessionId, 1], '第一句用上了备着的那个');
    const left = await prewarmAgyNewChat(ctx, {});
    own.setActiveOwn(alice, 'agy', two);
    const other = await post('alice', { message: '二' });
    assert.notEqual(other.sid, left.sessionId);
    assert.deepEqual(said(), [['a1', '一'], ['a2', '二']]);
    // 点开第一个会话：挂到当前账号上，原来那边关掉
    await (await import('../subagents.mjs')).readSubagentTreeFresh(seats.agyData(alice), r.sid);
    assert.deepEqual(tenants.holdersOf(ctx, r.sid).map((c) => c.label), on(one));
    assert.equal(await premountAgySession(ctx, r.sid), true);
    assert.deepEqual(tenants.holdersOf(ctx, r.sid).map((c) => c.label), on(two));
    assert.equal((await post('alice', { message: '三', sessionId: r.sid })).text, '好');
    assert.deepEqual(seen.findLast((s) => s.kind === 'chat').hist, ['一', '好', '三']);
  } finally { Object.assign(process.env, { AGY_SPARE_SESSION: '0', AGY_PREMOUNT: '0' }); await (await import('../spare.mjs'))._resetSpareForTest(); }
});
