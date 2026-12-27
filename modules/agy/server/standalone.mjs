// Antigravity「对话」：不属于任何项目 / 文件夹的会话（官方客户端侧栏的「会话」区，内部 id outside-of-project）。
//
// 哪些会话算对话（任一即是）：
//   1. 官方客户端里不选项目发起的：agy 摘要库 conversation_summaries.db 里 project_id = 'outside-of-project'。
//      session/list 不带 project_id，只能到库里查（只读打开、立即关闭，不碰 agy 的任何文件）。
//      这类会话 workspace_uris 为空，agy 给它的工作目录是 <数据目录>/brain/<id>/scratch。
//   2. bridge 里「新建对话」发起的：ACP 的 session/new 没法指定项目（实测 _meta 里写什么都被记成
//      default-cli-project；官方客户端把不在项目表里的会话一律归进「会话」区，所以在官方那边也是对话），
//      只能靠工作目录认——每条对话一只独立空目录，落在下面的对话根里，路径在根内即是对话。
//
// 对话根必须在任何 git 仓库之外（agy 会沿目录找 AGENTS.md，同 daemon-cwd 迁到临时目录的理由）：
//   主机身份 → ~/.bridge-agy-chats；成员 → <dataDir>/agy-chats（在其工作空间内，authorizeProjectPath 放行）。
// 不做回收：官方对话也不清理；目录里是这条对话自己产出的文件，跟着会话走。

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { agyDataDirsOf } from './acp/index.mjs';

export const OUTSIDE_OF_PROJECT = 'outside-of-project';
const ID_RE = /^[0-9a-f-]{8,64}$/i;

const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
function within(root, p) {
  if (!root || !p) return false;
  const rel = path.relative(fold(path.resolve(root)), fold(path.resolve(p)));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function standaloneRoot(ctx) {
  const override = String(process.env.AGY_STANDALONE_ROOT || '').trim();
  if (override) return path.resolve(override);
  if (!ctx || ctx.kind === 'admin') return path.join(os.homedir(), '.bridge-agy-chats');
  return path.join(ctx.dataDir || ctx.cwd || os.tmpdir(), 'agy-chats');
}

/** 给一条新对话铸一只空工作目录 */
export function mintStandaloneDir(ctx) {
  const dir = path.join(standaloneRoot(ctx), crypto.randomUUID());
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 路径是不是 bridge 铸的对话目录 */
export function isStandaloneCwd(ctx, cwd) {
  return within(standaloneRoot(ctx), cwd);
}

// ── 官方客户端里不选项目发起的会话：查摘要库 ──
let sqliteMod;
function openReadOnly(file) {
  if (sqliteMod === undefined) {
    try { sqliteMod = createRequire(import.meta.url)('node:sqlite'); } catch { sqliteMod = null; }
  }
  if (!sqliteMod?.DatabaseSync || !existsSync(file)) return null;
  return new sqliteMod.DatabaseSync(file, { readOnly: true });
}

function statKey(file) {
  try { const st = statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return ''; }
}

const idCache = new Map(); // 库文件 → { key, ids:Set }
function readOutsideIds(file) {
  const key = `${statKey(file)}|${statKey(file + '-wal')}`;
  const hit = idCache.get(file);
  if (hit && hit.key === key) return hit.ids;
  const ids = new Set();
  let db = null;
  try {
    db = openReadOnly(file);
    if (db) {
      const rows = db.prepare('SELECT conversation_id AS id FROM conversation_summaries WHERE project_id = ?').all(OUTSIDE_OF_PROJECT);
      for (const r of rows) if (r?.id) ids.add(String(r.id));
    }
  } catch {
    // 老版本 agy 的库没有 project_id 列、库正被改写等：当作没有，下次文件变了再读
  } finally {
    try { db?.close(); } catch {}
  }
  if (idCache.size > 16) idCache.clear();
  idCache.set(file, { key, ids });
  return ids;
}

/** 这个身份名下，官方客户端里不选项目发起的会话 id 集合 */
export function outsideProjectIds(ctx, dataDirs = agyDataDirsOf(ctx)) {
  const out = new Set();
  // 进沙箱的成员没有官方客户端里发起的会话；他的库也不在服务进程里打开（member/db.mjs）
  if (boxed(ctx)) return out;
  for (const dir of dataDirs || []) {
    if (!dir) continue;
    for (const id of readOutsideIds(path.join(dir, 'conversation_summaries.db'))) out.add(id);
  }
  return out;
}

/** 某条会话是不是对话（cwd 已知时一并按目录认） */
export function isStandaloneSession(ctx, sessionId, cwd = '', ids = null) {
  if (cwd && isStandaloneCwd(ctx, cwd)) return true;
  const id = String(sessionId || '');
  if (!ID_RE.test(id)) return false;
  return (ids || outsideProjectIds(ctx)).has(id);
}

/** 官方对话在 agy 里的工作目录 <数据目录>/brain/<id>/scratch；不是官方对话或目录不在就回空 */
export function officialScratchDir(ctx, sessionId, dataDirs = agyDataDirsOf(ctx)) {
  const id = String(sessionId || '');
  if (!ID_RE.test(id)) return '';
  if (!outsideProjectIds(ctx, dataDirs).has(id)) return '';
  for (const dir of dataDirs || []) {
    if (!dir) continue;
    const p = path.join(dir, 'brain', id, 'scratch');
    try { if (statSync(p).isDirectory()) return p; } catch {}
  }
  return '';
}
