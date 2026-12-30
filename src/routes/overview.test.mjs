// /api/overview 的 pendingDetail：桌面壳的系统通知靠它把「在等你回答」连问题原文一起弹出来。
// 关键不变量：qid（作答凭据）绝不出现在响应里。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerOverviewRoutes } from './overview.mjs';
import { sessionQuestions } from '../runtime/questions.mjs';
import { initInflight, beginInflight, notePrep } from '../runtime/inflight.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function captureOverview() {
  let handler = null;
  const router = { on: (method, path, fn) => { if (method === 'GET' && path === '/api/overview') handler = fn; } };
  registerOverviewRoutes(router, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  assert.ok(handler, '没注册 /api/overview');
  let body = '';
  const res = { writeHead() {}, end(chunk) { body = chunk; } };
  handler({ headers: {}, url: '/api/overview' }, res, new URL('http://x/api/overview'));
  return JSON.parse(body);
}

test('/api/attach：死在启动准备阶段的那一轮说「没有送达，重新发送」，别的中断照旧说「继续」', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'overview-attach-'));
  try {
    let attach = null;
    registerOverviewRoutes({ on: (m, p, fn) => { if (p === '/api/attach') attach = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
    initInflight(root);
    // 会话文件不存在 → 只留 attach 用的标记
    for (const sessionId of ['att-prep', 'att-mid']) beginInflight({ key: 'admin', sessionId, cwd: root, configDir: root });
    notePrep('admin', 'att-prep', true);
    initInflight(root);
    const say = (sid) => {
      let out = '';
      const url = `/api/attach?session=${sid}`;
      attach({ headers: {}, url, on() {} }, { setHeader() {}, writeHead() {}, flushHeaders() {}, on() {}, write: (s) => { out += s; return true; }, end() {} }, new URL('http://x' + url));
      return out;
    };
    const prep = say('att-prep'), mid = say('att-mid');
    assert.match(prep, /没有送达/);
    assert.doesNotMatch(prep, /说一句「继续」/);
    assert.match(mid, /说一句「继续」/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pendingDetail 带出问题原文与 ts，且不泄漏 qid', () => {
  sessionQuestions.clear();
  sessionQuestions.set('sess-1', {
    qid: 'qid-secret-must-not-leak',
    questions: [{ header: '覆盖', question: '目标目录已有同名文件，要覆盖吗？', options: [] }],
    ts: 1700000000000,
  });
  try {
    const out = captureOverview();
    assert.deepEqual(out.pending, ['sess-1'], '旧字段 pending 必须保持不变（手机端在吃它）');
    assert.equal(out.pendingDetail.length, 1);
    assert.deepEqual(out.pendingDetail[0], {
      sessionId: 'sess-1',
      ts: 1700000000000,
      kind: 'question',   // 没带 kind 的老条目按提问算（客户端按本机通知分类取舍）
      header: '覆盖',
      question: '目标目录已有同名文件，要覆盖吗？',
    });
    assert.doesNotMatch(JSON.stringify(out), /qid/i, 'qid 是作答凭据，绝不能出现在 overview 里');
  } finally { sessionQuestions.clear(); }
});

test('没有待答问题时 pendingDetail 是空数组', () => {
  sessionQuestions.clear();
  const out = captureOverview();
  assert.deepEqual(out.pending, []);
  assert.deepEqual(out.pendingDetail, []);
});

test('问题超长会被截断，通知不会被塞爆', () => {
  sessionQuestions.clear();
  sessionQuestions.set('sess-2', { qid: 'q', questions: [{ header: 'h'.repeat(80), question: 'x'.repeat(500) }], ts: 1 });
  try {
    const detail = captureOverview().pendingDetail[0];
    assert.equal(detail.header.length, 40);
    assert.equal(detail.question.length, 200);
  } finally { sessionQuestions.clear(); }
});

test('跨会话消息「待你确认」也进 pending / pendingDetail（kind peer，不带正文）与 /api/active 的 asks', async () => {
  const P = await import('../runtime/session-peers.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(tmpdir() + '/ov-peers-');
  P._setPeerSourceFile(tmp + '/claude-peer-sources.json');   // 来源台账别写进程序根
  sessionQuestions.clear();
  P._resetPeers();
  const sid = 'aaaaaaaa-0000-4000-8000-0000000000ee';
  P.notePeerHold({ key: 'admin' }, sid, { state: 'held', message_uuid: 'm-1', from: 'uds:x', from_name: '终端里的会话' }, async () => {});
  try {
    const out = captureOverview();
    assert.deepEqual(out.pending, [sid]);
    assert.equal(out.pendingDetail.length, 1);
    assert.equal(out.pendingDetail[0].kind, 'peer');
    assert.equal(out.pendingDetail[0].header, '终端里的会话');
    assert.equal(out.pendingDetail[0].uuid, undefined);
    assert.equal(out.pendingDetail[0].question, '来自「终端里的会话」的消息待确认', '措辞中性，同在跑表');
    P.notePeerHold({ key: 'admin' }, sid, { state: 'held', message_uuid: 'm-0', from: 'uds:y', from_name: '另一个' }, async () => {});
    assert.equal(captureOverview().pendingDetail[0].question, '2 条跨会话消息待确认');
    P.notePeerHold({ key: 'admin' }, sid, { state: 'dropped', message_uuid: 'm-0' }, async () => {});
    let handler = null;
    const router = { on: (m, p, fn) => { if (m === 'GET' && p === '/api/active') handler = fn; } };
    registerOverviewRoutes(router, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
    let body = '';
    handler({ headers: {}, url: '/api/active' }, { writeHead() {}, end(c) { body = c; } }, new URL('http://x/api/active'));
    const asks = JSON.parse(body).asks;
    assert.equal(asks.length, 1);
    assert.deepEqual([asks[0].sessionId, asks[0].kind, asks[0].id], [sid, 'peer', `${sid}:peer:m-1`]);
  } finally { P._resetPeers(); rmSync(tmp, { recursive: true, force: true }); }
});

test('/api/active：后台会话的轮带 background，普通的不带', async () => {
  const { clearBackgroundSession, markBackgroundSession, tryStartGen } = await import('../runtime/gen.mjs');
  const routes = {};
  registerOverviewRoutes({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const gens = ['ov-plain', 'ov-bg'].map((sessionId) => ({ sessionId, done: false, events: [], subscribers: new Set(), abort: new AbortController() }));
  for (const g of gens) tryStartGen('admin', g);
  markBackgroundSession('ov-bg');
  try {
    let body = '';
    routes['GET /api/active']({ headers: {}, url: '/api/active' }, { writeHead() {}, end(s) { body = s; } }, new URL('http://x/api/active'));
    const runs = Object.fromEntries(JSON.parse(body).runs.map((r) => [r.sessionId, r.background]));
    assert.deepEqual([runs['ov-plain'], runs['ov-bg']], [undefined, true]);
  } finally { for (const g of gens) g.done = true; clearBackgroundSession('ov-bg'); }
});
