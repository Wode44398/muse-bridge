// 工作空间表：四个分页各有各的项目表（各用各的 id），这里按路径并成一张。
//
// 键 = 工作空间键（paths.mjs wsKey：路径键，worktree 归主仓库）。一条：
//   { key, path, name, temp, collab: null | { since, askFirst, agents }, projects: { claude?: { id, name, ids }, agy?, codex?, dimensio? } }
//   projects[家].id / name = 这一家落在这个键上的第一个项目；ids = 落在这个键上的全部项目 id（含 id 本身，按登记先后、去重，
//   空 id 不收）——同一个主仓库的 worktree 项目与主仓库项目同键，前端要凭 ids 认出 worktree 那个文件夹也是这个工作空间（前端第二批 S4）。
// 在跑记录的 cwd 归到「最具体的那个工作空间」（同目录 > 子目录 > 同 git 主仓库；同档取路径最长的），都对不上就按 cwd
//（在 git 里取主仓库根）现造一条。Claude 的临时对话桶标 temp: true。
//
// 各驱动的 projects 可能要读盘或问子进程（dimensio），所以收集是异步的、带时限；在跑表的汇总是同步的，
// 用的是按账号缓存的上一份（cachedWorkspaces），缓存旧了在旁路刷新。
//
// 路径边界 roots（paths.mjs 文件头）：主机身份 null（原样）；沙箱身份（成员）= 他能碰的根，往上找 .git 不出他的根、
// 对不上的不按「同仓库」现造工作空间。下面几个函数都多收一个可省的 roots，不传 = 主机身份的老行为。

/** 这个身份的路径边界：主机身份 null，沙箱身份 = principal.mjs allowedRoots（今天成员只有 ctx.cwd）。 */
export function pathRoots(ctx) {
  return ctx && ctx.sandbox ? allowedRoots(ctx) || [] : null;
}

import { pathKey, wsKey, canonicalDir, matchRank, fallbackRoot, baseName } from './paths.mjs';
import { allowedRoots } from '../runtime/principal.mjs';

const PROJECTS_TIMEOUT_MS = 3000;
const CACHE_TTL_MS = 15_000;

/** 一个驱动的项目表（时限内拿不到 / 出错 → []，只记日志）。 */
async function driverProjects(ctx, d) {
  if (typeof d.projects !== 'function') return [];
  try {
    const v = await Promise.race([
      Promise.resolve().then(() => d.projects(ctx)),
      new Promise((r) => { const t = setTimeout(() => r(null), PROJECTS_TIMEOUT_MS); t.unref?.(); }),
    ]);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    console.warn(`[collab] ${d.agent} 的项目表出错：`, e?.message || e);
    return [];
  }
}

/** 各驱动的项目表：{ <agent>: [{ id, name, path, temp? }] }。 */
export async function gatherProjects(ctx, drivers) {
  const out = {};
  const lists = await Promise.all(drivers.map((d) => driverProjects(ctx, d)));
  drivers.forEach((d, i) => { out[d.agent] = lists[i]; });
  return out;
}

const spaceView = (s) => (s ? { since: s.since || 0, askFirst: !!s.askFirst, debug: !!s.debug, agents: Array.isArray(s.agents) ? s.agents : null } : null);

/**
 * 并表（纯函数）。perAgent = gatherProjects 的结果；spaces = 协作空间登记（spaces.mjs readSpaces）。
 * 协作空间没有对应项目的，自成一条（开了协作的文件夹总要在总览里看得见）。
 */
export function mergeWorkspaces(perAgent = {}, spaces = [], roots = null) {
  const byKey = new Map();
  const ensure = (dir, name = '') => {
    const key = wsKey(dir, roots);
    if (!key) return null;
    let w = byKey.get(key);
    if (!w) {
      const p = canonicalDir(dir, roots) || dir;
      w = { key, path: p, name: name || baseName(p), temp: false, collab: null, projects: {} };
      byKey.set(key, w);
    } else if (!w.named && name) { w.name = name; }
    if (name) w.named = true;
    return w;
  };
  for (const [agent, list] of Object.entries(perAgent)) {
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || typeof p.path !== 'string' || !pathKey(p.path)) continue;
      const w = ensure(p.path, typeof p.name === 'string' ? p.name : '');
      if (!w) continue;
      if (p.temp) w.temp = true;
      // id / name 只记第一个（老字段，含义不变）；ids 把同键的都收进来（S4，见文件头）
      const id = String(p.id ?? '');
      const cur = w.projects[agent];
      if (!cur) w.projects[agent] = { id, name: String(p.name || baseName(p.path)), ids: id ? [id] : [] };
      else if (id && !cur.ids.includes(id)) cur.ids.push(id);
    }
  }
  for (const s of Array.isArray(spaces) ? spaces : []) {
    const w = ensure(s.path);
    if (w && !w.collab) w.collab = spaceView(s);
  }
  return [...byKey.values()].map(({ named, ...w }) => w);
}

/** cwd 归哪个工作空间：返回那一条（最具体的），对不上 → null。 */
export function pickWorkspace(cwd, workspaces, roots = null) {
  if (!pathKey(cwd)) return null;
  let best = null, bestRank = 0, bestLen = -1;
  for (const w of workspaces || []) {
    const r = matchRank(cwd, w.path, roots);
    if (!r) continue;
    const len = w.key.length;
    if (r > bestRank || (r === bestRank && len > bestLen)) { best = w; bestRank = r; bestLen = len; }
  }
  return best;
}

/**
 * 给一批带 cwd 的记录补 ws（就地改，返回记录数组）。对不上的按 fallbackRoot 现造一条工作空间，
 * 追加进 workspaces（同一次调用里多条记录现造到同一处只造一条）。cwd 为空的 ws = ''。
 */
export function assignWorkspaces(records, workspaces, roots = null) {
  for (const r of records) {
    try {
      if (!pathKey(r.cwd)) { r.ws = ''; continue; }
      let w = pickWorkspace(r.cwd, workspaces, roots);
      if (!w) {
        const root = fallbackRoot(r.cwd, roots);
        const key = wsKey(root, roots);
        w = workspaces.find((x) => x.key === key) || null;
        if (!w && key) {
          const p = canonicalDir(root, roots) || root;
          w = { key, path: p, name: baseName(p), temp: false, collab: null, projects: {} };
          workspaces.push(w);
        }
      }
      r.ws = w ? w.key : '';
    } catch { r.ws = ''; }
  }
  return records;
}

// ── 按账号缓存（在跑表同步汇总时用）──────────────────────────────────────
const cache = new Map();   // ctx.key → { at, list, pending }

/** 收齐各驱动项目表 + 协作空间并表，存进缓存。spaces 由调用方传（spaces.mjs readSpaces(ctx)）。 */
export async function refreshWorkspaces(ctx, drivers, spaces) {
  const list = mergeWorkspaces(await gatherProjects(ctx, drivers), spaces, pathRoots(ctx));
  cache.set(ctx.key, { at: Date.now(), list, pending: null });
  return list;
}

const listSig = (list) => { try { return JSON.stringify(list || []); } catch { return ''; } };

/**
 * 缓存里的那份（拷贝；可能是空表）。旧了就在旁路刷新一次（loader 返回 Promise<list>，出错只记日志），这次照样回旧的。
 * onChange（可省）：这次旁路刷新完、表和刷新前不一样时调一次（在跑表据此标脏重推；出错吞掉）。
 */
export function cachedWorkspaces(key, loader, onChange) {
  const c = cache.get(key);
  const stale = !c || Date.now() - c.at > CACHE_TTL_MS;
  if (stale && typeof loader === 'function' && !(c && c.pending)) {
    const slot = c || { at: 0, list: [], pending: null };
    cache.set(key, slot);
    const before = listSig(slot.list);
    slot.pending = Promise.resolve().then(loader)
      .then(() => {
        if (typeof onChange !== 'function') return;
        const now = cache.get(key);
        if (now && listSig(now.list) !== before) { try { onChange(); } catch {} }
      })
      .catch((e) => { slot.at = Date.now(); console.warn('[collab] 刷新工作空间表出错：', e?.message || e); }).finally(() => { slot.pending = null; });
  }
  return c ? c.list.map((w) => ({ ...w })) : [];
}

export function _resetWorkspaceCache() { cache.clear(); }
