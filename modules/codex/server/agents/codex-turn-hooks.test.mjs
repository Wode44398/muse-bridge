// 轮边界回调补漏（协作第 3 期 S0-a）：崩溃的轮、被认领的轮（Codex 自己续跑）都要触发收工回调，且只一次；
// 认领的轮也触发开工回调，按「不是真人发话」处理（relay = true）。
// 发消息那条路沿用 codex-first-turn.test.mjs 的做法（本机 app-server 实例的 runTurn 打桩，不起进程）；
// 认领那条路用一个只有 adoptTurn 的假 app-server 对象。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCodexChat } from './codex.mjs';
import { installAdopter, rememberOwner, forgetOwner } from './codex/adopt.mjs';
import { onCodexTurnStart, onCodexTurnEnd } from '../tools/turn-hooks.mjs';
import { getAppServer } from '../runtime/instances.mjs';
import { _setRegistryFileForTest } from '../pool/accounts.mjs';
import { _resetOwnershipForTest } from '../ownership.mjs';

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = () => {};
  res.write = (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6)));
  };
  res.end = () => { res.writableEnded = true; };
  return res;
}

// 只记这个测试身份的回调（别的组登记的钩子照常跑，不管）
function recordHooks(t, ctxKey) {
  const starts = [];
  const ends = [];
  const offS = onCodexTurnStart((ctx, gen, info) => { if (ctx?.key === ctxKey) starts.push({ gen, info }); });
  const offE = onCodexTurnEnd((ctx, gen, info) => { if (ctx?.key === ctxKey) ends.push({ gen, info }); });
  t.after(() => { offS(); offE(); });
  return { starts, ends };
}

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-turn-hooks-'));
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  const ctx = { key: 'turn-hooks-' + Math.random().toString(16).slice(2), codexHist: path.join(dir, 'hist'), kind: 'admin', shell: false, cwd: dir, uploads: path.join(dir, 'up') };
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { dir, ctx, hooks: recordHooks(t, ctx.key) };
}

const THREAD = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0101';

function chatWith(t, ctx, behaviour) {
  const server = getAppServer('local');
  server.ensureStarted = async () => {};
  server.runTurn = async (o) => behaviour(o);
  t.after(() => { delete server.runTurn; delete server.ensureStarted; });
  const res = fakeRes();
  return runCodexChat({}, res, {
    message: '你好', sessionId: null, codexModel: 'gpt-test', codexEffort: 'medium',
    codexProject: { id: 'p1', name: '项目', path: ctx.cwd }, attachments: [], attachmentMeta: [], ctx,
  }).then(() => res);
}

test('正常收尾：收工回调恰好一次（回归）', async (t) => {
  const { ctx, hooks } = setup(t);
  await chatWith(t, ctx, (o) => { o.onSession(THREAD); return { text: '好的', threadId: THREAD, status: 'completed', isError: false, errorMsg: '', usage: null }; });
  assert.equal(hooks.starts.length, 1);
  assert.equal(hooks.starts[0].info.relay, false, '用户发的轮不算转来的');
  assert.equal(hooks.ends.length, 1);
  assert.deepEqual(hooks.ends[0].info, { text: '好的', status: 'completed' });
});

test('崩溃的轮（收尾途中抛错）：也触发收工回调，status=failed，只一次', async (t) => {
  const { ctx, hooks } = setup(t);
  // runTurn 回 null：编排在收尾时读字段抛 TypeError，走 finishCrashed 那一支
  const res = await chatWith(t, ctx, (o) => { o.onSession(THREAD); return null; });
  assert.ok(res.events.some((e) => e.type === 'error'), '崩溃分支照常发 error 事件');
  assert.equal(hooks.starts.length, 1);
  assert.equal(hooks.ends.length, 1, '收工回调只调一次');
  assert.deepEqual(hooks.ends[0].info, { text: '', status: 'failed' });
  assert.equal(hooks.ends[0].gen, hooks.starts[0].gen);
});

// 假 app-server：只有认领用到的 adoptTurn；回调由测试手动推
function fakeServer(result) {
  const server = { adopted: [] };
  server.adoptTurn = (threadId, turnId, handlers) => { server.adopted.push({ threadId, turnId, handlers }); return result; };
  installAdopter(server);
  return server;
}

const waitFor = async (pred, ms = 3000) => {
  const until = Date.now() + ms;
  while (!pred()) { if (Date.now() > until) throw new Error('等待超时'); await new Promise((r) => setTimeout(r, 10)); }
};

test('被认领的轮：开工（按非真人发话）与收工回调各一次，收工带最终回答', async (t) => {
  const { ctx, hooks } = setup(t);
  const tid = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0202';
  rememberOwner(tid, { ctx, histDir: ctx.codexHist, project: { id: 'p1', name: '项目' }, cwd: ctx.cwd, approvalPolicy: 'never', sandbox: 'read-only', accountId: 'local', home: ctx.cwd });
  t.after(() => forgetOwner(tid));
  let finish;
  const server = fakeServer(new Promise((r) => { finish = r; }));
  server.onUnsolicitedTurn(tid, { id: 'turn-1' });
  await waitFor(() => hooks.starts.length === 1);
  const gen = hooks.starts[0].gen;
  assert.equal(gen.sessionId, tid);
  assert.deepEqual(gen.family, { origin: { kind: 'auto' } });
  assert.equal(hooks.starts[0].info.relay, true, '认领的轮不算真人发话');
  assert.equal(hooks.ends.length, 0, '轮没结束前不收工');
  server.adopted[0].handlers.onNotification('item/completed', { item: { type: 'userMessage', content: [{ type: 'text', text: '排队的那条' }] } });
  finish({ text: '续跑完成', status: 'completed', isError: false, errorMsg: '', usage: null });
  await waitFor(() => hooks.ends.length === 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(hooks.ends.length, 1);
  assert.equal(hooks.ends[0].gen, gen);
  assert.deepEqual(hooks.ends[0].info, { text: '续跑完成', status: 'completed' });
});

test('被认领的轮中途出错：收工回调 status=failed，只一次', async (t) => {
  const { ctx, hooks } = setup(t);
  const tid = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0303';
  rememberOwner(tid, { ctx, histDir: ctx.codexHist, project: null, cwd: ctx.cwd, approvalPolicy: 'never', sandbox: 'read-only', accountId: 'local', home: ctx.cwd });
  t.after(() => forgetOwner(tid));
  const server = fakeServer(Promise.reject(new Error('进程退出')));
  server.onUnsolicitedTurn(tid, { id: 'turn-2' });
  await waitFor(() => hooks.ends.length === 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(hooks.starts.length, 1);
  assert.equal(hooks.ends.length, 1);
  assert.deepEqual(hooks.ends[0].info, { text: '', status: 'failed' });
});
