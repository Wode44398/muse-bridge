// 汇报方式（12-13，维护者：同时发起多个子会话时由发起者决定分开汇报还是一起汇报）：
// start_session 的 report —— 'each' 的子会话一收工就送、父会话空闲就唤醒它，不等别的；缺省 'together' = 原来的规矩（等一起汇报的都停下）。
// Claude 的轮用 gen 表里的假 gen，重放口打桩（同 session-family-review.test.mjs）。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-report-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { setQueueReplayer } = await import('./claude-queue.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');
const { composeInbox } = await import('./session-family/envelopes.mjs');

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const kid = (i) => `aaaaaaaa-0000-4000-8000-${String(100 + i).padStart(12, '0')}`;

let dir, ctx, replays, keyN = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function liveClaude(sid) {
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null, steered: [] };
  g.steer = (m) => { g.steered.push(m.message); return true; };
  tryStartGen(ctx.key, g);
  return g;
}
// 子会话收工（父会话派的那一轮）：汇报进父会话的收件箱
const finish = (g, result) => { g.done = true; F.familyTurnEnded(ctx, { ...g, events: [{ type: 'done', result }], family: { origin: { kind: 'spawn', from: [A] } } }); };
// 唤醒父会话 A 的那几次重放（子会话首轮的不算）
const wakes = () => replays.filter((rq) => rq.body.sessionId === A).map((rq) => rq.body.message);

beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-report-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'rp' + (++keyN), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), cwd: dir, agents: ['claude'] };
  replays = [];
  setQueueReplayer(async (rq) => {
    replays.push(rq);
    const sid = rq.body.sessionId || rq.family?.newSessionId;
    tryStartGen(ctx.key, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
    return { status: 200, res: { writableEnded: false, chunks: [] } };
  });
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
});

test('链接只记 each；together / 乱填不记（缺省就是一起汇报）', () => {
  assert.equal(F.addLink(ctx, kid(1), { parent: A, title: 'a', report: 'each' }).report, 'each');
  assert.equal(F.addLink(ctx, kid(2), { parent: A, title: 'b', report: 'together' }).report, undefined);
  assert.equal(F.addLink(ctx, kid(3), { parent: A, title: 'c', report: 'soon' }).report, undefined);
  assert.equal(F.reportModeOf('each'), 'each');
  assert.equal(F.reportModeOf('together'), 'together');
  assert.equal(F.reportModeOf('x'), undefined);
});

test('缺省（一起汇报）：别的子会话还在跑就不唤醒——原来的规矩不变', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: 'one' });
  F.addLink(ctx, kid(2), { parent: A, title: 'two' });
  const g1 = liveClaude(kid(1));
  liveClaude(kid(2));
  finish(g1, '一号好了');
  await wait(1700);
  assert.equal(wakes().length, 0);
});

test('分开汇报：它一收工父会话就被唤醒，不等还在跑的；引言照实说还有几个在跑、叫它别干等', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: 'one', report: 'each' });
  F.addLink(ctx, kid(2), { parent: A, title: 'two' });
  F.addLink(ctx, kid(3), { parent: A, title: 'three', report: 'each' });
  const g1 = liveClaude(kid(1));
  liveClaude(kid(2));
  liveClaude(kid(3));
  finish(g1, '一号好了');
  await wait(1700);
  const w = wakes();
  assert.equal(w.length, 1);
  assert.match(w[0], /按「分开汇报」开的/);
  assert.match(w[0], /还有 2 个在跑/);
  assert.match(w[0], /一号好了/);
  assert.match(w[0], /不用等、也不要轮询/);
  assert.doesNotMatch(w[0], /都停下了/);
});

test('分开汇报的子会话在跑不拦「一起汇报」的：一起汇报的都停下就送', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: 'one' });
  F.addLink(ctx, kid(2), { parent: A, title: 'two', report: 'each' });
  const g1 = liveClaude(kid(1));
  liveClaude(kid(2));
  finish(g1, '一号好了');
  await wait(1700);
  const w = wakes();
  assert.equal(w.length, 1);
  assert.match(w[0], /一号好了/);
  assert.match(w[0], /还有 1 个在跑/);
});

test('混着来：分开汇报的先送，一起汇报的那条留在收件箱，等这批一起汇报的都停下再送', async () => {
  F.addLink(ctx, kid(1), { parent: A, title: 'one' });                  // 一起，先做完
  F.addLink(ctx, kid(2), { parent: A, title: 'two' });                  // 一起，还在跑
  F.addLink(ctx, kid(3), { parent: A, title: 'three', report: 'each' }); // 分开，后做完
  const g1 = liveClaude(kid(1));
  const g2 = liveClaude(kid(2));
  const g3 = liveClaude(kid(3));
  finish(g1, '一号好了');
  await wait(1700);
  assert.equal(wakes().length, 0, '只有一起汇报的那条、二号还在跑：不唤醒');
  finish(g3, '三号好了');
  await wait(5300);   // 前一次「子会话还在跑」排的 5 秒补判先占着（去重不换定时器），到点送
  let w = wakes();
  assert.equal(w.length, 1);
  assert.match(w[0], /三号好了/);
  assert.doesNotMatch(w[0], /一号好了/, '一起汇报的那条留着');
  assert.equal(F._inbox(ctx.key, A).length, 1);
  // 父会话处理完这一轮；二号停下后，一号、二号的汇报一起送
  const ga = [...replays].reverse().find((rq) => rq.body.sessionId === A);
  assert.ok(ga);
  const { findGenBySession } = await import('./gen.mjs');
  const gA = findGenBySession(ctx.key, A);
  gA.done = true;
  F.familyTurnEnded(ctx, { ...gA, events: [{ type: 'done', result: '收到三号' }] });
  finish(g2, '二号好了');
  await wait(1700);
  w = wakes();
  assert.equal(w.length, 2);
  assert.match(w[1], /你开的子会话现在都停下了[\s\S]*一号好了[\s\S]*二号好了/);
});

test('spawnChild 带 report:each 记进链接，list 的行上带 each', async () => {
  liveClaude(A);
  const r = await F.spawnChild(ctx, A, { title: '分开的', prompt: '做点事', background: 'x'.repeat(90), report: 'each' });
  assert.ok(r.ok, r.reason);
  assert.equal(F.familyLink(ctx, r.id).report, 'each');
  const r2 = await F.spawnChild(ctx, A, { title: '一起的', prompt: '做点事', background: 'x'.repeat(90) });
  assert.equal(F.familyLink(ctx, r2.id).report, undefined);
  const info = await F.linkedSessions(ctx, A);
  assert.equal(info.children.find((c) => c.id === r.id).each, true);
  assert.equal(info.children.find((c) => c.id === r2.id).each, undefined);
});

test('envelopes：waiting 只在不是在跑插入时换引言', () => {
  const n = { kind: 'note', from: kid(1), name: 'one', title: 'one', status: 'done', text: '好了', at: 1 };
  assert.match(composeInbox([n], 'claude', null, { waiting: 2 }), /还有 2 个在跑/);
  assert.match(composeInbox([n], 'claude', null, { partial: true, waiting: 2 }), /趁你还在干活先插进来/);
  assert.match(composeInbox([n], 'claude', null), /都停下了/);
});
