import { createRequire } from 'node:module';
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { createZstdDecompress } from 'node:zlib';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fold } from '@bridge/core/project-paths.mjs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { PROJECTLESS } from '../projectless.mjs';
import { localHome } from '../pool/homes.mjs';
import { authorizeProjectPath, listProjects } from '../codex-projects.mjs';
import { readRollout } from '../journal/rollout.mjs';
import { joinsPrevious } from '../agents/codex/continue-text.mjs';

function open(prefix) {
  const home = localHome();
  let names;
  try { names = readdirSync(home); } catch { throw new Error('未找到本机 Codex 数据库'); }
  const name = names.filter(n => new RegExp('^' + prefix + '_\\d+\\.sqlite$').test(n))
    .sort((a,b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!name) throw new Error('未找到本机 Codex 数据库');
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  return new DatabaseSync(path.join(home, name), { readOnly: true });
}

// 旧版的 originator 只写在首行。Bridge 与桌面端都用 vscode，不能只按 source 筛选。
const origins = new Map();
async function origin(file, id) {
  if (!file) return '';
  if (origins.has(file)) return origins.get(file);
  const input = createReadStream(file, { highWaterMark: 16384 });
  const stream = file.endsWith('.zst') ? input.pipe(createZstdDecompress()) : input;
  if (input !== stream) input.on('error', e => stream.destroy(e));
  try {
    let line = '';
    stream.setEncoding('utf8');
    for await (const part of stream) {
      line += part;
      if (line.includes('\n')) {
        const { type, payload } = JSON.parse(line.split('\n', 1)[0]);
        if (type !== 'session_meta' || (payload.id || payload.session_id) !== id) break;
        origins.set(file, payload.originator || '');
        return origins.get(file);
      }
      if (line.length > 2_000_000) break;
    }
  } catch {} finally { input.destroy(); }
  return '';
}

function filesById() {
  const files = new Map();
  function visit(dir, depth) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) visit(file, depth + 1);
      const id = e.name.match(/^rollout-.*-([a-f0-9-]{36})\.jsonl(?:\.zst)?$/i)?.[1];
      if (e.isFile() && id && !files.has(id)) files.set(id, file);
    }
  }
  for (const dir of ['sessions','archived_sessions']) visit(path.join(localHome(), dir), 0);
  return files;
}

// 旧客户端即使有项目也会在数据库里留下空 project_id，不能按空值或目录名猜测。
function desktopChats() {
  let state;
  try { state = JSON.parse(readFileSync(path.join(localHome(), '.codex-global-state.json'), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return new Set();
    throw new Error('无法读取桌面端数据');
  }
  const ids = state?.['projectless-thread-ids'];
  const chats = new Set(Array.isArray(ids) ? ids : []);
  for (const [id, assignment] of Object.entries(state?.['thread-project-assignments'] || {})) {
    if (assignment?.projectKind === PROJECTLESS) chats.add(id);
    else if (assignment?.projectId) chats.delete(id);
  }
  return chats;
}

export async function scan(ctx) {
  const db = open('state');
  let projects, rows;
  try {
    projects = db.prepare('SELECT p.name, r.path FROM projects p JOIN project_roots r ON r.project_id=p.id ORDER BY p.position,r.position').all();
    rows = db.prepare("SELECT id,cwd,originator,name,title,archived,is_pinned,model,created_at,updated_at,updated_at_ms FROM threads WHERE source='vscode' AND attached_thread_parent_id IS NULL ORDER BY updated_at DESC").all();
  } finally { db.close(); }
  const files = filesById();
  const chats = desktopChats();
  // 桌面端会先建立只含 session_meta 的空线程。首轮落盘后才进入可导入清单。
  let history, recorded;
  try {
    history = open('thread_history');
    recorded = new Set(history.prepare("SELECT DISTINCT thread_id FROM thread_items WHERE item_type='userMessage'").all().map(r => r.thread_id));
  } catch {} finally { history?.close(); }
  const known = new Set(listProjects(ctx.codexProjects).map(p => fold(p.path)));
  const groups = new Map();
  const byPath = new Map();
  function group(raw, label) {
    if (!raw || !path.isAbsolute(raw)) return;
    const dir = path.normalize(process.platform === 'win32' ? raw.replace(/^\\\\\?\\([A-Za-z]:)/,'$1') : raw);
    if (byPath.has(dir)) return byPath.get(dir);
    let target;
    try { target = authorizeProjectPath(ctx, dir); } catch {}
    const key = createHash('sha256').update(fold(target || dir)).digest('hex').slice(0,32);
    if (!groups.has(key)) groups.set(key, { key, name: label || path.basename(dir) || dir, path: target || dir,
      missing: !target, exists: known.has(fold(target || dir)), workspace: label != null, threads: [] });
    byPath.set(dir, groups.get(key));
    return groups.get(key);
  }
  for (const p of projects) group(p.path, p.name || '');
  for (const row of rows) {
    if (!ID_RE.test(row.id)) continue;
    const file = files.get(row.id);
    if ((row.originator || await origin(file, row.id)) !== 'Codex Desktop') continue;
    if (recorded && !recorded.has(row.id)) {
      if (!file) continue;
      const data = await readRollout(file,row.id).catch(() => null);
      if (!data) continue;
      if (![...data.turns.values()].some(t => t.user !== undefined)) continue;
    }
    const thread = { id: row.id, title: (row.name || row.title || '').replace(/\s+/g,' ').slice(0,160),
      updated: row.updated_at_ms || row.updated_at * 1000, created: row.created_at * 1000, model: row.model,
      pinned: !!row.is_pinned, archived: !!row.archived, file };
    if (chats.has(row.id)) {
      const key = PROJECTLESS;
      if (!groups.has(key)) groups.set(key, { key, projectless:true, name:'无项目', path:'', threads:[] });
      let workspacePath = '';
      if (row.cwd && path.isAbsolute(row.cwd)) {
        const dir = path.normalize(process.platform === 'win32' ? row.cwd.replace(/^\\\\\?\\([A-Za-z]:)/,'$1') : row.cwd);
        try { workspacePath = authorizeProjectPath(ctx, dir); } catch {}
      }
      groups.get(key).threads.push({ ...thread, workspacePath });
      continue;
    }
    const g = group(row.cwd);
    if (!g) continue;
    g.threads.push(thread);
  }
  return [...groups.values()];
}

function attachment(item) {
  if (item.type !== 'localImage' || !item.path || !path.isAbsolute(item.path)) return [];
  try {
    const st = statSync(item.path);
    if (st.isFile()) return [{ kind: 'image', name: path.basename(item.path), path: item.path, size: st.size }];
  } catch {}
  return [];
}

// 侧栏只存可见正文。完整工具、图片和推理摘要仍由原生 thread/turns/list 按页读取。
export async function transcript(row) {
  const turns = new Map();
  let db;
  try {
    db = open('thread_history');
    const active = db.prepare("SELECT 1 FROM thread_turns WHERE thread_id=? AND status='inProgress' LIMIT 1").get(row.id);
    if (active && Date.now() - row.updated < 3600000) return [];
    const items = db.prepare("SELECT i.turn_id,i.item_json,i.created_at_ms,t.status FROM thread_items i JOIN thread_turns t ON t.thread_id=i.thread_id AND t.turn_id=i.turn_id WHERE i.thread_id=? AND i.item_type IN ('userMessage','agentMessage') ORDER BY i.rollout_ordinal");
    for (const r of items.iterate(row.id)) {
      if (r.status === 'inProgress') continue;
      const it = JSON.parse(r.item_json);
      if (!turns.has(r.turn_id)) turns.set(r.turn_id, { user: [], assistant: [], attachments: [] });
      const t = turns.get(r.turn_id);
      t.record = { turnId: r.turn_id, at: r.created_at_ms, status: r.status, model: row.model };
      if (it.type === 'userMessage') {
        t.user.push(it.content.map(x => x.text || '').join('\n').trim());
        t.attachments.push(...it.content.flatMap(attachment));
      } else if (it.text) t.assistant.push(it.text);
    }
  } catch (e) {
    if (!row.file) throw e;
    turns.clear();
  } finally { db?.close(); }
  if (!turns.size && row.file) {
    for (const t of (await readRollout(row.file, row.id)).turns.values()) {
      if (t.user === undefined) continue;
      turns.set(t.turnId, { user: [t.user], assistant: t.entries.filter(e => e.kind === 'assistant').map(e => e.text),
        attachments: [], record: { at: t.at, turnId: t.turnId, model: t.model } });
    }
  }
  // 提问的答复、没跑成接着跑的，都并回前一轮：同一轮，编号认前一段的
  let prev = null;
  for (const [id, t] of turns) {
    if (prev && joinsPrevious(t.user[0])) {
      prev.assistant.push(...t.assistant);
      prev.record = { ...t.record, turnId: prev.record.turnId };
      turns.delete(id);
    } else if (t.user.length) prev = t;
  }
  return [...turns.values()].filter(t => t.user.length).flatMap(t => [
    { role: 'user', text: t.user.join('\n'), attachments: t.attachments },
    { role: 'assistant', text: t.assistant.join('\n\n'), attachments: [], record: t.record },
  ]);
}
