// 账本与聊天生命周期分离。数据库里只存哈希键、计数和解析进度，不存路径、提示词或回复。
// 每次提交把汇总和游标放在同一笔事务里；进程退出后不会从新游标接着向旧汇总累加。
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

let Sqlite;
try { Sqlite = createRequire(import.meta.url)('node:sqlite').DatabaseSync; } catch {}
export const DB_NAME = 'usage-ledger.sqlite';
export const hash = value => createHash('sha256').update(value).digest('hex');

export function sourceKey(agent, file) {
  const base = path.basename(file);
  let id = base;
  if (agent === 'codex') id = base.replace(/\.zst$/, '');
  if (agent === 'agy') id = path.basename(path.resolve(file, '../../..'));
  if (agent === 'claude' && path.basename(path.dirname(file)) === 'subagents')
    id = path.basename(path.resolve(file, '../..')) + '/' + base;
  return agent + ':' + hash(id);
}

// 旧 Node 没有内置 SQLite，共用同一套键和迁移规则；升级运行时后自动转入 SQLite。
export function openLedger(dir) {
  if (!dir) throw new Error('缺少用量账本目录');
  mkdirSync(dir, { recursive: true });
  const dbFile = path.join(dir, DB_NAME);
  const fallback = path.join(dir, 'usage-ledger.json');
  if (!Sqlite && existsSync(dbFile)) throw new Error('请使用支持 SQLite 的 Node 读取已有用量账本');
  const db = Sqlite ? new Sqlite(dbFile) : null;
  const docs = new Map(), pending = new Map();
  let initialized = false;
  try {
    if (db) {
      db.exec(`PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, summary TEXT NOT NULL, cursor TEXT);
        CREATE TABLE IF NOT EXISTS meta (id TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      initialized = !!db.prepare("SELECT value FROM meta WHERE id='imported'").get();
      for (const row of db.prepare('SELECT id, summary FROM records').all())
        docs.set(row.id, JSON.parse(row.summary));
    }
    if (!initialized && existsSync(fallback)) {
      const saved = JSON.parse(readFileSync(fallback, 'utf8'));
      for (const [id, doc, cursor] of saved.records) {
        docs.set(id, doc);
        pending.set(id, cursor);
      }
      initialized = saved.imported;
    }
  } catch (e) { db?.close(); throw e; }
  const query = db?.prepare('SELECT cursor FROM records WHERE id=?');
  const put = db?.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)');
  return {
    docs, initialized,
    cursor(id) {
      if (pending.has(id)) return pending.get(id);
      const raw = query?.get(id)?.cursor;
      return raw ? JSON.parse(raw) : null;
    },
    set(id, doc, cursor = null) {
      docs.set(id, doc);
      pending.set(id, cursor);
    },
    commit(complete) {
      if (initialized && !pending.size) return;
      if (!db) {
        writeFileSync(fallback + '.tmp', JSON.stringify({ imported: initialized || complete, records: [...docs].map(([id, doc]) => [id, doc, pending.get(id)]) }));
        renameSync(fallback + '.tmp', fallback);
        return;
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [id, state] of pending)
          put.run(id, JSON.stringify(docs.get(id)), state ? JSON.stringify(state) : null);
        if (complete && !initialized) db.exec("INSERT OR REPLACE INTO meta VALUES ('imported','1')");
        db.exec('COMMIT');
        pending.clear();
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close() { db?.close(); },
  };
}
