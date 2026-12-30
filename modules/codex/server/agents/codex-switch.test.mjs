// 会话钉着的号用不了时怎么接着聊：不起 Codex 进程，替掉各号的 runTurn，看会话迁到了哪、界面拿到了什么。
//   号删了 → 开跑前自动迁到当前账号；停用 → 拒掉，回包带上是哪个号（界面据此给「切换账号继续」）；
//   登录失效 → 错误里带 kind:'auth'，开着无缝换号就换号重跑；
//   手动切了当前账号、原号额度用尽 → 开跑前先迁过去；没跑成的接着跑时不重发用户的话，结果并进原来那一轮。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCodexChat } from './codex.mjs';
import { stopEntering, stuck, switchCause } from './codex/switch.mjs';
import { migrate, preloadThread } from '../threads/ops.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import * as codexHist from '../codex-history.mjs';
import * as accounts from '../pool/accounts.mjs';
import { mustLeave, poolSnapshot, registerVirtualAccount } from '../pool/index.mjs';
import { createHome, findRollouts, orphansRoot } from '../pool/homes.mjs';
import { _resetHostsForTest, dropHost, hostOf } from '../pool/hosts.mjs';
import { _resetLimitsForTest, cooling, markLimited } from '../pool/limits.mjs';
import { eligible } from '../pool/router.mjs';
import { continueText, isContinue } from './codex/continue-text.mjs';
import { continueOf } from '../../../../web/src/lib/codex/continue.js';
import { _resetOwnershipForTest, claimThread, threadAccount } from '../ownership.mjs';
import { HUB_ID, hubCatalog, hubRoute } from '../hub/provider.mjs';
import { provideModelService } from '@bridge/core/runtime/model-services.mjs';

const REVOKED = 'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.';
const ok = { text: '好', status: 'completed', isError: false, errorMsg: '', usage: null };
const limited = { text: '', status: 'failed', isError: true, errorMsg: 'You’ve hit your usage limit.', errorInfo: 'usageLimitExceeded', usage: null };
const dead = { text: '', status: 'failed', isError: true, errorMsg: REVOKED, errorInfo: null, usage: null };

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, { events: [], writableEnded: false, writeHead: (code) => { res.code = code; } });
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = (body) => { res.writableEnded = true; if (body) res.body = JSON.parse(body); };
  return res;
}

let seq = 0;
/** 两个登录好的号 cx-a（当前账号）、cx-b；answers 按号给 runTurn 的结果。 */
function setup(t, answers = {}, ids = ['cx-a', 'cx-b']) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-switch-'));
  accounts._setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  _resetLimitsForTest();
  const calls = [];
  for (const id of ids) {
    const home = createHome(id);
    writeFileSync(path.join(home, 'auth.json'), '{}');
    accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home });
    const srv = getAppServer(id, { home });
    srv.ensureStarted = async () => {};
    srv.runTurn = async (o) => { calls.push({ id, threadId: o.threadId, message: o.message }); const a = answers[id] || {}; if (a.gate) await a.gate; o.onSession(o.threadId); if (!a.early) o.onTurnStarted('t-' + calls.length); return { ...ok, ...a, threadId: o.threadId }; };
  }
  accounts.setActive('cx-a');
  // 建线程的参数要问本机账号的记忆设置：不打桩会起真进程、读到真的 ~/.codex
  const local = getAppServer('local');
  local.ensureStarted = async () => {};
  t.after(async () => {
    delete local.ensureStarted;
    for (const id of ids) await removeAppServer(id, { graceful: false });
    accounts._setRegistryFileForTest(null);
    _resetOwnershipForTest();
    _resetLimitsForTest();
    _resetHostsForTest();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const ctx = { key: 'admin', kind: 'admin', shell: false, cwd: dir, codexHist: path.join(dir, 'hist') };
  /** 一条钉在 acct 上的老会话，记录放在 root 下 */
  const thread = (acct, root = accounts.getAccount(acct)?.home || path.join(orphansRoot(), acct)) => {
    const id = `0199aaaa-bbbb-7ccc-8ddd-${String(++seq).padStart(12, '0')}`, day = path.join(root, 'sessions', '2026', '12', '27');
    mkdirSync(day, { recursive: true });
    writeFileSync(path.join(day, `rollout-2026-12-27T10-00-00-${id}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id, model_provider: 'openai' } }) + '\n');
    codexHist.ensureConversation(id, ctx.codexHist, { projectId: 'p1', projectName: 'p', titleHint: 't', accountId: acct });
    return id;
  };
  const chat = async (sessionId, more = {}) => {
    const res = fakeRes();
    await runCodexChat({}, res, { message: '继续', sessionId, codexEffort: 'medium', codexProject: { id: 'p1', name: 'p', path: dir }, attachments: [], attachmentMeta: [], ctx, ...more });
    return res;
  };
  return { ctx, thread, chat, calls, dir };
}
const of = (res, type) => res.events.find((e) => e.type === type);

test('号删了：下一条消息自动迁到当前账号接着跑，对话里说明，原来的记录留底', async (t) => {
  const { thread, chat, calls, ctx } = setup(t);
  const id = thread('cx-gone');
  const res = await chat(id);
  assert.deepEqual(calls.map((c) => [c.id, c.threadId, /继续/.test(c.message)]), [['cx-a', id, true]]);
  const sw = of(res, 'account-switch');
  assert.deepEqual([sw?.from, sw?.to, sw?.reason], ['cx-gone', 'cx-a', 'removed']);
  assert.equal(of(res, 'done')?.result, '好');
  assert.equal(threadAccount(id), 'cx-a');
  assert.equal(codexHist.readThreadMeta(id, ctx.codexHist).accountId, 'cx-a');
  assert.equal(findRollouts(path.join(accounts.getAccount('cx-a').home, 'sessions'), id).length, 1);
  assert.equal(findRollouts(path.join(orphansRoot(), 'cx-gone', 'sessions'), id).length, 1);
});

test('号删了又迁不动（记录找不到）：照实报原因，带上是哪个号，会话不动', async (t) => {
  const { thread, chat, calls } = setup(t);
  const id = thread('cx-gone', path.join(os.tmpdir(), 'codex-switch-nowhere'));
  t.after(() => rmSync(path.join(os.tmpdir(), 'codex-switch-nowhere'), { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  const res = await chat(id);
  assert.equal(res.code, 409);
  assert.equal(res.body.code, 'account-gone');
  assert.deepEqual(res.body.limit, { accountId: 'cx-gone', until: null, switched: false, kind: 'account' });
  assert.equal(calls.length, 0);
  assert.equal(threadAccount(id), 'cx-gone');
});

test('停用的号：不自动迁（随时可能再启用），回包带上是哪个号；新会话选不出号的不带', async (t) => {
  const { thread, chat, calls } = setup(t);
  const id = thread('cx-b');
  accounts.updateAccount('cx-b', { disabled: true });
  const res = await chat(id);
  assert.equal(res.code, 409);
  assert.deepEqual([res.body.code, res.body.limit?.accountId, res.body.limit?.kind], ['account-disabled', 'cx-b', 'account']);
  assert.equal(calls.length, 0);
  assert.equal(threadAccount(id), 'cx-b');
});

test('哪些号要先迁走：冻结、删掉；模型中心不算；注册表读不出来时一个都不算', (t) => {
  const { dir } = setup(t);
  registerVirtualAccount(HUB_ID, () => null);
  accounts.setFreeze('cx-b', { frozen: true, forMs: 0 });
  assert.deepEqual(['cx-a', 'cx-b', 'cx-gone', HUB_ID, 'local'].map(mustLeave), ['', 'frozen', 'removed', '', '']);
  const bad = path.join(dir, 'bad', 'accounts.json');
  mkdirSync(path.dirname(bad), { recursive: true });
  writeFileSync(bad, '{ 坏的');
  t.mock.method(console, 'error', () => {});
  accounts._setRegistryFileForTest(bad);
  assert.equal(accounts.registryBroken(), true);
  assert.equal(mustLeave('cx-a'), '');
});

test('登录失效：没开无缝换号时不换，错误里带是哪个号、为什么，说的是人话；这个号进冷却', async (t) => {
  const { thread, chat, calls } = setup(t, { 'cx-b': dead });
  const id = thread('cx-b');
  const res = await chat(id), e = of(res, 'error');
  assert.deepEqual(calls.map((c) => c.id), ['cx-b']);
  assert.equal(e.message, '此账号的登录已失效，请在设置 › Codex › 账号中重新登录。');
  assert.deepEqual([e.limit.accountId, e.limit.kind, e.limit.until, e.limit.switched], ['cx-b', 'auth', null, false]);
  assert.equal(cooling('cx-b')?.reason, 'auth');
  assert.equal(threadAccount(id), 'cx-b');
});

test('登录失效：开着无缝换号就迁到下一个号接着跑；换过去也失效的，报的是新号', async (t) => {
  const answers = { 'cx-b': dead };
  const { thread, chat, calls } = setup(t, answers);
  accounts.updateAccount('local', { disabled: true });
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  const id = thread('cx-b');
  const res = await chat(id), sw = of(res, 'account-switch');
  assert.deepEqual(calls.map((c) => c.id), ['cx-b', 'cx-a']);
  assert.match(calls[1].message, /登录失效/);
  assert.deepEqual([sw.from, sw.to, sw.reason], ['cx-b', 'cx-a', 'auth']);
  assert.ok(of(res, 'done'));
  assert.equal(threadAccount(id), 'cx-a');

  _resetLimitsForTest();
  answers['cx-a'] = dead;
  const again = await chat(thread('cx-b')), e = of(again, 'error');
  assert.deepEqual([e.limit.accountId, e.limit.kind], ['cx-a', 'auth']);
  assert.equal(cooling('cx-a')?.reason, 'auth');
});

test('认得出登录失效与额度用尽，别的失败、人停下的不算', () => {
  assert.equal(switchCause(dead), 'auth');
  assert.equal(switchCause({ ...dead, errorMsg: 'x', errorInfo: 'unauthorized' }), 'auth');
  assert.equal(switchCause({ ...dead, errorMsg: 'unexpected status 401 Unauthorized: Encountered invalidated oauth token for user, failing request' }), 'auth');
  assert.equal(switchCause({ ...dead, errorMsg: "You've hit your usage limit." }), 'limit');
  assert.equal(switchCause({ ...dead, errorMsg: 'MCP server returned 401' }), '');
  assert.equal(switchCause({ ...dead, status: 'interrupted' }), '');
  assert.equal(switchCause(ok), '');
});

test('号池快照给管理员带上每个号名下有多少会话', async (t) => {
  const { thread, ctx } = setup(t);
  for (const a of ['cx-b', 'cx-b', 'cx-a']) claimThread(ctx, thread(a), a);
  const pool = await poolSnapshot(ctx);
  const n = Object.fromEntries(pool.accounts.map((a) => [a.id, a.threads]));
  assert.deepEqual([n['cx-a'], n['cx-b'], n.local], [1, 2, 0]);
});

test('正在跑（哪怕还没登记进进程）的会话不许迁走；正在迁的，发来的消息等迁完、跑在新号上', async (t) => {
  const answers = {}, gate = Promise.withResolvers();
  const { thread, chat, calls, ctx } = setup(t, answers);
  answers['cx-b'] = { gate: gate.promise };
  const id = thread('cx-b'), first = chat(id);
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(migrate(ctx, { session: id, toAccount: 'cx-a' }), (e) => e.status === 409);
  gate.resolve();
  await first;
  assert.equal(threadAccount(id), 'cx-b');
  delete answers['cx-b'];

  const moving = migrate(ctx, { session: id, toAccount: 'cx-a' });
  const [res] = await Promise.all([chat(id), moving]);
  assert.ok(of(res, 'done'));
  assert.equal(calls.at(-1).id, 'cx-a');
  assert.equal(threadAccount(id), 'cx-a');
  assert.deepEqual(['cx-a', 'cx-b'].map((a) => findRollouts(path.join(accounts.getAccount(a).home, 'sessions'), id).length), [1, 0]);
  // 两台设备先后点了同一个目标：后到的算成功
  assert.equal((await migrate(ctx, { session: id, toAccount: 'cx-a' })).ok, true);
});

test('自动迁走的途中按了停止：迁完不开跑', async (t) => {
  const { thread, chat, calls, ctx: box } = setup(t);
  t.box = { ctx: box };
  const id = thread('cx-gone'), going = chat(id);
  await new Promise((r) => setTimeout(r, 20));
  stopEntering(id);
  const res = await going;
  assert.deepEqual([res.code, res.body.code, calls.length], [409, 'stopped', 0]);
  assert.equal(threadAccount(id), 'cx-a', '记录已经在新号上，下一条消息直接接着聊');
  // 等别的设备点的那次迁移时按停止，也一样停得住；之后再发的不受影响
  const { ctx } = t.box, moved = migrate(ctx, { session: id, toAccount: 'cx-b' });
  await new Promise((r) => setTimeout(r, 20));
  const waiting = chat(id);
  await new Promise((r) => setTimeout(r, 20));
  stopEntering(id);
  await moved;
  assert.deepEqual([(await waiting).body.code, calls.length], ['stopped', 0]);
  assert.ok(of(await chat(id), 'done'));
  assert.deepEqual(calls.map((c) => c.id), ['cx-b']);
});

test('当前账号没登录：迁到登录着的号，不迁过去白跑一轮；一个能用的都没有就不迁', async (t) => {
  const { thread, chat, calls } = setup(t);
  accounts.setActive('local');
  process.env.CODEX_HOME = path.join(os.tmpdir(), 'codex-switch-no-login');
  t.after(() => { delete process.env.CODEX_HOME; });
  const id = thread('cx-gone');
  await chat(id);
  assert.deepEqual(calls.map((c) => c.id), ['cx-a']);
  for (const a of ['cx-a', 'cx-b']) rmSync(path.join(accounts.getAccount(a).home, 'auth.json'));
  const other = thread('cx-gone'), res = await chat(other);
  assert.equal(res.body.code, 'account-gone');
  assert.equal(threadAccount(other), 'cx-gone');
});

test('轮还没起来就报登录失效的：换号后把原文再发一遍，不说「接着完成上面那条」', async (t) => {
  const { thread, chat, calls } = setup(t, { 'cx-b': { ...dead, early: true } });
  accounts.updateAccount('local', { disabled: true });
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  await chat(thread('cx-b'));
  assert.deepEqual(calls.map((c) => [c.id, c.message]), [['cx-b', '继续'], ['cx-a', '继续']]);
});

test('打开老会话的预热：号删了、冻结了的跳过，不报错', async (t) => {
  const { thread, ctx } = setup(t);
  accounts.setFreeze('cx-b', { frozen: true, forMs: 0 });
  assert.deepEqual(await preloadThread(ctx, { session: thread('cx-b') }), { skipped: 'frozen' });
  assert.deepEqual(await preloadThread(ctx, { session: thread('cx-gone') }), { skipped: 'removed' });
  const id = thread('cx-a'), srv = hostOf('cx-a');
  srv.loadedThreads.add(id);
  assert.deepEqual(await preloadThread(ctx, { session: id }), { loaded: true, already: true });
});

test('登录失效说的话按账号来：API Key、本机、成员各有各的去处；模型中心的 Key 照原话报', (t) => {
  const { ctx } = setup(t);
  accounts.upsertAccount({ id: 'cx-k', kind: 'apikey', label: 'k' });
  assert.match(stuck(ctx, 'cx-k', 'auth').said, /API Key 已失效/);
  assert.match(stuck(ctx, 'local', 'auth').said, /桌面版/);
  assert.match(stuck({ kind: 'user', key: 'u' }, 'cx-a', 'auth').said, /联系管理员/);
  assert.deepEqual(stuck(ctx, HUB_ID, 'auth'), { limit: null, said: '' });
  assert.equal(stuck(ctx, HUB_ID, 'limit').limit.reason, 'hub');
});

test('注册表是合法 JSON 却没有账号表：同样算读不出来，不把会话都当成号删了', (t) => {
  const { dir } = setup(t), f = path.join(dir, 'empty', 'accounts.json');
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, '{}');
  accounts._setRegistryFileForTest(f);
  assert.equal(accounts.registryBroken(), true);
  assert.equal(mustLeave('cx-a'), '');
});

test('删号：从停进程起就不再给它起新进程；没停成的照旧能用', async (t) => {
  setup(t);
  const srv = hostOf('cx-b');
  srv.turns.set('x', {});
  assert.equal(await dropHost('cx-b', { forGood: true }), false);
  assert.equal(hostOf('cx-b'), srv);
  srv.turns.clear();
  assert.equal(await dropHost('cx-b', { forGood: true }), true);
  assert.equal(hostOf('cx-b'), null);
});

// 起轮途中这个号的进程被作废：第一次跑的那个实例当场作废，之后 hostOf 给的是新实例
function retireOnce(id, calls, then = () => {}) {
  const old = hostOf(id);
  old.runTurn = async (o) => {
    calls.push({ id: id + '(旧)', threadId: o.threadId, message: o.message });
    const gone = removeAppServer(id), next = getAppServer(id, { home: accounts.getAccount(id).home });
    next.ensureStarted = async () => {};
    next.runTurn = async (p) => { calls.push({ id, threadId: p.threadId, message: p.message }); p.onSession(p.threadId || '0199ffff-bbbb-7ccc-8ddd-000000000001'); p.onTurnStarted('t'); return { ...ok, threadId: p.threadId || '0199ffff-bbbb-7ccc-8ddd-000000000001' }; };
    await gone;
    then();
    throw Object.assign(new Error('该账号的 Codex 进程已停止'), { code: 'CODEX_RETIRED' });
  };
}

test('起轮途中进程被作废（重新登录、停用又启用）、号还能用：换上新进程把这一轮跑完', async (t) => {
  const { thread, chat, calls } = setup(t);
  retireOnce('cx-b', calls);
  const id = thread('cx-b'), res = await chat(id);
  assert.deepEqual(calls.map((c) => [c.id, c.threadId, c.message]), [['cx-b(旧)', id, '继续'], ['cx-b', id, '继续']]);
  assert.equal(of(res, 'done')?.result, '好');
  assert.equal(of(res, 'error'), undefined);
});

test('起轮途中进程被作废、号也停用了：照实说停用，带上是哪个号，不再重试', async (t) => {
  const { thread, chat, calls } = setup(t);
  retireOnce('cx-b', calls, () => accounts.updateAccount('cx-b', { disabled: true }));
  const e = of(await chat(thread('cx-b')), 'error');
  assert.deepEqual([e.message, e.limit.accountId, e.limit.kind], ['Codex 账号「cx-b」已停用', 'cx-b', 'account']);
  assert.equal(calls.length, 1);
});

test('模型和会话不在同一边：拒掉并说明会话在哪，不换成别的模型跑', async (t) => {
  const { ctx, thread, calls, dir } = setup(t);
  const svc = provideModelService('side-test', 'S', { id: 'svc', name: 'S', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], models: [{ id: 'other' }] });
  t.after(() => svc.dispose());
  const hubModel = hubCatalog(ctx).flatMap((s) => s.models).find((m) => m.model === 'other').id;
  const say = async (sessionId, codexModel) => {
    const res = fakeRes();
    await runCodexChat({}, res, { message: '继续', sessionId, codexModel, codexProject: { id: 'p1', name: 'p', path: dir }, attachments: [], attachmentMeta: [], ctx });
    return res;
  };
  const onHub = thread(HUB_ID, path.join(dir, 'hub')), onPool = thread('cx-b');
  for (const id of [onHub, onPool]) claimThread(ctx, id, id === onHub ? HUB_ID : 'cx-b');
  const a = await say(onHub, 'gpt-6.3-astra');
  assert.deepEqual([a.code, a.body.code, a.body.accountId], [409, 'model-side', HUB_ID]);
  assert.match(a.body.error, /没有「gpt-6\.3-astra」/);
  const b = await say(onPool, hubModel);
  assert.deepEqual([b.code, b.body.code, b.body.accountId], [409, 'model-side', 'cx-b']);
  assert.equal(calls.length, 0);
  // 没点名、会话上次用的服务已经没了：同样不替他换；从没记过模型的才用默认模型
  codexHist.updateThreadMeta(onHub, ctx.codexHist, { model: 'h0000000000/m1' });
  assert.equal((await say(onHub)).body.code, 'model-gone');
  // 点名的服务已经没了：老会话、新会话都照实说
  for (const id of [onPool, undefined]) assert.equal((await say(id, 'h0000000000/m1')).body.code, 'model-gone');
  // 会话的号删了、同时点名模型中心的模型：不先搬到别的号上
  const lost = thread('cx-gone');
  claimThread(ctx, lost, 'cx-gone');
  assert.equal((await say(lost, hubModel)).body.code, 'model-side');
  assert.equal(threadAccount(lost), 'cx-gone');
  assert.equal(hubRoute(ctx, { model: null }).model, hubModel);
});

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('亲手切了当前账号：之前的会话下一条消息就跟过去；之后又单独挪走的、开着智能分派的不跟', async (t) => {
  const { ctx, thread, chat, calls } = setup(t);
  const [one, two, three] = [1, 2, 3].map(() => { const id = thread('cx-b'); claimThread(ctx, id, 'cx-b'); return id; });
  accounts.setActive('cx-a');
  await chat(one);
  assert.equal(threadAccount(one), 'cx-b', '不是用户亲手切的（冻结、用满再换引起的）不跟');
  await wait(5);
  accounts.setActive('cx-a', { byHand: true });
  const res = await chat(one), sw = of(res, 'account-switch');
  assert.deepEqual([sw.from, sw.to, sw.reason, calls.at(-1).id, threadAccount(one)], ['cx-b', 'cx-a', 'picked', 'cx-a', 'cx-a']);
  assert.deepEqual(await preloadThread(ctx, { session: two }), { skipped: 'moving' });
  await wait(5);
  await migrate(ctx, { session: one, toAccount: 'cx-b' });
  assert.equal(of(await chat(one), 'account-switch'), undefined);
  assert.equal(calls.at(-1).id, 'cx-b');
  accounts.setRouterSettings({ enabled: true, strategy: 'smart' });
  await chat(three);
  assert.equal(threadAccount(three), 'cx-b');
});

test('会话的号额度用尽、当前账号是另一个：开跑前先迁过去，不再撞一次；当前账号就是它的照实报', async (t) => {
  const { thread, chat, calls } = setup(t, { 'cx-b': limited, 'cx-a': limited });
  markLimited('cx-b');
  const id = thread('cx-b'), sw = of(await chat(id), 'account-switch');
  assert.deepEqual([sw.from, sw.to, sw.reason], ['cx-b', 'cx-a', 'rate-limit']);
  assert.deepEqual(calls.map((c) => c.id), ['cx-a']);
  const e = of(await chat(id), 'error');
  assert.deepEqual([e.limit.accountId, calls.at(-1).id], ['cx-a', 'cx-a']);
});

test('这一轮跑着的时候用户切了当前账号：撞限额后照他选的接着跑，没开自动换号也一样', async (t) => {
  const gate = Promise.withResolvers(), { thread, chat, calls } = setup(t, { 'cx-b': { ...limited, gate: gate.promise } });
  accounts.setActive('cx-b');
  const id = thread('cx-b'), going = chat(id);
  await wait(20);
  accounts.setActive('cx-a', { byHand: true });
  gate.resolve();
  const res = await going;
  assert.deepEqual(calls.map((c) => c.id), ['cx-b', 'cx-a']);
  assert.ok(of(res, 'done'));
});

test('自动换号一路换到能用的号；同一个 ChatGPT 账号的另一份登录跳过；只是请求太多的不一路换', async (t) => {
  const answers = { 'cx-a': limited, 'cx-c': limited };
  const { thread, chat, calls } = setup(t, answers, ['cx-a', 'cx-b', 'cx-c', 'cx-d']);
  accounts.updateAccount('local', { disabled: true });
  for (const [id, who] of [['cx-a', 'w1'], ['cx-b', 'w1'], ['cx-c', 'w2'], ['cx-d', 'w3']]) accounts.noteAccountInfo(id, { chatgptAccountId: who, email: who + '@example.test' });
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  const id = thread('cx-a'), res = await chat(id);
  assert.deepEqual(calls.map((c) => c.id), ['cx-a', 'cx-c', 'cx-d']);
  assert.match(calls[2].message, /^（前面的消息因为额度用尽没有完成，已换到另一个账号。/);
  assert.deepEqual(res.events.filter((e) => e.type === 'turn').map((e) => !!e.resumed), [false, true, true]);
  assert.equal(threadAccount(id), 'cx-d');
  // 同一工作区里的另一个人：额度各算各的
  accounts.noteAccountInfo('cx-b', { email: 'other@example.test' });
  assert.ok(eligible({ kind: 'admin' }).some((a) => a.id === 'cx-b'));

  _resetLimitsForTest();
  calls.length = 0;
  answers['cx-a'] = answers['cx-c'] = { ...limited, errorMsg: 'too many requests', errorInfo: null };
  answers['cx-b'] = answers['cx-c'];
  assert.equal(of(await chat(thread('cx-a')), 'error').limit.accountId, 'cx-b');
  assert.deepEqual(calls.map((c) => c.id), ['cx-a', 'cx-b']);
});

test('没跑成的接着跑：只请 Codex 接着做，不重发原话；结果并进那一轮，跑完的不能再接着跑', async (t) => {
  const answers = { 'cx-b': { ...limited, text: '做了一半' } }, { ctx, thread, chat, calls } = setup(t, answers);
  accounts.setActive('cx-b');
  const id = thread('cx-b'), turns = () => codexHist.loadConversation(id, ctx.codexHist, { home: null, journal: true }).messages;
  const failed = await chat(id), root = of(failed, 'turn').turnId;
  assert.deepEqual([of(failed, 'error').limit.accountId, turns().length, turns()[1].record.stuck], ['cx-b', 2, { accountId: 'cx-b', why: 'limit', until: cooling('cx-b').until }]);

  // 还没换号就点了：照样不重发，再撞一次也还是那一轮
  await chat(id, { continues: root, message: '请从中断的地方继续。' });
  assert.equal(calls.at(-1).message, '（前面的消息因为额度用尽没有完成。请从中断的地方接着完成。）');
  assert.equal(turns().length, 2);

  await migrate(ctx, { session: id, toAccount: 'cx-a' });
  const res = await chat(id, { continues: root });
  assert.deepEqual([calls.at(-1).id, calls.at(-1).message], ['cx-a', '（前面的消息因为额度用尽没有完成，已换到另一个账号。请从中断的地方接着完成。）']);
  assert.equal(of(res, 'turn').root, root);
  assert.deepEqual(turns().map((m) => m.text), ['继续', '做了一半\n\n做了一半\n\n好']);
  assert.deepEqual([turns()[1].record.turnId, turns()[1].record.status, turns()[1].record.stuck], [root, 'done', undefined]);

  const again = await chat(id, { continues: root });
  assert.deepEqual([again.code, again.body.code], [409, 'nothing-to-continue']);
  assert.equal((await chat(undefined, { continues: root })).body.code, 'nothing-to-continue');
});

test('接着跑的话前后端都认得出来；以前的写法也认，用户自己写的不认', () => {
  for (const why of ['', 'limit', 'auth']) for (const moved of [false, true]) {
    assert.ok(isContinue(continueText({ why, moved }) + '\n'));
    assert.deepEqual(continueOf(continueText({ why, moved }) + '\n'), { why, moved });
  }
  assert.ok(isContinue('（上一条消息因为额度用尽没有完成，已换到另一个账号。请接着完成上面那条消息。）'));
  assert.ok(isContinue('（上一条消息没有完成，已换到另一个账号。请接着完成上面那条消息。）'));
  assert.deepEqual(continueOf('（上一条消息因为账号登录失效没有完成，已换到另一个账号。请接着完成上面那条消息。）'), { why: 'auth', moved: true });
  for (const s of ['继续', '（前面的消息没有完成）', continueText() + '另外再改一处']) assert.deepEqual([isContinue(s), continueOf(s)], [false, null]);
});

test('会话已经有一轮在跑：再发来的照实拒掉，会话不动', async (t) => {
  const gate = Promise.withResolvers(), { ctx, thread, chat } = setup(t, { 'cx-b': { gate: gate.promise } });
  const id = thread('cx-b');
  claimThread(ctx, id, 'cx-b');
  const first = chat(id);
  await wait(20);
  accounts.setActive('cx-a', { byHand: true });
  const second = await chat(id);
  assert.deepEqual([second.code, second.body.reason, threadAccount(id)], [409, 'session', 'cx-b']);
  gate.resolve();
  assert.ok(of(await first, 'done'));
});

test('等排队消息收场时按了停止：不换号，按停下收尾', async (t) => {
  const { thread, chat, calls } = setup(t, { 'cx-b': limited });
  accounts.updateAccount('local', { disabled: true });
  accounts.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  const id = thread('cx-b');
  const res = await chat(id, { onGen: (gen) => { setTimeout(() => gen.abort.abort(), 120); } });
  assert.ok(of(res, 'interrupted'));
  assert.deepEqual([calls.length, threadAccount(id)], [1, 'cx-b']);
});

test('停用了原号之后又亲手切了当前账号：就是要换，跟过去', async (t) => {
  const { ctx, thread, chat } = setup(t), id = thread('cx-b');
  claimThread(ctx, id, 'cx-b');
  await wait(5);
  accounts.updateAccount('cx-b', { disabled: true });
  accounts.setActive('cx-a', { byHand: true });
  assert.ok(of(await chat(id), 'done'));
  assert.equal(threadAccount(id), 'cx-a');
});
