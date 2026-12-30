// dimensio 协作驱动的写侧（协作第 3 期 S4，从核心 session-family 的 dimensio 特例搬来）：经 familyCall 的请求体与原来一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 数据根要在任何 bridge 模块加载之前指到临时目录（静态 import 会先执行，数据根就定死在仓库根，测试写进正在跑的 bridge 的数据里）
const tmp = mkdtempSync(path.join(os.tmpdir(), 'dim-collab-write-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = tmp;
const { _setBuiltinLimits } = await import('@bridge/core/collab/spaces.mjs');
// 内置默认全部不限：这里验的是「到上限」那几条路，先换回原来的有限默认值（6 / 8 / 10 / 3）
_setBuiltinLimits({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });

const { dimensioCollabDriver: d, _setFamilyCall, _resetDimensioFamily, onDimensioInstanceUp, _setInstanceOf } = await import('./collab.mjs');
// familyCall 的 JSON 回复：HTTP 状态码挂在不可枚举的 httpStatus 上（同 routes/harness.mjs）
const withStatus = (json, status) => Object.defineProperty(json, 'httpStatus', { value: status, enumerable: false });
const { noteHarnessState, _resetDimensioRuns } = await import('./runtime/collab-live.mjs');
const { writable } = await import('@bridge/core/collab/drivers.mjs');
// 收尾时不复原真的 familyCall：还没走完的异步（补唤醒、送汇报的重试）一碰真的就会去拉起 harness 实例
// 收尾先等一下再拆临时目录（数据根）：记忆内核那条导入链会加载核心的 users.mjs，它对数据根下的系统目录开着 fs.watch
//（users.mjs:52，persistent:false）；刚有写入时就把被监听的目录删掉，Windows 下这个监听会连发事件、测试进程挂住不退（12-06 复核：
// 不删目录、或等 700ms 再删都不挂；去掉等待连跑 10 次全挂）
test.after(async () => { _setFamilyCall(async () => { throw new Error('测试已结束'); }); await new Promise((r) => setTimeout(r, 700)); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const D = 'dddddddd-0000-4000-8000-00000000000d';
const ctx = { key: 'admin', kind: 'admin', allowDimensio: true };
let calls;
function stub(fn) { calls = []; _setFamilyCall(async (c, op, body, timeoutMs) => { calls.push({ op, body, timeoutMs }); return fn ? fn(op, body) : { ok: true }; }); }

test('阶段通知只送给能识别等待号的收件箱，旧版只收到最终回报', async () => {
  const item = { from: A, status: 'stalled', waitId: A, group: 'grp_1a2b3c4d', text: '阶段结果' };
  for (const v of [2, 3]) {
    _resetDimensioFamily();
    stub(() => ({ ok: true, collabV: v }));
    await d.note(ctx, D, item);
    assert.equal(calls.filter(x => x.op === 'deliver').length, v === 3 ? 1 : 0);
    if (v === 3) assert.equal(calls.at(-1).body.waitId, A);
    await d.note(ctx, D, { from: A, status: 'done', text: '最终' });
    assert.equal(calls.at(-1).body.status, 'done');
  }
});

test('能力：收件箱在自己那边（ownInbox）、能当派活目标；只给有 dimensio 的身份', () => {
  assert.equal(writable(d), true);
  assert.equal(d.caps.ownInbox, true);
  assert.ok(d.caps.idRe.test(D) && d.caps.idRe.test('dim_session-01') && !d.caps.idRe.test('nope'));
  assert.equal(d.available(ctx), true);
  assert.equal(d.available({ ...ctx, allowDimensio: false }), false);
});

test('spawn：请求体同原来（Claude 父会话不带 parentAgent，新字段只在给了时带），成功记「在干活」；ackMs 先到回 pending、之后 onSession', async () => {
  _resetDimensioFamily();
  stub((op) => (op === 'spawn' ? { ok: true, id: D, name: 'dim-kid', title: 'T2', project: { id: 'p1', name: 'P', path: 'E:/p' } } : { ok: true }));
  const r = await d.spawn(ctx, { parent: { agent: 'claude', sid: A, title: '', name: '' }, title: 'T', prompt: 'do', background: 'bg', project: 'Dim Proj', callId: 'call_0000abcd', text: '<session-message …>' });
  assert.deepEqual(calls[0].body, { parent: A, parentTitle: '', parentName: '', title: 'T', prompt: 'do', background: 'bg', project: 'Dim Proj', call: 'call_0000abcd' });
  assert.equal(calls[0].timeoutMs, 60_000);
  assert.deepEqual(r, { ok: true, id: D, title: 'T2', name: 'dim-kid', project: { id: 'p1', name: 'P', path: 'E:/p', dimensio: true } });
  assert.equal(d.state(ctx, D), 'working');
  // 发起方是 agy：带 parentAgent / effort
  stub((op) => (op === 'spawn' ? { ok: true, id: D } : { ok: true }));
  await d.spawn(ctx, { parent: { agent: 'agy', sid: 'agy-sess-0001', title: 'g' }, title: 'T', prompt: 'p', effort: 'high' });
  assert.equal(calls[0].body.parentAgent, 'agy');
  assert.equal(calls[0].body.effort, 'high');
  // 慢：先回 pending，结果到了 onSession
  let release;
  _setFamilyCall(() => new Promise((res) => { release = () => res({ ok: true, id: D }); }));
  const got = [];
  const p = await d.spawn(ctx, { parent: { sid: A }, title: 'T', prompt: 'p', ackMs: 10, onSession: (id) => got.push(id) });
  assert.deepEqual(p, { ok: true, id: null, pending: true });
  release();
  await new Promise((r2) => setTimeout(r2, 10));
  assert.deepEqual(got, [D]);
  // 失败 / 没开 dimensio
  stub(() => ({ ok: false, error: '额度不够' }));
  assert.deepEqual(await d.spawn(ctx, { parent: { sid: A }, title: 'T', prompt: 'p' }), { ok: false, code: 'start', reason: '额度不够' });
  // 审查 B10：harness 给的失败码原样透传
  for (const code of ['refused', 'project', 'children', 'live']) {
    stub(() => ({ ok: false, code, error: code + ' 了' }));
    assert.equal((await d.spawn(ctx, { parent: { sid: A }, title: 'T', prompt: 'p' })).code, code);
  }
  stub(() => ({ ok: false, code: 'weird', error: 'x' }));
  assert.equal((await d.spawn(ctx, { parent: { sid: A }, title: 'T', prompt: 'p' })).code, 'start');
  assert.equal((await d.spawn({ ...ctx, allowDimensio: false }, { parent: { sid: A } })).code, 'unavailable');
});

test('deliver / note / childState：请求体同原来的 dimCall；回执与安静通报只送给认得它们的 harness（老 harness 照旧不送）', async () => {
  _resetDimensioFamily();
  stub((op) => (op === 'deliver' ? { ok: true, how: 'inserted' } : { ok: true }));
  assert.deepEqual(await d.deliver(ctx, D, 'hi', { from: [A], fromName: 'a', fromTitle: 'A t', call: 'call_00000001', receipt: true }), { ok: true, how: 'inserted' });
  assert.deepEqual(calls[0].body, { from: A, fromName: 'a', fromTitle: 'A t', to: D, kind: 'message', text: 'hi', call: 'call_00000001', receipt: true });
  stub();
  assert.deepEqual(await d.note(ctx, D, { kind: 'note', from: A, name: 'ck', title: 'claude kid', status: 'done', text: 'DONE', quiet: false, at: 1 }), { ok: true });
  assert.deepEqual(calls[0].body, { from: A, fromName: 'ck', fromTitle: 'claude kid', to: D, kind: 'note', status: 'done', text: 'DONE' });
  // 老 harness：不知道它认不认 → 推一次配置顺带探（老版本没有 /api/family/config：familyCall 抛「没答」）→ 不认，回执 / 通报都不送
  _resetDimensioFamily();
  stub((op) => { if (op === 'config') throw Object.assign(new Error('dimensio 没答（HTTP 404）'), { status: 404 }); return { ok: true }; });
  assert.equal((await d.note(ctx, D, { from: A, status: 'done', text: 'x', receipt: true })).skipped, true);
  assert.equal((await d.note(ctx, D, { from: A, status: 'done', text: 'x', quiet: true, driver: 'user', notice: true })).skipped, true);
  assert.deepEqual(calls.map((c) => c.op), ['config'], '只探了一次（5 分钟内不再探）、一条 deliver 都没发');
  calls.length = 0;
  // 审查 B8：父会话派的那轮被用户插过话、按了停（安静 + driver=user，但不是通报）照常送
  assert.deepEqual(await d.note(ctx, D, { from: A, name: 'ck', title: 't', status: 'stopped', text: '停了', quiet: true, driver: 'user' }), { ok: true });
  assert.deepEqual(calls[0].body, { from: A, fromName: 'ck', fromTitle: 't', to: D, kind: 'note', status: 'stopped', text: '停了', driver: 'user' });
  stub();
  await d.childState(ctx, D, A, true);
  assert.deepEqual(calls[0], { op: 'state', body: { sid: A, working: true }, timeoutMs: 8000 });
  // 新 harness（S5c）：探配置时回 collabV 2 → 回执、通报照送，请求体带 receipt / notice / driver / call
  _resetDimensioFamily();
  stub((op) => (op === 'config' ? { ok: true, collabV: 2 } : { ok: true, collabV: 2 }));
  assert.deepEqual(await d.note(ctx, D, { kind: 'receipt', from: A, name: 'ck', title: 't', status: 'done', text: '处理完了', call: 'call_0000000a', receipt: true }), { ok: true });
  assert.equal(calls[0].op, 'config', '先推一次配置（顺带探版本）');
  assert.deepEqual(calls[1].body, { from: A, fromName: 'ck', fromTitle: 't', to: D, kind: 'note', status: 'done', text: '处理完了', call: 'call_0000000a', receipt: true });
  calls.length = 0;
  assert.deepEqual(await d.note(ctx, D, { kind: 'note', from: A, name: 'ck', title: 't', status: 'done', text: '用户聊了一轮', quiet: true, driver: 'user', notice: true, call: 'call_0000000b' }), { ok: true });
  assert.deepEqual(calls.map((c) => c.op), ['deliver'], '知道是新版了：不再探');
  assert.deepEqual(calls[0].body, { from: A, fromName: 'ck', fromTitle: 't', to: D, kind: 'note', status: 'done', text: '用户聊了一轮', call: 'call_0000000b', driver: 'user', notice: true });
  // 别的回复里带的 collabV 也认（spawn / deliver 的回复）
  _resetDimensioFamily();
  stub(() => ({ ok: true, how: 'woke', collabV: 2 }));
  await d.deliver(ctx, D, 'hi', { from: [A] });
  calls.length = 0;
  await d.note(ctx, D, { from: A, status: 'done', text: 'x', receipt: true, call: 'call_0000000c' });
  assert.deepEqual(calls.map((c) => c.op), ['deliver']);
});

test('normalize：只做形状校验（型号写法、auto:<档>、harness 的档位表）；认不出的丢掉并在 note 里说一句；harness 回的 note 随 spawn 结果带回', async () => {
  assert.deepEqual(d.normalize(ctx, { model: 'deepseek-v4', effort: 'High' }), { model: 'deepseek-v4', effort: 'high' });
  assert.deepEqual(d.normalize(ctx, { model: 'auto:hard' }), { model: 'auto:hard' });
  assert.deepEqual(d.normalize(ctx, { model: 'claude-opus-4-1[1m]' }).model, undefined);
  const bad = d.normalize(ctx, { model: '随便 写的', effort: 'ultra' });
  assert.equal(bad.model, undefined);
  assert.equal(bad.effort, undefined);
  assert.match(bad.note, /没认出模型「随便 写的」[\s\S]*没有「ultra」这一档/);
  assert.deepEqual(d.normalize(ctx, {}), {});
  _resetDimensioFamily();
  stub((op) => (op === 'spawn' ? { ok: true, id: D, note: 'dimensio 没认出模型「x」，按默认模型开', collabV: 2 } : { ok: true }));
  const r = await d.spawn(ctx, { parent: { sid: A }, title: 'T', prompt: 'p', model: 'x' });
  assert.equal(r.note, 'dimensio 没认出模型「x」，按默认模型开');
});

// 整分支审查 S3：探版本时只有明确的「不认这个接口」才记成老版本；网络错、超时、实例没起来不记，交回内核重试
test('探版本：网络错 / 超时 / 实例没起来 → note 回 retry、不记结论；JSON 却不带 collabV、或 HTTP 404 才算老版本；实例重新起来清掉结论', async () => {
  const receipt = { kind: 'receipt', from: A, name: 'ck', title: 't', status: 'done', text: 'r', call: 'call_0000abab', receipt: true };
  for (const err of ['dimensio 没答（连不上）', 'dimensio 没起来', 'timeout']) {
    _resetDimensioFamily();
    stub((op) => { if (op === 'config') throw new Error(err); return { ok: true, collabV: 2 }; });
    const r = await d.note(ctx, D, receipt);
    assert.equal(r.ok, false, err);
    assert.equal(r.retry, true, err);
    assert.match(r.reason, /稍后再送/);
    // 没记结论：下一次照样再探（不是 5 分钟内一律当老版本）
    await d.note(ctx, D, receipt);
    assert.deepEqual(calls.map((c) => c.op), ['config', 'config'], err);
  }
  // 老 harness 对不认识的 /api/* 回 JSON 404（{ error:'no such endpoint …' }，不带 collabV）：明确是老版本，不送、不重试
  _resetDimensioFamily();
  stub((op) => (op === 'config' ? withStatus({ error: 'no such endpoint: POST /api/family/config' }, 404) : { ok: true }));
  assert.deepEqual(await d.note(ctx, D, receipt), { ok: true, skipped: true });
  await d.note(ctx, D, receipt);
  assert.deepEqual(calls.map((c) => c.op), ['config'], '记住了，5 分钟内不再探');
  // 新版的 JSON 报错也不带 collabV（鉴权中间件的 401 { error }）：不算老版本，这次没探成、交回重试，下一次照样再探（整分支审查 R4）
  _resetDimensioFamily();
  stub((op) => (op === 'config' ? withStatus({ error: 'unauthorized harness API request' }, 401) : { ok: true }));
  const r401 = await d.note(ctx, D, receipt);
  assert.equal(r401.retry, true);
  assert.match(r401.reason, /HTTP 401/);
  await d.note(ctx, D, receipt);
  assert.deepEqual(calls.map((c) => c.op), ['config', 'config']);
  // 没有状态码的 JSON（看不懂）同样只算没探成
  _resetDimensioFamily();
  stub((op) => (op === 'config' ? { error: 'x' } : { ok: true }));
  assert.equal((await d.note(ctx, D, receipt)).retry, true);
  // 回到老版本那一条：先记成老版本
  _resetDimensioFamily();
  stub((op) => (op === 'config' ? withStatus({ error: 'no such endpoint: POST /api/family/config' }, 404) : { ok: true }));
  assert.deepEqual(await d.note(ctx, D, receipt), { ok: true, skipped: true });
  // 实例重新起来（可能刚升级）：清掉结论，下一次重新探；这回是新版，照送
  onDimensioInstanceUp(ctx.key);
  stub(() => ({ ok: true, collabV: 2 }));
  assert.deepEqual(await d.note(ctx, D, receipt), { ok: true });
  assert.deepEqual(calls.map((c) => c.op), ['config', 'deliver']);
  // 反过来：知道是新版之后实例重新起来（可能被回滚成老版本），也重新探
  onDimensioInstanceUp(ctx.key);
  stub((op) => { if (op === 'config') throw Object.assign(new Error('dimensio 没答（HTTP 404）'), { status: 404 }); return { ok: true }; });
  assert.deepEqual(await d.note(ctx, D, receipt), { ok: true, skipped: true });
  assert.deepEqual(calls.map((c) => c.op), ['config']);
  // 只认结构化的 status：错误文字里写着 HTTP 404、却没带 status 的，不算老版本（这次没探成、交回重试）
  _resetDimensioFamily();
  stub((op) => { if (op === 'config') throw new Error('dimensio 没答（HTTP 404）'); return { ok: true }; });
  assert.equal((await d.note(ctx, D, receipt)).retry, true);
  // 连不上（familyCall 给 status 0）也不算
  _resetDimensioFamily();
  stub((op) => { if (op === 'config') throw Object.assign(new Error('dimensio 没答（连不上）'), { status: 0 }); return { ok: true }; });
  assert.equal((await d.note(ctx, D, receipt)).retry, true);
  _resetDimensioFamily();
});

test('spawn 转发层数：内核给了 req.depth（新会话在 bridge 看来的层数）就带上，没给不带、不合法的不带', async () => {
  for (const [depth, want] of [[3, 3], [undefined, undefined], [1, undefined], [2.5, undefined]]) {
    stub((op) => (op === 'spawn' ? { ok: true, id: D } : { ok: true }));
    await d.spawn(ctx, { parent: { agent: 'claude', sid: A }, title: 'T', prompt: 'p', ...(depth === undefined ? {} : { depth }) });
    assert.equal(calls[0].body.depth, want, String(depth));
  }
});

test('stop：新协议 /api/family/stop；老 harness 没这个接口时回「没停」', async () => {
  _resetDimensioFamily();
  stub((op) => (op === 'stop' ? { ok: true, wasRunning: true, collabV: 2 } : { ok: true }));
  d.noteState(ctx, D, true);
  assert.deepEqual(await d.stop(ctx, D), { ok: true, wasRunning: true });
  assert.deepEqual(calls[0], { op: 'stop', body: { sid: D }, timeoutMs: 8000 });
  assert.equal(d.state(ctx, D), 'idle', '停了就清掉「在干活」');
  _setFamilyCall(async () => { throw new Error('dimensio 没答（HTTP 404）'); });
  const r = await d.stop(ctx, D);
  assert.equal(r.ok, false);
});

test('configure：经 /api/family/manage 改设置（patch 原样带过去，null = 回到默认）；harness 回的 applied / changed / note 照转；认不出照转原因', async () => {
  _resetDimensioFamily();
  stub((op) => (op === 'manage' ? { ok: true, applied: 'live', changed: { permission_mode: 'read-only' }, note: '', collabV: 2 } : { ok: true }));
  assert.deepEqual(await d.configure(ctx, D, { permission_mode: 'read-only' }), { ok: true, applied: 'live', changed: { permission_mode: 'read-only' } });
  assert.deepEqual(calls[0], { op: 'manage', body: { sid: D, action: 'configure', args: { patch: { permission_mode: 'read-only' } } }, timeoutMs: 20_000 });
  stub((op) => (op === 'manage' ? { ok: true, applied: 'next', changed: { model: 'deepseek-flash', effort: 'low' }, note: 'x 没有「medium」这一档，按最近的 low', collabV: 2 } : { ok: true }));
  const r = await d.configure(ctx, D, { model: null, effort: 'medium' });
  assert.deepEqual(calls[0].body.args.patch, { model: null, effort: 'medium' });
  assert.deepEqual([r.ok, r.applied, r.changed.model, r.changed.effort], [true, 'next', 'deepseek-flash', 'low']);
  assert.match(r.note, /没有「medium」这一档/);
  // harness 不认：原因照转、ok:false
  stub(() => withStatus({ ok: false, code: 'bad_args', error: '这个 dimensio 会话的厂商（openai）没有模型「glm」。什么都没改', collabV: 2 }, 409));
  assert.deepEqual(await d.configure(ctx, D, { model: 'glm' }), { ok: false, code: 'bad_args', reason: '这个 dimensio 会话的厂商（openai）没有模型「glm」。什么都没改' });
  _setFamilyCall(async () => { throw new Error('连不上'); });
  assert.match((await d.configure(ctx, D, { effort: 'high' })).reason, /dimensio 那边没答：连不上/);
  // 没有 dimensio 的身份、id 不对、没有要改的：不发请求
  stub();
  assert.equal((await d.configure({ ...ctx, allowDimensio: false }, D, { effort: 'high' })).ok, false);
  assert.equal((await d.configure(ctx, 'nope', { effort: 'high' })).ok, false);
  assert.equal((await d.configure(ctx, D, {})).ok, false);
  assert.equal(calls.length, 0);
});

test('configure 碰上老 harness（没有 /api/family/manage）：只改 model / effort 的退回 /api/family/configure（恒回 next，在跑时说一句）；别的键照实说要等更新', async () => {
  _resetDimensioFamily();
  const old = (op, body) => (op === 'manage' ? withStatus({ error: 'no such endpoint' }, 404)
    : op === 'configure' ? { ok: true, applied: 'next', provider: 'openai', model: 'deepseek-flash', effort: 'low', running: true, note: '', collabV: 2, _body: body } : { ok: true });
  stub(old);
  const r = await d.configure(ctx, D, { effort: null });
  assert.deepEqual(calls.map((c) => c.op), ['manage', 'configure']);
  assert.deepEqual(calls[1].body, { sid: D, effort: null });
  assert.deepEqual([r.ok, r.applied, r.changed.effort, 'model' in r.changed], [true, 'next', 'low', false]);
  assert.match(r.note, /正在跑：这一轮按原来的设置跑完，下一轮起用新的/);
  stub(old);
  const no = await d.configure(ctx, D, { permission_mode: 'auto' });
  assert.equal(no.ok, false);
  assert.match(no.reason, /还没有管会话的接口/);
  assert.deepEqual(calls.map((c) => c.op), ['manage']);
  // 抛出带 status 404 的错（更老的、回非 JSON 404 的）：同样退回；老接口也没有就照实说
  _setFamilyCall(async () => { throw Object.assign(new Error('dimensio 没答（HTTP 404）'), { status: 404 }); });
  assert.match((await d.configure(ctx, D, { effort: 'high' })).reason, /还没有改会话设置的接口/);
});

test('管会话钩子：harness 说有只能用户本人答的卡就带出来；老实例没有这个字段、没问成都当没有', async () => {
  _resetDimensioFamily();
  let reply = { ok: true, pending: [], userOnlyPending: true, collabV: 2 };
  stub(() => reply);
  assert.equal(await d.userOnlyPending(ctx, D), true);
  reply = { ok: true, pending: [], collabV: 2 };
  assert.equal(await d.userOnlyPending(ctx, D), false);
  reply = { ok: false, code: 'not_found', collabV: 2 };
  assert.equal(await d.userOnlyPending(ctx, D), false);
});

test('管会话钩子：settings / actions（rename / archive / unarchive / delete 撤不回 / compact 与 rewind 只在空闲时 / answer）/ pending / read 都经 /api/family/manage；老 harness 设置只报两项', async () => {
  _resetDimensioFamily();
  const S = [{ key: 'model', label: '模型', value: 'm' }, { key: 'permission_mode', label: '权限模式', value: 'auto', default: 'auto', choices: [{ id: 'auto' }], loosens: ['read-only', 'plan', 'auto', 'bypass'] }];
  stub((op, body) => {
    if (op !== 'manage') return { ok: true };
    if (body.action === 'settings') return { ok: true, settings: S, collabV: 2 };
    if (body.action === 'pending') return { ok: true, pending: [{ id: 'p1', kind: 'question', title: 'Q', answerWith: 'answers' }], collabV: 2 };
    if (body.action === 'read') return { ok: true, title: 'T', running: true, messages: [{ role: 'user', text: 'u' }, { role: 'assistant', text: 'a' }], collabV: 2 };
    return { ok: true, text: `done ${body.action}`, collabV: 2 };
  });
  assert.deepEqual(await d.settings(ctx, D), S, 'default 原样转交给内核');
  assert.deepEqual(calls.at(-1), { op: 'manage', body: { sid: D, action: 'settings', args: {} }, timeoutMs: 10_000 });
  assert.deepEqual(Object.keys(d.actions), ['rename', 'archive', 'unarchive', 'delete', 'compact', 'rewind', 'answer']);
  assert.equal(d.actions.delete.irreversible, true);
  assert.deepEqual([d.actions.compact.idle, d.actions.rewind.idle, !!d.actions.rename.idle], [true, true, false]);
  assert.deepEqual(await d.actions.rename.run(ctx, D, { title: '新标题', extra: 1 }), { ok: true, text: 'done rename' });
  assert.deepEqual(calls.at(-1).body, { sid: D, action: 'rename', args: { title: '新标题' } });
  await d.actions.rewind.run(ctx, D, { turns: 2 });
  assert.deepEqual(calls.at(-1).body.args, { turns: 2 });
  const n0 = calls.length;
  assert.deepEqual(await d.actions.answer.run(ctx, D, { decision: 'once' }), { ok: false, code: 'bad_args', reason: 'answer 要给 id（卡的 id 在会话信息里）' });
  assert.equal(calls.length, n0, '没给 id 不发请求');
  await d.actions.answer.run(ctx, D, { id: 'p1', answers: ['甲'], feedback: 'f', junk: 'x' });
  assert.deepEqual(calls.at(-1).body.args, { id: 'p1', feedback: 'f', answers: ['甲'] });
  d.noteState(ctx, D, true);
  await d.actions.delete.run(ctx, D, {});
  assert.equal(d.state(ctx, D), 'idle', '删掉了就清掉「在干活」');
  assert.deepEqual(await d.pending(ctx, D), [{ id: 'p1', kind: 'question', title: 'Q', answerWith: 'answers' }]);
  assert.deepEqual(await d.read(ctx, D, { limit: 2 }), { title: 'T', running: true, messages: [{ role: 'user', text: 'u' }, { role: 'assistant', text: 'a' }] });
  assert.deepEqual(calls.at(-1).body, { sid: D, action: 'read', args: { limit: 2 } });
  assert.match(d.apiHint, /api\.call/);
  // harness 拒了：原因与码照转
  stub(() => withStatus({ ok: false, code: 'busy', error: '它正在跑', collabV: 2 }, 409));
  assert.deepEqual(await d.actions.compact.run(ctx, D, {}), { ok: false, code: 'busy', reason: '它正在跑' });
  // 会话不在：设置为空；这次没问成：只报 model / effort（内核据此拒掉别的键）
  stub(() => withStatus({ ok: false, code: 'not_found', error: '不在了', collabV: 2 }, 409));
  assert.deepEqual(await d.settings(ctx, D), []);
  _setFamilyCall(async () => { throw new Error('连不上'); });
  assert.deepEqual((await d.settings(ctx, D)).map((s) => s.key), ['model', 'effort']);
  assert.deepEqual(await d.pending(ctx, D), []);
  // 老 harness：设置只报两项；操作照实说；read 退回 info 里的最新回答
  stub((op) => (op === 'manage' ? withStatus({ error: 'no such endpoint' }, 404) : op === 'info' ? { ok: true, sessions: { [D]: { title: 'TT', state: 'idle', report: '最后的回答' } }, collabV: 2 } : { ok: true }));
  assert.deepEqual((await d.settings(ctx, D)).map((s) => s.key), ['model', 'effort']);
  const o = await d.actions.archive.run(ctx, D, {});
  assert.deepEqual([o.ok, o.code], [false, 'unsupported']);
  assert.match(o.reason, /还没有管会话的接口/);
  assert.deepEqual(await d.read(ctx, D, { limit: 5 }), { title: 'TT', running: false, messages: [{ role: 'assistant', text: '最后的回答' }] });
});

test('协作配置：agents 是能派活的别家（不含 dimensio）、spaces 只列 dimensio 参与的空间，brief 由 collabBrief 渲染；spawn 在空间里才带 cwd', async () => {
  const { registerCollabDriver, _resetCollabDrivers } = await import('@bridge/core/collab/drivers.mjs');
  const { _clearSpacesCache } = await import('@bridge/core/collab/spaces.mjs');
  const { dimensioCollabConfig } = await import('./collab.mjs');
  const fake = (agent, label, hint) => ({ agent, label, hint, live: () => [], projects: () => [], spawn: async () => ({ ok: true }), deliver: async () => ({ ok: true }), state: () => 'idle', available: () => true });
  registerCollabDriver(fake('claude', 'Claude', ''));
  registerCollabDriver(fake('agy', 'Antigravity', '适合前端'));
  registerCollabDriver(d);
  const dataDir = mkdtempSync(path.join(tmp, 'cfg-'));
  const inSpace = path.join(dataDir, 'work');
  const noDim = path.join(dataDir, 'other');
  writeFileSync(path.join(dataDir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [
    { path: inSpace, since: 1, askFirst: true, agents: null, memoryDir: '', limits: { maxChildren: 3, maxDepth: 2 } },
    { path: noDim, since: 1, askFirst: false, agents: ['claude', 'agy'], memoryDir: '', limits: null },
  ] }));
  const c2 = { ...ctx, dataDir, agents: ['claude', 'agy', 'dimensio'] };
  try {
    _clearSpacesCache();
    const cfg = dimensioCollabConfig(c2);
    assert.equal(cfg.v, 2);
    assert.equal(cfg.settle, true, '12-06：这个 bridge 认「只结案」');
    // 第 4 期：hint 取 hintOf——用户改的 ‖ 驱动自带的 ‖ 核心默认
    const { DEFAULT_HINTS, setHints } = await import('@bridge/core/collab/strengths.mjs');
    assert.deepEqual(cfg.agents, [{ id: 'claude', label: 'Claude', hint: DEFAULT_HINTS.claude }, { id: 'agy', label: 'Antigravity', hint: '适合前端' }]);
    setHints(c2, { agy: '用户改的：看图' });
    assert.equal(dimensioCollabConfig(c2).agents.find((a) => a.id === 'agy').hint, '用户改的：看图');
    assert.equal(cfg.spaces.length, 1, '不让 dimensio 参与的空间不给');
    assert.equal(cfg.spaces[0].path, inSpace);
    assert.equal(cfg.spaces[0].askFirst, true);
    // 12-13：推过去的是这个空间生效的四项（空间 ← 全局 ← 内置默认），外加账号的全局上限
    assert.deepEqual(cfg.spaces[0].limits, { maxLive: 6, maxChildren: 3, maxStreak: 10, maxDepth: 2 });
    assert.deepEqual(cfg.limits, { maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });
    assert.match(cfg.spaces[0].brief, /开着跨 agent 协作/);
    assert.match(cfg.spaces[0].brief, /StartSession/, '说明里引用的是 dimensio 自己的工具名');
    assert.match(cfg.spaces[0].brief, /agent:"agy"/);
    // 12-09：组员版说明（member:true）同一来源，比整段短，保留信封真伪
    assert.match(cfg.spaces[0].memberBrief, /【跨 agent 协作·组员】/);
    assert.match(cfg.spaces[0].memberBrief, /nonce/);
    assert.ok(cfg.spaces[0].memberBrief.length < cfg.spaces[0].brief.length);
    // spawn：发起方在空间里才带 cwd（空间外请求体同原来）
    stub((op) => (op === 'spawn' ? { ok: true, id: D } : { ok: true }));
    await d.spawn(c2, { parent: { agent: 'agy', sid: 'agy-sess-0001' }, title: 'T', prompt: 'p', cwd: path.join(inSpace, 'sub') });
    assert.equal(calls[0].body.cwd, path.join(inSpace, 'sub'));
    stub((op) => (op === 'spawn' ? { ok: true, id: D } : { ok: true }));
    await d.spawn(c2, { parent: { agent: 'agy', sid: 'agy-sess-0001' }, title: 'T', prompt: 'p', cwd: path.join(dataDir, 'elsewhere') });
    assert.equal('cwd' in calls[0].body, false);
  } finally { _resetCollabDrivers(); _clearSpacesCache(); }
});

test('审查 B13 / C3：「在干活」以 collab-live 缓存为准——缓存在跑就在跑，缓存看到它收工就空闲，都没有时记号只信 2 分钟', () => {
  _resetDimensioFamily(); _resetDimensioRuns();
  const S = 'dim-sess-0001';
  d.noteState(ctx, S, true);
  assert.equal(d.state(ctx, S), 'working', '刚开出来、harness 还没回报：信记号');
  noteHarnessState(ctx.key, { sessionId: S, running: true, cwd: 'E:/w' });
  assert.equal(d.state(ctx, S), 'working');
  noteHarnessState(ctx.key, { sessionId: S, running: false });
  assert.equal(d.state(ctx, S), 'idle', '缓存看到它收工了');
  // 记号很久以前打的、缓存一直没见过它（harness 中途重启）：不再算在跑
  const T = 'dim-sess-0002';
  d.noteState(ctx, T, true);
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60_000;
  try { assert.equal(d.state(ctx, T), 'idle'); } finally { Date.now = realNow; }
  _resetDimensioRuns();
});

test('state / title / info / report：info 带短缓存；说 idle 就清掉「在干活」；noteState 由 /agent/family/state 驱动', async () => {
  _resetDimensioFamily();
  d.noteState(ctx, D, true);
  assert.equal(d.state(ctx, D), 'working');
  stub((op) => (op === 'info' ? { ok: true, sessions: { [D]: { title: 'Live title', state: 'idle', report: 'R'.repeat(50) } } } : { ok: true }));
  assert.equal(await d.report(ctx, D, 10), 'R'.repeat(10));
  assert.equal(d.title(ctx, D), 'Live title');
  assert.equal(d.state(ctx, D), 'idle', 'info 说 idle：清掉记号');
  assert.equal(await d.report({ ...ctx, allowDimensio: false }, D), '');
  _setFamilyCall(async () => { throw new Error('连不上'); });
  assert.deepEqual(await d.info(ctx, [D]), {});
  const st = await d.stop(ctx, D);
  assert.equal(st.ok, false);
});

test('约定 ①（整分支审查 K1 / N1）：exists——没有 dimensio 的身份为 false；实例没起 = 没结论（undefined，不拉起）；问 /status 按 exists 回，503 / 连不上 = 确认不了', async () => {
  const S = 'dddddddd-0000-4000-8000-0000000000dd';
  assert.equal(await d.exists({ ...ctx, allowDimensio: false }, S), false);
  assert.equal(await d.exists(ctx, '../bad'), false);
  _setInstanceOf(() => null);
  assert.equal(await d.exists(ctx, S), undefined, '实例没起：这次没有结论，照常往下走');
  const seen = [];
  const inst = (reply) => ({ request: async (method, p, body, opts) => { seen.push({ method, p, opts }); return reply; } });
  try {
    _setInstanceOf(() => inst({ ok: true, status: 200, json: { exists: true, running: false } }));
    assert.equal(await d.exists(ctx, S), true);
    assert.deepEqual(seen[0], { method: 'GET', p: '/api/sessions/' + S + '/status', opts: { timeoutMs: 5000 } }, '问轻量接口、不拉整段对话');
    _setInstanceOf(() => inst({ ok: true, status: 200, json: { exists: false } }));
    assert.equal(await d.exists(ctx, S), false);
    _setInstanceOf(() => inst({ ok: false, status: 503, json: { error: 'session store unreadable' } }));
    await assert.rejects(d.exists(ctx, S), /HTTP 503/);
    _setInstanceOf(() => inst({ ok: false, json: null }));
    await assert.rejects(d.exists(ctx, S), /连不上/);
    _setInstanceOf(() => inst({ ok: true, status: 200, json: { weird: 1 } }));
    await assert.rejects(d.exists(ctx, S));
  } finally { _setInstanceOf(null); }
});

test('第 4 期 G5c：note 带看板摘要块——item.board 有就放进 deliver 的 board（截 2000 字），没有不带这个键；回执 / 通报 / 汇报一样', async () => {
  _resetDimensioFamily();
  stub(() => ({ ok: true, collabV: 2 }));
  const board = '<group-board group="grp_1a2b3c4d" rev="7">\n你是工作组「x」的规划者。\n</group-board>';
  await d.note(ctx, D, { kind: 'note', from: A, name: 'ck', title: 't', status: 'done', text: 'R', board });
  assert.equal(calls.at(-1).body.board, board);
  await d.note(ctx, D, { kind: 'note', from: A, name: 'ck', title: 't', status: 'done', text: 'R' });
  assert.equal('board' in calls.at(-1).body, false, '没有就不带这个键（请求体同原来）');
  await d.note(ctx, D, { kind: 'note', from: A, status: 'done', text: 'R', board: '' });
  assert.equal('board' in calls.at(-1).body, false);
  await d.note(ctx, D, { kind: 'note', from: A, status: 'done', text: 'R', board: 'B'.repeat(5000) });
  assert.equal(calls.at(-1).body.board.length, 2000);
  await d.note(ctx, D, { kind: 'receipt', from: A, status: 'done', text: 'r', call: 'call_0000b0b0', receipt: true, board });
  assert.equal(calls.at(-1).body.receipt, true);
  assert.equal(calls.at(-1).body.board, board);
  await d.note(ctx, D, { kind: 'note', from: A, status: 'done', text: 'u', quiet: true, driver: 'user', notice: true, board });
  assert.equal(calls.at(-1).body.notice, true);
  assert.equal(calls.at(-1).body.board, board);
  _resetDimensioFamily();
});

// 第 5 期 M5：协作配置的 memory 字段、dimensio 开工时建记忆目录
test('第 5 期 M5：空间钉住了共用记忆目录 → 配置带 memory { dir, rules }（规矩是 dimensio 那一份）；没钉住不带；dimensio 开工时建目录与骨架索引', async () => {
  const { registerCollabDriver, _resetCollabDrivers } = await import('@bridge/core/collab/drivers.mjs');
  const { _clearSpacesCache } = await import('@bridge/core/collab/spaces.mjs');
  const M = await import('@bridge/core/collab/memory/index.mjs');
  const { dimensioCollabConfig, onDimensioRunStart, pushConfig, _pushedMemoryOf } = await import('./collab.mjs');
  registerCollabDriver(d);
  const dataDir = mkdtempSync(path.join(tmp, 'mem-'));
  const ws = path.join(dataDir, 'work');
  const plain = path.join(dataDir, 'plain');
  const memDir = path.join(dataDir, 'shared-memory');
  mkdirSync(ws, { recursive: true });
  mkdirSync(plain, { recursive: true });
  writeFileSync(path.join(dataDir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [
    { path: ws, since: 1, askFirst: false, agents: null, memoryDir: memDir, memorySource: 'pinned', limits: null },
    { path: plain, since: 1, askFirst: false, agents: null, memoryDir: '', memorySource: 'conflict', limits: null },
  ] }));
  const c3 = { ...ctx, key: 'admin-m5', dataDir, configDir: path.join(dataDir, 'cfg'), agents: ['claude', 'dimensio'] };
  try {
    _clearSpacesCache();
    const cfg = dimensioCollabConfig(c3);
    assert.equal(cfg.v, 2, '协议版本不变');
    const sp = cfg.spaces.find((s) => s.path === ws);
    assert.equal(sp.memory.dir, memDir);
    assert.equal(sp.memory.rules, M.memoryRules('dimensio', memDir), '规矩只有 bridge 一个来源');
    // 12-09：组员版规矩（指针版）同一来源
    assert.equal(sp.memory.memberRules, M.memoryRules('dimensio', memDir, { member: true }));
    assert.equal('memory' in cfg.spaces.find((s) => s.path === plain), false, '没钉住（冲突）的空间不带');
    // dimensio 的会话开工：建目录与骨架 MEMORY.md
    assert.equal(existsSync(memDir), false);
    const S = 'dim-m5-session-01';
    noteHarnessState(c3.key, { sessionId: S, running: true, cwd: ws });
    // 审查 4：bridge 重启后 dimensio 的轮由协作内核拉起，这个账号还没记下 ctx（lastCtxFor 为空）——不抛、什么都不做，下次有 ctx 时补上
    assert.doesNotThrow(() => onDimensioRunStart(c3.key, S));
    assert.equal(existsSync(memDir), false, '没有 ctx：这次不建');
    onDimensioRunStart(c3.key, S, c3);
    assert.equal(existsSync(path.join(memDir, 'MEMORY.md')), true, '有 ctx 了：建了骨架索引');
    // 审查 4：推送成功后才记「推过了」——推失败（实例没答）不记，之后开工还会补推
    _setFamilyCall(async () => { throw new Error('dimensio 没答（连不上）'); });
    await assert.rejects(pushConfig(c3));
    assert.deepEqual(_pushedMemoryOf(c3.key), [], '推失败不记');
    _setFamilyCall(async () => ({ ok: false, error: 'bad config', collabV: 2 }));
    await pushConfig(c3);
    assert.deepEqual(_pushedMemoryOf(c3.key), [], 'harness 没收下也不记');
    _setFamilyCall(async () => ({ ok: true, collabV: 2 }));
    await pushConfig(c3);
    assert.deepEqual(_pushedMemoryOf(c3.key), [memDir], '收下了才记');
    // 空间外的会话：什么都不做
    const S2 = 'dim-m5-session-02';
    noteHarnessState(c3.key, { sessionId: S2, running: true, cwd: path.join(dataDir, 'elsewhere') });
    onDimensioRunStart(c3.key, S2, c3);
  } finally {
    // 先等记忆内核的旁路活跑完、停掉监听，再拆临时目录（否则 Windows 下被监听的目录一删，fs.watch 会连发事件卡住进程）
    await new Promise((r) => setTimeout(r, 50));
    try { await M._tickJournal(); } catch {}
    try { M.flushLedgersNow(); } catch {}
    await M._resetMemory();
    _resetDimensioRuns();
    _resetCollabDrivers();
    _clearSpacesCache();
  }
});

test('设置「敏感操作须本人批准」随协作配置下发；改了这一项才重推，改别的不推', async () => {
  const { setClaudeSettings } = await import('@bridge/core/runtime/claude-settings.mjs');
  const { dimensioCollabConfig, configTouched } = await import('./collab.mjs');
  const c4 = { ...ctx, key: 'admin-own', dataDir: mkdtempSync(path.join(tmp, 'own-')) };
  const change = (patch) => configTouched(c4.key, { type: 'claude.settings', settings: setClaudeSettings(c4, patch).settings });
  assert.equal(dimensioCollabConfig(c4).userOnlyCards, true);
  assert.equal(change({ userOnlyCards: false }), true);
  assert.equal(dimensioCollabConfig(c4).userOnlyCards, false);
  assert.equal(change({ autoArchiveDays: 7 }), false);
  assert.equal(change({ userOnlyCards: true }), true);
  assert.equal(configTouched(c4.key, { type: 'collab.space' }), true);
  assert.equal(configTouched(c4.key, { type: 'run.end' }), false);
});

test('peerGone：别家的会话删了告诉在跑的实例；实例没起、身份没有 dimensio 时不发（不为此拉起）；老版本回 404 或连不上不抛', async () => {
  _resetDimensioFamily();
  try {
    stub();
    _setInstanceOf(() => null);
    await d.peerGone(ctx, A, 'claude');
    assert.equal(calls.length, 0, '实例没起');
    _setInstanceOf(() => ({}));
    await d.peerGone({ ...ctx, allowDimensio: false }, A, 'claude');
    assert.equal(calls.length, 0, '没有 dimensio');
    await d.peerGone(ctx, A, 'claude');
    assert.deepEqual(calls.map(({ op, body }) => ({ op, body })), [{ op: 'gone', body: { id: A, agent: 'claude' } }]);
    _setFamilyCall(async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); });
    await d.peerGone(ctx, A, 'claude');
  } finally { _setInstanceOf(null); }
});
