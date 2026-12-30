// 同意卡（runtime/confirm-card.mjs）：只能用户本人答的（userOnly）不进 agent 看到的「在等的卡」，agent 经内部请求来答被拒，
// 界面上答照常生效；普通派发确认卡照旧谁都能答。不能静态 import bridge 的运行时模块：数据根要先设好。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'confirm-card-root-'));
const { confirmInSession } = await import('./confirm-card.mjs');
const { handleAnswer, sessionQuestions } = await import('./questions.mjs');
const { pendingOf } = await import('./claude-pending.mjs');
const { INTERNAL_IDENTITY } = await import('./identity.mjs');

const ADMIN = { kind: 'admin', user: null };
const ctx = { kind: 'admin', key: 'admin' };
const SID = 'cccccccc-0000-4000-8000-0000000000c1';
const genOf = () => ({ sessionId: SID, done: false, events: [], subscribers: new Set(), abort: new AbortController() });

// 一次 POST /api/answer：internal = 经内部请求（agent 的 bridge 操作 / 会话工具）来的
async function answer(qid, label, { internal = false } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify({ qid, answers: [{ selected: [label] }] }))]);
  if (internal) req[INTERNAL_IDENTITY] = ADMIN;
  let status = 0, text = '';
  const res = { writeHead: (c) => { status = c; }, end: (t) => { text = String(t || ''); } };
  await handleAnswer(req, res, { identify: (r) => r[INTERNAL_IDENTITY] || ADMIN });
  return { status, text };
}
async function cardOf(gen) {
  for (let i = 0; i < 200; i++) {
    const q = gen.events.find((e) => e.type === 'question');
    if (q) return q;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('卡没出来');
}

test('userOnly 的同意卡：不进 agent 看到的在等列表；agent 经内部请求来答被拒；界面上点「允许」才算同意', async () => {
  const gen = genOf();
  const p = confirmInSession(ctx, gen, { question: '要放宽权限吗？', detail: 'x', userOnly: true });
  const q = await cardOf(gen);
  assert.equal(pendingOf(ctx, SID).some((x) => x.id === q.qid), false, '同意卡不列给 agent');
  const r1 = await answer(q.qid, '允许', { internal: true });
  assert.equal(r1.status, 403);
  assert.match(r1.text, /只能用户本人在界面上答/);
  sessionQuestions.delete(SID);
  assert.equal((await answer(q.qid, '允许', { internal: true })).status, 403, '会话表被清过也照拦');
  const r2 = await answer(q.qid, '允许');
  assert.equal(r2.status, 200);
  assert.equal(await p, true);
});

test('普通派发确认卡（不带 userOnly）：照旧列出来、经内部请求也能答', async () => {
  const gen = genOf();
  const p = confirmInSession(ctx, gen, { question: '要发这条消息吗？' });
  const q = await cardOf(gen);
  assert.equal(pendingOf(ctx, SID).some((x) => x.id === q.qid), true);
  const r = await answer(q.qid, '不允许', { internal: true });
  assert.equal(r.status, 200);
  assert.equal(await p, false);
});

test('设置里关着「敏感操作须本人批准」：同意卡照弹，助手看得到、答得了', async () => {
  const { setClaudeSettings } = await import('./claude-settings.mjs');
  const open = { ...ctx, dataDir: mkdtempSync(path.join(process.env.BRIDGE_DATA_ROOT, 'sw-')) };
  setClaudeSettings(open, { userOnlyCards: false });
  const gen = genOf();
  const p = confirmInSession(open, gen, { question: '要删除会话吗？', detail: 'x', userOnly: true });
  const q = await cardOf(gen);
  assert.equal(pendingOf(open, SID).some((x) => x.id === q.qid), true);
  assert.equal((await answer(q.qid, '允许', { internal: true })).status, 200);
  assert.equal(await p, true);
});
