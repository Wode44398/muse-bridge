// 协作空间登记：哪些工作空间（文件夹）开了跨 agent 协作。按账号落盘。
//
// 文件：<ctx.dataDir>/collab-spaces.json——放法同 claude-projects.json（管理员在数据根，成员在各自的 .bridge 系统目录）。
//   { v: 1, spaces: [{ path, since, askFirst: false, debug: false, agents: null, memoryDir: '', memorySource: '', limits: null }] }
//   debug（12-09 协作调试）：开着时四家的协作说明多一段「把协作机制的毛病记下来」（instructions.mjs DEBUG_LINES，写入走 feedback.collab）。
//   agents: null = 这个人能用的全部 agent；数组 = 只这几家（且只留他能用的）。
//   limits: null = 用默认值；{ maxLive?, maxChildren?, maxStreak?, maxDepth? } 只覆盖给了的几项（第 3 期，范围见 LIMIT_RANGE）。
// 第一次读且文件不存在时，把旧协作插件（plugins/claude-collab）存着的 folders 导进来——只读它的存储，不删不改。
// 插件的存储是全机一份（<数据根>/plugin-data/claude-collab/store.json，插件只在主机管理员那边起作用），所以只导给管理员。
// 第 2 期这里的开关只影响总览里的 collab 字段，不注入说明、不改任何会话行为（那是第 3 期）。
// 第 3 期加：每个空间的 limits；spaceFor / collabPolicy（「这个目录归哪个协作空间、先问我开没开、上限多少」）；
// readSpaces 按文件 mtime 缓存（权限闸门每次工具调用都会读）。
// 第 5 期加：memorySource（记忆目录怎么定下来的，见 memory/dir.mjs）；setSpace 收 memoryDir（用户指定 / 清空重算）；
// setSpaceMemory（异步判定完写回，只动这两个字段）。memoryDir + memorySource 都有值才算「记忆目录已钉住」；
// 导入的旧插件条目只有 memoryDir、memorySource 为 ''，由 memory/dir.mjs 补判。

import path from 'node:path';
import { existsSync, mkdirSync, writeFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { readJson } from '../jsonfile.mjs';
import { DATA_ROOT } from '../runtime/paths.mjs';
import { authorizeProjectPath } from '../project-paths.mjs';
import { pathKey, samePath, wsKey } from './paths.mjs';
import { pathRoots } from './workspaces.mjs';
// 循环引用（memory/dir.mjs 也引本文件）：两边都只在函数里用对方，模块顶层不调用，ESM 下安全
import { checkMemoryDir, MEMORY_SOURCES } from './memory/dir.mjs';

export const SPACES_FILE = 'collab-spaces.json';
const MAX_SPACES = 200;

// 上限：默认值与会话协作内核（runtime/session-family.mjs 的 MAX_LIVE / MAX_CHILDREN / MAX_STREAK）一致；maxDepth 是新加的层数上限
export const DEFAULT_LIMITS = Object.freeze({ maxLive: 6, maxChildren: 8, maxStreak: 10, maxDepth: 3 });   // maxStreak 12-10 由 6 调到 10
export const LIMIT_RANGE = Object.freeze({ maxLive: [1, 12], maxChildren: [1, 20], maxStreak: [1, 20], maxDepth: [1, 5] });

let pluginStoreFile = path.join(DATA_ROOT, 'plugin-data', 'claude-collab', 'store.json');
/** 测试用：换掉旧插件存储的位置。 */
export function _setPluginStoreFile(f) { pluginStoreFile = f; }

export function spacesFile(ctx) {
  return ctx && ctx.dataDir ? path.join(ctx.dataDir, SPACES_FILE) : '';
}

const err = (message, status) => Object.assign(new Error(message), { status });

function cleanAgents(v, ctx) {
  if (v == null) return null;
  if (!Array.isArray(v)) return null;
  const can = new Set(Array.isArray(ctx?.agents) ? ctx.agents : []);
  const out = [];
  for (const a of v) { const s = String(a || '').trim(); if (s && can.has(s) && !out.includes(s)) out.push(s); }
  return out;
}

// 读盘时的 limits：只留范围内的整数项，一项都没有就是 null（不报错——文件可能被手改过）
function readLimits(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(LIMIT_RANGE)) {
    const n = v[k];
    if (Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  return Object.keys(out).length ? out : null;
}

// 写入时的 limits：null = 用默认值；对象里给了的项必须是范围内的整数，不认识的键、越界、不是整数一律 400
function checkLimits(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw err('limits 要给对象（或 null 用默认值）', 400);
  const out = {};
  for (const [k, n] of Object.entries(v)) {
    const range = LIMIT_RANGE[k];
    if (!range) throw err(`limits 不认识 ${k}：只有 ${Object.keys(LIMIT_RANGE).join(' / ')}`, 400);
    if (n === null || n === undefined) continue;
    if (!Number.isInteger(n) || n < range[0] || n > range[1]) throw err(`limits.${k} 要是 ${range[0]}–${range[1]} 的整数`, 400);
    out[k] = n;
  }
  return Object.keys(out).length ? out : null;
}

/** 一个空间实际生效的上限：没配的项用默认值（space 为 null = 不在协作空间，全是默认值）。 */
export function limitsOf(space) {
  return { ...DEFAULT_LIMITS, ...((space && space.limits) || {}) };
}

function cleanSpace(s) {
  if (!s || typeof s !== 'object' || typeof s.path !== 'string' || !pathKey(s.path)) return null;
  return {
    path: s.path,
    since: Number(s.since) || 0,
    askFirst: s.askFirst === true,
    debug: s.debug === true,
    agents: Array.isArray(s.agents) ? s.agents.filter((a) => typeof a === 'string' && a) : null,
    memoryDir: typeof s.memoryDir === 'string' ? s.memoryDir : '',
    memorySource: MEMORY_SOURCES.includes(s.memorySource) ? s.memorySource : '',
    limits: readLimits(s.limits),
  };
}

// 旧插件的 folders [{ path, memoryDir, askFirst, at, claudeProject }] → 本表的条目
function pluginFolders() {
  const data = readJson(pluginStoreFile, null);
  const list = data && Array.isArray(data.folders) ? data.folders : [];
  const out = [];
  for (const f of list) {
    if (!f || typeof f.path !== 'string' || !pathKey(f.path)) continue;
    if (out.some((x) => samePath(x.path, f.path))) continue;
    out.push({ path: f.path, since: Number(f.at) || 0, askFirst: f.askFirst === true, agents: null, memoryDir: typeof f.memoryDir === 'string' ? f.memoryDir : '', memorySource: '', limits: null });
  }
  return out;
}

// 导入旧插件数据时写盘失败的：这次进程里记住导入的结果，之后读就回它，不再每次读都重导一遍、刷一行日志。
// 文件后来写成了（setSpace 成功）就以文件为准。
const importFailed = new Map();   // file → 导入的条目

// 按文件 mtime（加大小）缓存读出来的表：权限闸门每次工具调用都要问「这个目录在不在协作空间」，不能每次都读盘解析。
// 自己写盘时作废；外面改了文件（mtime / 大小变了）下次读就重读。每次返回新数组、新对象，调用方改了也不污染缓存。
const readCache = new Map();      // file → { mtimeMs, size, spaces }
const noImport = new Map();       // file → 上次确认「没有文件、旧插件也没东西可导」的时刻
const NO_IMPORT_TTL_MS = 10_000;
// 每条连同 agents 数组、limits 对象一起拷贝：调用方改了也不污染缓存
const copyOne = (s) => ({ ...s, agents: Array.isArray(s.agents) ? [...s.agents] : s.agents, limits: s.limits && typeof s.limits === 'object' ? { ...s.limits } : s.limits });
const copyOut = (list) => list.map(copyOne);

/** 这个身份的协作空间（只读；文件不存在时管理员先导旧插件的数据）。出错回空表，不抛。 */
export function readSpaces(ctx) {
  const file = spacesFile(ctx);
  if (!file) return [];
  try {
    if (!existsSync(file)) {
      if (ctx.kind !== 'admin') return [];
      if (importFailed.has(file)) return copyOut(importFailed.get(file));
      // 旧插件也没有可导的：短时间内别每次都去读它的存储（会话协作内核在轮收尾时也会问「在不在协作空间」）
      const miss = noImport.get(file);
      if (miss && Date.now() - miss < NO_IMPORT_TTL_MS) return [];
      const imported = pluginFolders();
      if (!imported.length) { noImport.set(file, Date.now()); return []; }
      try { writeStore(file, imported); }
      catch (e) {
        importFailed.set(file, imported.map((s) => ({ ...s })));
        console.warn(`[collab] 旧协作插件的 ${imported.length} 个协作文件夹没能落盘（${e?.message || e}）：这次运行先用导入的结果，下次改协作空间时再写`);
        return imported;
      }
      console.log(`[collab] 从旧协作插件导入了 ${imported.length} 个协作文件夹 → ${file}`);
      return imported;
    }
    importFailed.delete(file);
    let st = null;
    try { st = statSync(file); } catch { st = null; }
    const hit = st && readCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return copyOut(hit.spaces);
    const data = readJson(file, null);
    const spaces = (data && Array.isArray(data.spaces) ? data.spaces : []).map(cleanSpace).filter(Boolean);
    if (st) readCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, spaces: copyOut(spaces) });
    return spaces;
  } catch (e) {
    console.warn('[collab] 读协作空间出错：', e?.message || e);
    return [];
  }
}

// 原子写（tmp + rename，同 jsonfile.mjs writeJson），但写失败要抛出来：磁盘满 / 没权限时 setSpace 不能照样回成功
//（共用的 writeJson 只记日志、吞掉错误，别的数据靠它的这个行为，不改它）。
function writeStore(file, spaces) {
  readCache.delete(file);
  noImport.delete(file);
  const tmp = file + '.tmp';
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify({ v: 1, spaces }, null, 2));
    renameSync(tmp, file);
    readCache.delete(file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    console.error('[collab] 写协作空间失败：', file, String(e?.message || e));
    throw err(`协作空间没能保存：${e?.code || e?.message || e}`, 500);
  }
}

/**
 * 开 / 关 / 改一个协作空间。input = { path, on, askFirst?, debug?, agents?, limits? }。
 * limits：不给 = 不改（新开的 = null）；null = 回默认值；对象 = 只这几项（范围见 LIMIT_RANGE，越界 400）。
 * memoryDir（第 5 期）：不给 = 不改；'' = 清空、由记忆模块重新自动判定；绝对路径 = 用户钉住（memorySource 'pinned'，
 *   过 memory/dir.mjs 的 checkMemoryDir：成员限自己的边界，不合格 400 / 403）。改目录不搬文件。
 * 路径过现有的路径授权（authorizeProjectPath：管理员任意本地目录、成员限自己的空间）；关掉一个已登记、但目录已经不在了的，照样能关。
 * 返回 { changed, space（开着的那条，关掉为 null）, spaces }。
 */
export function setSpace(ctx, input = {}) {
  const file = spacesFile(ctx);
  if (!file) throw err('这个身份没有数据目录', 403);
  if (typeof input.on !== 'boolean') throw err('on 要给 true / false', 400);
  const raw = String(input.path || '').trim();
  if (!raw || !pathKey(raw)) throw err('path 要给绝对路径', 400);
  const spaces = readSpaces(ctx);
  let dir = '';
  try { dir = authorizeProjectPath(ctx, raw); }
  catch (e) {
    // 关一个已经登记、目录却没了的：不要求目录还在（越界照样拒，那种根本登记不进来）
    if (!(input.on === false && e?.status === 404 && spaces.some((s) => samePath(s.path, raw)))) throw e;
  }
  const at = spaces.findIndex((s) => samePath(s.path, dir || raw) || samePath(s.path, raw));
  if (!input.on) {
    if (at < 0) return { changed: false, space: null, spaces };
    const next = spaces.filter((_, i) => i !== at);
    writeStore(file, next);
    return { changed: true, space: null, spaces: next };
  }
  const prev = at >= 0 ? spaces[at] : null;
  const agents = input.agents === undefined ? (prev ? prev.agents : null) : cleanAgents(input.agents, ctx);
  const limits = input.limits === undefined ? (prev ? prev.limits : null) : checkLimits(input.limits);
  let memoryDir = prev ? prev.memoryDir : '';
  let memorySource = prev ? prev.memorySource || '' : '';
  if (input.memoryDir !== undefined) {
    if (input.memoryDir === '' || input.memoryDir === null) { memoryDir = ''; memorySource = ''; }
    else if (typeof input.memoryDir !== 'string') throw err('memoryDir 要给绝对路径（或 \'\' 重新自动判定）', 400);
    else { memoryDir = checkMemoryDir(ctx, input.memoryDir, { spacePath: prev ? prev.path : dir }); memorySource = 'pinned'; }
  }
  const space = {
    path: prev ? prev.path : dir,
    since: prev ? prev.since : Date.now(),
    askFirst: typeof input.askFirst === 'boolean' ? input.askFirst : (prev ? prev.askFirst : false),
    debug: typeof input.debug === 'boolean' ? input.debug : (prev ? prev.debug === true : false),
    agents,
    memoryDir,
    memorySource,
    limits: limits || null,
  };
  if (prev && JSON.stringify(prev) === JSON.stringify(space)) return { changed: false, space, spaces };
  if (!prev && spaces.length >= MAX_SPACES) throw err('协作空间数量已达上限', 400);
  const next = prev ? spaces.map((s, i) => (i === at ? space : s)) : [...spaces, space];
  writeStore(file, next);
  return { changed: true, space, spaces: next };
}

/**
 * 第 5 期：记忆目录判定完写回（memory/dir.mjs 的 pinSpaceMemory 调）。只改 memoryDir / memorySource，别的字段不动；
 * 不做路径授权（调用方已经按 checkMemoryDir 判过）。这个空间不在登记里 → { changed: false, space: null }。写盘失败照样抛。
 */
export function setSpaceMemory(ctx, spacePath, { memoryDir = '', memorySource = '' } = {}) {
  const file = spacesFile(ctx);
  if (!file) throw err('这个身份没有数据目录', 403);
  const spaces = readSpaces(ctx);
  const at = spaces.findIndex((s) => samePath(s.path, spacePath));
  if (at < 0) return { changed: false, space: null };
  const src = MEMORY_SOURCES.includes(memorySource) ? memorySource : '';
  const space = { ...spaces[at], memoryDir: typeof memoryDir === 'string' ? memoryDir : '', memorySource: src };
  if (space.memoryDir === spaces[at].memoryDir && space.memorySource === spaces[at].memorySource) return { changed: false, space };
  writeStore(file, spaces.map((s, i) => (i === at ? space : s)));
  return { changed: true, space };
}

// —— 第 3 期：一个目录归哪个协作空间、照什么规矩 ——

// cwd 对空间目录的贴合度，只认 3（同目录，含 worktree 里的同一处）和 2（在它下面）；
// 不认 paths.matchRank 的第 1 档「同一个 git 主仓库」——那一档的归属近乎随机（总方案 4.9）。
function spaceRank(cwd, folder, roots) {
  const c = wsKey(cwd, roots), f = wsKey(folder, roots);
  if (!c || !f) return 0;
  if (c === f) return 3;
  return c.startsWith(f.endsWith('/') ? f : f + '/') ? 2 : 0;
}

/** 这个目录归哪个协作空间（同目录优先，其次子目录里路径最长的那个）；不在任何协作空间里回 null。出错回 null，不抛。 */
export function spaceFor(ctx, cwd) {
  try {
    if (!cwd || typeof cwd !== 'string') return null;
    const spaces = readSpaces(ctx);
    if (!spaces.length) return null;
    const roots = pathRoots(ctx);
    let best = null, bestRank = 0, bestLen = -1;
    for (const s of spaces) {
      const r = spaceRank(cwd, s.path, roots);
      if (!r) continue;
      const len = pathKey(s.path).length;
      if (r > bestRank || (r === bestRank && len > bestLen)) { best = s; bestRank = r; bestLen = len; }
    }
    return best;
  } catch (e) {
    console.warn('[collab] 判协作空间出错：', e?.message || e);
    return null;
  }
}

/**
 * 判「这一轮在不在协作空间里」用的目录（集成修补 E6，「先问我」的权限闸、会话工具的兜底、chat.send 的兜底共用这一个）：
 * 优先这一轮实际的工作目录（gen.collabCwd：开轮时定下的，项目 / worktree 已覆写好），没有再用 ctx.cwd。
 */
export function turnCwd(ctx, gen) {
  try { return String((gen && gen.collabCwd) || (ctx && ctx.cwd) || ''); } catch { return ''; }
}

/**
 * 发起方（agent 家的、工作目录是 cwd 的会话）此刻照什么规矩协作：{ on, space, askFirst, limits }。
 *   on       在协作空间里、而且这个空间让这一家参与（space.agents 为 null = 全部；不给 agent 只看在不在空间里）
 *   askFirst 在空间里按空间的设置；空间外保持老口径：agy 派活要先问（弹卡），其余不问
 *   limits   空间里按空间配置（没配的项用默认值）；空间外全是默认值（= 原来的常量）
 * space 是匹配到的那个空间（这一家不参与时也给出来，on 为 false）。出错按空间外处理，不抛。
 */
export function collabPolicy(ctx, cwd, agent) {
  const space = spaceFor(ctx, cwd);
  const joins = !!space && (!agent || !Array.isArray(space.agents) || space.agents.includes(agent));
  if (!joins) return { on: false, space: space || null, askFirst: agent === 'agy', debug: false, limits: limitsOf(null) };
  return { on: true, space, askFirst: space.askFirst === true, debug: space.debug === true, limits: limitsOf(space) };
}

export function _clearSpacesCache() { readCache.clear(); importFailed.clear(); noImport.clear(); }
