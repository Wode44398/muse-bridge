// 记忆卡的「手册」与「常驻上下文」：给定一个工作目录，列出四家 agent 在这里开一个新会话时【自动】读进上下文的说明文件
// （CLAUDE.md、AGENTS.md、GEMINI.md、GUIDE.md…），以及每一家的载入顺序与约略分量。子目录里按需懒加载的不算常驻，不列。
//
// 规则按各家源码核实（2026-12-10；版本见各段），bridge 起这几家的方式也算进去了：
//   Claude（CLI 2.1.321，源码对照 2.1.319 assembleContextFiles）
//     用户级 <配置目录>/CLAUDE.md、<配置目录>/rules/**/*.md → 从上往下每一层（不含盘根）：CLAUDE.md、.claude/CLAUDE.md、
//     .claude/rules/**/*.md、CLAUDE.local.md → 自动记忆的 MEMORY.md（前 200 行、25000 字节）。不读 AGENTS.md。
//     规则文件带 paths: 的只在碰到那些路径时才读，不算常驻。沙箱身份（注册用户、分享、快照）bridge 传 settingSources: []，CLAUDE.md 一份都不读。
//   Codex（0.174；codex-rs/core/src/agents_md.rs）
//     用户级 $CODEX_HOME/AGENTS.override.md（空或不存在再读 AGENTS.md）→ 从 git 根（最近的 .git）到工作目录，每层只取第一个命中：
//     AGENTS.override.md、AGENTS.md。项目级合计 32 KiB，按字节截断。CODEX_HOME 是号池当前账号的目录（扩展导出 handbookHome）。
//   Antigravity（1.5.18；只有二进制里的文档字符串作证据，拼接顺序未核实）
//     ~/.gemini/GEMINI.md、~/.gemini/AGENTS.md → 从仓库根到工作目录每层 GEMINI.md、AGENTS.md、.agents/rules/*.md（trigger: always_on）。
//     单份 24000 字节。bridge 起会话沿用本机 HOME（槽位目录只在登录流程里用）。
//   dimensio（harness/server/project-docs）
//     从 git 根逐层到工作目录：AGENTS.override.md（有就不读 AGENTS.md）或 AGENTS.md，加 CLAUDE.md（两份内容相同只留一份）；
//     离工作目录最近的在最后。然后 GUIDE.md：先 ~/.dimensio/GUIDE.md（DIMENSIO_GLOBAL_GUIDE 可改）、再工作目录的 GUIDE.md，合计 24000 字。
//   协作空间里还会附共用记忆的 MEMORY.md：Claude 由 CLI 自己加载（同上 200 行 / 25000 字节）；Codex、Antigravity 附快照（6000 字）；
//     dimensio 的协作段带正文（预算 3000–12000 字，这里按 12000 算）。
//
// 纯 IO 模块：身份相关的东西（配置目录、能不能读某个目录、记忆目录、各家的 home）都由调用方经 deps 传进来，测试直接喂假的。
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';

export const LIMITS = Object.freeze({
  claudeMemLines: 200, claudeMemBytes: 25000,
  codexProjectBytes: 32 * 1024, agyFileBytes: 24000,
  snapshotChars: 6000, dimensioMemChars: 12000, guideChars: 24000,
  readCap: 4 * 1024 * 1024,
});
const AGENTS = ['claude', 'codex', 'agy', 'dimensio'];

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isInside = (child, parent) => { const c = fold(child), p = fold(parent); return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep); };

/** 约略 token 数：中日韩字符约一字一 token，其余约 3.8 个字符一 token（只用来比大小，界面上写「约」）。 */
export function estTokens(text) {
  let cjk = 0, other = 0;
  for (const ch of String(text || '')) { if (/[⺀-鿿豈-﫿＀-￯　-〿]/.test(ch)) cjk++; else other++; }
  return Math.round(cjk * 1.05 + other / 3.8);
}
// 按 UTF-8 字节截前 n 个字节（不切坏字符）
function headBytes(text, n) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= n) return text;
  return buf.subarray(0, n).toString('utf8').replace(/�+$/, '');
}

async function readDoc(file) {
  let st;
  try { st = await fsp.stat(file); } catch { return null; }
  if (!st.isFile() || st.size > LIMITS.readCap) return null;
  let text = '';
  try { text = (await fsp.readFile(file, 'utf8')).replace(/^﻿/, ''); } catch { return null; }
  return { text, mtime: st.mtimeMs, size: st.size };
}
async function isDir(p) { try { return (await fsp.stat(p)).isDirectory(); } catch { return false; } }
async function exists(p) { try { await fsp.stat(p); return true; } catch { return false; } }

// 从上往下的祖先链（含工作目录本身，不含盘根）
export function ancestorsTopDown(ws) {
  const out = [];
  for (let d = path.resolve(ws); d !== path.parse(d).root; d = path.dirname(d)) out.unshift(d);
  return out;
}
// 最近一层带 .git（目录或文件——worktree 里是文件）的祖先；没有 → null
export async function nearestGitRoot(ws) {
  for (let d = path.resolve(ws); ; d = path.dirname(d)) {
    if (await exists(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
async function rootToWs(ws) {
  const root = await nearestGitRoot(ws);
  return root ? ancestorsTopDown(ws).filter((d) => isInside(d, root)) : [path.resolve(ws)];
}

// frontmatter 里的一个键（只认顶层 key: value，够用来判 paths: / trigger:）
function fmKey(text, key) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return undefined;
  const line = m[1].split(/\r?\n/).find((l) => new RegExp('^' + key + '\\s*:').test(l));
  return line == null ? undefined : line.replace(new RegExp('^' + key + '\\s*:\\s*'), '').trim();
}
async function mdFiles(dir, { deep = false } = {}) {
  const out = [];
  let ents;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  ents.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
    else if (deep && e.isDirectory() && !e.name.startsWith('.')) out.push(...await mdFiles(p, { deep }));
  }
  return out;
}

function outlineOf(text) {
  const out = [];
  let fence = false, h1 = '';
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence) continue;
    const h = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (!h) continue;
    const t = h[2].replace(/[*_`]+/g, '').trim();
    if (h[1].length === 1) { if (!h1) h1 = t; } else if (out.length < 12) out.push({ d: h[1].length, t });
  }
  return { h1, outline: out };
}
function excerptOf(text) {
  const body = text.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '');
  return body.split(/\r?\n/).filter((l) => l.trim() && !/^\s*(#|```|~~~|---)/.test(l)).join(' ')
    .replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 260);
}

/**
 * deps：
 *   canRead(dir) → bool           这个身份能不能读这个目录（authorizeProjectPath 能过）
 *   claude: { configDir, sandbox } | null    null = 这个身份用不了 Claude
 *   codexHome: string | null       Codex 当前账号的 CODEX_HOME；null = 没装 / 用不了
 *   agyHome: string | null         Antigravity 用的 HOME；null = 没装 / 用不了
 *   dimensio: { globalGuide } | null
 *   memory: { claude?: { dir }, codex?: { dir }, agy?: { dir }, dimensio?: { dir } }   这一家这次会带上的 MEMORY.md 所在目录（协作空间、Claude 自动记忆）
 *   home: 显示路径时折成 ~ 的用户目录（缺省 os.homedir()）
 * → { ws, books: [...], load: { claude: [...], codex: [...], agy: [...], dimensio: [...] }, notes, agents: 算了哪几家 }
 */
export async function listHandbooks(ws, deps = {}) {
  ws = path.resolve(ws);
  const home = deps.home || os.homedir();
  const canRead = deps.canRead || (() => true);
  const books = new Map();        // fold(path) → book
  const docs = new Map();         // fold(path) → { text, … }
  const userDirs = [deps.claude?.configDir, deps.codexHome, deps.agyHome && path.join(deps.agyHome, '.gemini'), deps.dimensio?.globalGuide && path.dirname(deps.dimensio.globalGuide)].filter(Boolean);

  const show = (p) => {
    const s = isInside(p, home) ? '~' + path.sep + path.relative(home, p) : p;
    return s.split(path.sep).join('/');
  };
  const scopeOf = (p, local) => {
    if (local) return 'local';
    if (userDirs.some((d) => isInside(p, d))) return 'user';
    if (isInside(p, ws)) return 'project';
    return 'parent';
  };
  // 读一份并登记成书；读不到 / 身份读不了 → null
  async function doc(file, { group, local = false } = {}) {
    const k = fold(file);
    if (!docs.has(k)) {
      const d = canRead(path.dirname(file)) ? await readDoc(file) : null;
      docs.set(k, d);
    }
    const d = docs.get(k);
    if (!d) return null;
    if (!books.has(k)) {
      const { h1, outline } = outlineOf(d.text);
      books.set(k, {
        id: 'b' + books.size, path: file, dir: path.dirname(file), name: path.basename(file), group: group || path.basename(file),
        show: show(file), scope: scopeOf(file, local), readers: [], title: h1, outline, excerpt: excerptOf(d.text),
        mtime: d.mtime, size: d.size, lines: d.text.split(/\r?\n/).length, tok: estTokens(d.text),
      });
    }
    return { book: books.get(k), text: d.text };
  }
  const read = (agent, hit, extra = {}) => {
    if (!hit) return null;
    if (!hit.book.readers.includes(agent)) hit.book.readers.push(agent);
    return { kind: 'book', id: hit.book.id, tok: hit.book.tok, ...extra };
  };
  async function memoryEntry(agent, dir, { lines = 0, bytes = 0, chars = 0, what = '' } = {}) {
    if (!dir) return null;
    const file = path.join(dir, 'MEMORY.md');
    const d = canRead(dir) ? await readDoc(file) : null;
    if (!d) return null;
    let text = d.text, cut = false;
    if (lines) { const ls = text.split(/\r?\n/); if (ls.length > lines) { text = ls.slice(0, lines).join('\n'); cut = true; } }
    if (bytes) { const h = headBytes(text, bytes); if (h.length < text.length) { text = h; cut = true; } }
    if (chars && text.length > chars) { text = text.slice(0, chars); cut = true; }
    return { kind: 'memory', agent, path: file, dir, rel: 'MEMORY.md', show: show(file), lines: d.text.split(/\r?\n/).length, tok: estTokens(text), cut, what };
  }

  const load = { claude: [], codex: [], agy: [], dimensio: [] };
  const notes = {};

  // —— Claude ——
  if (deps.claude) {
    if (deps.claude.sandbox) notes.claude = 'sandbox';
    else {
      const cfg = deps.claude.configDir;
      if (cfg) {
        load.claude.push(read('claude', await doc(path.join(cfg, 'CLAUDE.md'))));
        for (const f of await mdFiles(path.join(cfg, 'rules'), { deep: true })) {
          const hit = await doc(f, { group: 'rules' });
          if (hit && fmKey(hit.text, 'paths') === undefined) load.claude.push(read('claude', hit));
        }
      }
      for (const d of ancestorsTopDown(ws)) {
        load.claude.push(read('claude', await doc(path.join(d, 'CLAUDE.md'))));
        load.claude.push(read('claude', await doc(path.join(d, '.claude', 'CLAUDE.md'))));
        if (await isDir(path.join(d, '.claude', 'rules'))) {
          for (const f of await mdFiles(path.join(d, '.claude', 'rules'), { deep: true })) {
            const hit = await doc(f, { group: 'rules' });
            if (hit && fmKey(hit.text, 'paths') === undefined) load.claude.push(read('claude', hit));
          }
        }
        load.claude.push(read('claude', await doc(path.join(d, 'CLAUDE.local.md'), { local: true })));
      }
    }
    const mem = deps.memory?.claude;
    if (mem) load.claude.push(await memoryEntry('claude', mem.dir, { lines: LIMITS.claudeMemLines, bytes: LIMITS.claudeMemBytes, what: 'index' }));
  }

  // —— Codex ——
  if (deps.codexHome) {
    const h = deps.codexHome;
    const over = await doc(path.join(h, 'AGENTS.override.md'), { group: 'AGENTS.md' });
    load.codex.push(read('codex', over && over.text.trim() ? over : await doc(path.join(h, 'AGENTS.md'))));
    let budget = LIMITS.codexProjectBytes;
    for (const d of await rootToWs(ws)) {
      if (budget <= 0) break;
      const hit = (await doc(path.join(d, 'AGENTS.override.md'), { group: 'AGENTS.md' })) || (await doc(path.join(d, 'AGENTS.md')));
      if (!hit) continue;
      const bytes = Buffer.byteLength(hit.text, 'utf8');
      const cut = bytes > budget;
      load.codex.push(read('codex', hit, cut ? { tok: estTokens(headBytes(hit.text, budget)), cut: true } : {}));
      budget -= bytes;
    }
    const mem = deps.memory?.codex;
    if (mem) load.codex.push(await memoryEntry('codex', mem.dir, { chars: LIMITS.snapshotChars, what: 'snapshot' }));
  }

  // —— Antigravity ——
  if (deps.agyHome) {
    const g = path.join(deps.agyHome, '.gemini');
    for (const n of ['GEMINI.md', 'AGENTS.md']) {
      const hit = await doc(path.join(g, n));
      load.agy.push(read('agy', hit, hit && Buffer.byteLength(hit.text) > LIMITS.agyFileBytes ? { tok: estTokens(headBytes(hit.text, LIMITS.agyFileBytes)), cut: true } : {}));
    }
    for (const d of await rootToWs(ws)) {
      const files = [path.join(d, 'GEMINI.md'), path.join(d, 'AGENTS.md')];
      for (const f of files) {
        const hit = await doc(f);
        load.agy.push(read('agy', hit, hit && Buffer.byteLength(hit.text) > LIMITS.agyFileBytes ? { tok: estTokens(headBytes(hit.text, LIMITS.agyFileBytes)), cut: true } : {}));
      }
      for (const f of await mdFiles(path.join(d, '.agents', 'rules'))) {
        const hit = await doc(f, { group: 'rules' });
        if (hit && /^always_on$/i.test(String(fmKey(hit.text, 'trigger') || '').replace(/["']/g, ''))) load.agy.push(read('agy', hit));
      }
    }
    const mem = deps.memory?.agy;
    if (mem) load.agy.push(await memoryEntry('agy', mem.dir, { chars: LIMITS.snapshotChars, what: 'snapshot' }));
    notes.agy = 'unverified-order';
  }

  // —— dimensio ——
  if (deps.dimensio) {
    for (const d of await rootToWs(ws)) {
      const agents = (await doc(path.join(d, 'AGENTS.override.md'), { group: 'AGENTS.md' })) || (await doc(path.join(d, 'AGENTS.md')));
      const claude = await doc(path.join(d, 'CLAUDE.md'));
      load.dimensio.push(read('dimensio', agents));
      if (claude && !(agents && agents.text.trim() === claude.text.trim())) load.dimensio.push(read('dimensio', claude));
    }
    let left = LIMITS.guideChars;
    for (const f of [deps.dimensio.globalGuide, path.join(ws, 'GUIDE.md')].filter(Boolean)) {
      if (left <= 0) break;
      const hit = await doc(f, { group: 'GUIDE.md' });
      if (!hit) continue;
      const cut = hit.text.length > left;
      load.dimensio.push(read('dimensio', hit, cut ? { tok: estTokens(hit.text.slice(0, left)), cut: true } : {}));
      left -= hit.text.length;
    }
    const mem = deps.memory?.dimensio;
    if (mem) load.dimensio.push(await memoryEntry('dimensio', mem.dir, { chars: LIMITS.dimensioMemChars, what: 'collab' }));
  }

  for (const a of AGENTS) load[a] = load[a].filter(Boolean);
  // 板上的顺序：用户全局 → 上级目录 → 项目 → 本地，同一处按名字
  const RANK = { user: 0, parent: 1, project: 2, local: 3 };
  const list = [...books.values()].filter((b) => b.readers.length)
    .sort((a, b) => RANK[a.scope] - RANK[b.scope] || a.dir.length - b.dir.length || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  // 算了哪几家（这个身份能用、这台机器装了的）：前端只给这几家出切换
  const agents = AGENTS.filter((a) => (a === 'claude' ? !!deps.claude : a === 'codex' ? !!deps.codexHome : a === 'agy' ? !!deps.agyHome : !!deps.dimensio));
  return { ws, books: list, load, notes, agents };
}

export { AGENTS as HANDBOOK_AGENTS };
