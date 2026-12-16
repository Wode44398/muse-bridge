// 共用记忆的目录（协作第 5 期 M0，设计第 1 节）：一个协作空间一个记忆目录，开启时算一次、写回空间条目后钉住。
//
// 判定顺序（chooseMemoryDir）：
//   1 用户经 POST /api/collab/space 给了 memoryDir                  → 'pinned'（setSpace 当场校验、写入，不经这里）
//   2 旧插件导进来的 memoryDir：目录存在且第一层有 .md             → 'legacy'
//   3 Claude 的设置里显式改过记忆目录（local / project / user）    → 'claude-config'（目录空的也用）
//   4 Claude 默认位置下已经有 .md                                   → 'claude-memory'
//   5 <空间>/memory：不存在、或有 MEMORY.md、或只有 .md              → 'workspace'
//   6 <空间>/memory 被别的东西占着                                  → 'conflict'（memoryDir 留空，这个空间的记忆不生效）
// 成员身份第 3、4 步的结果还要过 checkMemoryDir 的边界，不过就落到第 5 步。
//
// 热路径（开轮）只用 memoryForSync：只看空间条目（spaces.mjs 的 mtime 缓存），不读记忆目录；没钉住就在旁路补算，这一轮回 null。
// 判定全程同步、不起子进程：Claude 的找法在这里按 runtime/memory-graph.mjs 的 resolveMemoryDir 同口径重写了一份同步版
//（git 主仓库根用 collab/paths.mjs 的 gitInfo 读 .git，不跑 git）——异步判定会在测试拆临时目录时留下在途的子进程 / 读盘请求，
// 撞上 Windows 下「监听的目录被删后 fs.watch 空转」就退不出进程（见 watch.mjs 文件头）。
import path from 'node:path';
import os from 'node:os';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { pathKey, within, gitInfo, samePath } from '../paths.mjs';
import { busPublish } from '../../runtime/bus.mjs';
import { spaceFor, readSpaces, setSpaceMemory } from '../spaces.mjs';
import { pathRoots } from '../workspaces.mjs';
import { allowedRoots } from '../../runtime/principal.mjs';
import { projectKey, claudeConfigDir } from '../../runtime/memory-graph.mjs';
import { projectsBase } from '../../runtime/paths.mjs';
import { hashBuf, noteSelfWrite } from './stamp.mjs';
import { INDEX_FILE } from './index-text.mjs';
import { VAULT } from '../../config/index.mjs';

export const MEMORY_SUBDIR = 'memory';
export const MEMORY_SOURCES = Object.freeze(['pinned', 'legacy', 'claude-config', 'claude-memory', 'workspace', 'conflict']);
export const INDEX_SKELETON = '# 记忆索引\n\n<!-- 这个文件每次会话都会被自动读进上下文：一行一条指针「- [标题](文件.md) — 一句钩子」，不放正文。 -->\n';

const bad = (status, message) => Object.assign(new Error(message), { status });

/**
 * 旁路做一件事：下一轮事件循环里跑，但不拖住进程退出（unref 的 0 毫秒定时器，不用 setImmediate）。
 * 旁路的活都很短；要是进程正要退出就干脆不做——下次用到时会再补。
 * 每个任务带着排下时的「代」：测试钩子重置（_resetDir / index 的 _resetMemory）时代号加一，之前排下、还没跑的一律作废——
 * 否则重置之后才跑的旁路任务会对着正要被删的临时目录开监听（Windows 下目录一删事件连发，进程退不出去）。
 */
let soonGen = 0;
export function soon(fn) {
  const g = soonGen;
  const t = setTimeout(() => { if (g !== soonGen) return; try { fn(); } catch {} }, 0);
  t.unref?.();
}

// —— Claude 的记忆目录（同步版，口径同 runtime/memory-graph.mjs 的 resolveMemoryDir）——
// settings 里的 autoMemoryDirectory 依次看 本地(.claude/settings.local.json) → 项目(.claude/settings.json)（工作目录与 git 主仓库根各看一遍）
// → 用户(<配置目录>/settings.json)；都没有就是 <配置目录>/projects/<git 主仓库根（不在 git 里用工作目录）的目录键>/memory。
const readJsonSafe = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
function expandDir(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return path.isAbsolute(s) ? path.resolve(s) : '';
}
/** → { dir, source: 'local' | 'project' | 'user' | 'default', base } */
export function claudeMemoryDirSync(ctx, ws) {
  const abs = path.resolve(ws);
  let root = '';
  try { const g = gitInfo(abs); root = g ? g.main : ''; } catch { root = ''; }
  const roots = root && !samePath(root, abs) ? [abs, root] : [abs];
  for (const [file, source] of [
    ...roots.map((r) => [path.join(r, '.claude', 'settings.local.json'), 'local']),
    ...roots.map((r) => [path.join(r, '.claude', 'settings.json'), 'project']),
    [path.join(claudeConfigDir(ctx), 'settings.json'), 'user'],
  ]) {
    const d = expandDir(readJsonSafe(file)?.autoMemoryDirectory);
    if (d) return { dir: d, source, base: root || abs };
  }
  const base = root || abs;
  const projects = projectsBase(ctx?.configDir || null);
  const key = projectKey(base.normalize('NFC'));
  let dir = path.join(projects, key, 'memory');
  if (key.length > 200) {
    try { const hit = readdirSync(projects).find((n) => n.startsWith(key.slice(0, 200))); if (hit) dir = path.join(projects, hit, 'memory'); } catch {}
  }
  return { dir, source: 'default', base };
}

// 测试可换（同步函数，(ctx, ws) → { dir, source } | null）：默认是上面的同步版（读 ~/.claude 与项目里的 .claude/settings*.json）
let claudeResolve = claudeMemoryDirSync;
export function _setClaudeResolver(fn) { claudeResolve = typeof fn === 'function' ? fn : claudeMemoryDirSync; }
export const claudeMemoryOf = (ctx, ws) => { try { return claudeResolve(ctx, ws) || null; } catch { return null; } };

function realOrNearest(p) {
  let cur = path.resolve(p);
  for (let i = 0; i < 64; i++) {
    try { return { real: realpathSync.native ? realpathSync.native(cur) : realpathSync(cur), rest: path.relative(cur, p) }; } catch {}
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return { real: path.resolve(p), rest: '' };
}

/**
 * 记忆目录能不能用：规整后的绝对路径；不合格抛 { status: 400 | 403 }。
 * 同 Claude Code 的 agentFnProc：长度 ≥ 3、不是盘根、不是 UNC / 设备路径、不含控制字符（CLI 不认的我们也不认，否则 flag 键被静默丢掉）。
 * 字面路径与真实落点（经联接 / 符号链接 / 8.3 短名，目录可以还不存在：按最近一级存在的祖先的真实落点判）都要满足：
 *   不落在数据目录与 .bridge 系统目录里（段名去掉尾随的点与空格再比——Windows 认它们是同一个名字）；
 *   不是家目录或它的上级、不是协作空间本身或它的上级（opts.spacePath）、不是成员的整个根或它的上级（整片 .md 都会被监听、被盖章）；
 *   成员必须落在自己的边界里。
 */
export function checkMemoryDir(ctx, raw, { spacePath = '' } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) throw bad(400, 'memoryDir 要给绝对路径');
  const s = raw.trim();
  if (/[\u0000-\u001f\u007f]/.test(s) || s.length > 1024) throw bad(400, 'memoryDir 里有不认识的字符');
  if (/^(?:\\\\|\/\/)/.test(s)) throw bad(400, 'memoryDir 不能是网络路径（UNC / WSL）');
  if (!pathKey(s) || !path.isAbsolute(s)) throw bad(400, 'memoryDir 要给绝对路径');
  const abs = path.resolve(s);
  if (abs.length < 3 || /^[A-Za-z]:[\\/]?$/.test(abs) || abs === '/' ) throw bad(400, 'memoryDir 不能是盘根');
  const t = realOrNearest(abs);
  const target = t.rest ? path.join(t.real, t.rest) : t.real;
  const both = [abs, target];
  const segOf = (p) => p.split(/[\\/]/).map((seg) => seg.replace(/[. ]+$/, '').toLowerCase());
  if (both.some((p) => segOf(p).includes('.bridge'))) throw bad(403, 'memoryDir 不能放在 .bridge 系统目录里');
  if (ctx && ctx.dataDir) {
    const dd = realOrNearest(ctx.dataDir);
    const ddReal = dd.rest ? path.join(dd.real, dd.rest) : dd.real;
    if (within(abs, ctx.dataDir) || within(target, ddReal)) {
      // 默认布局（没配 VAULT_PATH、Docker 镜像）下工作空间就在数据根里（<数据根>/workspace），管理员的数据目录又是数据根：
      // 落在这个身份的文件根（vault / 工作空间根）里的不算系统位置，放过；只拒数据根下文件根之外的部分
      const inFileRoot = fileRootsOf(ctx).some((fr) => {
        if (!within(fr, ctx.dataDir)) return false;   // 只看嵌在数据目录里的文件根（成员的根包着 .bridge，不在这里放过）
        const r = realOrNearest(fr);
        return within(abs, fr) && within(target, r.rest ? path.join(r.real, r.rest) : r.real);
      });
      if (!inFileRoot) throw bad(403, 'memoryDir 不能放在数据目录里');
    }
  }
  // 太大的目录：是这些目录本身或它们的上级
  const tooBig = [os.homedir(), ctx && ctx.homeRoot, spacePath, ...((boundaryOf(ctx) || []))].filter(Boolean);
  for (const big of tooBig) {
    const b = realOrNearest(big);
    const bReal = b.rest ? path.join(b.real, b.rest) : b.real;
    if (within(big, abs) || within(bReal, target)) {
      throw bad(400, samePath(big, spacePath) || within(spacePath || '\0', abs) ? 'memoryDir 不能是协作空间本身或它的上级目录（那样整片 .md 都会被当成记忆）' : 'memoryDir 不能是家目录、你的整个工作空间或它们的上级目录');
    }
  }
  const roots = boundaryOf(ctx);
  if (roots) {
    // 字面路径与真实落点都要在同一个根里
    const ok = roots.some((r) => {
      if (!r) return false;
      const b = realOrNearest(r);
      return within(abs, r) && within(target, b.rest ? path.join(b.real, b.rest) : b.real);
    });
    if (!ok) throw bad(403, 'memoryDir 必须在你的工作空间里');
  }
  return abs;
}

// 这个身份的文件根：配置里的 vault（管理员的工作空间根）与 ctx.homeRoot（一轮里 cwd 可能已被换成项目目录，身份根留在 homeRoot）。
// 测试可换（_setFileRoots）。
let vaultRoot = () => VAULT;
export function _setFileRoots(fn) { vaultRoot = typeof fn === 'function' ? fn : () => VAULT; }
function fileRootsOf(ctx) {
  const out = [];
  try { if (ctx && ctx.kind === 'admin' && vaultRoot()) out.push(path.resolve(vaultRoot())); } catch {}
  if (ctx && ctx.homeRoot) out.push(path.resolve(ctx.homeRoot));
  return out;
}

// 成员的边界：身份根。这一轮的 ctx 可能已被 chat 路由把 cwd 覆写成项目子目录（homeRoot 留着身份根），按 homeRoot 判；
// 没有 homeRoot 时就是 principal.allowedRoots（今天成员只有 ctx.cwd 一个根）。管理员 null（不设边界）。
function boundaryOf(ctx) {
  const roots = allowedRoots(ctx);
  if (!roots) return null;
  return ctx && ctx.sandbox && ctx.homeRoot ? [ctx.homeRoot] : roots;
}

const okDir = (ctx, d, spacePath) => { try { return checkMemoryDir(ctx, d, { spacePath }); } catch { return ''; } };

function topEntries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return null; }
}
const visible = (ents) => ents.filter((e) => !e.name.startsWith('.'));
const mdCount = (ents) => ents.filter((e) => e.isFile() && /\.md$/i.test(e.name)).length;

/**
 * 给一个协作空间挑记忆目录（第 2–6 步；第 1 步「用户指定」在 setSpace 里）。space = 空间条目（要 path，可带导入的 memoryDir）。
 * 每一档的结果都过 checkMemoryDir（真实落点）：旧插件的、Claude 默认位置的不过就往下一档；最后一档 <空间>/memory 不过就记冲突。
 * 第 3 档（Claude 显式设置）只认本地（.claude/settings.local.json）与用户两层：随仓库带来的项目级 .claude/settings.json
 * 只在它指到协作空间之内、或 Claude 配置目录之内时才自动采信，否则记冲突等用户指定（CLI 自己也只在项目信任已接受时才看项目级）。
 * → { dir, source, reason? }；source 'conflict' 时 dir 为 ''。同步、绝不抛。
 */
export function chooseMemoryDir(ctx, space) {
  const spacePath = path.resolve(String(space?.path || ''));
  // 2 旧插件导进来的
  if (space && space.memoryDir && !space.memorySource) {
    const d = okDir(ctx, space.memoryDir, spacePath);
    const ents = d ? topEntries(d) : null;
    if (ents && mdCount(ents) > 0) return { dir: d, source: 'legacy' };
  }
  // 3 / 4 Claude 的
  const r = claudeMemoryOf(ctx, spacePath);
  if (r && r.dir) {
    if (r.source === 'project') {
      const inside = within(r.dir, spacePath) || within(r.dir, claudeConfigDir(ctx));
      const d = inside ? okDir(ctx, r.dir, spacePath) : '';
      if (!d) return { dir: '', source: 'conflict', reason: `项目里的 .claude/settings.json 把记忆目录指到了 ${String(r.dir).slice(0, 200)}（不在协作空间或 Claude 配置目录里），不自动采信，请指定记忆目录` };
      return { dir: d, source: 'claude-config' };
    }
    const d = okDir(ctx, r.dir, spacePath);
    if (d && r.source && r.source !== 'default') return { dir: d, source: 'claude-config' };
    if (d && r.source === 'default') { const ents = topEntries(d); if (ents && mdCount(ents) > 0) return { dir: d, source: 'claude-memory' }; }
  }
  // 5 / 6 <空间>/memory
  const ws = path.join(spacePath, MEMORY_SUBDIR);
  if (!okDir(ctx, ws, spacePath)) return { dir: '', source: 'conflict', reason: `${ws} 的真实位置不能用（指到了边界外、系统目录或太大的目录），请指定记忆目录` };
  let st = null;
  try { st = statSync(ws); } catch { st = null; }
  if (!st) return { dir: ws, source: 'workspace' };
  if (!st.isDirectory()) return { dir: '', source: 'conflict', reason: `${ws} 已经是一个文件` };
  const ents = visible(topEntries(ws) || []);
  if (ents.some((e) => e.isFile() && e.name === INDEX_FILE)) return { dir: ws, source: 'workspace' };
  if (ents.every((e) => e.isFile() && /\.md$/i.test(e.name))) return { dir: ws, source: 'workspace' };
  return { dir: '', source: 'conflict', reason: `${ws} 已被别的东西占用（没有 ${INDEX_FILE}，还有别的文件或子目录），请指定记忆目录` };
}

/**
 * 协作空间的目录从 from 整体挪到 to 之后（collab/move.mjs），钉住的记忆目录该指到哪：
 *   · 在 from 里面（<空间>/memory、用户钉在空间里的）→ 跟着平移；
 *   · 在 Claude 的会话目录（<配置目录>/projects/<目录键>…）里、目录键是 from 的（或以它开头的子目录键）、而且旧目录已经不在了
 *    （挪目录的一方把会话目录一起改了名，临时对话存为工作空间就是这样：claude-quick-relocate.mjs）→ 换成 to 的目录键；
 *   · 别的（钉在外面的、旧插件的、Claude 显式设置的绝对路径）不动。
 * 返回新目录（不变就是原值）。同步、不抛。
 */
export function movedMemoryDir(ctx, memoryDir, from, to) {
  try {
    const dir = String(memoryDir || '');
    if (!dir || !pathKey(from) || !pathKey(to)) return dir;
    if (within(dir, from)) {
      const rest = path.relative(path.resolve(from), path.resolve(dir));
      return rest ? path.join(path.resolve(to), rest) : path.resolve(to);
    }
    const base = projectsBase(ctx?.configDir || null);
    if (!within(dir, base) || existsSync(dir)) return dir;
    const parts = path.relative(path.resolve(base), path.resolve(dir)).split(/[\\/]+/);
    const oldKey = projectKey(path.resolve(from).normalize('NFC')), newKey = projectKey(path.resolve(to).normalize('NFC'));
    const seg = parts[0] || '';
    const low = seg.toLowerCase(), ok = oldKey.toLowerCase();
    if (low !== ok && !low.startsWith(ok + '-')) return dir;
    return path.join(path.resolve(base), newKey + seg.slice(oldKey.length), ...parts.slice(1));
  } catch { return String(memoryDir || ''); }
}

/**
 * 还没钉住的空间：挑一个写回空间条目。已经钉住（memorySource 非空）的原样返回。同步、绝不抛。
 * 真写回了、而且不是 opts.quiet（service.setCollabSpace 那一路自己会发）：发一次总线 collab.space，
 * 让 dimensio 驱动等及时把带 memory 的配置推出去（旧插件导入的、这个版本之前开的空间都是在旁路才钉住的）。
 * → { dir, source, reason? } | null（不在登记里 / 写不进去）。
 */
export function pinSpaceMemory(ctx, space, { quiet = false } = {}) {
  try {
    if (!space || !space.path) return null;
    if (space.memorySource) return { dir: space.memoryDir || '', source: space.memorySource };
    const cur = readSpaces(ctx).find((s) => pathKey(s.path) === pathKey(space.path));
    if (!cur) return null;
    if (cur.memorySource) return { dir: cur.memoryDir || '', source: cur.memorySource };
    const pick = chooseMemoryDir(ctx, cur);
    const w = setSpaceMemory(ctx, cur.path, { memoryDir: pick.dir, memorySource: pick.source });
    if (pick.source === 'conflict') console.warn(`[collab] 协作空间 ${cur.path} 的记忆目录定不下来：${pick.reason || ''}`);
    if (w && w.changed && !quiet && ctx && ctx.key) { try { busPublish(ctx.key, { type: 'collab.space', path: cur.path, on: true, memory: true }); } catch {} }
    return pick;
  } catch (e) {
    console.warn('[collab] 定记忆目录出错：', e?.message || e);
    return null;
  }
}

// 沙箱身份（成员）：钉住之后目录可能被换成联接、真目录里可能放了子联接——建骨架、建监听状态、接口返回目录之前再复核一次真实落点。
// 管理员恒过（它本来就能碰任意本地目录）。结果按目录缓存 10 秒（开轮的热路径上也会走到）；fresh：不用缓存、当场复核（给接口：记忆卡视图 / 台账 / 体检）。
const verifyCache = new Map();   // key|dir|空间 → { at, ok }
export function verifyMemoryDir(ctx, info, { fresh = false } = {}) {
  try {
    if (!info || !info.dir) return false;
    if (!ctx || !ctx.sandbox) return true;
    // 键里带上这一轮的边界：同一个成员的不同轮边界可能不同（定时任务没有身份根、按工作目录判；普通会话按身份根判），
    // 不带的话一轮复核不过，10 秒内别的轮也跟着被判成不可用
    const k = `${ctx.key || ''}|${info.dir}|${info.space?.path || ''}|${(boundaryOf(ctx) || []).join(';')}`;
    const hit = verifyCache.get(k);
    if (hit && !fresh && Date.now() - hit.at < 10_000) return hit.ok;
    const ok = !!okDir(ctx, info.dir, info.space?.path || '');
    verifyCache.delete(k);
    verifyCache.set(k, { at: Date.now(), ok });
    while (verifyCache.size > 500) verifyCache.delete(verifyCache.keys().next().value);
    if (!ok) console.warn(`[collab] 成员 ${ctx.key} 的记忆目录 ${info.dir} 的真实落点出了边界：这次不用它`);
    return ok;
  } catch { return false; }
}

/** MemInfo = { space: { path, since }, dir, source }：这个目录所在的协作空间已钉住的记忆目录。 */
function infoOf(space) {
  return { space: { path: space.path, since: space.since || 0 }, dir: space.memoryDir, source: space.memorySource };
}

/**
 * 热路径：这个工作目录用哪个记忆目录。不在协作空间 / 还没钉住 / 冲突 / 成员的目录真实落点出了边界 → null。
 * 只看空间条目，不跑 git、不读记忆目录（成员另有一次按目录缓存 10 秒的真实落点复核）；还没钉住的在旁路补算（下一轮生效）。绝不抛。
 */
export function memoryForSync(ctx, cwd) {
  try {
    const space = spaceFor(ctx, cwd);
    if (!space) return null;
    if (space.memorySource === 'conflict') return null;
    if (!space.memorySource || !space.memoryDir) {
      soon(() => { pinSpaceMemory(ctx, space); });
      return null;
    }
    const info = infoOf(space);
    return verifyMemoryDir(ctx, info) ? info : null;   // 成员：真实落点出了边界就当没有（缓存 10 秒）
  } catch { return null; }
}

/** 这个工作目录的记忆状态：{ space, reason: 'ok' | 'none' | 'pending' | 'conflict' | 'boundary' }（给视图用；boundary = 成员的目录真实落点出了边界）。 */
export function memoryStateOf(ctx, cwd) {
  try {
    const space = spaceFor(ctx, cwd);
    if (!space) return { space: null, reason: 'none' };
    if (space.memorySource === 'conflict') return { space, reason: 'conflict' };
    if (!space.memorySource || !space.memoryDir) return { space, reason: 'pending' };
    if (!verifyMemoryDir(ctx, infoOf(space))) return { space, reason: 'boundary' };
    return { space, reason: 'ok' };
  } catch { return { space: null, reason: 'none' }; }
}

/**
 * 非热路径版：没钉住就当场判定（同步、读盘），再带上 { exists, inGit }。→ MemInfo + { exists, inGit } | null。绝不抛。
 * 返回 Promise 只为接口稳定（以后判定若要异步不改调用方）；waitMs 目前不用。
 */
export async function memoryFor(ctx, cwd, { waitMs = 1500 } = {}) {   // eslint-disable-line no-unused-vars
  try {
    let space = spaceFor(ctx, cwd);
    if (!space || space.memorySource === 'conflict') return null;
    if (!space.memorySource || !space.memoryDir) {
      pinSpaceMemory(ctx, space);
      space = spaceFor(ctx, cwd);
      if (!space || !space.memorySource || !space.memoryDir || space.memorySource === 'conflict') return null;
    }
    const info = infoOf(space);
    if (!verifyMemoryDir(ctx, info)) return null;
    let exists = false;
    try { exists = statSync(info.dir).isDirectory(); } catch { exists = false; }
    let inGit = false;
    try { inGit = !!gitInfo(info.dir, pathRoots(ctx)); } catch { inGit = false; }
    return { ...info, exists, inGit };
  } catch { return null; }
}

/** 记忆目录在不在这个工作目录之外（在外面时各家要把它加进可写范围）。 */
export function dirOutside(info, cwd) {
  return !!info && !!info.dir && !within(info.dir, cwd);
}

/**
 * 建目录与骨架 MEMORY.md（设计 1.3）：不存在 → 建目录 + 骨架；存在但空 → 只写骨架；已有文件但没有 MEMORY.md → 不动。
 * 由这个空间里第一次有轮开工时调（任何一家）。→ { created }。绝不抛。
 */
export function ensureMemoryDir(info) {
  try {
    const dir = info && info.dir;
    if (!dir) return { created: false };
    const index = path.join(dir, INDEX_FILE);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    else {
      if (!statSync(dir).isDirectory()) return { created: false };
      if (readdirSync(dir).some((n) => !n.startsWith('.'))) return { created: false };
    }
    const buf = Buffer.from(INDEX_SKELETON, 'utf8');
    noteSelfWrite(index, hashBuf(buf));
    writeFileSync(index, buf, { flag: 'wx' });
    return { created: true };
  } catch (e) {
    if (e?.code !== 'EEXIST') console.warn('[collab] 建记忆目录出错：', e?.message || e);
    return { created: false };
  }
}

export function _resetDir() { soonGen++; _setClaudeResolver(null); _setFileRoots(null); verifyCache.clear(); }
