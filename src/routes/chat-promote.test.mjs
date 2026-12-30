// 排队消息「立即发送」：附件要先读好再出队——读的时候出错、或这一轮恰好收尾，话都不能丢，也不能谎报失败。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = mkdtempSync(path.join(os.tmpdir(), 'chat-promote-'));
process.once('exit', () => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), CLAUDE_CONFIG_DIR: path.join(root, 'no-login'), BRIDGE_CLAUDE_IN_CHROME: '0' });
mkdirSync(path.join(root, 'vault'), { recursive: true });

const { contextFor } = await import('../runtime/identity.mjs');
const { drain, enqueue, listQueue, setQueueReplayer } = await import('../runtime/claude-queue.mjs');
const { tryStartGen } = await import('../runtime/gen.mjs');
const { registerChatRoutes } = await import('./chat.mjs');
after(() => setTimeout(() => process.exit(process.exitCode || 0), 200).unref());

const who = { kind: 'admin', user: null }, KEY = contextFor(who).key;
const routes = {};
registerChatRoutes({ on: (m, p, fn) => { routes[m + ' ' + p] = fn; } }, { authOk: () => true, identify: () => who });
let sent = [];
setQueueReplayer(async (rq) => { sent.push(rq.body.message); return { status: 200 }; });

const promote = (sid, id) => new Promise((resolve, reject) => {
  let code = 0;
  const res = { writeHead(c) { code = c; return this; }, setHeader() {}, end(s) { resolve({ code, ...JSON.parse(s) }); } };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ op: 'promote', session: sid, id }))]), { headers: {}, method: 'POST', url: '/api/claude/queue' });
  routes['POST /api/claude/queue'](req, res).catch(reject);
});
/** 一轮正在跑，队列里有一条；pin = 读附件那一步 */
function setup(pin) {
  const sid = randomUUID(), steered = [];
  const g = { sessionId: sid, done: false, events: [], subscribers: new Set(), abort: new AbortController(), family: null };
  g.steer = (m) => { steered.push(m); return randomUUID(); };
  g.steerPin = () => pin(g, sid);
  tryStartGen(KEY, g);
  sent = [];
  const { item } = enqueue(KEY, sid, { message: '排着的话', attachments: [], body: { message: '排着的话' }, headers: {} });
  return { sid, g, steered, id: item.id };
}

test('读好附件再插进去', async () => {
  const s = setup(async () => 'pin');
  const r = await promote(s.sid, s.id);
  assert.deepEqual([r.code, r.steered, s.steered[0].pin, listQueue(KEY, s.sid).length], [200, true, 'pin', 0]);
  s.g.done = true;
});

test('读附件出错：话还在队列里', async () => {
  const s = setup(async () => { throw new Error('读不了'); });
  await assert.rejects(promote(s.sid, s.id));
  assert.deepEqual([listQueue(KEY, s.sid).length, s.steered.length], [1, 0]);
  s.g.done = true;
});

test('读附件时这一轮收尾：另开一轮发出去；已被自动发送带走的也算发出', async () => {
  let s = setup(async (g) => { g.done = true; });
  let r = await promote(s.sid, s.id);
  assert.deepEqual([r.code, r.sent, sent, s.steered.length], [200, true, ['排着的话'], 0]);
  s = setup(async (g, sid) => { g.done = true; await drain(KEY, sid); });
  r = await promote(s.sid, s.id);
  assert.deepEqual([r.code, r.sent, sent], [200, true, ['排着的话']]);
});
