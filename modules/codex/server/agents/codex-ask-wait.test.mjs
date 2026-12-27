// 异步提问停下来等回答：对外始终是同一轮，答复在同一条线程上续一轮；关掉开关就照旧边问边做。
// 发消息那条路给本机 app-server 实例的 runTurn 打桩，不起进程；真进程的往返见 agents/codex-ask-wait.it.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pendingQuestions, sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { runCodexChat } from './codex.mjs';
import { askWait } from './codex/ask-wait.mjs';
import { ASK_NOTE, askReplyText, isAskReply } from './codex/ask-text.mjs';
import { getAppServer } from '../runtime/instances.mjs';
import { _setRegistryFileForTest, setPoolSettings } from '../pool/accounts.mjs';
import { _resetOwnershipForTest } from '../ownership.mjs';
import * as codexHist from '../codex-history.mjs';
import * as ops from '../threads/ops.mjs';
import { ASK_NOTE as WEB_NOTE, askReplyOf } from '../../../../web/src/lib/codex/ask-reply.js';

const THREAD = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0202';
const Q1 = { title: '用哪种方案？', options: ['A', 'B'] };
const Q2 = { title: '叫什么名字？' };

async function until(check, what) {
  const end = Date.now() + 5000;
  while (Date.now() < end) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('等不到：' + what);
}

/** turns：每次 runTurn 依次用的剧本 (o, emit) => result。 */
function start(t, turns, { behavior = {}, attachments = [] } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-ask-wait-'));
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  setPoolSettings({ behavior });
  const ctx = { key: 'ask-wait-' + Math.random().toString(16).slice(2), codexHist: path.join(dir, 'hist'), kind: 'admin', shell: false, cwd: dir, uploads: path.join(dir, 'up') };
  const server = getAppServer('local');
  const calls = [];
  const paused = [];
  server.ensureStarted = async () => {};
  server.pauseTurn = (id) => paused.push(id);
  server.runTurn = async (o) => {
    const n = calls.push(o);
    o.onSession(THREAD);
    o.onTurnStarted('turn-' + n);
    return { threadId: THREAD, text: '', isError: false, errorMsg: '', usage: null, ...await turns[n - 1](o) };
  };
  t.after(() => {
    for (const k of ['runTurn', 'ensureStarted', 'pauseTurn']) delete server[k];
    server.holds.clear();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const events = [];
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false, writeHead() {}, end() { this.writableEnded = true; },
    write(chunk) { for (const l of String(chunk).split('\n')) if (l.startsWith('data: ')) events.push(JSON.parse(l.slice(6))); },
  });
  let gen;
  const done = runCodexChat({}, res, {
    message: '你好', sessionId: null, codexModel: 'gpt-test', codexEffort: 'medium', onGen: (g) => { gen = g; },
    codexProject: { id: 'p1', name: '项目', path: dir }, attachments, attachmentMeta: [], ctx,
  });
  const of = (type) => events.filter((e) => e.type === type);
  const card = (n) => until(() => of('question')[n - 1] && pendingQuestions.get(of('question')[n - 1].qid), `第 ${n} 张卡`);
  return { ctx, server, calls, paused, of, card, done, gen: () => gen, reply: async (n, value) => (await card(n)).settle(value) };
}

const question = (o, id, ...questions) => {
  const item = { type: 'agentMessage', id, phase: 'final_answer', delivery: 'async', text: '正文', questions };
  o.onNotification('item/completed', { threadId: THREAD, turnId: 'x', item });
  o.onMidMessage('正文', { itemId: id, delivery: 'async', questions });
};
const usage = (o) => o.onNotification('thread/tokenUsage/updated', { threadId: THREAD, tokenUsage: {} });
const diff = (o, text) => o.onNotification('turn/diff/updated', { threadId: THREAD, diff: text });
const asks = (...q) => (o) => { question(o, 'ask', ...q); usage(o); return { status: 'interrupted', text: '正文' }; };
const says = (text) => () => ({ status: 'completed', text });

test('停下来等：弹提问卡、不发中途正文；答完在同一线程续一轮，侧车只有一条且编号认第一段', async (t) => {
  const s = start(t, [
    (o) => { diff(o, 'diff --git a/x b/x\n+1'); return asks(Q1, Q2)(o); },
    (o) => { diff(o, 'diff --git a/y b/y\n+2'); return says('做完了')(); },
  ]);
  await s.card(1);
  assert.deepEqual(s.paused, [THREAD]);
  assert.ok(s.server.holds.has(THREAD), '等的时候线程仍算占着');
  assert.equal(sessionQuestions.has(THREAD), true, '待回答点亮着');
  assert.equal(s.gen().done, false);
  const q = s.of('question')[0].questions;
  assert.deepEqual(q.map((x) => [x.question, x.options.map((o) => o.label)]), [['用哪种方案？', ['A', 'B']], ['叫什么名字？', []]]);
  assert.equal(s.of('mid-message').length, 0);

  await s.reply(1, { answers: [{ selected: ['B'], custom: '加缓存' }, { custom: '小桥' }] });
  await s.done;
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].threadId, THREAD);
  assert.ok(isAskReply(s.calls[1].message));
  assert.match(s.calls[1].message, /问：用哪种方案？\n答：B（补充：加缓存）\n\n问：叫什么名字？\n答：小桥/);
  assert.deepEqual(s.of('turn').map((e) => [e.turnId, !!e.resumed]), [['turn-1', false], ['turn-2', true]]);
  assert.equal(s.of('diff').at(-1).diff, 'diff --git a/x b/x\n+1\ndiff --git a/y b/y\n+2', '两段的改动都在');
  assert.equal(s.of('done').length, 1);
  assert.equal(s.of('interrupted').length, 0);
  assert.equal(s.server.holds.size, 0);
  const msgs = codexHist.loadConversation(THREAD, s.ctx.codexHist, { journal: true }).messages;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1].record.turnId, 'turn-1');
});

test('等一次采样和它带的工具都收工才打断；没报用量的等到模型再开口', async (t) => {
  const s = start(t, [
    (o) => {
      question(o, 'ask', Q1);
      o.onNotification('item/started', { threadId: THREAD, item: { type: 'commandExecution', id: 'c' } });
      assert.equal(s.paused.length, 0);
      o.onNotification('item/started', { threadId: THREAD, item: { type: 'reasoning', id: 'r' } });
      usage(o);
      assert.equal(s.paused.length, 1);
      return { status: 'interrupted' };
    },
    says('好'),
  ]);
  await s.reply(1, { answers: [{ selected: ['A'] }] });
  await s.done;
  assert.equal(s.of('done').length, 1);
});

test('同时来两个提问：一张一张问，合成一条答复；跳过的写明没有作答', async (t) => {
  const s = start(t, [(o) => { question(o, 'a', Q1); question(o, 'b', Q2); usage(o); return { status: 'interrupted' }; }, says('好')]);
  await s.card(1);
  assert.equal(s.of('question').length, 1);
  await s.reply(1, { answers: [{ selected: ['A'] }] });
  await s.reply(2, { cancelled: true });
  await s.done;
  assert.equal(s.calls.length, 2);
  assert.match(s.calls[1].message, /答：A[\s\S]*用户没有作答/);
});

test('问完自己收了轮也照样等；续上的那一轮还能再问', async (t) => {
  const s = start(t, [(o) => { question(o, 'a', Q1); return { status: 'completed', text: '正文' }; }, asks(Q2), says('好')]);
  await s.reply(1, { answers: [{ selected: ['A'] }] });
  await s.reply(2, { answers: [{ custom: '小桥' }] });
  await s.done;
  assert.equal(s.calls.length, 3);
  assert.equal(s.of('done')[0].result, '好');
});

test('等的时候点停止：收卡、按停止收尾，不再续', async (t) => {
  const s = start(t, [(o) => { question(o, 'a', Q1); return { status: 'completed', text: '正文' }; }]);
  await s.card(1);
  s.gen().abort.abort();
  await s.done;
  assert.equal(s.calls.length, 1);
  assert.equal(s.of('interrupted').length, 1);
  assert.equal(s.server.holds.size, 0);
  assert.equal(sessionQuestions.has(THREAD), false);
});

test('等的时候这条线程上开了别的轮：提问作废，这一轮让位', async (t) => {
  const s = start(t, [asks(Q1)]);
  await s.card(1);
  s.server.holds.get(THREAD).supersede();
  await s.done;
  assert.equal(s.calls.length, 1);
  assert.equal(s.of('interrupted').length, 1);
});

test('等的时候：不许插话和回退，排队的消息不抢跑', async (t) => {
  const s = start(t, [asks(Q1), says('好')]);
  await s.card(1);
  await assert.rejects(ops.steer(s.ctx, { session: THREAD, text: '嗨' }), { status: 409 });
  await assert.rejects(ops.revert(s.ctx, { session: THREAD, beforeTurnId: 'turn-1' }), { status: 409 });
  await assert.rejects(ops.shell(s.ctx, { session: THREAD, command: 'dir' }), { status: 409 });
  const sent = [];
  s.server.loadedThreads.add(THREAD);
  s.server.request = async (method) => { sent.push(method); return method === 'thread/queue/add' ? { queuedSubmission: { id: 'q1', input: [] } } : { data: [{ id: 'turn-1', status: 'interrupted', items: [] }] }; };
  t.after(() => { delete s.server.request; s.server.loadedThreads.delete(THREAD); });
  await ops.queueAdd(s.ctx, { session: THREAD, text: '下一件事' });
  assert.deepEqual(sent, ['thread/queue/add']);
  assert.equal((await ops.listTurns(s.ctx, { session: THREAD })).turns[0].status, 'inProgress', '历史里那一轮算还在跑');
  await s.reply(1, { answers: [{ selected: ['A'] }] });
  await s.done;
});

test('同一次采样里还有别的卡：等 Codex 停稳了才弹提问', async (t) => {
  let finish;
  const s = start(t, [async (o) => { question(o, 'a', Q1); await new Promise((r) => { finish = r; }); return { status: 'interrupted' }; }, says('好')]);
  await until(() => finish, '第一段在跑');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.of('question').length, 0);
  assert.ok(s.server.holds.has(THREAD));
  finish();
  await s.reply(1, { answers: [{ selected: ['A'] }] });
  await s.done;
});

test('提问还没答就失败了：放开占位，不弹卡', async (t) => {
  const s = start(t, [(o) => { question(o, 'a', Q1); return { status: 'failed', isError: true, errorMsg: '断了' }; }]);
  await s.done;
  assert.equal(s.of('question').length, 0);
  assert.equal(s.of('error').length, 1);
  assert.equal(s.server.holds.size, 0);
});

test('换号：放开旧进程上的占位，换过去还没答就在新进程上重新占、重新停', () => {
  const gen = { abort: new AbortController(), sessionId: THREAD };
  const fake = () => ({ holds: new Map(), paused: 0, pauseTurn() { this.paused++; } });
  const [a, b] = [fake(), fake()];
  const w = askWait({ key: 'x' }, { gen, send() {}, enabled: () => true });
  w.note(a, 'item/completed', { threadId: THREAD, item: { type: 'agentMessage', id: 'q', delivery: 'async', questions: [Q1] } });
  w.note(a, 'thread/tokenUsage/updated', { threadId: THREAD });
  w.release();
  assert.equal(a.holds.size, 0);
  w.started();
  w.note(b, 'turn/started', { threadId: THREAD });
  assert.equal(b.holds.size, 1);
  w.note(b, 'thread/tokenUsage/updated', { threadId: THREAD });
  assert.deepEqual([a.paused, b.paused], [1, 1]);
});

test('从停下来问过的那一轮分叉：带上答复和之后的工作', async (t) => {
  const s = start(t, [says('好')]);
  await s.done;
  const user = (text) => [{ type: 'userMessage', content: [{ type: 'text', text }] }];
  const list = [['a', '一'], ['b', ASK_NOTE + '\n\n问：x\n答：y'], ['c', ASK_NOTE], ['d', '二']].map(([id, text]) => ({ id, items: user(text) })).reverse();
  const forks = [];
  s.server.loadedThreads.add(THREAD);
  s.server.request = async (method, p) => {
    if (method === 'thread/turns/list') return { data: list };
    if (method === 'thread/fork') { forks.push(p.lastTurnId); return { thread: { id: THREAD.replace(/0202$/, '0' + (300 + forks.length)) } }; }
    return {};
  };
  t.after(() => { delete s.server.request; s.server.loadedThreads.clear(); });
  for (const id of ['a', 'd', 'b']) await ops.fork(s.ctx, { session: THREAD, turnId: id });
  assert.deepEqual(forks, ['c', 'd', 'c']);
});

test('开关关掉：不弹卡、不打断，提问照旧作中途消息', async (t) => {
  const s = start(t, [(o) => { question(o, 'a', Q1); usage(o); return { status: 'completed', text: '好' }; }], { behavior: { askWait: false } });
  await s.done;
  assert.equal(s.paused.length, 0);
  assert.equal(s.of('question').length, 0);
  assert.equal(s.of('mid-message').length, 1);
  assert.equal(s.calls.length, 1);
});

test('答复的写法前后端一致', () => {
  assert.equal(WEB_NOTE, ASK_NOTE);
  const questions = [{ question: '一\n二' }, { question: '名字' }];
  const text = askReplyText([{ questions, out: { ans: { answers: [{ selected: ['A'] }, { custom: '多行\n内容' }] }, why: '' } }]);
  assert.deepEqual(askReplyOf(text), { picked: ['A', '多行\n内容'], cancelled: false });
  assert.deepEqual(askReplyOf(askReplyText([{ questions, out: { ans: null, why: 'timeout' } }])), { picked: [], cancelled: true });
  assert.equal(askReplyOf('你好'), null);
});
