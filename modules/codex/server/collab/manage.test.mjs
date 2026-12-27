// Codex 驱动的会话管理钩子（collab/manage.mjs）：settings / configure（权限档、速度、换号含号池 ⇄ 模型中心）/ actions / pending，
// 以及经内核 manage.mjs 的确认与 answer 补 id。不起真 app-server：用到的进程实例把 request / 启动都换成桩（_spawnAndInitialize 直接抛，
// 万一漏桩也不会拉起 Codex）。号池注册表、home、会话侧车、归属台账、模型中心 home 全在临时目录。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-manage-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
process.env.CODEX_HOME = path.join(tmp, 'local-home');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
mkdirSync(process.env.BRIDGE_DATA_ROOT, { recursive: true });
mkdirSync(process.env.CODEX_HOME, { recursive: true });

const accounts = await import('../pool/accounts.mjs');
accounts._setRegistryFileForTest(path.join(tmp, 'pool0', 'accounts.json'));
const { createHome, orphansRoot } = await import('../pool/homes.mjs');
const { _resetOwnershipForTest, claimThread, threadAccount } = await import('../ownership.mjs');
const codexHist = await import('../codex-history.mjs');
const { codexCollabDriver, _setCodexInstalledForTest, _resetCodexCollabCache } = await import('../collab.mjs');
const { getAppServer } = await import('../runtime/instances.mjs');
// 没单独打桩的实例也不许拉起真 Codex：漏一个，它的 app-server 就挂在后面，测试跑完进程不退
const { CodexAppServer } = await import('../runtime/turn.mjs');
CodexAppServer.prototype._spawnAndInitialize = async () => { throw new Error('测试里不起真 Codex'); };
const { tryStartGen, genFinish, clearCurrentGenIfMatches } = await import('@bridge/core/runtime/gen.mjs');
const { codexGenKey } = await import('../agents/codex/gen.mjs');
const { sessionQuestions, waitForAnswer, pendingQuestions } = await import('@bridge/core/runtime/questions.mjs');
const { pendingOfGen, answerPlan } = await import('../agent-ops.mjs');
const { provideModelService } = await import('@bridge/core/runtime/model-services.mjs');
const { busTap } = await import('@bridge/core/runtime/bus.mjs');
const { _resetCatalogForTest } = await import('../models/catalog.mjs');
const { hubHome, serviceTag, hubServices } = await import('../hub/provider.mjs');
const { findRollouts } = await import('../pool/migrate.mjs');
const { registerCollabDriver } = await import('@bridge/core/collab/drivers.mjs');
const kernel = await import('@bridge/core/runtime/session-family/manage.mjs');

const D = codexCollabDriver;
const T = '01a27000-0000-7000-8000-00000000aa01';
const T2 = '01a27000-0000-7000-8000-00000000aa02';
const FORKED = '01a27000-0000-7000-8000-00000000aa09';
let n = 0, ctx, dir;
const offDriver = registerCollabDriver(D);
after(() => { offDriver(); _setCodexInstalledForTest(null); try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} });

function mkCtx(over = {}) {
  return {
    kind: 'admin', key: 'mg' + (++n), user: null, agents: ['claude', 'codex'], allowCodex: true, cwd: path.join(dir, 'work'),
    dataDir: dir, uploads: path.join(dir, 'up'), codexHist: path.join(dir, 'hist'), codexProjects: path.join(dir, 'codex-projects.json'), ...over,
  };
}
function addAccount(id, extra = {}) {
  const home = createHome(id);
  writeFileSync(path.join(home, 'auth.json'), '{}');
  accounts.upsertAccount({ id, label: '号 ' + id, kind: 'chatgpt', home, shared: true, ...extra });
  return home;
}
function ownThread(id, acct = 'cx-a', meta = {}) {
  codexHist.ensureConversation(id, ctx.codexHist, { titleHint: '测试会话', accountId: acct, ...meta });
  claimThread(ctx, id, acct);
}
// 进程实例的桩：handlers[method] = 值或 (params) => 值；没写的方法抛错。启动一律拒（不拉起真 Codex）
function stub(id, handlers = {}) {
  const s = getAppServer(id);
  const calls = [];
  s._spawnAndInitialize = async () => { throw new Error('测试里不起真 Codex'); };
  s.ensureStarted = async () => {};
  s.request = async (method, params) => {
    calls.push({ method, params });
    if (!(method in handlers)) throw new Error('没打桩的方法：' + method);
    const h = handlers[method];
    return typeof h === 'function' ? h(params) : h;
  };
  s.loadThread = async () => {};
  s.deleteThread = async (tid) => { calls.push({ method: 'deleteThread', params: tid }); return true; };
  return calls;
}
const metaOf = (id) => codexHist.readThreadMeta(id, ctx.codexHist) || {};
const byKey = (list) => Object.fromEntries(list.map((s) => [s.key, s]));
const ids = (s) => (s.choices || []).map((c) => c.id);
function liveGen(sid, over = {}) {
  const g = { agent: 'codex', sessionId: sid, turnId: 'turn-1', ctxKey: ctx.key, events: [], subscribers: new Set(), abort: new AbortController(), done: false, startedAt: Date.now(), ...over };
  assert.equal(tryStartGen(codexGenKey(ctx.key), g, { singleSession: true }).ok, true);
  return g;
}
const endGen = (g) => { genFinish(g); clearCurrentGenIfMatches(codexGenKey(ctx.key), g); };
function hubService() {
  return provideModelService('manage-test', '测试服务', {
    id: 'svc-m', name: '测试中心', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], members: false,
    defaultModel: 'm-one', models: [{ id: 'm-one', efforts: ['low', 'high'], speeds: ['fast', 'ultrafast'] }, { id: 'm-two' }],
  });
}

// 会话记录：首行 session_meta（openai + creator_*）、一条推理、一条 thread_settings_applied、一条消息
function writeRollout(home, id, provider = 'openai', { creator = true } = {}) {
  const d = path.join(home, 'sessions', '2026', '12', '13');
  mkdirSync(d, { recursive: true });
  const f = path.join(d, `rollout-2026-12-13T10-00-00-${id}.jsonl`);
  const lines = [
    { type: 'session_meta', payload: { id, session_id: id, account_scoped: true, ...(creator ? { creator_user_id: 'user-x', creator_account_id: 'acct-x' } : {}), cwd: 'E:\\w', model_provider: provider } },
    { type: 'response_item', payload: { type: 'reasoning', encrypted_content: 'ENC-SECRET' } },
    { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { model_provider_id: provider, model: 'gpt-6.2-sol' } } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好 "session_meta"' }] } },
  ];
  writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return f;
}
// 目标 home 里这个线程的旧行
function seedDb(home, id) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, model_provider TEXT, model TEXT, reasoning_effort TEXT, creator_account_id TEXT)');
  db.exec('CREATE TABLE thread_dynamic_tools (thread_id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT, PRIMARY KEY(thread_id, position), FOREIGN KEY(thread_id) REFERENCES threads(id) ON DELETE CASCADE)');
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(id, 'C:\\old.jsonl', 'bridge_hub', 'old/model', 'low', null);
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run('other', 'C:\\x.jsonl', 'bridge_hub', 'm', 'low', null);
  db.prepare('INSERT INTO thread_dynamic_tools VALUES (?, 0, ?)').run(id, 't');
  db.close();
  const h = new DatabaseSync(path.join(home, 'thread_history_1.sqlite'));
  h.exec('CREATE TABLE thread_history_projection_state (thread_id TEXT PRIMARY KEY, next_rollout_byte_offset INTEGER NOT NULL)');
  h.prepare('INSERT INTO thread_history_projection_state VALUES (?, 999)').run(id);
  h.close();
}
function rowsIn(home, file, sql, ...args) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(path.join(home, file), { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
const firstLine = (f) => JSON.parse(readFileSync(f, 'utf8').split('\n')[0]);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmp, 'case-'));
  accounts._setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  _resetCodexCollabCache();
  _resetCatalogForTest();
  _setCodexInstalledForTest(true);
  ctx = mkCtx();
  addAccount('cx-a');
  addAccount('cx-b');
});

// ———————————————————— settings ————————————————————

test('settings：五项与现值；权限档按身份夹紧、侧车没记是 null；速度按模型；账号只列够得着且没冻结 / 停用的，模型中心要有服务', () => {
  addAccount('cx-off', { disabled: true });
  addAccount('cx-ice');
  accounts.setFreeze('cx-ice', { frozen: true });
  ownThread(T, 'cx-a');
  let s = byKey(D.settings(ctx, T));
  assert.deepEqual(Object.keys(s), ['model', 'effort', 'permission_mode', 'speed', 'account']);
  assert.equal(s.model.value, 'gpt-6.2-sol', '没记模型 = 这个号的默认模型');
  assert.ok(ids(s.model).includes('gpt-6-luna'));
  assert.equal(s.effort.value, null);
  assert.ok(ids(s.effort).includes('ultra'));
  assert.equal(s.permission_mode.value, null);
  assert.equal(s.permission_mode.default, 'full', '管理员的身份默认 = 完全访问（null 回到它）');
  assert.deepEqual(ids(s.permission_mode), ['ask', 'auto', 'full']);
  assert.deepEqual(s.permission_mode.loosens, ['ask', 'auto', 'full']);
  assert.match(s.permission_mode.note, /只管 bridge 发起的轮/);
  assert.deepEqual([s.model.default, s.effort.default, s.speed.default, 'default' in s.account], ['gpt-6.2-sol', 'medium', 'standard', false]);
  assert.equal(s.speed.value, 'standard');
  assert.deepEqual(ids(s.speed), ['standard', 'fast']);
  assert.equal(s.account.value, 'cx-a');
  assert.equal(s.account.when, 'idle');
  assert.deepEqual(ids(s.account), ['cx-a', 'cx-b'], '停用、冻结、没登录（本机账号没有 auth.json）的不列；没有模型中心服务不列 hub');
  for (const k of ['model', 'effort', 'permission_mode', 'speed']) assert.equal(s[k].when, 'next', k);

  // 界面发话写的 approvalPolicy / sandbox 不算会话管理设的档
  codexHist.updateThreadMeta(T, ctx.codexHist, { model: 'gpt-6-luna', effort: 'high', approvalPolicy: 'never', sandbox: 'danger-full-access', serviceTier: 'priority' });
  assert.equal(byKey(D.settings(ctx, T)).permission_mode.value, null);
  codexHist.updateThreadMeta(T, ctx.codexHist, { relayPermission: 'ask' });
  const svc = hubService();
  try {
    s = byKey(D.settings(ctx, T));
    assert.equal(s.model.value, 'gpt-6-luna');
    assert.ok(!ids(s.effort).includes('ultra'), 'gpt-6-luna 没有 ultra');
    assert.equal(s.permission_mode.value, 'ask');
    assert.equal(s.speed.value, 'fast', '老写法 priority 当 Fast');
    assert.deepEqual(ids(s.account), ['cx-a', 'cx-b', 'hub']);
    // 成员：没有「完全访问」；服务没共享给成员就没有 hub
    const member = mkCtx({ kind: 'user', key: ctx.key });
    const m = byKey(D.settings(member, T));
    assert.deepEqual(ids(m.permission_mode), ['ask', 'auto']);
    assert.equal(m.permission_mode.default, 'auto', '成员的身份默认');
    assert.ok(!ids(m.account).includes('hub'));
  } finally { svc.dispose(); }
  assert.deepEqual(D.settings(ctx, T2), [], '不是自己的会话');
  assert.deepEqual(D.settings({ ...ctx, allowCodex: false }, T), []);
});

test('settings：模型中心的线程列模型中心的模型、按型号的档位与速度', () => {
  const svc = hubService();
  try {
    const tag = serviceTag(hubServices(ctx)[0]);
    ownThread(T, 'hub', { model: `${tag}/m-one` });
    codexHist.updateThreadMeta(T, ctx.codexHist, { model: `${tag}/m-one` });
    const s = byKey(D.settings(ctx, T));
    assert.equal(s.account.value, 'hub');
    assert.deepEqual(ids(s.model), [`${tag}/m-one`, `${tag}/m-two`]);
    assert.deepEqual(ids(s.effort), ['low', 'high']);
    assert.deepEqual(ids(s.speed), ['standard', 'fast', 'ultrafast']);
  } finally { svc.dispose(); }
});

// ———————————————————— configure ————————————————————

test('configure：权限档与速度写进侧车、发 codex.config、回 changed；null 回默认；在跑时挂 gen.nextConfig；认不出的键与档拒', async (t) => {
  ownThread(T, 'cx-a');
  const seen = [];
  const off = busTap((key, ev) => { if (key === ctx.key && ev?.type === 'codex.config') seen.push(ev); });
  t.after(off);
  const r = await D.configure(ctx, T, { permission_mode: 'ask', speed: 'fast' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.applied, 'next');
  assert.deepEqual(r.changed, { permission_mode: 'ask', speed: 'fast' });
  assert.match(r.note, /权限档只管 bridge 发起的轮/);
  assert.deepEqual([metaOf(T).relayPermission, metaOf(T).approvalPolicy, metaOf(T).sandbox, metaOf(T).serviceTier], ['ask', undefined, undefined, 'fast'], '权限档记在 relayPermission，不碰界面那两个键');
  assert.deepEqual(seen.at(-1), { type: 'codex.config', sessionId: T, serviceTier: 'fast' });

  const d = await D.configure(ctx, T, { permission_mode: null, speed: 'standard' });
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.deepEqual([metaOf(T).relayPermission, metaOf(T).serviceTier], [undefined, undefined]);

  const g = liveGen(T);
  t.after(() => endGen(g));
  const live = await D.configure(ctx, T, { permission_mode: 'full' });
  assert.equal(live.ok, true);
  assert.equal(g.nextConfig, undefined, '收尾不覆盖 relayPermission，不用挂 nextConfig');
  assert.equal(metaOf(T).relayPermission, 'full');
  assert.match(live.note, /它正在跑：这一轮按原设置跑完/);

  assert.equal((await D.configure(ctx, T, { colour: 'red' })).code, 'bad_args');
  assert.equal((await D.configure(ctx, T, { speed: 'warp' })).code, 'bad_args');
  const member = mkCtx({ kind: 'user', key: ctx.key });
  const no = await D.configure(member, T, { permission_mode: 'full' });
  assert.equal(no.code, 'bad_args');
  assert.match(no.reason, /不能用「完全访问」档/);
  assert.equal((await D.configure(ctx, T2, { speed: 'fast' })).code, 'not_found');
});

test('经内核：放宽权限先问用户，不同意什么都不改；收紧不问', async () => {
  ownThread(T, 'cx-a');
  codexHist.updateThreadMeta(T, ctx.codexHist, { relayPermission: 'auto' });
  const asked = [];
  const no = await kernel.configureSession(ctx, 'codex', T, { settings: { permission_mode: 'full' } }, { confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(no.ok, false);
  assert.equal(no.code, 'declined');
  assert.match(asked[0], /权限从「自动（auto）」放宽到「完全访问（full）」/);
  assert.equal(metaOf(T).relayPermission, 'auto');
  const tighter = await kernel.configureSession(ctx, 'codex', T, { permission_mode: 'ask' }, { confirm: async () => { throw new Error('不该问'); } });
  assert.equal(tighter.ok, true, JSON.stringify(tighter));
  assert.equal(metaOf(T).relayPermission, 'ask');
  // 回默认（null）：管理员默认是完全访问，比 ask 宽 → 也要问
  const toDefault = await kernel.configureSession(ctx, 'codex', T, { permission_mode: null }, { confirm: async () => false });
  assert.equal(toDefault.code, 'declined');
  assert.equal(metaOf(T).relayPermission, 'ask');
  const bad = await kernel.configureSession(ctx, 'codex', T, { settings: { account: 'cx-nope' } });
  assert.equal(bad.code, 'bad_args', '不在可选号里的由内核按 choices 拒');
});

test('换号 号池 → 模型中心 → 号池：改写提供方、去 creator_* 与推理、清目标库旧行、侧车模型换成那一边的；源记录进 orphans', async () => {
  const svc = hubService();
  try {
    const tag = serviceTag(hubServices(ctx)[0]);
    ownThread(T, 'cx-a');
    codexHist.updateThreadMeta(T, ctx.codexHist, { model: 'gpt-6-luna', effort: 'max', serviceTier: 'fast' });
    const homeA = accounts.getAccount('cx-a').home;
    writeRollout(homeA, T);
    seedDb(hubHome(), T);
    stub('cx-a', {});

    const r = await D.configure(ctx, T, { account: 'hub' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.changed.account, 'hub');
    assert.equal(r.changed.model, `${tag}/m-one`, '没给模型：取这个身份第一个模型中心模型');
    assert.equal(r.changed.effort, 'low', '原档 max 这个型号没有：有 medium 取 medium，没有取它的第一档');
    assert.match(r.note, /已把会话迁到「模型中心」/);
    assert.match(r.note, /模型换成模型中心的/);
    assert.equal(threadAccount(T), 'hub');
    assert.deepEqual([metaOf(T).accountId, metaOf(T).model], ['hub', `${tag}/m-one`]);
    const moved = findRollouts(path.join(hubHome(), 'sessions'), T);
    assert.equal(moved.length, 1);
    const text = readFileSync(moved[0], 'utf8');
    const meta = firstLine(moved[0]).payload;
    assert.equal(meta.model_provider, 'bridge_hub');
    assert.equal('creator_user_id' in meta || 'creator_account_id' in meta, false);
    assert.match(text, /"model_provider_id":"bridge_hub"/);
    assert.doesNotMatch(text, /ENC-SECRET/);
    assert.match(text, /你好/);
    assert.equal(rowsIn(hubHome(), 'state_5.sqlite', 'SELECT id FROM threads WHERE id = ?', T).length, 0, '这个线程的旧行删了');
    assert.equal(rowsIn(hubHome(), 'state_5.sqlite', 'SELECT id FROM threads WHERE id = ?', 'other').length, 1, '别的线程不动');
    assert.equal(rowsIn(hubHome(), 'state_5.sqlite', 'SELECT * FROM thread_dynamic_tools WHERE thread_id = ?', T).length, 0);
    assert.equal(rowsIn(hubHome(), 'thread_history_1.sqlite', 'SELECT * FROM thread_history_projection_state WHERE thread_id = ?', T).length, 0);
    assert.equal(findRollouts(path.join(homeA, 'sessions'), T).length, 0, '源号 home 里不留（单写者）');
    assert.equal(findRollouts(path.join(orphansRoot(), 'cx-a', 'sessions'), T).length, 1, '挪进 orphans 留底');

    // 模型中心的线程只认模型中心的模型；号池模型要连 account 一起改
    const wrong = await D.configure(ctx, T, { model: 'gpt-6-luna' });
    assert.equal(wrong.ok, false);
    assert.match(wrong.reason, /把 account 一起改成那个号/);

    // 回号池：模型回这个号的默认，Ultrafast 以外照旧记 Fast
    const back = await D.configure(ctx, T, { account: 'cx-b' });
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.equal(back.changed.model, 'gpt-6.2-sol');
    assert.equal(threadAccount(T), 'cx-b');
    const inB = findRollouts(path.join(accounts.getAccount('cx-b').home, 'sessions'), T);
    assert.equal(inB.length, 1);
    assert.equal(firstLine(inB[0]).payload.model_provider, 'openai');
    assert.match(readFileSync(inB[0], 'utf8'), /"model_provider_id":"openai"/);
    assert.equal(findRollouts(path.join(hubHome(), 'sessions'), T).length, 0, '模型中心 home 里的也挪走');
    assert.equal(metaOf(T).serviceTier, 'fast');
  } finally { svc.dispose(); }
});

test('换号带模型：先按目标核模型（不认什么都不动），再迁、再写模型；在跑拒；成员没有模型中心服务迁不过去', async (t) => {
  const svc = hubService();
  try {
    const tag = serviceTag(hubServices(ctx)[0]);
    ownThread(T, 'cx-a');
    writeRollout(accounts.getAccount('cx-a').home, T);
    stub('cx-a', {});
    const bad = await D.configure(ctx, T, { account: 'hub', model: 'gpt-6-luna' });
    assert.equal(bad.ok, false);
    assert.equal(threadAccount(T), 'cx-a', '核不过不迁');
    const g = liveGen(T);
    const busy = await D.configure(ctx, T, { account: 'hub' });
    endGen(g);
    assert.equal(busy.code, 'busy');
    const ok = await D.configure(ctx, T, { account: 'hub', model: `${tag}/m-two`, effort: 'low' });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.deepEqual([ok.changed.account, ok.changed.model, ok.changed.effort], ['hub', `${tag}/m-two`, 'low']);
    assert.deepEqual([metaOf(T).model, metaOf(T).effort], [`${tag}/m-two`, 'low']);
  } finally { svc.dispose(); }
  // 成员：服务不共享给成员 → 迁模型中心被拒（直接调驱动，绕过内核的 choices 校验）
  const svc2 = hubService();
  try {
    const member = mkCtx({ kind: 'user', key: 'mem' + n });
    ctx = member;
    ownThread(T2, 'cx-a');
    writeRollout(accounts.getAccount('cx-a').home, T2);
    const r = await D.configure(member, T2, { account: 'hub' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'no-hub-model');
    assert.match(r.reason, /模型中心没有共享给你的 Codex 模型/);
  } finally { svc2.dispose(); }
});

// ———————————————————— actions ————————————————————

const turnsList = (...list) => ({ data: list.map(([id, user]) => ({ id, items: user ? [{ type: 'userMessage' }] : [{ type: 'contextCompaction' }] })), nextCursor: null });

test('actions：rename（空串回自动标题）、archive / unarchive、delete、rewind（只数带用户消息的轮）', async () => {
  ownThread(T, 'cx-a');
  codexHist.appendTurn(T, '第一句话', '答一', ctx.codexHist);
  codexHist.appendTurn(T, '第二句话', '答二', ctx.codexHist);
  const calls = stub('cx-a', {
    'thread/name/set': {}, 'thread/archive': {}, 'thread/unarchive': {}, 'thread/revert': {},
    // desc 用来数第几轮、asc 是 revert 自己数位置
    'thread/turns/list': (p) => (p.sortDirection === 'desc' ? turnsList(['t3', true], ['c1', false], ['t2', true], ['t1', true]) : turnsList(['t1', true], ['t2', true], ['c1', false], ['t3', true])),
  });
  const A = D.actions;
  assert.deepEqual([A.delete.irreversible, A.delete.idle, A.archive.idle, A.compact.idle, A.rewind.idle, A.rewind.irreversible, !!A.fork.idle], [true, true, true, true, true, true, false]);

  const rn = await A.rename.run(ctx, T, { title: '新的标题' });
  assert.equal(rn.ok, true);
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === T).title, '新的标题');
  const auto = await A.rename.run(ctx, T, { title: '' });
  assert.equal(auto.text, '已改名为「第一句话」。');

  assert.equal((await A.archive.run(ctx, T)).ok, true);
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === T).archived, true);
  assert.equal((await A.unarchive.run(ctx, T)).ok, true);
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === T).archived, false);

  assert.equal((await A.rewind.run(ctx, T, {})).code, 'bad_args', 'turns 必给');
  assert.match((await A.rewind.run(ctx, T, { turns: 5 })).reason, /只有 3 轮/);
  const rw = await A.rewind.run(ctx, T, { turns: 2 });
  assert.equal(rw.ok, true, JSON.stringify(rw));
  assert.equal(calls.find((c) => c.method === 'thread/revert').params.beforeTurnId, 't2', '倒数第 2 个带用户消息的轮（跳过压缩轮）');
  assert.match(rw.text, /已往回退 2 轮，留下 1 轮/);

  const del = await A.delete.run(ctx, T);
  assert.equal(del.ok, true, JSON.stringify(del));
  assert.ok(calls.some((c) => c.method === 'deleteThread' && c.params === T));
  assert.equal(codexHist.owns(T, ctx.codexHist), false);
  assert.equal((await A.delete.run(ctx, T)).code, 'not_found');
});

test('经内核：delete 撤不回要用户同意；在跑时 idle 操作直接拒', async (t) => {
  ownThread(T, 'cx-a');
  stub('cx-a', {});
  const asked = [];
  const no = await kernel.manageSession(ctx, 'codex', T, 'delete', {}, { confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(no.code, 'declined');
  assert.ok(asked.length === 1);
  assert.equal(codexHist.owns(T, ctx.codexHist), true);
  const g = liveGen(T);
  t.after(() => endGen(g));
  const busy = await kernel.manageSession(ctx, 'codex', T, 'compact', {});
  assert.equal(busy.code, 'busy');
});

test('fork：turns 往回数（只数带用户消息的轮）给 lastTurnId，不给 = 整段；回 codex:<新 id>', async () => {
  ownThread(T, 'cx-a');
  const calls = stub('cx-a', {
    'thread/turns/list': turnsList(['t3', true], ['t2', true], ['t1', true]),
    'thread/fork': () => ({ thread: { id: FORKED } }),
  });
  const r = await D.actions.fork.run(ctx, T, { turns: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.id, FORKED);
  assert.match(r.text, new RegExp(`codex:${FORKED}`));
  assert.equal(calls.find((c) => c.method === 'thread/fork').params.lastTurnId, 't2');
  assert.equal(threadAccount(FORKED), 'cx-a');
  const whole = await D.actions.fork.run(ctx, T, {});
  assert.equal(whole.ok, true);
  assert.equal('lastTurnId' in calls.filter((c) => c.method === 'thread/fork').at(-1).params, false);
  assert.equal((await D.actions.fork.run(ctx, T, { turns: 9 })).code, 'bad_args');
  assert.equal((await D.actions.fork.run(ctx, T, { turns: -1 })).code, 'bad_args');
});

// ———————————————————— pending / answer ————————————————————

test('pending 与 answer：卡面换成内核形状；allow 当 once；提问按选项答；只能用户本人答的卡不列、不许答', async (t) => {
  ownThread(T, 'cx-a');
  const g = liveGen(T, {
    events: [
      { type: 'perm_request', qid: 'q-perm', title: '运行命令', canAlways: true, preview: { kind: 'command', command: 'npm test' } },
      { type: 'question', qid: 'q-ask', questions: [{ header: '选哪个', question: '用哪种方案？', options: [{ label: '甲' }, { label: '乙' }] }] },
    ],
  });
  t.after(() => { endGen(g); sessionQuestions.delete(T); });
  sessionQuestions.set(T, { qid: 'q-perm', ownerKey: ctx.key, kind: 'permission', questions: [{ question: '运行命令' }] });
  sessionQuestions.set(T, { qid: 'q-ask', ownerKey: ctx.key, questions: [{ question: '用哪种方案？' }] });
  // 会话工具要的用户同意（工具中枢按 mustAsk 'consent' 弹的卡）
  g.events.push({ type: 'perm_request', qid: 'q-consent', title: 'bridge_sessions.manage_session', userOnly: true, canAlways: false, preview: { kind: 'tool' } });
  sessionQuestions.set(T, { qid: 'q-consent', ownerKey: ctx.key, kind: 'permission', userOnly: true, questions: [{ question: '删除' }] });
  const consentP = waitForAnswer('q-consent', null, 0, ctx.key);
  const permP = waitForAnswer('q-perm', null, 0, ctx.key);
  const askP = waitForAnswer('q-ask', null, 0, ctx.key);

  const list = D.pending(ctx, T);
  assert.deepEqual(list.map((p) => [p.id, p.kind]), [['q-perm', 'approval'], ['q-ask', 'question']]);
  assert.equal(list[0].detail, 'npm test');
  assert.match(list[0].answerWith, /once/);
  assert.equal(list[1].title, '用哪种方案？');
  assert.match(list[1].detail, /选项：甲 \/ 乙/);

  const two = await kernel.manageSession(ctx, 'codex', T, 'answer', { decision: 'once' });
  assert.equal(two.code, 'bad_args', '两张卡时要点名');

  const a = await D.actions.answer.run(ctx, T, { id: 'q-perm', decision: 'allow' });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal((await permP).decision, 'once');
  sessionQuestions.delete(T, 'q-perm');   // 真流程里由 approvals/cards.mjs 在拿到答复后收卡
  const q = await kernel.manageSession(ctx, 'codex', T, 'answer', { id: 'q-ask', answers: ['乙'] });
  assert.equal(q.ok, true, JSON.stringify(q));
  assert.equal(q.text, '已回答提问。');
  assert.deepEqual((await askP).answers, [{ selected: ['乙'] }]);
  assert.equal((await D.actions.answer.run(ctx, T, { id: 'q-ask', answers: ['甲'] })).code, 'not_found', '答过的卡');
  assert.equal((await D.actions.answer.run(ctx, T, { id: 'nope', decision: 'once' })).code, 'not_found');

  sessionQuestions.delete(T, 'q-ask');
  // 同意卡：不列、驱动与 chat.answer 共用的 answerPlan 都拒，卡还挂着
  assert.deepEqual(D.pending(ctx, T), []);
  const c = await D.actions.answer.run(ctx, T, { id: 'q-consent', decision: 'once' });
  assert.deepEqual([c.ok, c.code, c.reason], [false, 'forbidden', '这张卡只能用户本人在界面上答']);
  assert.equal(answerPlan(ctx, { id: 'q-consent', decision: 'once' }).code, 'forbidden');
  assert.deepEqual(pendingOfGen(ctx, g), []);
  pendingQuestions.get('q-consent').settle({ cancelled: true });
  assert.deepEqual(await consentP, { cancelled: true });
});

test('apiHint 指到其余操作；驱动表里有五个钩子', () => {
  assert.match(D.apiHint, /\/api\/codex\/thread\/<op>/);
  assert.match(D.apiHint, /api\.call/);
  for (const k of ['settings', 'configure', 'actions', 'pending']) assert.ok(D[k], k);
  assert.deepEqual(Object.keys(D.actions), ['rename', 'archive', 'unarchive', 'delete', 'compact', 'fork', 'rewind', 'answer']);
  assert.ok(existsSync(tmp));
});
