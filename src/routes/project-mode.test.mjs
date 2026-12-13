// 项目对话的路由（routes/project-mode.mjs，协作第 4 期 G4 修的两处）：
//   · 暂停项目时别家的讨论串也停下（调那一家驱动的 stop，有 caps.stop 才调；没有的照实不算）——协作空间外也改，这是 bug；
//   · 标讨论串已解决：讨论串 id 按那一家的 idRe 认（不是 UUID 的别家会话也能标），Claude 的仍按 UUID。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'project-route-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_MODULES_SKIP = 'all';
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
mkdirSync(path.join(tmp, 'vault'), { recursive: true });

const { registerProjectModeRoutes } = await import('./project-mode.mjs');
const { contextFor } = await import('../runtime/identity.mjs');
const { tryStartGen } = await import('../runtime/gen.mjs');
const { recordChatPrefs } = await import('../runtime/chat-prefs.mjs');
const { addLink } = await import('../runtime/session-family.mjs');
const { projectState } = await import('../runtime/project-mode.mjs');
const { registerCollabDriver } = await import('../collab/drivers.mjs');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const handlers = new Map();
registerProjectModeRoutes({ on: (m, p, fn) => handlers.set(`${m} ${p}`, fn) }, { identify: () => ({ kind: 'admin' }) });
async function post(p, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { method: 'POST', url: p, headers: { 'content-type': 'application/json' } });
  let status = 0, out = '';
  await new Promise((resolve) => {
    const res = { writeHead(s) { status = s; }, end(c) { out = c || ''; resolve(); } };
    Promise.resolve(handlers.get(`POST ${p}`)(req, res, new URL('http://x' + p))).catch(resolve);
  });
  let json = null; try { json = JSON.parse(out); } catch {}
  return { status, json };
}

const ctx = contextFor({ kind: 'admin' });
const P = 'aaaaaaaa-0000-4000-8000-0000000000e1';    // 项目对话
const T = 'bbbbbbbb-0000-4000-8000-0000000000e1';    // Claude 讨论串
const A = 'agy-thread-0001';                          // Antigravity 讨论串（不是 UUID）
const X = 'codex-thread-0001';                        // Codex 讨论串（驱动不会停）
const stops = [];
registerCollabDriver({
  agent: 'agy', label: 'Antigravity', live: () => [], projects: () => [], available: () => true,
  caps: { steer: true, stop: true, idRe: /^agy-thread-[0-9]{4}$/ },
  state: () => 'working', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
  stop: async (c, sid) => { stops.push(sid); return { ok: true, wasRunning: true }; },
});
registerCollabDriver({
  agent: 'codex', label: 'Codex', live: () => [], projects: () => [], available: () => true,
  caps: { steer: true, stop: false, idRe: /^codex-thread-[0-9]{4}$/ },
  state: () => 'working', spawn: async () => ({ ok: false }), deliver: async () => ({ ok: false }),
  stop: async (c, sid) => { stops.push(sid); return { ok: true, wasRunning: true }; },
});
recordChatPrefs(ctx, P, { shape: 'project' });
addLink(ctx, T, { parent: P, title: 'Claude 讨论串', kind: 'fresh' });
addLink(ctx, A, { parent: P, title: 'agy 讨论串', kind: 'fresh', agent: 'agy' });
addLink(ctx, X, { parent: P, title: 'codex 讨论串', kind: 'fresh', agent: 'codex' });

test('暂停：Claude 讨论串硬停、别家讨论串调那一家驱动的 stop（声明了 caps.stop 的才调）', async () => {
  const g = { sessionId: T, done: false, events: [], subscribers: new Set(), abort: new AbortController() };
  let hard = 0;
  g.hardStop = () => { hard++; g.done = true; };
  assert.ok(tryStartGen(ctx.key, g).ok);
  const r = await post('/api/claude/project', { session: P, paused: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(hard, 1);
  assert.deepEqual(stops, [A], 'Codex 的驱动没声明 caps.stop：不调');
  assert.equal(r.json.stopped, 2);
  assert.equal(projectState(ctx, P).paused, true);
  assert.equal((await post('/api/claude/project', { session: P, paused: false })).status, 200);
});

test('标已解决：别家讨论串按那一家的 idRe 认；不是这个项目的、格式不对的照旧 404', async () => {
  const ok = await post('/api/claude/project/resolve', { session: P, thread: A, resolved: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.resolved, true);
  assert.equal(projectState(ctx, P).resolved[A], true);
  assert.equal((await post('/api/claude/project/resolve', { session: P, thread: T, resolved: true })).status, 200, 'Claude 讨论串照旧');
  assert.equal((await post('/api/claude/project/resolve', { session: P, thread: 'agy-thread-9999', resolved: true })).status, 404, '不在这个项目里');
  assert.equal((await post('/api/claude/project/resolve', { session: P, thread: '../x', resolved: true })).status, 404);
});
