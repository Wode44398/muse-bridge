// Claude 驱动的写侧（第 3 期 S3 纯委托的几样：state / title / report / read / stop 与 caps；S4 的 spawn / deliver）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-claude-write-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const { sessionPaths } = await import('../runtime/paths.mjs');
const { claudeDriver, _setTitleResolver, _setReportImpl } = await import('./claude-driver.mjs');
const { writable } = await import('./drivers.mjs');
const { tryStartGen, clearCurrentGenIfMatches } = await import('../runtime/gen.mjs');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });
_setTitleResolver(async () => '');

const ws = path.join(tmp, 'ws');
mkdirSync(ws, { recursive: true });
const ctx = { kind: 'admin', key: 'cw-admin', cwd: ws, configDir: path.join(tmp, 'cfg'), claudeProjects: path.join(tmp, 'projects.json'), agents: ['claude'] };
const SID = 'abcdef01-0000-4000-8000-000000000001';

test('caps 与能力判定：能插话、能停、收件箱在 bridge 这边；S4 接上 spawn / deliver 后算派活目标', () => {
  assert.deepEqual({ ...claudeDriver.caps, idRe: undefined }, { steer: true, stop: true, ownInbox: false, idRe: undefined });
  assert.ok(claudeDriver.caps.idRe.test(SID));
  assert.equal(writable(claudeDriver), true);
});

test('state：gen 表里没收尾 = working，否则 idle；坏参数不抛', () => {
  assert.equal(claudeDriver.state(ctx, SID), 'idle');
  const g = { sessionId: SID, userText: 'x', startedAt: 1, done: false, abort: new AbortController() };
  assert.ok(tryStartGen(ctx.key, g).ok);
  try {
    assert.equal(claudeDriver.state(ctx, SID), 'working');
  } finally { clearCurrentGenIfMatches(ctx.key, g); }
  assert.equal(claudeDriver.state(null, null), 'idle');
});

test('report / read：读 transcript 末尾（跳过侧链、只有工具结果的用户消息）；report 委托 session-family.lastReport', async () => {
  const p = sessionPaths(SID, ctx.cwd, ctx.configDir);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.file, [
    { type: 'user', message: { role: 'user', content: '第一句' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '第一答' }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: '侧链' }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '第二句' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '最终回答' }] } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const r = await claudeDriver.read(ctx, SID, { limit: 3 });
  assert.equal(r.running, false);
  assert.equal(r.title, '');
  assert.deepEqual(r.messages, [{ role: 'assistant', text: '第一答' }, { role: 'user', text: '第二句' }, { role: 'assistant', text: '最终回答' }]);
  assert.equal(await claudeDriver.report(ctx, SID), '最终回答');
  assert.equal(await claudeDriver.report(ctx, SID, 2), '最终');
  assert.deepEqual((await claudeDriver.read(ctx, 'ffffffff-0000-4000-8000-00000000000f')).messages, [], '找不到会话：空');
  _setReportImpl(() => { throw new Error('坏了'); });
  try { assert.equal(await claudeDriver.report(ctx, SID), '', '出错回空串'); } finally { _setReportImpl(null); }
});

test('stop：在跑的 hardStop（没有就 abort）；没在跑的 wasRunning=false', async () => {
  assert.deepEqual(await claudeDriver.stop(ctx, SID), { ok: true, wasRunning: false });
  let hard = 0;
  const g = { sessionId: SID, userText: 'x', startedAt: 1, done: false, abort: new AbortController(), hardStop: () => { hard++; } };
  assert.ok(tryStartGen(ctx.key, g).ok);
  try {
    assert.deepEqual(await claudeDriver.stop(ctx, SID), { ok: true, wasRunning: true });
    assert.equal(hard, 1);
  } finally { clearCurrentGenIfMatches(ctx.key, g); }
  const g2 = { sessionId: SID, userText: 'y', startedAt: 2, done: false, abort: new AbortController() };
  assert.ok(tryStartGen(ctx.key, g2).ok);
  try {
    await claudeDriver.stop(ctx, SID);
    assert.equal(g2.abort.signal.aborted, true);
  } finally { clearCurrentGenIfMatches(ctx.key, g2); }
});

// —— S4：spawn / deliver（委托 session-family 的 claudeStartFor / claudeDeliverText）——
test('spawn：先生成 id 并 onSession，再经重放口开第一轮（gen.family 原样挂上、newSessionId = 这个 id）；开不起来回 start', async () => {
  const { setQueueReplayer } = await import('../runtime/claude-queue.mjs');
  const { rememberReplay, _resetFamily } = await import('../runtime/session-family.mjs');
  _resetFamily();
  const sctx = { ...ctx, key: 'cw-spawn', dataDir: path.join(tmp, 'data-spawn') };
  rememberReplay(sctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
  const seen = [];
  const order = [];
  setQueueReplayer(async (rq) => {
    order.push('replay');
    seen.push(rq);
    tryStartGen(sctx.key, { sessionId: rq.family.newSessionId, done: false, events: [], family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  try {
    const family = { origin: { kind: 'spawn', from: ['agy-parent-0001'] }, calls: ['call_0000000a'] };
    const r = await claudeDriver.spawn(sctx, { text: '<session-message …>任务</session-message>', title: 'T', cwd: ws, family, onSession: (id) => order.push('onSession:' + id) });
    assert.equal(r.ok, true);
    assert.match(r.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(order, ['onSession:' + r.id, 'replay'], '先登记、再开轮');
    assert.equal(seen[0].family.newSessionId, r.id);
    assert.deepEqual(seen[0].family.calls, ['call_0000000a']);
    assert.equal(seen[0].family.cwd, ws);
    assert.equal(seen[0].body.message, '<session-message …>任务</session-message>');
    setQueueReplayer(async () => ({ status: 500, detail: JSON.stringify({ error: '模拟失败' }) }));
    const bad = await claudeDriver.spawn(sctx, { text: 'x', title: 'T', cwd: ws, family });
    assert.deepEqual([bad.ok, bad.code, bad.reason], [false, 'start', '模拟失败']);
  } finally { setQueueReplayer(null); _resetFamily(); }
});

test('deliver：在跑就插话（inserted，from 并进 familyTouched、calls 并进 familyCalls）；插不进回 busy；空闲就开一轮（woke）', async () => {
  const { setQueueReplayer } = await import('../runtime/claude-queue.mjs');
  const { rememberReplay, _resetFamily } = await import('../runtime/session-family.mjs');
  _resetFamily();
  const dctx = { ...ctx, key: 'cw-deliver', dataDir: path.join(tmp, 'data-deliver') };
  const steered = [];
  const g = { sessionId: SID, done: false, events: [], abort: new AbortController(), steer: (m) => { steered.push(m.message); return steered.length === 1; } };
  assert.ok(tryStartGen(dctx.key, g).ok);
  try {
    const opts = { ifBusy: 'steer', from: ['codex-thread-0001'], family: { origin: { kind: 'message', from: ['codex-thread-0001'] }, calls: ['call_0000000b'] } };
    assert.deepEqual(await claudeDriver.deliver(dctx, SID, 'hello', opts), { ok: true, how: 'inserted' });
    assert.deepEqual(steered, ['hello']);
    assert.ok(g.familyTouched.has('codex-thread-0001'));
    assert.ok(g.familyCalls.has('call_0000000b'));
    const busy = await claudeDriver.deliver(dctx, SID, 'again', opts);
    assert.deepEqual([busy.ok, busy.busy], [false, true]);
  } finally { clearCurrentGenIfMatches(dctx.key, g); }
  rememberReplay(dctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
  const seen = [];
  setQueueReplayer(async (rq) => { seen.push(rq); tryStartGen(dctx.key, { sessionId: rq.body.sessionId, done: false, events: [], family: rq.family }); return { status: 200, res: { writableEnded: false, chunks: [] } }; });
  try {
    const fam = { origin: { kind: 'inbox', from: ['codex-thread-0001'] }, calls: ['call_0000000c'] };
    assert.deepEqual(await claudeDriver.deliver(dctx, SID, 'wake up', { ifBusy: 'steer', from: ['codex-thread-0001'], family: fam }), { ok: true, how: 'woke' });
    assert.equal(seen[0].body.sessionId, SID);
    assert.equal(seen[0].family, fam);
  } finally { setQueueReplayer(null); _resetFamily(); }
});

test('集成修补 E3：normalize 按 Claude 的模型清单（含自定义模型）与推理档认，认不出的丢掉并说明；ultracode 不是档位', async () => {
  const { CLAUDE_MODELS, CLAUDE_EFFORTS } = await import('../config/capabilities.mjs');
  const m = [...CLAUDE_MODELS][0];
  const e = [...CLAUDE_EFFORTS].find((x) => x !== 'ultracode');
  assert.deepEqual(claudeDriver.normalize(ctx, { model: m, effort: e }), { model: m, effort: e });
  const bad = claudeDriver.normalize(ctx, { model: 'gpt-9', effort: 'ultracode' });
  assert.deepEqual([bad.model, bad.effort], [undefined, undefined]);
  assert.match(bad.note, /Claude 不认 model「gpt-9」/);
  assert.match(bad.note, /Claude 不认 effort「ultracode」/);
  assert.deepEqual(claudeDriver.normalize(ctx, {}), { model: undefined, effort: undefined });
  assert.deepEqual(claudeDriver.normalize(ctx, { model: 42 }), { model: undefined, effort: undefined, note: 'Claude 不认 model「42」，按默认模型开。' });
});

test('traces：项目表读坏、项目被移除时按项目找不到会话，但对话记录还在盘上；记录删了才没有', () => {
  const id = 'abcdef01-0000-4000-8000-0000000000e1';
  const p = sessionPaths(id, path.join(tmp, 'elsewhere'), ctx.configDir);   // 表里没有的项目
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.file, '{}\n');
  assert.equal(claudeDriver.exists(ctx, id), false, '前提：回的是明确的 false');
  assert.equal(claudeDriver.traces(ctx, id), true);
  rmSync(p.file);
  assert.equal(claudeDriver.traces(ctx, id), false);
  assert.throws(() => claudeDriver.traces({ ...ctx, configDir: path.join(tmp, 'not-mounted') }, id), '目录读不了：没有结论');
  assert.equal(claudeDriver.traces(ctx, '../x'), false);
});
