// 会话操作的真进程集成测（BRIDGE_CODEX_IT=1 才跑）：号池里一个假号（假 Responses 接口），经 runCodexChat 跑真轮，
// 再调 threads/ops.mjs 的各个操作。不碰本机 ~/.codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from '../pool/accounts.mjs';
import { createHome } from '../pool/homes.mjs';
import { _setHostFactoryForTest, _resetHostsForTest, hostOf } from '../pool/hosts.mjs';
import { getAppServer, removeAppServer } from '../runtime/instances.mjs';
import { startMockResponses, writeMockConfig, MOCK_ENV, mockText } from '../testing/mock-responses.mjs';
import { runCodexChat } from '../agents/codex.mjs';
import { getGens } from '@bridge/core/runtime/gen.mjs';
import * as codexHist from '../codex-history.mjs';
import * as ops from './ops.mjs';
import { forgetOwner } from '../agents/codex/adopt.mjs';

const skip = process.env.BRIDGE_CODEX_IT === '1' ? false : '需要 BRIDGE_CODEX_IT=1 与本机 Codex';
const ACC = 'cx-ops-it';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeRes() {
  const res = new EventEmitter();
  res.events = [];
  res.writableEnded = false;
  res.writeHead = (code) => { res.statusCode = code; };
  res.write = (chunk) => { for (const line of String(chunk).split('\n')) if (line.startsWith('data: ')) res.events.push(JSON.parse(line.slice(6))); };
  res.end = (body) => { res.writableEnded = true; if (body) res.body = body; };
  return res;
}

async function setup(t, script) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-ops-it-'));
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _setHostFactoryForTest((account) => getAppServer(account.id, { home: account.home, inherit: 'pool', env: MOCK_ENV, label: account.label }));
  const mock = await startMockResponses({ script });
  const home = createHome(ACC);
  writeMockConfig(home, { baseUrl: mock.baseUrl });
  writeFileSync(path.join(home, 'auth.json'), '{}');
  accounts.upsertAccount({ id: ACC, label: ACC, kind: 'chatgpt', home });
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const ctx = { kind: 'admin', key: 'admin-ops-it', shell: false, cwd: work, codexHist: path.join(dir, 'hist') };
  t.after(async () => {
    try { getAppServer(ACC).killSync(); } catch {}
    await removeAppServer(ACC, { graceful: false });
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    await mock.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const chat = async (message, sessionId) => {
    const res = fakeRes();
    await runCodexChat({}, res, {
      message, sessionId, codexModel: 'mock-model', codexEffort: 'medium', codexAccount: ACC,
      codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx,
    });
    const done = res.events.find((e) => e.type === 'done');
    assert.ok(done, '这一轮应完成：' + JSON.stringify(res.events.filter((e) => e.type === 'error')) + (res.body || ''));
    return { res, sessionId: done.sessionId };
  };
  return { dir, mock, ctx, chat, work };
}

const inputOf = (body) => JSON.stringify(body?.input || []);
const userTexts = (body) => (body?.input || []).filter((i) => i?.role === 'user').map((i) => JSON.stringify(i.content)).join('|');

test('历史分页（含进程重启后冷读）、改名、分叉、回退', { skip, timeout: 240_000 }, async (t) => {
  const { mock, ctx, chat } = await setup(t, (body, n) => ({ items: [mockText('答 ' + n)] }));
  const { sessionId: sid } = await chat('第一句');
  let page = await ops.listTurns(ctx, { session: sid, sort: 'asc' });
  assert.equal(page.turns.length, 1);

  hostOf(ACC).killSync();
  page = await ops.listTurns(ctx, { session: sid, sort: 'asc' });
  assert.equal(page.turns.length, 1, '进程重启后也能读历史');

  await ops.rename(ctx, { session: sid, name: '  新名字 ' });
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === sid).title, '新名字');

  const f = await ops.fork(ctx, { session: sid });
  assert.notEqual(f.sessionId, sid);
  assert.equal(codexHist.readThreadMeta(f.sessionId, ctx.codexHist).parentId, sid);
  assert.equal(codexHist.loadConversation(f.sessionId, ctx.codexHist).messages.length, 2, '整段分叉带上会话列表里的轮次');
  await chat('分叉里的话', f.sessionId);
  assert.match(inputOf(mock.posts().at(-1).body), /第一句/);

  await chat('第二句', sid);
  page = await ops.listTurns(ctx, { session: sid, sort: 'asc' });
  assert.equal(page.turns.length, 2);
  const r = await ops.revert(ctx, { session: sid, beforeTurnId: page.turns[1].id });
  assert.equal(r.keptTurns, 1);
  assert.equal(codexHist.loadConversation(sid, ctx.codexHist).messages.length, 2);
  await chat('第三句', sid);
  const last = userTexts(mock.posts().at(-1).body);
  assert.match(last, /第一句/);
  assert.doesNotMatch(last, /第二句/, '回退掉的那一轮不再进上下文');
});

test('插话进当前轮；排队消息在空闲时开跑并被认领成一轮；压缩；归档', { skip, timeout: 240_000 }, async (t) => {
  let slowOnce = true;
  const { mock, ctx, chat } = await setup(t, (body, n) => {
    if (slowOnce && /慢一点/.test(inputOf(body))) { slowOnce = false; return { items: [mockText('慢答')], delayMs: 2500 }; }
    return { items: [mockText('答 ' + n)] };
  });
  const { sessionId: sid } = await chat('开头');

  // 插话：在跑的时候 steer
  const pending = chat('慢一点', sid);
  for (let i = 0; i < 100 && !hostOf(ACC).activeTurnId(sid); i++) await sleep(50);
  const s = await ops.steer(ctx, { session: sid, text: '插一句话' });
  assert.ok(s.turnId);
  await pending;
  assert.ok(mock.posts().some((p) => /插一句话/.test(inputOf(p.body))), '插话应进到这一轮后续的请求里');
  await assert.rejects(ops.steer(ctx, { session: sid, text: 'x' }), /没有在跑/);

  // 排队：空闲时加进去就开跑，那一轮由认领者接住、落 sidecar。先忘掉线程主人（= bridge 重启过）：排队那一步自己会登记
  forgetOwner(sid);
  const before = codexHist.loadConversation(sid, ctx.codexHist).messages.length;
  await ops.queueAdd(ctx, { session: sid, text: '排队的话' });
  for (let i = 0; i < 200; i++) {
    if (codexHist.loadConversation(sid, ctx.codexHist).messages.length > before) break;
    await sleep(50);
  }
  const msgs = codexHist.loadConversation(sid, ctx.codexHist).messages;
  assert.equal(msgs.length, before + 2, '认领的那一轮落进 sidecar');
  assert.equal(msgs.at(-2).text, '排队的话');
  assert.ok(getGens('codex:' + ctx.key).some((g) => g.source === 'codex' && g.sessionId === sid), '认领的轮进 gen 表（设备能 attach）');

  const beforeCompact = codexHist.loadConversation(sid, ctx.codexHist).messages.length;
  await ops.compact(ctx, { session: sid });
  // 压缩那一轮被认领，但它没有用户消息也没有正文：不落 sidecar、不按失败报
  for (let i = 0; i < 100 && getGens('codex:' + ctx.key).some((g) => g.sessionId === sid && !g.done); i++) await sleep(50);
  await sleep(300);
  assert.equal(codexHist.loadConversation(sid, ctx.codexHist).messages.length, beforeCompact);
  const compactRun = getGens('codex:' + ctx.key).filter((g) => g.sessionId === sid && g.source === 'codex').at(-1);
  assert.ok(compactRun?.events.some((e) => e.type === 'done'), '压缩那一轮按完成收：' + JSON.stringify(compactRun?.events.map((e) => e.type)));
  await ops.archive(ctx, { session: sid });
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === sid).archived, true);
  await ops.archive(ctx, { session: sid, archived: false });
  assert.equal(codexHist.listConversations(ctx.codexHist).find((c) => c.id === sid).archived, false);
});
