// GET /api/session 的 largeBytes：会话记录大到一定程度时随完整响应带回体积，前端据此提示新建会话。
// 真路由器 + 真路由；几百 MB 的文件用「小转录 + statSync 报大体积」代替，免得每跑一次测试都写满磁盘缓存。
//
// 本文件不能静态 import bridge 的运行时模块：环境变量要先于它们设好。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-large-record-'));
const dirs = Object.fromEntries(['data', 'vault', 'users', 'claude', 'home'].map((k) => [k, path.join(tmp, k)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: dirs.data,
  VAULT_PATH: dirs.vault,
  BRIDGE_USERS_ROOT: dirs.users,
  CLAUDE_CONFIG_DIR: dirs.claude,
  USERPROFILE: dirs.home,
  HOME: dirs.home,
  BRIDGE_MODULES_SKIP: 'all',
  BRIDGE_NO_ROUTINES: '1',
  BRIDGE_DESKTOP_MIRROR: '0',
});

const realStat = fs.statSync;
const sizes = new Map();   // 转录文件名 → 假体积
fs.statSync = (f, ...rest) => {
  const st = realStat(f, ...rest);
  const fake = st && sizes.get(path.basename(String(f)));
  if (fake) st.size = fake;
  return st;
};
syncBuiltinESMExports();

const { createRouter } = await import('../runtime/router.mjs');
const { registerSessionRoutes } = await import('./sessions.mjs');
const { sessionsDir } = await import('../runtime/paths.mjs');
const { LARGE_RECORD_BYTES, largeFlag } = await import('./sessions/large-record.mjs');

const projDir = sessionsDir(dirs.vault, dirs.claude);
fs.mkdirSync(projDir, { recursive: true });
function transcript(sid) {
  const base = (uuid, parentUuid) => ({ sessionId: sid, uuid, parentUuid, timestamp: '2026-01-10T09:00:00.000Z', cwd: dirs.vault, version: '2.1.0' });
  fs.writeFileSync(path.join(projDir, `${sid}.jsonl`), [
    { type: 'user', ...base('a1', null), message: { role: 'user', content: '第一问' } },
    { type: 'assistant', ...base('a2', 'a1'), message: { role: 'assistant', id: 'm1', model: 'claude-x', content: [{ type: 'text', text: '答一' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
}

const router = createRouter();
registerSessionRoutes(router, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
const server = http.createServer((req, res) => router.dispatch(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const get = async (id, fp = '') => (await fetch(`http://127.0.0.1:${server.address().port}/api/session?id=${id}${fp ? `&fp=${encodeURIComponent(fp)}` : ''}`)).json();
test.after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.statSync = realStat;
  syncBuiltinESMExports();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('门槛：200 MB 起才带体积', () => {
  assert.equal(LARGE_RECORD_BYTES, 200 * 1024 * 1024);
  assert.deepEqual(largeFlag(LARGE_RECORD_BYTES - 1), {});
  assert.deepEqual(largeFlag(LARGE_RECORD_BYTES), { largeBytes: LARGE_RECORD_BYTES });
  assert.deepEqual(largeFlag(undefined), {});
});

test('大会话的完整响应带 largeBytes，unchanged 短响应不带', async () => {
  const sid = '11111111-1111-4111-8111-111111111111';
  transcript(sid);
  sizes.set(`${sid}.jsonl`, 538 * 1024 * 1024);
  const full = await get(sid);
  assert.equal(full.messages.length, 2);
  assert.equal(full.largeBytes, 538 * 1024 * 1024);
  assert.deepEqual(await get(sid, full.fp), { id: sid, unchanged: true, fp: full.fp });
});

test('普通会话的响应里没有这个字段', async () => {
  const sid = '22222222-2222-4222-8222-222222222222';
  transcript(sid);
  const full = await get(sid);
  assert.equal(full.messages.length, 2);
  assert.equal('largeBytes' in full, false);
});
