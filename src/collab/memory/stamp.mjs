// 共用记忆的「盖章」（协作第 5 期 M0，设计见 design/全agent协作-第5期落地方案.md 4.3）：
// 确定是哪一家写的、而文件里的 metadata.last_edited_by / modified 写错或没写时，只改这两行，其余字节逐字不变（BOM、CRLF 照留）。
//
//   stampText(text, { by, at })        纯函数 → { text, changed, skip? }
//   applyStampSync(abs, { expectHash, by, at, root }) 读盘 → 核哈希 → 改 → 写，同步连着做；root 给了先过 safeFile；绝不抛
//   applyStamp(...)                     同上，返回 Promise（老接口）
//   safeFile(root, abs) / hashFileSync(abs, root)  路径上没有联接 / 符号链接、是普通文件、真实路径仍在记忆目录里才碰
//   frontmatterStyle(text)              'none' | 'flow' | 'quoted' | 'ok'（体检用）
//   readEditor(text) / readModified(text)   frontmatter 里自称的最后编辑方 / 修改时刻（顶层或 metadata 下都认）
//   hashBuf / hashFile                  内容指纹（变更日志与清单共用）
//   noteSelfWrite / isSelfWrite         bridge 自己写的（盖章、骨架）：监听看到同样内容的变化时吞掉，防回环
//
// 不碰：没有 frontmatter 的、metadata 是行内写法的（`metadata: { … }`）、索引文件（MEMORY.md、MEMORY-*.md）。
import { createHash } from 'node:crypto';
import { promises as fsp, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const STALE_MS = 5 * 60_000;       // modified 比这次写入早这么多以上才算「过时」
const MAX_HASH_BYTES = 1024 * 1024;      // 记忆不该这么大：更大的按大小 + 修改时刻当指纹

/** MEMORY.md / MEMORY-<区>.md：索引，不带 frontmatter，不盖章。 */
export const isIndexName = (name) => /^MEMORY(-.+)?\.md$/i.test(path.basename(String(name || '')));

export function hashBuf(buf) {
  return createHash('sha1').update(buf).digest('hex');
}

/** 文件指纹：{ hash, size, mtime, text? }；不存在 → null。text 只在 ≤1MB 时给（utf8）。 */
export async function hashFile(abs) {
  let st;
  try { st = await fsp.stat(abs); } catch { return null; }
  if (!st.isFile()) return null;
  if (st.size > MAX_HASH_BYTES) return { hash: `big:${st.size}:${Math.floor(st.mtimeMs)}`, size: st.size, mtime: st.mtimeMs };
  let buf;
  try { buf = await fsp.readFile(abs); } catch { return null; }
  return { hash: hashBuf(buf), size: buf.length, mtime: st.mtimeMs, text: buf.toString('utf8') };
}

// —— bridge 自己写的（防回环）——
const SELF_TTL_MS = 10_000;
const selfWrites = new Map();   // 规整后的绝对路径 → { hash, until }
const keyOf = (abs) => { const r = path.resolve(String(abs || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };

export function noteSelfWrite(abs, hash, now = Date.now()) {
  selfWrites.set(keyOf(abs), { hash, until: now + SELF_TTL_MS });
  if (selfWrites.size > 500) selfWrites.delete(selfWrites.keys().next().value);
}

/** 这次看到的内容是不是 bridge 自己刚写的那份（10 秒内、哈希相同）。 */
export function isSelfWrite(abs, hash, now = Date.now()) {
  const k = keyOf(abs);
  const hit = selfWrites.get(k);
  if (!hit) return false;
  if (hit.until < now) { selfWrites.delete(k); return false; }
  return hit.hash === hash;
}

export function _resetSelfWrites() { selfWrites.clear(); }

// —— frontmatter 解析（只认最常见的 YAML 子集：顶层 key: value、metadata 下一层缩进的 key: value）——

const OPEN_RE = /^---[ \t]*(\r\n|\n)/;
// 顶层键：YAML 里常见的写法（含中文等非 ASCII 字母、数字、下划线、点、连字符）
const KEY_LINE = /^[\p{L}_][\p{L}\p{N}_.-]*\s*:(\s|$)/u;
// 记忆 frontmatter 的标志键：至少有一个才算记忆的 frontmatter
const MEMORY_KEYS = new Set(['name', 'description', 'metadata', 'type', 'last_edited_by', 'modified']);

/**
 * 切出 frontmatter：{ bom, start, end, eol, lines: [{ text, sep }] } | null。
 * start..end 是两条 --- 之间的那一段（不含两条 --- 本身）；lines 保留各自的换行符（sep，最后一行是 ''）。
 */
function splitFrontmatter(text, { anyKeys = false } = {}) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = bom ? text.slice(1) : text;
  const open = OPEN_RE.exec(body);
  if (!open) return null;
  const eol = open[1];
  const from = open[0].length;
  const lines = [];
  let pos = from;
  // 逐行找结束的 ---
  while (pos <= body.length) {
    const nl = body.indexOf('\n', pos);
    let content = body.slice(pos, nl < 0 ? body.length : nl);
    let sep = nl < 0 ? '' : '\n';
    if (content.endsWith('\r')) { content = content.slice(0, -1); sep = '\r' + sep; }
    if (/^---[ \t]*$/.test(content)) {
      // 两条 --- 之间得像 YAML：至少一个顶层键，而且每一行都是键值 / 列表项 / 注释 / 缩进续行（带引号的键也算，但记下来——盖不了章）。
      // 不然就是正文里恰好有两条分隔线，当没有 frontmatter（审查：盖章曾把 YAML 行插进正文）
      // 还得至少有一个记忆 frontmatter 认得的顶层键（MEMORY_KEYS）：别的文档（比如正文开头是一段别的 YAML 配置）当没有 frontmatter，不往里插署名
      let keys = 0, quoted = false, known = false;
      for (const l of lines) {
        const t = l.text;
        if (!t.trim()) continue;
        if (KEY_LINE.test(t)) { keys++; if (MEMORY_KEYS.has(t.slice(0, t.indexOf(':')).trim())) known = true; continue; }
        const q = /^["']([^"'\r\n]+)["']\s*:(\s|$)/.exec(t);
        if (q) { keys++; quoted = true; if (MEMORY_KEYS.has(q[1].trim())) known = true; continue; }
        if (/^\s/.test(t) || /^-(\s|$)/.test(t) || /^#/.test(t)) { if (/^\s+["'][^"'\r\n]+["']\s*:(\s|$)/.test(t)) quoted = true; continue; }
        return null;
      }
      if (!keys || (!known && !anyKeys)) return null;   // anyKeys：只看像不像 YAML（体检区分「没有」与「没有记忆字段」）
      return { bom, start: bom.length + from, end: bom.length + pos, eol, lines, quoted };
    }
    lines.push({ text: content, sep });
    if (nl < 0) break;
    pos = nl + 1;
  }
  return null;
}

const KV_RE = /^(\s*)([\p{L}_][\p{L}\p{N}_.-]*)\s*:\s*(.*)$/u;
const unquote = (v) => String(v || '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();

function scan(lines) {
  const top = new Map();       // key → line index
  let meta = -1;               // metadata: 那一行
  let metaInline = false;
  let metaIndent = '';
  const metaKeys = new Map();  // key → line index
  let metaEnd = -1;            // metadata 块最后一行（子行）
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    if (!t.trim() || /^\s*#/.test(t)) continue;
    const kv = KV_RE.exec(t);
    if (!kv) continue;
    const [, ind, k, v] = kv;
    if (!ind) {
      if (k === 'metadata') { meta = i; metaInline = !!v.trim() && !/^#/.test(v.trim()); }
      else top.set(k, i);
      continue;
    }
    // 缩进行：只当它紧跟在 metadata 块里（中间没有别的顶层键）才算 metadata 的子键
    if (meta >= 0 && !metaInline && [...top.values()].every((j) => j < meta)) {
      if (!metaIndent) metaIndent = ind;
      if (ind === metaIndent) metaKeys.set(k, i);
      metaEnd = i;
    }
  }
  return { top, meta, metaInline, metaIndent, metaKeys, metaEnd };
}

/** frontmatter 里自称的某一项（metadata 下优先，其次顶层）；没有 → ''。 */
function readField(text, key) {
  const fm = splitFrontmatter(String(text || ''));
  if (!fm) return '';
  const s = scan(fm.lines);
  const i = s.metaKeys.has(key) ? s.metaKeys.get(key) : s.top.get(key);
  if (i === undefined) return '';
  return unquote(KV_RE.exec(fm.lines[i].text)?.[3] || '').replace(/\s+#.*$/, '');
}

export const readEditor = (text) => readField(text, 'last_edited_by').toLowerCase();
export const readModified = (text) => readField(text, 'modified');
export const hasFrontmatter = (text) => !!splitFrontmatter(String(text || ''));
/** metadata 是不是行内写法（`metadata: { … }`）——盖不了章。 */
export function isFlowMetadata(text) {
  const fm = splitFrontmatter(String(text || ''));
  return !!fm && scan(fm.lines).metaInline;
}
/**
 * frontmatter 的写法：'none'（没有 / 不像 YAML）| 'nokeys'（是 YAML，但一个记忆字段都没有：name / description / metadata / type / last_edited_by / modified）
 * | 'flow'（metadata 行内写法）| 'quoted'（带引号的键）| 'ok'。体检据此报 no-frontmatter / bad-frontmatter-style。
 */
export function frontmatterStyle(text) {
  const fm = splitFrontmatter(String(text || ''));
  if (!fm) return splitFrontmatter(String(text || ''), { anyKeys: true }) ? 'nokeys' : 'none';
  if (fm.quoted) return 'quoted';
  return scan(fm.lines).metaInline ? 'flow' : 'ok';
}

// modified 合不合格：ISO 时刻不早于这次写入 STALE_MS；只写了日期（2026-12-06）的，和这次写入是同一天（UTC 或本地）就算合格
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function modifiedOk(raw, at) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s === new Date(at).toISOString().slice(0, 10) || s === ymd(new Date(at));
  const t = Date.parse(s);
  return Number.isFinite(t) && t >= at - STALE_MS;
}

/**
 * 核对并改正 last_edited_by / modified。at = 这次写入的时刻（毫秒）。
 * → { text, changed, skip?: 'no-frontmatter' | 'flow-style' | 'same' | 'bad-args' }
 */
export function stampText(text, { by, at } = {}) {
  const src = String(text ?? '');
  if (!by || !/^[a-z][a-z0-9-]{1,15}$/.test(String(by)) || !Number.isFinite(at)) return { text: src, changed: false, skip: 'bad-args' };
  const fm = splitFrontmatter(src);
  if (!fm) return { text: src, changed: false, skip: 'no-frontmatter' };
  if (fm.quoted) return { text: src, changed: false, skip: 'quoted-keys' };   // 带引号的键认不出：硬插会出重复键
  const s = scan(fm.lines);
  if (s.metaInline) return { text: src, changed: false, skip: 'flow-style' };
  const iso = new Date(at).toISOString();
  const curBy = readEditor(src);
  if (curBy === by && modifiedOk(readModified(src), at)) return { text: src, changed: false, skip: 'same' };

  const lines = fm.lines.map((l) => ({ ...l }));
  const setLine = (i, key, val) => {
    const kv = KV_RE.exec(lines[i].text);
    lines[i].text = `${kv ? kv[1] : ''}${key}: ${val}`;
  };
  const inserts = [];   // { after, text }
  const want = [['last_edited_by', by], ['modified', iso]];
  if (s.meta >= 0) {
    const indent = s.metaIndent || '  ';
    const after = s.metaEnd >= 0 ? s.metaEnd : s.meta;
    for (const [k, v] of want) {
      if (s.metaKeys.has(k)) setLine(s.metaKeys.get(k), k, v);
      else if (s.top.has(k)) setLine(s.top.get(k), k, v);    // 老写法放在顶层的：就地改
      else inserts.push({ after, text: `${indent}${k}: ${v}` });
    }
  } else if (s.top.has('last_edited_by') || s.top.has('modified')) {
    for (const [k, v] of want) {
      if (s.top.has(k)) setLine(s.top.get(k), k, v);
      else {
        const anchor = s.top.has('last_edited_by') ? s.top.get('last_edited_by') : s.top.get('modified');
        inserts.push({ after: anchor, text: `${k}: ${v}` });
      }
    }
  } else {
    const after = lines.length - 1;
    inserts.push({ after, text: 'metadata:' });
    for (const [k, v] of want) inserts.push({ after, text: `  ${k}: ${v}` });
  }
  // 插入：同一个锚点后的按顺序；插在锚点行之后时，锚点行原来的换行符给新行，新行之间用文件的换行符
  const out = [];
  for (let i = 0; i < lines.length; i++) out.push(lines[i]);
  // 从后往前插，保持下标有效
  const byAnchor = new Map();
  for (const ins of inserts) { const a = byAnchor.get(ins.after) || []; a.push(ins.text); byAnchor.set(ins.after, a); }
  const anchors = [...byAnchor.keys()].sort((a, b) => b - a);
  for (const a of anchors) {
    const texts = byAnchor.get(a);
    if (a < 0) {
      out.splice(0, 0, ...texts.map((t) => ({ text: t, sep: fm.eol })));
      continue;
    }
    const anchorSep = out[a].sep || fm.eol;
    out[a] = { ...out[a], sep: fm.eol };
    const added = texts.map((t, j) => ({ text: t, sep: j === texts.length - 1 ? anchorSep : fm.eol }));
    out.splice(a + 1, 0, ...added);
  }
  const block = out.map((l) => l.text + l.sep).join('');
  // 原来的块里最后一行没有换行符（空 frontmatter 之类）时 end === start；这里按原样拼回结束的 ---
  const next = src.slice(0, fm.start) + block + src.slice(fm.end);
  return next === src ? { text: src, changed: false, skip: 'same' } : { text: next, changed: true };
}

// —— 安全地碰记忆目录里的文件（审查：别顺着联接 / 符号链接读写到记忆目录外面）——
const realOf = (p) => (realpathSync.native ? realpathSync.native(p) : realpathSync(p));
const foldP = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const insideP = (child, parent) => { const c = foldP(child), p = foldP(parent); return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep); };

/**
 * root（记忆目录）下的 abs 能不能碰：从 root 往下逐段 lstat，路径上不能有联接 / 符号链接，末段要是普通文件，
 * 真实路径仍在 root 的真实路径里（root 自己是联接没关系：管理员的记忆目录本来就可能是）。
 * → { ok: true } | { ok: false, reason: 'missing' | 'link' | 'not-file' | 'outside' }
 */
export function safeFile(root, abs, { allowRootLink = true } = {}) {
  try {
    // 成员（沙箱身份）的记忆目录本身是联接也不认：钉住之后被换成联接，真实落点就可能出了他的边界
    if (!allowRootLink) { try { if (lstatSync(root).isSymbolicLink()) return { ok: false, reason: 'link' }; } catch {} }
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, reason: 'outside' };
    let cur = root;
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]);
      let lst;
      try { lst = lstatSync(cur); } catch { return { ok: false, reason: 'missing' }; }
      if (lst.isSymbolicLink()) return { ok: false, reason: 'link' };
      if (i === parts.length - 1 && !lst.isFile()) return { ok: false, reason: 'not-file' };
    }
    if (!insideP(realOf(abs), realOf(root))) return { ok: false, reason: 'outside' };
    return { ok: true };
  } catch { return { ok: false, reason: 'missing' }; }
}

/**
 * 同步算指纹（先过 safeFile）：{ hash, size, mtime, text? } | { missing: true } | { unsafe: reason }。text 只在 ≤1MB 时给。
 * root 不给就不做路径安全检查（只给测试与已知安全的调用方）。
 */
export function hashFileSync(abs, root = '', { allowRootLink = true } = {}) {
  if (root) {
    const s = safeFile(root, abs, { allowRootLink });
    if (!s.ok) return s.reason === 'missing' ? { missing: true } : { unsafe: s.reason };
  }
  let st;
  try { st = statSync(abs); } catch { return { missing: true }; }
  if (!st.isFile()) return root ? { unsafe: 'not-file' } : { missing: true };
  if (st.size > MAX_HASH_BYTES) return { hash: `big:${st.size}:${Math.floor(st.mtimeMs)}`, size: st.size, mtime: st.mtimeMs };
  let buf;
  try { buf = readFileSync(abs); } catch { return { missing: true }; }
  return { hash: hashBuf(buf), size: buf.length, mtime: st.mtimeMs, text: buf.toString('utf8') };
}

/**
 * 读盘、核对内容还是定下时那份（expectHash），改两行写回——读、比、写同步连着做（中间没有 await，别人插不进来）。绝不抛。
 * root（记忆目录）给了就先过 safeFile：路径上有联接 / 符号链接、不是普通文件、真实路径出了记忆目录的一律不碰。
 * → { ok, changed, hash?, size?, reason? }（reason：'gone' | 'moved-on'（又被人改了）| 'index' | 'unsafe:<原因>' | skip 原因 | 写盘错误）
 */
export function applyStampSync(abs, { expectHash, by, at, root = '', allowRootLink = true } = {}) {
  try {
    if (isIndexName(abs)) return { ok: true, changed: false, reason: 'index' };
    const cur = hashFileSync(abs, root, { allowRootLink });
    if (cur.unsafe) return { ok: false, changed: false, reason: 'unsafe:' + cur.unsafe };
    if (cur.missing || cur.text === undefined) return { ok: false, changed: false, reason: 'gone' };
    if (expectHash && cur.hash !== expectHash) return { ok: false, changed: false, reason: 'moved-on' };
    const r = stampText(cur.text, { by, at });
    if (!r.changed) return { ok: true, changed: false, reason: r.skip };
    const buf = Buffer.from(r.text, 'utf8');
    const hash = hashBuf(buf);
    noteSelfWrite(abs, hash);
    // 直接写（不改名替换）：Windows 上别的进程开着文件时改名会失败；记忆文件很小
    writeFileSync(abs, buf);
    return { ok: true, changed: true, hash, size: buf.length };
  } catch (e) {
    return { ok: false, changed: false, reason: String(e?.code || e?.message || e) };
  }
}
/** 同上，返回 Promise（老接口）。 */
export async function applyStamp(abs, opts = {}) { return applyStampSync(abs, opts); }
