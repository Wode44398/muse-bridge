// 会话列表里的临时对话：未读的再老也随首页带回、不影响翻页游标；看过之后不再带。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = mkdtempSync(path.join(tmpdir(), 'quick-route-'));
const home = path.join(root, 'home'), claude = path.join(home, '.claude'), data = path.join(root, 'data');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const buckets = path.join(home, '.bridge-quickchat');
const TOKEN = 'quick-route-test-token-0123456789';
const N = 26, OLD = uuid(125), mtimes = [];

for (const d of [data, path.join(root, 'vault')]) mkdirSync(d, { recursive: true });
for (let i = 0; i < N; i++) {
  const dir = path.join(buckets, uuid(200 + i)), id = uuid(100 + i);
  const pd = path.join(claude, 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true }); mkdirSync(pd, { recursive: true });
  const at = new Date(Date.now() - (i + 1) * 3600_000), f = path.join(pd, `${id}.jsonl`);
  writeFileSync(f, JSON.stringify({ type: 'user', uuid: uuid(300 + i), parentUuid: null, sessionId: id, cwd: dir, timestamp: at.toISOString(), message: { role: 'user', content: `第 ${i} 条` } }) + '\n');
  utimesSync(f, at, at); mtimes.push(at.getTime());
}
const cur = path.join(buckets, uuid(999));
mkdirSync(cur, { recursive: true });
writeFileSync(path.join(buckets, '.owner'), process.platform === 'win32' ? data.toLowerCase() : data);
writeFileSync(path.join(data, 'claude-quick.json'), JSON.stringify({ id: uuid(999), path: cur, created: Date.now() }));
writeFileSync(path.join(data, 'claude-session-activity.json'), JSON.stringify({ v: 1, unread: { [OLD]: 5000 } }));

test('未读的老临时对话随首页带回，游标仍按连续的 20 条；看过后不再带', { timeout: 60_000 }, async (t) => {
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRIDGE_|CLAUDE|ANTHROPIC_)/.test(k)));
  const child = spawn(process.execPath, ['src/server.mjs'], { cwd: ROOT, stdio: 'ignore', windowsHide: true, env: { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claude, BRIDGE_DATA_ROOT: data, VAULT_PATH: path.join(root, 'vault'), BRIDGE_MODULES_SKIP: 'all', PORT: String(port), BRIDGE_HOST: '127.0.0.1', BRIDGE_NO_ROUTINES: '1', BRIDGE_DESKTOP_MIRROR: '0', APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), BRIDGE_TOKEN: TOKEN } });
  t.after(async () => { const gone = new Promise((r) => child.once('exit', r)); if (child.exitCode === null) { child.kill(); await gone; } rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const base = `http://127.0.0.1:${port}`;
  const call = (p, body, auth = `Bearer ${TOKEN}`) => fetch(base + p, { method: body ? 'POST' : 'GET', headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  for (let i = 0; i < 200; i++) { try { await fetch(base + '/api/auth'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  const list = async () => (await call('/api/sessions?quick=2')).json();
  const read = async (at) => (await (await call('/api/claude/quick/read', { items: [{ id: OLD, at }] })).json()).ids;
  let d = await list();
  assert.equal(d.quickCount, N);
  assert.equal(d.sessions.length, 21);
  assert.deepEqual(d.sessions.filter((s) => s.unread).map((s) => [s.id, s.unread]), [[OLD, 5000]]);
  assert.ok(Math.abs(d.quickCursor - mtimes[19]) < 5, '游标是第 20 条的时刻，不是额外带上的那条');

  assert.equal((await call('/api/claude/quick/read', { items: [{ id: OLD, at: 5000 }] }, '')).status, 401);
  assert.deepEqual(await read(4000), [], '看的是更早那一轮');
  assert.deepEqual(await read(5000), [OLD]);
  d = await list();
  assert.equal(d.sessions.length, 20);
  assert.ok(!d.sessions.some((s) => s.unread));
});
