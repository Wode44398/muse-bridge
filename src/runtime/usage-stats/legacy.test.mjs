// 没有来源记录的旧用量算谁的：从没加过自己的服务就都是服主的；加过、哪怕后来删光了，也不猜。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-legacy-side-'));
process.env.BRIDGE_DATA_ROOT = root; process.env.BRIDGE_USERS_ROOT = path.join(root, 'users');
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2 }));
after(() => rmSync(root, { recursive: true, force: true }));
const { legacySide } = await import('./legacy.mjs');
const ctx = (id) => ({ kind: 'user', user: id, key: 'u:' + id, dataDir: path.join(root, 'users', id, '.bridge') });
const put = (...p) => { const f = path.join(root, ...p); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, '{"providers":[]}'); };

test('从没加过自己的服务：每一家的旧用量都是服主提供的', () => {
  const of = legacySide(ctx('amy'));
  for (const a of ['claude', 'codex', 'agy', 'dimensio', 'studio']) assert.equal(of(a, 'm'), 's', a);
});

test('在哪一家加过自己的服务，只有那一家说不准；删光了也算加过', () => {
  put('users', 'ben', '.bridge', 'dimensio', 'custom-providers', 'providers.json');
  let of = legacySide(ctx('ben'));
  assert.deepEqual(['claude', 'dimensio', 'studio'].map((a) => of(a, 'm')), ['s', '', 's']);
  put('studio-providers', 'users', 'cat', 'providers.json');
  of = legacySide(ctx('cat'));
  assert.deepEqual(['claude', 'dimensio', 'studio'].map((a) => of(a, 'm')), ['s', 's', '']);
});

test('管理员的不分来源', () => { assert.equal(legacySide({ kind: 'admin' }), null); });
