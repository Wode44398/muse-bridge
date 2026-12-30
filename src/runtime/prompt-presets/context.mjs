// 预设带的文件怎么拼：CLAUDE.md、记忆、指定文件各一个 <document> 块，标明是什么、在哪；空白调用与文本附件的展开也在这里。
// 只读文本；txt 常见 GBK（尤其是网上下的小说），按 UTF-8 → UTF-16（带 BOM）→ GB18030 的顺序认。
import { promises as fsp } from 'node:fs';
import path from 'node:path';

// 核心收的系统提示词上限是 60 万字，留点余量
export const PROMPT_CAP = 580_000;
// 记忆全文最多放这么多字：再大就该让 Claude 自己按索引去读
export const MEMORY_CAP = 200_000;

// 一个文件最多读这么大：正文上限 60 万字，再大的读进来也放不下
const FILE_MAX = 32 * 1024 * 1024;
const WHY = { missing: '找不到', dir: '是文件夹', image: '是图片', binary: '不是文本文件', large: '文件过大', unreadable: '无法读取', relative: '相对路径' };

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?|ico)$/i;
const utf8 = new TextDecoder('utf-8', { fatal: true });
let gb = null;
try { gb = new TextDecoder('gb18030'); } catch { /* 没有完整 ICU 的 Node：只认 UTF-8 */ }

/** Buffer → 文本 | null（像二进制）。 */
export function decodeText(buf) {
  if (!buf || !buf.length) return '';
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  const head = buf.subarray(0, Math.min(buf.length, 8192));
  if (head.includes(0)) return null;
  try { return utf8.decode(buf).replace(/^﻿/, ''); } catch {}
  if (gb) { try { return gb.decode(buf); } catch {} }
  return null;
}

/** 读一个文本文件：{ text, size } | { error: WHY 的键 }，不抛（被占用、没权限都算 unreadable） */
export async function readTextFile(p) {
  let st;
  try { st = await fsp.stat(p); } catch { return { error: 'missing' }; }
  if (st.isDirectory()) return { error: 'dir' };
  if (IMAGE_EXT.test(p)) return { error: 'image' };
  if (st.size > FILE_MAX) return { error: 'large' };
  let buf;
  try { buf = await fsp.readFile(p); } catch { return { error: 'unreadable' }; }
  const text = decodeText(buf);
  return text == null ? { error: 'binary' } : { text, size: st.size };
}

export const within = (base, p) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
export const resolveIn = (cwd, p) => path.resolve(cwd || '.', String(p || '').trim());

const esc = (s) => String(s).replace(/"/g, '&quot;');
export const docBlock = (kind, p, body) => `<document kind="${esc(kind)}" path="${esc(p)}">\n${String(body).trim()}\n</document>`;

/** 粗估 token：中日韩字约 1 个一 token，其余约 3.8 个字符一 token。只用来给人看个量级。 */
export function roughTokens(s) {
  const t = String(s || '');
  const cjk = (t.match(/[　-鿿가-힯＀-￯]/g) || []).length;
  return Math.round(cjk * 0.95 + (t.length - cjk) / 3.8);
}

/** 记忆目录里放哪些篇：index 只 MEMORY.md；rest = 除它以外的；all = MEMORY.md、各分区索引 MEMORY-*.md、再按名字排其余 .md（只看第一层）。 */
export async function memoryFiles(dir, mode) {
  if (!dir || mode === 'none') return [];
  let names = [];
  try { names = (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => e.name); } catch { return []; }
  if (mode === 'index') return names.includes('MEMORY.md') ? [path.join(dir, 'MEMORY.md')] : [];
  if (mode === 'rest') names = names.filter((n) => n !== 'MEMORY.md');
  const rank = (n) => (n === 'MEMORY.md' ? 0 : /^MEMORY-/i.test(n) ? 1 : 2);
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return names.map((n) => path.join(dir, n));
}

/**
 * 系统提示词里正文、说明、追加之后跟着的那几块：指定文件 → CLAUDE.md → 记忆（越靠后越常变，前面的缓存留得住）。
 * o = { cwd, files, md: 'all' | 'project' | 'none', mem: 'index' | 'all' | 'rest' | 'none', instructionFiles: [{ path, scope }], memoryDir, used（前面已占的字数） }
 * cwd 为空 = 不针对哪个项目：相对路径的指定文件没处找，只列名字。
 * → [{ kind: 'file' | 'md' | 'mem', scope?, path, chars, note?, text }]，text 是整个 <document> 块；读不了、放不下的 text 为空、note 说原因。
 */
export async function contextBlocks({ cwd, files = [], md = 'none', mem = 'none', instructionFiles = [], memoryDir = null, used = 0 }) {
  const out = [];
  let total = used;
  const push = (kind, title, p, text, { cap = Infinity, scope } = {}) => {
    const meta = { kind, ...(scope ? { scope } : {}), path: p };
    const room = Math.max(0, Math.min(cap, PROMPT_CAP - total));
    let body = String(text).trim();
    let note = '';
    if (!body) { out.push({ ...meta, chars: 0, note: '空', text: '' }); return 0; }
    if (body.length > room) {
      if (!room) { out.push({ ...meta, chars: 0, note: '超过上限，没放', text: '' }); return 0; }
      note = '截断';
      body = body.slice(0, room) + '\n（……后面还有 ' + (body.length - room) + ' 字，超过上限没放进来）';
    }
    total += body.length;
    out.push({ ...meta, chars: body.length, ...(note ? { note } : {}), text: docBlock(title, p, body) });
    return body.length;
  };
  const miss = (kind, p, error, scope) => out.push({ kind, ...(scope ? { scope } : {}), path: p, chars: 0, note: WHY[error], text: '' });

  for (const raw of files) {
    if (!cwd && !path.isAbsolute(String(raw).trim())) { miss('file', String(raw).trim(), 'relative'); continue; }
    const p = resolveIn(cwd, raw);
    const r = await readTextFile(p);
    if (r.error) miss('file', p, r.error); else push('file', '指定文件', p, r.text);
  }
  const scopes = md === 'none' ? [] : md === 'all' ? ['user', 'project', 'local'] : ['project', 'local'];
  for (const f of instructionFiles || []) {
    if (!scopes.includes(f.scope)) continue;
    const r = await readTextFile(f.path);
    if (r.error) miss('md', f.path, r.error, f.scope);
    else push('md', f.scope === 'user' ? 'CLAUDE.md（用户级）' : f.scope === 'local' ? 'CLAUDE.local.md' : 'CLAUDE.md', f.path, r.text, { scope: f.scope });
  }
  let left = mem === 'index' ? Infinity : MEMORY_CAP;
  for (const p of await memoryFiles(memoryDir, mem)) {
    const r = await readTextFile(p);
    if (r.error) continue;
    const index = path.basename(p) === 'MEMORY.md';
    if (left <= 0) { out.push({ kind: 'mem', path: p, chars: 0, note: '超过记忆上限，没放', text: '' }); continue; }
    left -= push('mem', index ? '记忆索引' : '记忆', p, r.text, { cap: left });
  }
  return out;
}

/**
 * 把一组文件拼进消息（空白调用的 files、空白模式里展开文本附件共用）：
 * → { text, used: [路径], skipped: [{ path, why }] }。cap = 总字数上限。
 */
export async function inlineFiles(paths, { cwd, cap = Infinity, restrict = false, tag = 'document' } = {}) {
  const out = [];
  const used = [];
  const skipped = [];
  let total = 0;
  for (const raw of paths || []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const p = resolveIn(cwd, raw);
    if (restrict && !within(cwd, p)) { skipped.push({ path: p, why: '在工作目录外' }); continue; }
    const r = await readTextFile(p);
    if (r.error) { skipped.push({ path: p, why: WHY[r.error] }); continue; }
    if (total + r.text.length > cap) { skipped.push({ path: p, why: '加上它超过 ' + cap + ' 字的上限' }); continue; }
    total += r.text.length;
    used.push(p);
    out.push(tag === 'attachment'
      ? `<attachment name="${esc(path.basename(p))}" path="${esc(p)}">\n${r.text.trim()}\n</attachment>`
      : docBlock(path.basename(p), p, r.text));
  }
  return { text: out.join('\n\n'), used, skipped, chars: total };
}
