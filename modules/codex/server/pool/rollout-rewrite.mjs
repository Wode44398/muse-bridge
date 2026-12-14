// 跨 home 迁移会话时要改的两样（migrate.mjs 用）：会话记录里的提供方、目标 home 库里这个线程的旧行。
//
// 提供方：Codex 开轮时拿线程记着的提供方和 home 配置里的当前提供方比，对不上就拒（hub/provider.mjs 文件头）。
// 号池各 home 都是 openai，模型中心的 home 是 bridge_hub，所以号池 ⇄ 模型中心互迁要把记录里的提供方改成目标那边的：
// 首行 session_meta 的 model_provider、每条 thread_settings_applied 事件里的 model_provider_id。
// 去模型中心时再去掉 session_meta 里的 creator_*（那是 ChatGPT 账号的身份，模型中心 home 建的线程本来就没有）。
//
// 旧行：每个 home 的 state_<n>.sqlite（threads 表记着 rollout 路径、提供方、模型）与 thread_history_<n>.sqlite
// （按 rollout 字节偏移做的历史投影）。线程以前在这个 home 待过、迁走后又迁回来，旧行还指着旧文件、旧偏移；
// 迁回来的记录剥过推理、改过提供方，字节位置全变了。删掉这个线程的行，Codex 下次载它时照新记录重建。

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const CREATOR_RE = /^creator_/;

/**
 * 把会话记录里的提供方改成 provider；dropCreator：去掉 session_meta 的 creator_*。
 * 只重写真要改的行（其余逐字不动）。
 * @returns {{ text: string, changed: number }}
 */
export function rewriteProvider(text, { provider, dropCreator = false } = {}) {
  if (!provider) return { text: String(text), changed: 0 };
  let changed = 0;
  const out = String(text).split('\n').map((line) => {
    if (!line.includes('"session_meta"') && !line.includes('"thread_settings_applied"')) return line;
    let o;
    try { o = JSON.parse(line); } catch { return line; }
    let touched = false;
    if (o?.type === 'session_meta' && o.payload && typeof o.payload === 'object') {
      if (o.payload.model_provider !== provider) { o.payload.model_provider = provider; touched = true; }
      if (dropCreator) for (const k of Object.keys(o.payload)) if (CREATOR_RE.test(k)) { delete o.payload[k]; touched = true; }
    } else if (o?.type === 'event_msg' && o.payload?.type === 'thread_settings_applied') {
      const s = o.payload.thread_settings;
      if (s && typeof s === 'object' && 'model_provider_id' in s && s.model_provider_id !== provider) { s.model_provider_id = provider; touched = true; }
    }
    if (!touched) return line;
    changed += 1;
    return JSON.stringify(o);
  });
  return { text: out.join('\n'), changed };
}

/** home 配置里的当前提供方（顶层 model_provider，第一个 [段] 之前）；没写就是 Codex 内置的 openai。 */
export function providerOfHome(home) {
  let text = '';
  try { text = readFileSync(path.join(home, 'config.toml'), 'utf8'); } catch { return 'openai'; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) break;
    const m = /^model_provider\s*=\s*["']([^"']+)["']/.exec(line);
    if (m) return m[1];
  }
  return 'openai';
}

// node:sqlite 用到时才载（载入会打一条实验特性警告；没有这个模块的 Node 就跳过清理）
let sqliteMod;
function sqlite() {
  if (sqliteMod === undefined) {
    try { sqliteMod = createRequire(import.meta.url)('node:sqlite'); } catch { sqliteMod = null; }
  }
  return sqliteMod;
}
const DB_RE = /^(?:state|thread_history)_\d+\.sqlite$/;
const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

/**
 * 删掉 home 里这个线程的旧行：各表 thread_id 列等于它的行，再删 threads 表里 id 等于它的那行。
 * 库不在就跳过；被占着（进程正在写）的库记进 locked，别的错记进 failed——都不抛，调用方决定要不要停进程重试。
 * @returns {{ removed: number, locked: string[], failed: string[] }}
 */
export function purgeThreadRows(home, threadId) {
  const out = { removed: 0, locked: [], failed: [] };
  const mod = sqlite();
  if (!mod?.DatabaseSync || !home || !threadId) return out;
  let names = [];
  try { names = readdirSync(home).filter((n) => DB_RE.test(n)); } catch { return out; }
  for (const name of names) {
    let db = null;
    let began = false;
    try {
      db = new mod.DatabaseSync(path.join(home, name));
      db.exec('PRAGMA busy_timeout = 1500');
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name));
      // threads 放最后：别的表外键指着它
      tables.sort((a, b) => (a === 'threads') - (b === 'threads'));
      db.exec('BEGIN IMMEDIATE');
      began = true;
      for (const t of tables) {
        const cols = db.prepare(`PRAGMA table_info(${quote(t)})`).all().map((c) => String(c.name));
        if (cols.includes('thread_id')) out.removed += Number(db.prepare(`DELETE FROM ${quote(t)} WHERE thread_id = ?`).run(threadId).changes) || 0;
        if (t === 'threads' && cols.includes('id')) out.removed += Number(db.prepare(`DELETE FROM ${quote(t)} WHERE id = ?`).run(threadId).changes) || 0;
      }
      db.exec('COMMIT');
      began = false;
    } catch (e) {
      if (began) { try { db.exec('ROLLBACK'); } catch {} }
      (/busy|locked/i.test(String(e?.message || e)) ? out.locked : out.failed).push(name);
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return out;
}

/** 测试用：模拟没有 node:sqlite。 */
export function _setSqliteForTest(mod) { sqliteMod = mod === undefined ? undefined : mod; }
