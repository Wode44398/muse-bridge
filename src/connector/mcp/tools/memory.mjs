// 连接器 · 记忆（memory）：读索引、读单篇、搜正文、按规矩写 / 删。记忆目录与 bridge 里的 Claude 在同一个工作目录用的是同一个
// （协作空间里是共用记忆目录，否则是 Claude Code 自己的自动记忆目录，找法见 runtime/memory-graph.mjs）。
// 写的时候替模型把格式守住：frontmatter（name / description / metadata.type / last_edited_by / modified，库里原有的别的 metadata 键保留）、
// 索引里一行指针且全库只出现一次（已有就原地改那一行，在哪个分区索引就留在哪）。

import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { searchMemoryText } from '../../../runtime/memory-graph.mjs';
import { noteWrites } from '../../../collab/memory/index.mjs';
import { memoryDirOf, projectDir } from './context.mjs';
import { text, fail } from '../common.mjs';

const TYPES = ['user', 'feedback', 'project', 'reference'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const INDEX_RE = /^MEMORY(-[A-Za-z0-9_-]+)?\.md$/;

async function dirFor(conn, project) {
  const ws = projectDir(conn, project);
  const m = await memoryDirOf(conn.ctx, ws);
  if (!m) throw new Error('这个工作目录没有记忆目录：' + ws);
  return m.dir;
}

function inside(dir, rel) {
  const abs = path.resolve(dir, rel);
  const root = path.resolve(dir);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('路径不在记忆目录里：' + rel);
  return abs;
}

async function indexFiles(dir) {
  try { return (await fsp.readdir(dir)).filter((f) => INDEX_RE.test(f)).sort((a, b) => (a === 'MEMORY.md' ? -1 : b === 'MEMORY.md' ? 1 : a.localeCompare(b))); }
  catch { return []; }
}

const note = (conn, files) => { try { noteWrites(conn.ctx, { agent: 'claude', sid: null, files: files.map((p) => ({ path: p, at: Date.now() })), via: 'tool', origin: 'user' }); } catch {} };

// frontmatter：只认最外层的 name / description 与 metadata 下一层的键（库里就这个形状），别的原样不认
function parseFront(raw) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  let inMeta = false;
  for (const ln of m[1].split(/\r?\n/)) {
    if (/^metadata:\s*$/.test(ln)) { inMeta = true; continue; }
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(ln);
    if (top) { inMeta = false; continue; }
    const sub = /^\s{2,}([A-Za-z_][\w-]*):\s*(.*)$/.exec(ln);
    if (inMeta && sub) meta[sub[1]] = sub[2];
  }
  return { meta, body: raw.slice(m[0].length) };
}
const yamlStr = (s) => {
  const v = String(s ?? '').replace(/\r?\n/g, ' ').trim();
  return /^[\w一-鿿（）【】，。、；：「」\s.\-/@()[\]+&!?·—:,]*$/.test(v) && !/^[\s\-?:[]/.test(v) && !/:\s|\s#/.test(v) ? v : JSON.stringify(v);
};

async function writeMemory(conn, a) {
  const dir = await dirFor(conn, a.project);
  const name = String(a.name || '').trim();
  if (!NAME_RE.test(name)) return fail('name 只能用字母、数字、下划线、连字符（文件名 = name.md），例如 project_bridge_connector');
  if (!a.description || !String(a.description).trim()) return fail('缺少 description（一句话，单看它就能判断相关不相关）');
  const type = String(a.type || '');
  if (!TYPES.includes(type)) return fail('type 只能是 ' + TYPES.join(' / '));
  if (typeof a.body !== 'string' || !a.body.trim()) return fail('缺少 body（正文；feedback / project 类补 Why 与 How to apply）');
  await fsp.mkdir(dir, { recursive: true });
  const file = inside(dir, name + '.md');
  let old = null;
  try { old = await fsp.readFile(file, 'utf8'); } catch {}
  const keep = old ? parseFront(old).meta : {};
  const meta = { ...keep, type, last_edited_by: 'claude', modified: new Date().toISOString() };
  delete meta.name; delete meta.description;
  const front = ['---', `name: ${name}`, `description: ${yamlStr(a.description)}`, 'metadata:',
    ...Object.entries(meta).map(([k, v]) => `  ${k}: ${typeof v === 'string' && v.startsWith('"') ? v : yamlStr(v)}`), '---', ''].join('\n');
  await fsp.writeFile(file, front + '\n' + a.body.replace(/^\s+/, '').replace(/\s*$/, '\n'), 'utf8');

  // 索引：已有指针原地改；没有就加进目标索引
  const title = String(a.title || '').trim() || String(a.description).trim().slice(0, 40);
  const hook = String(a.hook || '').trim() || String(a.description).trim();
  const line = `- [${title.replace(/[[\]]/g, '')}](${name}.md) — ${hook.replace(/\r?\n/g, ' ')}`;
  const ref = `](${name}.md)`;
  const idxs = await indexFiles(dir);
  let placed = '';
  const touched = [file];
  for (const f of idxs) {
    const p = path.join(dir, f);
    const t = await fsp.readFile(p, 'utf8');
    if (!t.includes(ref)) continue;
    let done = false;
    const next = t.split(/\r?\n/).filter((ln) => {
      if (!ln.includes(ref)) return true;
      if (done) return false;   // 同一篇在一个索引里出现了两次：只留一行
      done = true;
      return true;
    }).map((ln) => (ln.includes(ref) && !placed ? line : ln)).join(t.includes('\r\n') ? '\r\n' : '\n');
    if (!placed) { placed = f; await fsp.writeFile(p, next, 'utf8'); touched.push(p); }
    else {
      // 别的索引里也有：去掉（全库只出现一次）
      const pruned = t.split(/\r?\n/).filter((ln) => !ln.includes(ref)).join(t.includes('\r\n') ? '\r\n' : '\n');
      await fsp.writeFile(p, pruned, 'utf8'); touched.push(p);
    }
  }
  if (!placed) {
    const want = a.partition ? `MEMORY-${String(a.partition).replace(/^MEMORY-|\.md$/g, '')}.md` : 'MEMORY.md';
    if (!INDEX_RE.test(want)) return fail('partition 写错了：' + a.partition);
    const target = idxs.includes(want) ? want : 'MEMORY.md';
    const p = path.join(dir, target);
    let t = '';
    try { t = await fsp.readFile(p, 'utf8'); } catch { t = '# Memory Index\n'; }
    const nl = t.includes('\r\n') ? '\r\n' : '\n';
    await fsp.writeFile(p, t.replace(/\s*$/, '') + nl + line + nl, 'utf8');
    placed = target + (target !== want ? `（没有 ${want}，写进了总索引）` : '');
    touched.push(p);
  }
  note(conn, touched);
  return text(`${old ? '已更新' : '已新建'} ${file}\n索引：${placed}\n${line}`);
}

async function deleteMemory(conn, a) {
  const dir = await dirFor(conn, a.project);
  const name = String(a.name || '').trim().replace(/\.md$/, '');
  if (!NAME_RE.test(name) || INDEX_RE.test(name + '.md')) return fail('name 不对（不能删索引文件）');
  const file = inside(dir, name + '.md');
  try { await fsp.unlink(file); } catch { return fail('没有这篇：' + file); }
  const ref = `](${name}.md)`;
  const touched = [file];
  for (const f of await indexFiles(dir)) {
    const p = path.join(dir, f);
    const t = await fsp.readFile(p, 'utf8');
    if (!t.includes(ref)) continue;
    await fsp.writeFile(p, t.split(/\r?\n/).filter((ln) => !ln.includes(ref)).join(t.includes('\r\n') ? '\r\n' : '\n'), 'utf8');
    touched.push(p);
  }
  note(conn, touched);
  return text(`已删 ${file}，并从索引里去掉了它的指针`);
}

async function memoryTool(conn, a) {
  const action = String(a.action || 'index');
  try {
    if (action === 'write') return await writeMemory(conn, a);
    if (action === 'delete') return await deleteMemory(conn, a);
    const dir = await dirFor(conn, a.project);
    if (action === 'index') {
      let idx = '';
      try { idx = await fsp.readFile(path.join(dir, 'MEMORY.md'), 'utf8'); } catch { idx = '（还没有 MEMORY.md）'; }
      const parts = (await indexFiles(dir)).filter((f) => f !== 'MEMORY.md');
      return text(`记忆目录：${dir}\n分区索引：${parts.join('、') || '（没有）'}\n\n${idx}`);
    }
    if (action === 'read') {
      const want = String(a.name || '').trim();
      if (!want) return fail('缺少 name（篇名，或 MEMORY-<区>.md 这类索引文件名）');
      const rel = want.endsWith('.md') ? want : want + '.md';
      const abs = inside(dir, rel);
      try { return text(`${abs}\n\n${await fsp.readFile(abs, 'utf8')}`); } catch { return fail('没有这篇：' + abs); }
    }
    if (action === 'search') {
      if (!a.q) return fail('缺少 q');
      const hits = await searchMemoryText(dir, a.q);
      return text(hits.length ? hits.slice(0, 60).map((h) => `${h.rel} — ${h.snip}`).join('\n') : `正文里没有「${a.q}」（标题和钩子在索引里，用 action:"index" 看）`);
    }
    return fail('action 只能是 index / read / search / write / delete');
  } catch (e) { return fail(String(e?.message || e)); }
}

export function memoryTools() {
  return [{
    name: 'memory', group: 'memory', scope: 'bridge', title: '记忆',
    description: '这个工作目录的长期记忆（和 bridge 里的 Claude 同一个目录）。action：index 看总索引与分区索引列表；read 读一篇（name = 篇名或 MEMORY-<区>.md）；search 搜正文（q）；'
      + 'write 写一篇（name、description、type=user|feedback|project|reference、body 必填；title / hook 是索引那一行的标题和钩子；partition 指定写进哪个分区索引，如 bridge-server）——格式与索引由工具守住，已有同名的就是更新；delete 删一篇并去掉索引指针。'
      + '写之前先 index / search 看有没有同主题的旧条目，有就改它。不记代码结构、git 查得到的、只对这一轮有用的；不写密钥与隐私。project = 项目文件夹（同 bridge_context）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['index', 'read', 'search', 'write', 'delete'] },
        project: { type: 'string' }, name: { type: 'string' }, q: { type: 'string' },
        description: { type: 'string' }, type: { type: 'string', enum: TYPES }, body: { type: 'string' },
        title: { type: 'string' }, hook: { type: 'string' }, partition: { type: 'string' },
      },
      required: ['action'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
    run: (conn, a) => memoryTool(conn, a),
  }];
}
