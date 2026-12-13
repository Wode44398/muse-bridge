// 「内核 + 真 dimensio 驱动」（审查记录「缺的测试」最后一条）：会话协作内核经 dimensio 驱动实际发给 harness 的请求体。
// 只顶替最底下直连 harness 的 familyCall，内核、驱动都是真的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dim-family-kernel-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_MODULES_SKIP = 'all';   // 扩展一个都不加载：驱动由 _setDriverForTest 直接给
process.env.BRIDGE_DESKTOP_SESSIONS_DIR = path.join(tmp, 'no-desktop');   // 别去扫本机真的 Claude Desktop 目录

const F = await import('@bridge/core/runtime/session-family.mjs');
const { setQueueReplayer } = await import('@bridge/core/runtime/claude-queue.mjs');
const { tryStartGen, findGenBySession } = await import('@bridge/core/runtime/gen.mjs');
const { dimensioCollabDriver, _setFamilyCall, _resetDimensioFamily } = await import('./collab.mjs');
// 收尾清掉内核与驱动的定时器（补唤醒的重试、配置推送的去抖），不然测试进程可能挂着不退
// 收尾时不复原真的 familyCall：还没走完的异步（补唤醒、送汇报的重试）一碰真的就会去拉起 harness 实例
test.after(async () => { await new Promise((res) => setTimeout(res, 700)); F._resetFamily(); _resetDimensioFamily(); _setFamilyCall(async () => { throw new Error('测试已结束'); }); setQueueReplayer(null); try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const A = 'aaaaaaaa-0000-4000-8000-000000000001';   // Claude
const D = 'dddddddd-0000-4000-8000-00000000000d';   // dimensio
const E = 'eeeeeeee-0000-4000-8000-00000000000e';   // dimensio
const dataDir = mkdtempSync(path.join(tmp, 'data-'));
// configDir：不碰本机 Desktop 血缘（desktop-lineage 只给默认 ~/.claude 的管理员扫）
const ctx = { key: 'admin', kind: 'admin', dataDir, configDir: path.join(dataDir, 'cfg'), claudeProjects: path.join(dataDir, 'projects.json'), cwd: dataDir, allowDimensio: true, agents: ['claude', 'dimensio'] };
const calls = [];
// 送回执 / 通报之前驱动可能先推一次配置探版本（多一跳异步）：按条件等，别按固定毫秒
const until = async (cond, ms = 3000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((res) => setTimeout(res, 10)); };

test('内核经真 dimensio 驱动：开会话、发消息、子会话开工收工与汇报，请求体逐项核对', async () => {
  F._resetFamily(); _resetDimensioFamily();
  F._setDriverForTest('dimensio', dimensioCollabDriver);
  _setFamilyCall(async (c, op, body, timeoutMs) => {
    calls.push({ op, body, timeoutMs });
    if (op === 'spawn') return { ok: true, id: D, name: 'dim-kid', title: body.title };
    if (op === 'deliver') return { ok: true, how: 'woke' };
    return { ok: true };
  });
  setQueueReplayer(async (rq) => {
    tryStartGen(ctx.key, { sessionId: rq.body.sessionId || rq.family.newSessionId, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });

  // ① Claude 开 dimensio 会话（老口 spawnChild，session-tools 用的那条）
  const r = await F.spawnChild(ctx, A, { title: 'Ask dimensio', prompt: 'do it', background: 'bg', agent: 'dimensio', project: 'Dim Proj', name: 'dimmy' });
  assert.deepEqual([r.ok, r.id, r.agent], [true, D, 'dimensio']);
  const sp = calls.find((c) => c.op === 'spawn');
  assert.deepEqual(sp.body, { parent: A, parentTitle: '', parentName: '', title: 'Ask dimensio', prompt: 'do it', background: 'bg', project: 'Dim Proj', name: 'dimmy', call: r.callId, depth: 2 });   // depth：新会话在 bridge 看来的层数（层数协议）
  assert.equal(sp.timeoutMs, 60_000);
  assert.equal(F.familyLink(ctx, D).agent, 'dimensio');
  assert.equal(dimensioCollabDriver.state(ctx, D), 'working');

  // ② Claude 给它发消息
  const s = await F.sendToSession(ctx, A, F.familyLink(ctx, D).name, 'one more thing');
  assert.deepEqual(s, { ok: true, target: D, how: 'woke' });
  const dl = calls.find((c) => c.op === 'deliver');
  assert.equal(dl.body.from, A);
  assert.equal(dl.body.to, D);
  assert.equal(dl.body.kind, 'message');
  assert.equal(dl.body.text, 'one more thing');
  assert.match(dl.body.call, /^call_[0-9a-f]{8}$/);
  assert.equal(dl.body.receipt, true, '跨 agent：要回执');
  assert.equal(dl.body.fromAgent, undefined, '发送方是 Claude 不带 fromAgent（harness 缺省就是 claude）');

  // ③ dimensio 开一个 Claude 子会话，它开工 / 收工、把汇报送回去
  calls.length = 0;
  const k = await F.spawnFromForeign(ctx, { kind: 'admin', user: null }, { parent: E, parentTitle: 'dim parent', title: 'Claude please', prompt: 'review' });
  assert.equal(k.ok, true);
  assert.equal(F.familyLink(ctx, k.id).parentAgent, 'dimensio');
  F.familyTurnStart(ctx, k.id, { origin: { kind: 'spawn', from: [E] } }, null);
  const g = findGenBySession(ctx.key, k.id);
  g.done = true;
  F.familyTurnEnded(ctx, { ...g, events: [{ type: 'done', result: 'CLAUDE DONE' }] });
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(calls.filter((c) => c.op === 'state').map((c) => c.body), [{ sid: k.id, working: true }, { sid: k.id, working: false }]);
  const note = calls.find((c) => c.op === 'deliver');
  assert.deepEqual(note.body, { from: k.id, fromName: F.familyLink(ctx, k.id).name, fromTitle: 'Claude please', to: E, kind: 'note', status: 'done', text: 'CLAUDE DONE', call: k.callId });

  // ④ dimensio 发来消息、Claude 那一轮收尾：回执是第 3 期的新条目——老 harness（探不出 collabV）不送
  calls.length = 0;
  F.addLink(ctx, D, { parent: A, title: 'dim', name: 'dimmy2', agent: 'dimensio' });
  const m = await F.deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: D, to: A, kind: 'message', text: 'hi from dim' });
  assert.equal(m.ok, true);
  const ga = findGenBySession(ctx.key, A);
  ga.done = true;
  F.familyTurnEnded(ctx, { ...ga, events: [{ type: 'done', result: '收到' }] });
  await until(() => calls.some((c) => c.op === 'config'));
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(calls.filter((c) => c.op === 'deliver').length, 0, '老 harness：回执不送');
  assert.deepEqual(calls.filter((c) => c.op === 'config').length, 1, '探过一次版本（推配置）');
});

test('S5c：新 harness（collabV 2）收回执与「用户插手」通报；请求体逐项核对', async () => {
  F._resetFamily(); _resetDimensioFamily(); calls.length = 0;
  F._setDriverForTest('dimensio', dimensioCollabDriver);
  _setFamilyCall(async (c, op, body, timeoutMs) => {
    calls.push({ op, body, timeoutMs });
    if (op === 'spawn') return { ok: true, id: D, name: 'dim-kid', title: body.title, collabV: 2 };
    if (op === 'deliver') return { ok: true, how: 'woke', collabV: 2 };
    return { ok: true, collabV: 2 };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });

  // ① dimensio D（A 的子会话）给 Claude 父会话 A 发消息 → A 那一轮收尾 → 回执经 driver.note 送回 D
  F.addLink(ctx, D, { parent: A, title: 'dim', name: 'dimmy3', agent: 'dimensio' });
  const m = await F.deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: D, to: A, kind: 'message', text: 'question from dim' });
  assert.equal(m.ok, true);
  const ga = findGenBySession(ctx.key, A);
  ga.done = true;
  F.familyTurnEnded(ctx, { ...ga, events: [{ type: 'done', result: 'ANSWERED' }] });
  await until(() => calls.some((c) => c.op === 'deliver' && c.body.receipt === true));
  const rc = calls.find((c) => c.op === 'deliver' && c.body.receipt === true);
  assert.ok(rc, '回执送了');
  assert.equal(rc.body.from, A);
  assert.equal(rc.body.to, D);
  assert.equal(rc.body.kind, 'note');
  assert.equal(rc.body.status, 'done');
  assert.equal(rc.body.text, 'ANSWERED');
  assert.match(rc.body.call, /^call_[0-9a-f]{8}$/);
  assert.equal(rc.body.notice, undefined);

  // ② dimensio E 开的 Claude 子会话 k：用户自己在 k 里聊了一轮（gen 没有 family）→ 给 E 一条「用户插手」通报
  calls.length = 0;
  const k = await F.spawnFromForeign(ctx, { kind: 'admin', user: null }, { parent: E, parentTitle: 'dim parent', title: 'Claude kid', prompt: 'review' });
  assert.equal(k.ok, true);
  const gk = findGenBySession(ctx.key, k.id);
  gk.done = true;
  F.familyTurnEnded(ctx, { ...gk, events: [{ type: 'done', result: 'FIRST' }] });   // 父会话派的那一轮：普通汇报
  tryStartGen(ctx.key, { sessionId: k.id, done: false, events: [], subscribers: new Set() });
  const gu = findGenBySession(ctx.key, k.id);
  gu.done = true;
  F.familyTurnEnded(ctx, { ...gu, family: undefined, events: [{ type: 'done', result: 'USER CHAT' }] });
  await until(() => calls.filter((c) => c.op === 'deliver' && c.body.kind === 'note' && c.body.to === E).length >= 2);
  const notes = calls.filter((c) => c.op === 'deliver' && c.body.kind === 'note' && c.body.to === E);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].body.notice, undefined, '父会话派的那一轮是普通汇报');
  assert.equal(notes[0].body.text, 'FIRST');
  assert.deepEqual(
    { notice: notes[1].body.notice, driver: notes[1].body.driver, text: notes[1].body.text, call: notes[1].body.call, from: notes[1].body.from },
    { notice: true, driver: 'user', text: 'USER CHAT', call: k.callId, from: k.id },
  );

  // ③ 反方向：dimensio 子会话（父会话是 Claude）的用户插手通报经 /agent/family/send 进来 → Claude 父会话的收件箱里一条安静通报、不唤醒；
  //   同一个子会话只留最新一条
  const notice = (text) => F.deliverFromForeign(ctx, { kind: 'admin', user: null }, { from: D, to: A, kind: 'note', text, status: 'done', notice: true, driver: 'user' });
  assert.equal((await notice('user chat 1')).ok, true);
  assert.equal((await notice('user chat 2')).ok, true);
  const box = F._inbox(ctx.key, A).filter((i) => i.notice);
  assert.equal(box.length, 1);
  assert.deepEqual({ text: box[0].text, quiet: box[0].quiet, driver: box[0].driver, fromAgent: box[0].fromAgent }, { text: 'user chat 2', quiet: true, driver: 'user', fromAgent: 'dimensio' });
});
