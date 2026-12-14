// 跨 home 迁移的记录改写与旧行清理（rollout-rewrite.mjs）：纯文件与临时库，不起进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { rewriteProvider, providerOfHome, purgeThreadRows, _setSqliteForTest } from './rollout-rewrite.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const ID = '01a27000-0000-7000-8000-00000000bb01';
const tmp = mkdtempSync(path.join(os.tmpdir(), 'codex-rewrite-'));
test.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const rollout = (provider, creator = true) => [
  JSON.stringify({ type: 'session_meta', payload: { id: ID, account_scoped: true, ...(creator ? { creator_user_id: 'u', creator_account_id: 'a' } : {}), model_provider: provider } }),
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '提到 "session_meta" 与 "thread_settings_applied" 的正文' }] } }),
  JSON.stringify({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { model_provider_id: provider, model: 'm' } } }),
  '{不是 JSON "session_meta"',
  '',
].join('\n');

test('rewriteProvider：去模型中心改两处提供方并去掉 creator_*；回号池只改提供方；正文、坏行逐字不动', () => {
  const src = rollout('openai');
  const toHub = rewriteProvider(src, { provider: 'bridge_hub', dropCreator: true });
  assert.equal(toHub.changed, 2);
  const lines = toHub.text.split('\n');
  const meta = JSON.parse(lines[0]).payload;
  assert.equal(meta.model_provider, 'bridge_hub');
  assert.equal('creator_user_id' in meta || 'creator_account_id' in meta, false);
  assert.equal(meta.account_scoped, true, '别的字段不动');
  assert.equal(JSON.parse(lines[2]).payload.thread_settings.model_provider_id, 'bridge_hub');
  assert.equal(lines[1], src.split('\n')[1], '正文里提到关键字的行不动');
  assert.equal(lines[3], '{不是 JSON "session_meta"');
  assert.ok(toHub.text.endsWith('\n'));

  const back = rewriteProvider(toHub.text, { provider: 'openai' });
  assert.equal(back.changed, 2);
  assert.equal(JSON.parse(back.text.split('\n')[0]).payload.model_provider, 'openai');
  assert.equal('creator_user_id' in JSON.parse(back.text.split('\n')[0]).payload, false, '回号池不补 creator_*');

  const same = rewriteProvider(src, { provider: 'openai' });
  assert.equal(same.changed, 0);
  assert.equal(same.text, src, '号池里换号：一个字节都不改');
  assert.equal(rewriteProvider(src, {}).text, src);
});

test('providerOfHome：读顶层 model_provider，段落里的不算；没有配置当 openai', () => {
  const a = path.join(tmp, 'h-a'); mkdirSync(a);
  writeFileSync(path.join(a, 'config.toml'), 'cli_auth_credentials_store = "file"\r\nmodel_provider = "bridge_hub"\r\n\r\n[model_providers.x]\r\nmodel_provider = "nope"\r\n');
  assert.equal(providerOfHome(a), 'bridge_hub');
  const b = path.join(tmp, 'h-b'); mkdirSync(b);
  writeFileSync(path.join(b, 'config.toml'), '[features]\nmodel_provider = "nope"\n');
  assert.equal(providerOfHome(b), 'openai');
  assert.equal(providerOfHome(path.join(tmp, 'missing')), 'openai');
});

function seed(home) {
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, model_provider TEXT)');
  db.exec('CREATE TABLE thread_dynamic_tools (thread_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(thread_id, position), FOREIGN KEY(thread_id) REFERENCES threads(id) ON DELETE CASCADE)');
  db.exec('CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY)');
  for (const id of [ID, 'keep']) db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run(id, 'p', 'openai');
  db.prepare('INSERT INTO thread_dynamic_tools VALUES (?, 0)').run(ID);
  db.prepare('INSERT INTO thread_spawn_edges VALUES (?, ?)').run(ID, 'child');
  db.close();
  const h = new DatabaseSync(path.join(home, 'thread_history_1.sqlite'));
  h.exec('CREATE TABLE thread_items (thread_id TEXT, item_id TEXT)');
  h.prepare('INSERT INTO thread_items VALUES (?, ?)').run(ID, 'i1');
  h.prepare('INSERT INTO thread_items VALUES (?, ?)').run('keep', 'i2');
  h.close();
  writeFileSync(path.join(home, 'logs_2.sqlite'), '不是库，也不在清理范围');
}
const count = (home, file, sql) => { const db = new DatabaseSync(path.join(home, file), { readOnly: true }); try { return db.prepare(sql).get().n; } finally { db.close(); } };

test('purgeThreadRows：删 state_* 与 thread_history_* 里这个线程的行（threads.id 与各表 thread_id），别的线程与别的库不动', () => {
  const home = path.join(tmp, 'purge');
  seed(home);
  const r = purgeThreadRows(home, ID);
  assert.deepEqual([r.locked, r.failed], [[], []]);
  assert.equal(r.removed, 3);
  assert.equal(count(home, 'state_5.sqlite', `SELECT count(*) n FROM threads WHERE id = '${ID}'`), 0);
  assert.equal(count(home, 'state_5.sqlite', "SELECT count(*) n FROM threads WHERE id = 'keep'"), 1);
  assert.equal(count(home, 'state_5.sqlite', 'SELECT count(*) n FROM thread_dynamic_tools'), 0);
  assert.equal(count(home, 'state_5.sqlite', 'SELECT count(*) n FROM thread_spawn_edges'), 1, '没有 thread_id 列的表不动');
  assert.equal(count(home, 'thread_history_1.sqlite', 'SELECT count(*) n FROM thread_items'), 1);
  assert.equal(purgeThreadRows(home, ID).removed, 0, '再来一次没得删');
});

test('purgeThreadRows：库被别的连接占着记进 locked、不抛也不改；home 不在、没有 node:sqlite 都跳过', () => {
  const home = path.join(tmp, 'locked');
  seed(home);
  const holder = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  holder.exec('BEGIN EXCLUSIVE');
  try {
    const r = purgeThreadRows(home, ID);
    assert.deepEqual(r.locked, ['state_5.sqlite']);
    assert.equal(r.removed, 1, '没被占的 thread_history 照删');
  } finally { holder.exec('ROLLBACK'); holder.close(); }
  assert.equal(count(home, 'state_5.sqlite', `SELECT count(*) n FROM threads WHERE id = '${ID}'`), 1, '占着的库原样');
  assert.deepEqual(purgeThreadRows(path.join(tmp, 'nowhere'), ID), { removed: 0, locked: [], failed: [] });
  _setSqliteForTest(null);
  try { assert.deepEqual(purgeThreadRows(home, ID), { removed: 0, locked: [], failed: [] }); }
  finally { _setSqliteForTest(undefined); }
});
