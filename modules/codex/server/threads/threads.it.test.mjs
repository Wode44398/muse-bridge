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
import { codexChatEntry } from '../agents/codex/chat-entry.mjs';
import { runCodexChat } from '../agents/codex.mjs';
import { getGens } from '@bridge/core/runtime/gen.mjs';
import { busTap } from '@bridge/core/runtime/bus.mjs';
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
  // 主机记忆策略会额外启动 local，使用独立临时目录并在删除夹具前释放它。
  const local = createHome('cx-ops-local');
  getAppServer('local', { home:local, inherit:'pool', env:MOCK_ENV });
  writeMockConfig(local, { baseUrl: mock.baseUrl });
  writeMockConfig(home, { baseUrl: mock.baseUrl });
  writeFileSync(path.join(home, 'auth.json'), '{}');
  accounts.upsertAccount({ id: ACC, label: ACC, kind: 'chatgpt', home });
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const ctx = { kind: 'admin', key: 'admin-ops-it', shell: false, cwd: work, codexHist: path.join(dir, 'hist') };
  t.after(async () => {
    try { getAppServer(ACC).killSync(); } catch {}
    await removeAppServer(ACC, { graceful: false });
    await removeAppServer('local', { graceful: false });
    _setHostFactoryForTest(null);
    _resetHostsForTest();
    await mock.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const chat = async (message, sessionId, expected = 'done') => {
    const res = fakeRes();
    await runCodexChat({}, res, {
      message, sessionId, codexModel: 'mock-model', codexEffort: 'medium', codexAccount: ACC,
      codexProject: { id: 'p1', name: 'p', path: work }, attachments: [], attachmentMeta: [], ctx,
    });
    const done = res.events.find((e) => e.type === expected);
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

test('纯图片插话经真实 Codex 进入模型输入和历史', { skip, timeout: 90_000 }, async (t) => {
  const { mock, ctx, chat, work } = await setup(t, (body, n) => ({ items: [mockText('答 ' + n)], delayMs: /慢一点/.test(inputOf(body)) ? 2000 : 0 }));
  const img = path.join(work, 'steer.png');
  writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  const { sessionId: session } = await chat('开头');
  const pending = chat('慢一点', session);
  for (let i = 0; i < 100 && !mock.posts().some(p => /慢一点/.test(inputOf(p.body))); i++) await sleep(50);
  try {
    await assert.rejects(ops.steer(ctx, { session, text: '不能仅发送这段文字', attachments: [img, img + '.missing'] }), /附件不存在/);
    const queued = await ops.queueAdd(ctx, { session, attachments: [img] }, { human: true });
    const id = queued.result.queuedSubmission.id;
    await ops.queueUpdate(ctx, { session, id, text: '看图', attachments: [img] }, { human: true });
    const q = (await ops.queueList(ctx, { session })).queue.find(x => x.id === id);
    assert.ok(q.input.some(c => c.type === 'localImage' && c.path === img));
    assert.equal(q.input[0].text, '看图');
    const { recalled } = await ops.queueDelete(ctx, { session, id, recall: true });
    assert.equal(recalled.text, '看图');
    assert.equal(recalled.attachments[0].path, img);
    await ops.steer(ctx, { session, attachments: [img], clientId: 'image-only' });
    await ops.steer(ctx, { session, text: '看这两张', attachments: [img, img], clientId: 'two-images' });
  } finally { await pending; }
  hostOf(ACC).killSync();
  const page = await ops.listTurns(ctx, { session, sort: 'asc' });
  const messages = page.turns.at(-1).items.filter(x => x.type === 'userMessage');
  const item = messages.find(x => x.clientId === 'image-only');
  const mixed = messages.find(x => x.clientId === 'two-images');
  assert.equal(mixed.content.filter(c => c.type === 'localImage').length, 2);
  assert.ok(mixed.content.some(c => c.text === '看这两张'));
  assert.equal(item.clientId, 'image-only');
  assert.ok(mock.posts().some(p => /input_image/.test(userTexts(p.body))));
  assert.ok(item.content.some(c => c.type === 'localImage' && c.path === img));

  const before = codexHist.loadConversation(session, ctx.codexHist).messages.length;
  await ops.queueAdd(ctx, { session, attachments: [img] }, { human: true });
  for (let i = 0; i < 250 && codexHist.loadConversation(session, ctx.codexHist).messages.length === before; i++) await sleep(50);
  const user = codexHist.loadConversation(session, ctx.codexHist).messages.at(-2);
  assert.equal(user.attachments[0]?.path, img);
  assert.equal(user.text, '');
  const latest = await ops.listTurns(ctx, { session, sort: 'asc' });
  const queuedUser = latest.turns.at(-1).items.find(x => x.type === 'userMessage');
  assert.ok(queuedUser.content.some(c => c.type === 'localImage' && c.path === img));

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

test('发送时机：撤回、择机插入和立即中断', { skip, timeout: 90_000 }, async (t) => {
  const { ctx, chat, mock } = await setup(t, body => {
    const last = (body.input || []).filter(x => x.role === 'user').at(-1);
    return { items: [mockText('收到')], delayMs: /等步骤|等中断/.test(JSON.stringify(last)) ? 3000 : 0 };
  });
  const { sessionId: session } = await chat('开头');
  const add = (delivery, text) => ops.queueAdd(ctx, { session, delivery, text }, { human: true });
  const list = async () => (await ops.queueList(ctx, { session })).queue;
  const waitInput = async (txt) => {
    for (let i = 0; i < 200; i++) {
      if (mock.posts().some(p => userTexts(p.body).includes(txt))) return;
      await sleep(50);
    }
    assert.fail('模型未收到 ' + txt);
  };
  const first = chat('等步骤', session);
  await waitInput('等步骤');
  for (const mode of ['step', 'queue']) {
    const q = (await add(mode, '要撤回' + mode)).result.queuedSubmission;
    assert.equal((await list()).length, 1);
    const { recalled } = await ops.queueDelete(ctx, { session, id: q.id, recall: true });
    assert.equal(recalled.text, '要撤回' + mode);
    assert.equal(recalled.delivery || 'queue', mode);
    assert.equal((await list()).length, 0);
    await assert.rejects(ops.queueDelete(ctx, { session, id: q.id }));
  }
  await add('step', '插在步骤中');
  assert.equal((await list())[0].delivery, 'step');
  await first;
  await waitInput('插在步骤中');
  assert.ok(!mock.posts().some(p => userTexts(p.body).includes('要撤回')));
  const page = await ops.listTurns(ctx, { session, sort: 'asc' });
  assert.ok(page.turns[1].items.some(i => i.type === 'userMessage' && i.content.some(c => c.text === '插在步骤中')), '应在同一轮插入');
  const second = chat('等中断', session, 'interrupted');
  await waitInput('等中断');
  await add('queue', '先排队但后发送');
  const r = await add('interrupt', '中断后这句优先');
  assert.ok(!r.warning, r.warning);
  await second;
  await waitInput('中断后这句优先');
  await waitInput('先排队但后发送');
  const index = txt => mock.posts().findIndex(p => userTexts(p.body).includes(txt));
  assert.ok(index('中断后这句优先') < index('先排队但后发送'));
  assert.equal((await list()).length, 0);
  for (let i = 0; i < 100 && hostOf(ACC).activeTurnId(session); i++) await sleep(50);
});

test('插话被收下、还没进模型这一轮就被打断：放回队列，不丢也不自己开跑', { skip, timeout: 90_000 }, async (t) => {
  const { ctx, chat, mock } = await setup(t, (body) => ({ items: [mockText('收到')], delayMs: /慢一点/.test(JSON.stringify((body.input || []).filter((x) => x.role === 'user').at(-1))) ? 3000 : 0 }));
  const { sessionId: session } = await chat('开头');
  const pending = chat('慢一点', session, 'interrupted');
  for (let i = 0; i < 200 && !mock.posts().some((p) => userTexts(p.body).includes('慢一点')); i++) await sleep(25);
  const turnId = hostOf(ACC).activeTurnId(session);
  const bus = [];
  t.after(busTap((key, ev) => { if (key === ctx.key && ev.type === 'codex.queue') bus.push(ev); }));
  await ops.steer(ctx, { session, text: '别丢了我', clientId: 'keep-me' }, { human: true });
  await hostOf(ACC).request('turn/interrupt', { threadId: session, turnId });
  const { res } = await pending;
  const kinds = res.events.filter((e) => e.id === 'keep-me').map((e) => e.type);
  assert.deepEqual(kinds, ['steer', 'steer-returned'], '气泡要在这一轮终态之前撤掉');
  let queue = [];
  for (let i = 0; i < 100 && !queue.length; i++) { queue = (await ops.queueList(ctx, { session })).queue; await sleep(50); }
  assert.deepEqual(queue.map((q) => q.input[0].text), ['别丢了我']);
  assert.equal(bus[0]?.steerId, 'keep-me', '断开了流的那台设备靠总线撤气泡');
  await sleep(800);
  assert.ok(!mock.posts().some((p) => userTexts(p.body).includes('别丢了我')), '用户停下之后不许自己开跑');
  await chat('继续', session);
  for (let i = 0; i < 200 && !mock.posts().some((p) => userTexts(p.body).includes('别丢了我')); i++) await sleep(50);
  assert.ok(mock.posts().some((p) => userTexts(p.body).includes('别丢了我')), '下一轮跑完后发出去');
  for (let i = 0; i < 100 && getGens('codex:' + ctx.key).some((g) => !g.done); i++) await sleep(50);

  // 进程没了：不许为了放回去把它重新拉起来，把原话交还给用户
  const again = chat('慢一点', session, 'error');
  for (let i = 0; i < 200 && !hostOf(ACC).activeTurnId(session); i++) await sleep(25);
  await ops.steer(ctx, { session, text: '进程没了', clientId: 'gone' }, { human: true });
  hostOf(ACC).killSync();
  await again;
  for (let i = 0; i < 40 && !bus.some((e) => e.steerId === 'gone'); i++) await sleep(50);
  assert.equal(bus.find((e) => e.steerId === 'gone')?.text, '进程没了');
  assert.equal(hostOf(ACC).proc, null);
});

test('无项目首发、冷启动续聊和分叉保持工作目录', { skip, timeout: 90000 }, async t => {
  const { ctx, dir } = await setup(t, () => ({ items: [mockText('收到')] }));
  t.mock.method(os, 'homedir', () => dir);
  const send = async (sessionId) => {
    const res = fakeRes();
    await codexChatEntry({},res,{ ctx, sessionId, parsed:{ codexAccount:ACC, codexModel:'mock-model' },
      message:'核对目录', attachments:() => [] });
    assert.ok(res.events.some(e => e.type === 'done'), JSON.stringify(res.events.filter(e => e.type === 'error')));
    return res.events.find(e => e.type === 'session');
  };
  const first = await send();
  assert.ok(first.workspacePath.startsWith(path.join(dir,'Documents','Codex') + path.sep));
  hostOf(ACC).killSync();
  const second = await send(first.sessionId);
  assert.equal(second.sessionId,first.sessionId);
  assert.equal(second.workspacePath,first.workspacePath);
  const child = await ops.fork(ctx,{ session:first.sessionId });
  assert.equal(ops.threadOf(ctx,child.sessionId).cwd,first.workspacePath);
  assert.equal((await send(child.sessionId)).workspacePath,first.workspacePath);
});
