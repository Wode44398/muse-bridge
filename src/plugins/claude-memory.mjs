// ctx.claude.memoryDir(path, { who }?) / ctx.claude.memoryInfo(path, { who }?)：某个工作目录的 Claude 记忆目录在哪、有没有东西。
// 找法与工作台「记忆」卡同一份（runtime/memory-graph.mjs 的 resolveMemoryDir，照 Claude Code 的 autoMemoryDirectory 规则）。
// 只给位置与篇数，不读内容——要读内容插件自己读（它本来就在服务器上）。
// who：身份上下文（list / handler 收到的那个）；缺省按服务器主机算（主机的 Claude 配置目录）。
// 第 5 期 M1：工作目录落在协作空间里、Claude 参与这个空间、共用记忆目录已定下时，回协作目录（Claude 的 CLI 在那里就用它）；
// 别的情况照旧。
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { resolveMemoryDir, claudeConfigDir } from '../runtime/memory-graph.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { memoryFor } from '../collab/memory/index.mjs';

const COUNT_CAP = 2000;
const HOST = Object.freeze({ kind: 'admin', configDir: null });

function absOrNull(p) {
  if (typeof p !== 'string') return null;
  const s = p.trim();
  if (!s || s.length > 1024 || /[\u0000-\u001f\u007f]/.test(s) || !path.isAbsolute(s)) return null;
  return path.resolve(s);
}
const idOf = (who) => (who && typeof who === 'object' && typeof who.kind === 'string' ? who : HOST);

/** → 记忆目录的绝对路径（目录不存在也给算出来的路径）；path 不是绝对路径 → null。 */
export async function claudeMemoryDir(p, { who } = {}) {
  const ws = absOrNull(p);
  if (!ws) return null;
  const id = idOf(who);
  const collab = await collabDirOf(id, ws);
  if (collab) return collab;
  try { return (await resolveMemoryDir(id, ws))?.dir || null; } catch { return null; }
}

// 协作空间里的共用记忆目录（Claude 参与、已定下）；协作空间登记按账号放在 ctx.dataDir 下：who 带着就用它，缺省的主机身份现拼，
// 别的拿不到数据目录的不判。出错 / 不在协作空间 → ''。
async function collabDirOf(id, ws) {
  try {
    const ctx = id && id.dataDir ? id : id === HOST ? contextFor({ kind: 'admin' }) : null;
    if (!ctx) return '';
    const info = await memoryFor(ctx, ws, { agent: 'claude' });
    return info && info.dir ? info.dir : '';
  } catch { return ''; }
}

/** → { dir, exists, index（MEMORY.md 在不在）, files（目录第一层的 .md 数，封顶 2000） } | null */
export async function claudeMemoryInfo(p, opts = {}) {
  const dir = await claudeMemoryDir(p, opts);
  if (!dir) return null;
  let ents = null;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch {}
  if (!ents) return { dir, exists: false, index: false, files: 0 };
  let files = 0;
  let index = false;
  for (const e of ents) {
    if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
    if (e.name === 'MEMORY.md') index = true;
    if (files < COUNT_CAP) files++;
  }
  return { dir, exists: true, index, files };
}

// ctx.claude.instructionFiles(path, { who }?)：Claude Code 在这个工作目录会读的 CLAUDE.md（插件接口九期）。
// 顺序同 CLI 拼进上下文的顺序：用户级（<配置目录>/CLAUDE.md）→ 从盘根往下到工作目录，每层的 CLAUDE.md、.claude/CLAUDE.md、CLAUDE.local.md。
// 只列存在的文件（不读内容）：[{ path, scope: 'user' | 'project' | 'local', size }]。path 不是绝对路径 → null。
export async function claudeInstructionFiles(p, { who } = {}) {
  const ws = absOrNull(p);
  if (!ws) return null;
  const out = [];
  // 用户级那份（~/.claude/CLAUDE.md）在工作目录位于用户目录之下时，也是祖先目录的 .claude/CLAUDE.md：只算一次
  const seen = new Set();
  const key = (f) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
  const add = async (file, scope) => {
    if (seen.has(key(file))) return;
    try { const st = await fsp.stat(file); if (st.isFile()) { seen.add(key(file)); out.push({ path: file, scope, size: st.size }); } } catch {}
  };
  await add(path.join(claudeConfigDir(idOf(who)), 'CLAUDE.md'), 'user');
  const chain = [];
  for (let d = ws; ; d = path.dirname(d)) { chain.unshift(d); if (path.dirname(d) === d) break; }
  for (const d of chain) {
    await add(path.join(d, 'CLAUDE.md'), 'project');
    await add(path.join(d, '.claude', 'CLAUDE.md'), 'project');
    await add(path.join(d, 'CLAUDE.local.md'), 'local');
  }
  return out;
}
