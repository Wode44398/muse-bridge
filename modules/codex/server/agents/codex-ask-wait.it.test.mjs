// 异步提问停下来等回答的真进程集成测：临时 CODEX_HOME + 假 Responses 接口 + 真 app-server，走认领那条路（排队消息开出来的轮）。
// 钉住依赖 Codex 行为的几条：打断落在下一次采样之前、排队的消息停住等答完再发、答复接在同一条线程上。
// BRIDGE_CODEX_IT=1 才跑：
//   BRIDGE_CODEX_IT=1 node --import ./src/modules/register.mjs --test modules/codex/server/agents/codex-ask-wait.it.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { pendingQuestions } from '@bridge/core/runtime/questions.mjs';
import { codexInstalled } from '../runtime/binary.mjs';
import { startHarness } from '../testing/app-server-harness.mjs';
import { mockFunctionCall, mockText } from '../testing/mock-responses.mjs';
import { _setRegistryFileForTest } from '../pool/accounts.mjs';
import * as codexHist from '../codex-history.mjs';
import { codexGenKey } from './codex/gen.mjs';
import { installAdopter, rememberOwner } from './codex/adopt.mjs';
import { isAskReply } from './codex/ask-text.mjs';
import { mergeHistory } from '../../../../web/src/lib/codex/turns.js';

const skip = process.env.BRIDGE_CODEX_IT !== '1'
  ? '设 BRIDGE_CODEX_IT=1 才跑（需要本机装有 Codex）'
  : (!codexInstalled() ? '找不到 codex 程序' : false);
const MODEL = 'gpt-ask-test';

async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('等不到：' + what);
}

// 异步提问工具按模型目录下发：拿随程序带的目录里的一个型号改名，补上这个工具
async function useAsyncModel(h) {
  const seed = (await h.client.request('model/list', {})).data?.[0];
  assert.ok(seed, '应有内置型号');
  await h.client.stop();
  const file = path.join(h.root, 'catalog.json');
  const level = [{ effort: 'medium', description: '' }];
  writeFileSync(file, JSON.stringify({ models: [{
    slug: MODEL, display_name: MODEL, description: '', default_reasoning_level: 'medium', supported_reasoning_levels: level,
    shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority: 1, base_instructions: 'test',
    supports_reasoning_summaries: false, support_verbosity: false, truncation_policy: { mode: 'tokens', limit: 10000 },
    supports_parallel_tool_calls: false, context_window: 100000, experimental_supported_tools: ['request_user_input_async'],
  }] }));
  const cfg = path.join(h.home, 'config.toml');
  writeFileSync(cfg, `model_catalog_json = '${file}'\n` + readFileSync(cfg, 'utf8'));
}

// 起一轮排队消息，等到提问卡
async function askedTurn(h, ctx) {
  await useAsyncModel(h);
  h.mock.setScript((body) => ({ items: [JSON.stringify(body.input).includes('先一件')
    ? mockFunctionCall('request_user_input_async', { questions: [{ title: '哪种？', options: ['A', 'B'] }] }, 'call_q') : mockText('在')] }));
  const { threadId } = await h.client.runTurn({ message: '开头', model: MODEL, cwd: h.workDir, sandbox: 'danger-full-access' });
  installAdopter(h.client);
  rememberOwner(threadId, { ctx, histDir: ctx.codexHist, project: null, cwd: h.workDir, approvalPolicy: 'never', sandbox: 'danger-full-access', accountId: 'local', home: h.home });
  await h.client.request('thread/queue/add', { threadId, clientUserMessageId: randomUUID(), input: [{ type: 'text', text: '先一件' }] });
  await h.client.request('thread/queue/start', { threadId }).catch(() => {});
  const gen = await until(() => getLiveGens(codexGenKey(ctx.key))[0], '认领的轮');
  const card = await until(() => gen.events.find((e) => e.type === 'question'), '提问卡');
  return { threadId, gen, card };
}

test('认领的轮：答完续不上时按失败收尾，消息照样落侧车', { skip, timeout: 60_000 }, async () => {
  const h = await startHarness({ model: MODEL });
  const ctx = { kind: 'admin', key: 'ask-it-' + randomUUID().slice(0, 8), codexHist: path.join(h.root, 'hist'), uploads: path.join(h.root, 'up'), cwd: h.workDir };
  _setRegistryFileForTest(path.join(h.root, 'pool', 'accounts.json'));
  try {
    const { threadId, gen, card } = await askedTurn(h, ctx);
    h.client.runTurn = async () => { throw new Error('进程起不来'); };
    pendingQuestions.get(card.qid).settle({ answers: [{ selected: ['B'] }] });
    await until(() => gen.done, '这一轮收尾');
    assert.match(gen.events.find((e) => e.type === 'error')?.message, /进程起不来/);
    assert.equal(codexHist.loadConversation(threadId, ctx.codexHist).messages[0].text, '先一件');
    assert.equal(h.client.holds.size, 0);
  } finally { await h.cleanup(); }
});

test('认领的轮：提问后停下，答完续上；排队的消息等这一轮完了才发', { skip, timeout: 90_000 }, async () => {
  const h = await startHarness({ model: MODEL });
  const ctx = { kind: 'admin', key: 'ask-it-' + randomUUID().slice(0, 8), codexHist: path.join(h.root, 'hist'), uploads: path.join(h.root, 'up'), cwd: h.workDir };
  _setRegistryFileForTest(path.join(h.root, 'pool', 'accounts.json'));
  try {
    await useAsyncModel(h);
    const users = (b) => b.input.filter((x) => x.type === 'message' && x.role === 'user').map((x) => x.content.map((c) => c.text || '').join(''));
    h.mock.setScript((body) => {
      const last = users(body).at(-1);
      if (isAskReply(last)) return { items: [mockText('按 B 做完了')] };
      if (last === '后一件') return { items: [mockText('后一件也好了')] };
      if (last === '先一件') return { items: [
        mockFunctionCall('request_user_input_async', { questions: [{ title: '哪种？', options: ['A', 'B'] }] }, 'call_q'),
        mockFunctionCall('exec_command', { cmd: process.platform === 'win32' ? 'Start-Sleep -Milliseconds 800; Set-Content same.txt ok' : 'sleep 0.8; echo ok > same.txt' }, 'call_c'),
      ] };
      return { items: [mockText('在')] };
    });
    const { threadId } = await h.client.runTurn({ message: '开头', model: MODEL, cwd: h.workDir, sandbox: 'danger-full-access' });
    installAdopter(h.client);
    rememberOwner(threadId, { ctx, histDir: ctx.codexHist, project: null, cwd: h.workDir, approvalPolicy: 'on-request', sandbox: 'read-only', accountId: 'local', home: h.home });
    // 主人那份是排队时记的、可能过时，真正在用的档在侧车里
    codexHist.ensureConversation(threadId, ctx.codexHist, { titleHint: '开头', accountId: 'local' });
    codexHist.updateThreadMeta(threadId, ctx.codexHist, { sandbox: 'danger-full-access', approvalPolicy: 'never' });
    const starts = [];
    const request = h.client.request.bind(h.client);
    h.client.request = (method, params, ms) => { if (method === 'turn/start') starts.push(params); return request(method, params, ms); };
    const add = (text) => h.client.request('thread/queue/add', { threadId, clientUserMessageId: randomUUID(), input: [{ type: 'text', text }] });
    await add('先一件');
    await h.client.request('thread/queue/start', { threadId }).catch(() => {});

    const gen = await until(() => getLiveGens(codexGenKey(ctx.key))[0], '认领的轮');
    await add('后一件');
    const card = await until(() => gen.events.find((e) => e.type === 'question'), '提问卡');
    await until(() => !h.client.activeTurnId(threadId), 'Codex 停下');
    assert.ok(existsSync(path.join(h.workDir, 'same.txt')), '和提问同时发出的命令要跑完，不能被打断掐掉');
    const posts = h.mock.posts().length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(h.mock.posts().length, posts, '等的时候模型不该再被调用，排队的也不该开跑');
    assert.equal(gen.done, false);

    pendingQuestions.get(card.qid).settle({ answers: [{ selected: ['B'] }] });
    await until(() => gen.done, '这一轮收尾');
    assert.equal(gen.events.find((e) => e.type === 'done')?.result, '按 B 做完了', JSON.stringify(gen.events.slice(-3)));

    assert.deepEqual(starts.map((p) => [p.approvalPolicy, p.sandboxPolicy]), [['never', undefined]], '续上时不许换掉用户选的权限档');

    const history = await until(async () => {
      const r = await h.client.request('thread/turns/list', { threadId, limit: 50, sortDirection: 'asc', itemsView: 'full' });
      return r.data.length === 4 && r.data.at(-1).status === 'completed' && r.data;
    }, '排队的消息跑完');
    const view = mergeHistory(history, []);
    assert.deepEqual(view.map((x) => [x.user.text, x.answer, x.status]), [['开头', '在', 'done'], ['先一件', '按 B 做完了', 'done'], ['后一件', '后一件也好了', 'done']]);
    assert.deepEqual(view[1].rows.filter((r) => r.kind === 'note').map((r) => [r.code, r.data?.question, r.data?.picked]), [['answered', '哪种？', ['B']]]);
    assert.equal(view[1].id, history[1].id);
    assert.equal(view[1].lastId, history[2].id);
  } finally { await h.cleanup(); }
});
