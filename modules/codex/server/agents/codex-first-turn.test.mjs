import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCodexChat } from './codex.mjs';
import { getAppServer } from '../runtime/instances.mjs';
import * as codexHist from '../codex-history.mjs';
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

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-first-turn-'));
  // 号池注册表与会话归属台账放进临时目录（默认在数据根下）
  _setRegistryFileForTest(path.join(dir, 'pool', 'accounts.json'));
  _resetOwnershipForTest();
  // 同一个身份：归属按台账记的属主判，换了身份就不是他的会话
  const ctx = { key: 'first-turn-' + Math.random().toString(16).slice(2), codexHist: path.join(dir, 'hist'), kind: 'admin', shell: false, cwd: dir };
  const server = getAppServer('local');
  const calls = [];
  // 编排在目录没拉到时会先起进程拉模型目录：测试里不许起真进程（会碰本机 ~/.codex）
  server.ensureStarted = async () => {};
  t.after(() => {
    delete server.runTurn; // 回到原型上的真实实现
    delete server.ensureStarted;
    rmSync(dir, { recursive: true, force: true });
  });
  const chat = (behaviour, sessionId) => {
    server.runTurn = async (options) => { calls.push(options); return behaviour(options); };
    const res = fakeRes();
    return runCodexChat({}, res, {
      message: '你好', sessionId, codexModel: 'gpt-test', codexEffort: 'medium',
      codexProject: { id: 'p1', name: '项目', path: dir }, attachments: [], attachmentMeta: [], ctx,
    }).then(() => res);
  };
  return { dir: ctx.codexHist, calls, chat };
}

const THREAD = '0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001';

test('首轮失败且没有正文：仍落 sidecar（失败说明），下一条消息续同一线程', async (t) => {
  const { dir, calls, chat } = setup(t);
  const first = await chat((o) => {
    o.onSession(THREAD);
    return { text: '', threadId: THREAD, status: 'failed', isError: true, errorMsg: 'usage limit reached', usage: null };
  });
  assert.ok(first.events.some((e) => e.type === 'session' && e.sessionId === THREAD));
  assert.ok(first.events.some((e) => e.type === 'error'));
  assert.equal(codexHist.owns(THREAD, dir), true);
  const saved = codexHist.loadConversation(THREAD, dir);
  assert.equal(saved.messages.at(-1).role, 'assistant');
  assert.match(saved.messages.at(-1).text, /任务失败：usage limit reached/);

  await chat(() => ({ text: '好的', threadId: THREAD, status: 'completed', isError: false, errorMsg: '', usage: null }), THREAD);
  assert.equal(calls[1].threadId, THREAD, '第二条消息应恢复首轮的线程');
});

test('拿到 thread id 之后调用抛错：同样落 sidecar，可续', async (t) => {
  const { dir, calls, chat } = setup(t);
  await chat((o) => { o.onSession(THREAD); throw new Error('transport closed'); });
  assert.equal(codexHist.owns(THREAD, dir), true);
  await chat(() => ({ text: 'ok', threadId: THREAD, status: 'completed', isError: false, errorMsg: '', usage: null }), THREAD);
  assert.equal(calls[1].threadId, THREAD);
});

test('连 thread id 都没拿到就失败：不落 sidecar（无处可落）', async (t) => {
  const { dir, chat } = setup(t);
  await chat(() => ({ text: '', threadId: null, status: 'failed', isError: true, errorMsg: 'spawn ENOENT', usage: null }));
  assert.deepEqual(codexHist.listConversations(dir), []);
});

test('首轮一拿到 thread id 就占位 sidecar：轮还没结束（bridge 中途重启）也能续上同一线程', async (t) => {
  const { dir, calls, chat } = setup(t);
  let midTurn = null;
  await chat((o) => {
    o.onSession(THREAD);
    midTurn = { owns: codexHist.owns(THREAD, dir), saved: codexHist.loadConversation(THREAD, dir), list: codexHist.listConversations(dir) };
    return { text: '答复', threadId: THREAD, status: 'completed', isError: false, errorMsg: '', usage: null };
  });
  assert.equal(midTurn.owns, true, '轮进行中就应已落 sidecar');
  assert.equal(midTurn.saved.projectId, 'p1');
  assert.deepEqual(midTurn.saved.messages, []);
  assert.equal(midTurn.list.length, 1);
  assert.equal(midTurn.list[0].title, '你好');
  // 轮末照常补正文，占位不重复成轮
  const saved = codexHist.loadConversation(THREAD, dir);
  assert.deepEqual(saved.messages.map((m) => [m.role, m.text]), [['user', '你好'], ['assistant', '答复']]);
  await chat(() => ({ text: 'ok', threadId: THREAD, status: 'completed', isError: false, errorMsg: '', usage: null }), THREAD);
  assert.equal(calls[1].threadId, THREAD);
  assert.equal(codexHist.loadConversation(THREAD, dir).messages.length, 4);
});
