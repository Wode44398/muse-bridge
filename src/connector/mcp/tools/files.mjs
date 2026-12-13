// 连接器 · 服务器上的文件（完全访问）：读、写、改、列、搜。作用在 bridge 所在的这台电脑上（不是用户别的电脑，那些用 device_files）。
// 写法照 Claude Code 自己的 Read / Write / Edit / Glob / Grep：读带行号、改要整串唯一匹配、写已有文件要明说覆盖。
// 记忆目录里的改动报给共用记忆的台账（署名 claude），同 bridge 里的 Claude。

import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { spawn } from 'node:child_process';
import { noteWrites } from '../../../collab/memory/index.mjs';
import { text, fail, oneLine } from '../common.mjs';
import { RG_EXCLUDES, sensitiveName, SENSITIVE_DIRS } from '../sensitive.mjs';

const READ_LINES = 2000;
const LINE_MAX = 2000;
const READ_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.venv', 'dist', '.next', '.cache']);

/** 相对路径按工作空间根（主机 = vault）；~ 展开成用户目录。 */
export function resolvePath(conn, p) {
  let s = String(p || '').trim();
  if (!s) throw new Error('缺少 path');
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(conn.ctx.cwd || os.homedir(), s);
}

async function noteMemory(conn, abs) {
  try { noteWrites(conn.ctx, { agent: 'claude', sid: null, files: [{ path: abs, at: Date.now() }], via: 'tool', origin: 'user' }); } catch {}
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

async function readFileTool(conn, a) {
  const abs = resolvePath(conn, a.path);
  let st;
  try { st = await fsp.stat(abs); } catch { return fail('没有这个文件：' + abs); }
  if (st.isDirectory()) {
    const ents = await fsp.readdir(abs, { withFileTypes: true });
    const lines = ents.slice(0, 500).map((e) => (e.isDirectory() ? e.name + '/' : e.name));
    return text(`${abs} 是文件夹（${ents.length} 项${ents.length > 500 ? '，只列前 500' : ''}）：\n${lines.join('\n')}`);
  }
  const ext = path.extname(abs).toLowerCase();
  if (IMAGE_TYPES[ext]) {
    if (st.size > IMAGE_MAX_BYTES) return fail(`图片太大（${(st.size / 1048576).toFixed(1)} MB，上限 5 MB）：先缩小再看（run_command 调本机工具，或 device_inspect 截屏）`);
    const data = (await fsp.readFile(abs)).toString('base64');
    return { content: [{ type: 'text', text: `${abs}（${(st.size / 1024).toFixed(0)} KB）` }, { type: 'image', data, mimeType: IMAGE_TYPES[ext] }] };
  }
  if (st.size > READ_MAX_BYTES) return fail(`文件太大（${(st.size / 1048576).toFixed(1)} MB）：用 search_files 找位置，或 run_command 截取一段`);
  const buf = await fsp.readFile(abs);
  if (looksBinary(buf)) return fail(`${abs} 是二进制文件（${st.size} 字节），读不成文本。PDF / Office 这类用 run_command 调本机工具转换后再读`);
  const all = buf.toString('utf8').replace(/^﻿/, '').split(/\r?\n/);
  const start = Math.max(1, Number(a.offset) || 1);
  const limit = Math.min(Math.max(1, Number(a.limit) || READ_LINES), 5000);
  const slice = all.slice(start - 1, start - 1 + limit);
  if (!slice.length) return text(`${abs} 共 ${all.length} 行，第 ${start} 行之后没有内容`);
  const width = String(start + slice.length - 1).length;
  const body = slice.map((ln, i) => `${String(start + i).padStart(width)}\t${ln.length > LINE_MAX ? ln.slice(0, LINE_MAX) + '…' : ln}`).join('\n');
  const end = start + slice.length - 1;
  const tail = end < all.length ? `\n（共 ${all.length} 行，这里是第 ${start}–${end} 行；接着读用 offset:${end + 1}）` : '';
  return text(body + tail);
}

async function writeFileTool(conn, a) {
  const abs = resolvePath(conn, a.path);
  if (typeof a.content !== 'string') return fail('缺少 content');
  let exists = false;
  try { const st = await fsp.stat(abs); if (st.isDirectory()) return fail(abs + ' 是文件夹'); exists = true; } catch {}
  if (exists && a.overwrite !== true) return fail(`${abs} 已存在。要整份覆盖就带 overwrite:true；只改一部分用 edit_file`);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, a.content, 'utf8');
  await noteMemory(conn, abs);
  return text(`${exists ? '已覆盖' : '已新建'} ${abs}（${Buffer.byteLength(a.content, 'utf8')} 字节）`);
}

function countOf(hay, needle) {
  if (!needle) return 0;
  let n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

async function editFileTool(conn, a) {
  const abs = resolvePath(conn, a.path);
  if (typeof a.old_string !== 'string' || !a.old_string) return fail('old_string 不能为空（新建文件用 write_file）');
  if (typeof a.new_string !== 'string') return fail('缺少 new_string');
  if (a.old_string === a.new_string) return fail('old_string 和 new_string 一样，没有要改的');
  let raw;
  try { raw = await fsp.readFile(abs, 'utf8'); } catch { return fail('没有这个文件：' + abs); }
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  let body = bom ? raw.slice(1) : raw;
  let oldS = a.old_string, newS = a.new_string;
  let n = countOf(body, oldS);
  // 文件是 CRLF、模型给的是 LF：按文件的换行改写两段再找
  if (!n && body.includes('\r\n') && oldS.includes('\n') && !oldS.includes('\r\n')) {
    oldS = oldS.replace(/\n/g, '\r\n'); newS = newS.replace(/\r?\n/g, '\r\n');
    n = countOf(body, oldS);
  }
  if (!n) return fail(`在 ${abs} 里没找到 old_string（要和文件内容一字不差，含缩进与换行）。先 read_file 看准再改`);
  if (n > 1 && a.replace_all !== true) return fail(`old_string 在文件里出现了 ${n} 次：多带一些上下文让它唯一，或带 replace_all:true 全部替换`);
  const at = body.indexOf(oldS);
  body = a.replace_all === true ? body.split(oldS).join(newS) : body.slice(0, at) + newS + body.slice(at + oldS.length);
  await fsp.writeFile(abs, bom + body, 'utf8');
  await noteMemory(conn, abs);
  const lineNo = body.slice(0, at).split(/\r?\n/).length;
  const shown = body.slice(at, at + Math.min(newS.length, 600)).split(/\r?\n/).slice(0, 12)
    .map((ln, i) => `${lineNo + i}\t${ln}`).join('\n');
  return text(`已改 ${abs}（${a.replace_all === true ? `替换了 ${n} 处` : `第 ${lineNo} 行起`}）：\n${shown}`);
}

async function listFilesTool(conn, a) {
  const base = a.path ? resolvePath(conn, a.path) : (conn.ctx.cwd || os.homedir());
  const limit = Math.min(Math.max(1, Number(a.limit) || 200), 1000);
  if (!a.pattern) {
    let ents;
    try { ents = await fsp.readdir(base, { withFileTypes: true }); } catch { return fail('打不开文件夹：' + base); }
    const rows = [];
    for (const e of ents.slice(0, limit)) {
      if (e.isDirectory()) { rows.push(e.name + '/'); continue; }
      let size = '';
      try { size = String((await fsp.stat(path.join(base, e.name))).size); } catch {}
      rows.push(`${e.name}${size ? '  ' + size : ''}`);
    }
    return text(`${base}（${ents.length} 项${ents.length > limit ? `，只列前 ${limit}` : ''}）：\n${rows.join('\n') || '（空）'}`);
  }
  const found = [];
  try {
    for await (const f of fsp.glob(String(a.pattern), { cwd: base, exclude: (x) => SKIP_DIRS.has(path.basename(String(x))) })) {
      found.push(f);
      if (found.length >= 5000) break;
    }
  } catch (e) { return fail('通配符出错：' + (e?.message || e)); }
  const withTime = [];
  for (const f of found) {
    const abs = path.resolve(base, f);
    let m = 0;
    try { m = (await fsp.stat(abs)).mtimeMs; } catch {}
    withTime.push([abs, m]);
  }
  withTime.sort((x, y) => y[1] - x[1]);
  const shown = withTime.slice(0, limit).map(([p]) => p);
  return text(shown.length ? `${shown.join('\n')}${withTime.length > limit ? `\n（共 ${withTime.length} 个，按修改时间只列最新的 ${limit} 个）` : ''}` : `在 ${base} 下没有匹配 ${a.pattern} 的文件`);
}

function runRg(args, cwd, signal) {
  return new Promise((resolve) => {
    let out = '', err = '';
    let child;
    try { child = spawn('rg', args, { cwd, windowsHide: true, signal }); } catch { resolve(null); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 30_000);
    child.stdout.on('data', (d) => { if (out.length < 2_000_000) out += d; });
    child.stderr.on('data', (d) => { if (err.length < 20_000) err += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

async function jsSearch(base, re, { glob, mode, limit }) {
  const out = [];
  let files = 0;
  const globRe = glob ? new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/\\\\]*').replace(/\u0000/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
  async function walk(dir, depth) {
    if (out.length >= limit || files > 20000 || depth > 25) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= limit) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !SENSITIVE_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(p, depth + 1); continue; }
      if (!e.isFile() || sensitiveName(e.name)) continue;
      if (globRe && !globRe.test(e.name) && !globRe.test(path.relative(base, p).split(path.sep).join('/'))) continue;
      files++;
      let buf;
      try { const st = await fsp.stat(p); if (st.size > 2 * 1024 * 1024) continue; buf = await fsp.readFile(p); } catch { continue; }
      if (looksBinary(buf)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      let hits = 0;
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        if (!re.test(lines[i])) continue;
        hits++;
        if (mode === 'content') { out.push(`${p}:${i + 1}:${lines[i].slice(0, 300)}`); if (out.length >= limit) return; }
        else if (mode === 'files') break;
      }
      if (hits && mode === 'files') out.push(p);
      if (hits && mode === 'count') out.push(`${p}:${hits}`);
    }
  }
  await walk(base, 0);
  return out;
}

async function searchFilesTool(conn, a, extra) {
  const base = a.path ? resolvePath(conn, a.path) : (conn.ctx.cwd || os.homedir());
  const mode = ['files', 'content', 'count'].includes(a.mode) ? a.mode : 'files';
  const limit = Math.min(Math.max(1, Number(a.limit) || (mode === 'content' ? 200 : 300)), 2000);
  if (!a.pattern) return fail('缺少 pattern');
  const args = ['--color', 'never', '--max-columns', '300', '--max-columns-preview'];
  if (a.ignore_case) args.push('-i');
  if (a.glob) args.push('--glob', String(a.glob));
  // 凭据一类的文件不进搜索结果（读它们要单独批，见 sensitive.mjs）
  for (const g of RG_EXCLUDES) args.push('--glob', g);
  if (mode === 'files') args.push('-l');
  else if (mode === 'count') args.push('-c');
  else { args.push('-n', '--no-heading'); const c = Math.min(Math.max(0, Number(a.context) || 0), 10); if (c) args.push('-C', String(c)); }
  args.push('-e', String(a.pattern), '--', base);
  const r = await runRg(args, base, extra?.signal);
  let lines;
  if (r && (r.code === 0 || r.code === 1)) {
    lines = r.out.split(/\r?\n/).filter(Boolean);
  } else if (r && r.code === 2 && /regex parse error|error parsing/i.test(r.err)) {
    return fail('正则写错了：' + oneLine(r.err, 400));
  } else {
    let re;
    try { re = new RegExp(String(a.pattern), a.ignore_case ? 'i' : ''); } catch (e) { return fail('正则写错了：' + e.message); }
    lines = await jsSearch(base, re, { glob: a.glob ? String(a.glob) : '', mode, limit: limit + 1 });
  }
  if (!lines.length) return text(`在 ${base} 下没有匹配 ${a.pattern} 的${mode === 'files' ? '文件' : '内容'}`);
  const more = lines.length > limit;
  return text(lines.slice(0, limit).join('\n') + (more ? `\n（结果太多，只列前 ${limit} 条：缩小 path / glob 或换更具体的 pattern）` : ''));
}

const P = (o) => ({ type: 'object', properties: o.properties, ...(o.required ? { required: o.required } : {}), additionalProperties: false });

export function fileTools() {
  return [
    {
      name: 'read_file', group: 'files', scope: 'full', title: '读文件',
      description: '读 bridge 所在这台电脑（服务器）上的文件：文本带行号返回（默认前 2000 行，offset / limit 分段），图片（png / jpg / gif / webp，≤5 MB）直接返回图像，文件夹列出内容。相对路径按工作空间根（vault）。用户其他电脑上的文件用 device_files。',
      inputSchema: P({ properties: { path: { type: 'string', description: '绝对路径，或相对工作空间根的路径' }, offset: { type: 'integer', minimum: 1, description: '从第几行开始（1 起）' }, limit: { type: 'integer', minimum: 1, maximum: 5000, description: '读多少行，默认 2000' } }, required: ['path'] }),
      annotations: { readOnlyHint: true },
      run: (conn, a) => readFileTool(conn, a),
    },
    {
      name: 'write_file', group: 'files', scope: 'full', title: '写文件',
      description: '在服务器上新建文件（UTF-8，自动建上级文件夹）。文件已存在时要带 overwrite:true 才整份覆盖——只改一部分用 edit_file。',
      inputSchema: P({ properties: { path: { type: 'string' }, content: { type: 'string', description: '完整文件内容' }, overwrite: { type: 'boolean', description: '文件已存在时整份覆盖' } }, required: ['path', 'content'] }),
      annotations: { destructiveHint: true },
      run: (conn, a) => writeFileTool(conn, a),
    },
    {
      name: 'edit_file', group: 'files', scope: 'full', title: '改文件',
      description: '在服务器上的文件里把 old_string 换成 new_string。old_string 要和文件内容一字不差（含缩进），且在文件里唯一；要全部替换带 replace_all:true。改之前先 read_file 看准。',
      inputSchema: P({ properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] }),
      annotations: { destructiveHint: true },
      run: (conn, a) => editFileTool(conn, a),
    },
    {
      name: 'list_files', group: 'files', scope: 'full', title: '列文件',
      description: '列服务器上的文件：不带 pattern 列出文件夹内容；带 pattern（如 "**/*.md"、"src/**/*.ts"）按通配符找文件，按修改时间新的在前。跳过 node_modules、.git 这类目录。',
      inputSchema: P({ properties: { path: { type: 'string', description: '从哪个文件夹找，默认工作空间根' }, pattern: { type: 'string', description: '通配符' }, limit: { type: 'integer', minimum: 1, maximum: 1000 } } }),
      annotations: { readOnlyHint: true },
      run: (conn, a) => listFilesTool(conn, a),
    },
    {
      name: 'search_files', group: 'files', scope: 'full', title: '搜文件内容',
      description: '在服务器上按正则搜文件内容（ripgrep；遵守 .gitignore；凭据一类的文件不搜）。mode：files 只列文件（默认）、content 列出匹配行（可带 context 行）、count 每个文件的匹配数。glob 过滤文件名（如 "*.mjs"）。',
      inputSchema: P({ properties: { pattern: { type: 'string', description: '正则' }, path: { type: 'string' }, glob: { type: 'string' }, ignore_case: { type: 'boolean' }, mode: { type: 'string', enum: ['files', 'content', 'count'] }, context: { type: 'integer', minimum: 0, maximum: 10 }, limit: { type: 'integer', minimum: 1, maximum: 2000 } }, required: ['pattern'] }),
      annotations: { readOnlyHint: true },
      run: (conn, a, extra) => searchFilesTool(conn, a, extra),
    },
  ];
}
