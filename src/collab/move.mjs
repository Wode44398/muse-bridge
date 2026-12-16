// 工作目录整体挪了之后，协作这边按路径记的状态跟着迁（12-15）。
//
// 起因：临时对话桶被设成协作空间、在里面成了工作组，之后「存为工作空间」把桶挪到 ~/Bridge Workspaces/<名>
//（claude-projects.mjs relocateSavedQuicks → claude-quick-relocate.mjs），项目表改了 path，协作这边按路径记的东西却全停在旧桶：
// 空间登记、组记录的 space、调用台账的 ws、记忆目录与它的台账。前端的摆法找不到这个空间对应的文件夹，工作组退回成父子会话树，
// 每行挂着「属于 <桶 id> 的工作组」。
//
// movePath(ctx, from, to)：from 本身和它下面的路径一律平移到 to 下面（同一相对位置）——
//   协作空间登记  collab-spaces.json 的 path；钉住的记忆目录按 memory/dir.mjs movedMemoryDir 判（跟着平移 / 换 Claude 会话目录键 / 不动）
//   记忆台账      collab-memory/<目录键>.json 跟着记忆目录换名，旧目录的监听撤掉、按新登记重挂
//   工作组记录    collab-groups.json 的 space（不动 updatedAt）
//   调用台账      collab-calls.json 的 ws（组的工作目录、会话目录的回落都从它来）
//   内存缓存      组推导的锚点目录（derive dirMemo）、内核的会话目录缓存（session-family/links.mjs dirCache）
//   各家驱动      pathMoved?(ctx, from, to)：这一家自己按路径记的会话目录（agy 的会话侧车表 cwd）
// 改了什么就推什么：空间登记变了走 collab.space（组索引、组推送、在跑表、工作空间表都旁听它）；只有组 / 调用变了就作废组索引、标脏组推送。
// 按会话 id 记的（收件箱、看过、父子链接）不涉及路径，不动。
//
// healQuickMoves(ctx, saved, isQuick)：已经挪过、协作这边却还停在旧桶的（这个函数上线之前存的），由会话列表接口的节流补跑那条路径调：
// 协作记下的路径落在临时对话地盘里、目录已经不在了、路径里有一段正是某个「存好的工作空间」（项目表 fromQuick、已挪出地盘）的 id
//（项目 id 沿用桶 id）→ 把那一段为止的旧桶路径迁到那个项目现在的 path。
import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathKey, samePath, within } from './paths.mjs';
import { readSpaces, rebaseSpaces } from './spaces.mjs';
import { rebaseCallDirs, allCalls } from './calls.mjs';
import { rebaseRecordSpaces, recordsRaw } from './groups/store.mjs';
import { rebaseGroupDirs } from './groups/derive.mjs';
import { markGroupsDirty } from './groups/push.mjs';
import { noteSpaceChanged, markDirty } from './presence.mjs';
import { movedMemoryDir, onMemoryDirsMoved } from './memory/index.mjs';
import { allCollabDrivers } from './drivers.mjs';
import { dirCache } from '../runtime/session-family/links.mjs';

/** p 在 from 里面（含 from 本身）→ 平移到 to 下面的同一位置（原生分隔符）；不在 → null。 */
export function rebasePath(p, from, to) {
  if (typeof p !== 'string' || !p || !within(p, from)) return null;
  const rest = path.relative(path.resolve(from), path.resolve(p));
  return rest ? path.join(path.resolve(to), rest) : path.resolve(to);
}

/**
 * 工作目录 from 整体挪到了 to：协作这边按路径记的状态跟过去（见文件头）。同步、不抛。
 * → { changed, spaces, groups, calls, memory, drivers: { [agent]: n } }（各项是改了的条数）
 */
export function movePath(ctx, from, to) {
  const out = { changed: false, spaces: 0, groups: 0, calls: 0, memory: 0, drivers: {} };
  if (!ctx || !ctx.dataDir || !pathKey(from) || !pathKey(to) || samePath(from, to) || within(to, from)) return out;
  const map = (p) => rebasePath(p, from, to);
  const memDirs = [];
  let sp = { changed: false, moved: [] };
  try {
    sp = rebaseSpaces(ctx, (s) => {
      const p = map(s.path);
      if (!p) return null;
      const memoryDir = s.memoryDir ? movedMemoryDir(ctx, s.memoryDir, from, to) : s.memoryDir;
      if (memoryDir !== s.memoryDir) memDirs.push({ from: s.memoryDir, to: memoryDir });
      return { ...s, path: p, memoryDir };
    });
  } catch (e) { console.warn('[collab] 迁协作空间登记出错：', e?.message || e); }
  out.spaces = sp.moved.length;
  out.groups = rebaseRecordSpaces(ctx, map);
  out.calls = rebaseCallDirs(ctx, map);
  if (memDirs.length) out.memory = onMemoryDirsMoved(ctx, memDirs);
  for (const d of allCollabDrivers()) {
    if (typeof d.pathMoved !== 'function') continue;
    try { const n = Number(d.pathMoved(ctx, from, to)) || 0; if (n) out.drivers[d.agent] = n; }
    catch (e) { console.warn(`[collab] ${d.agent} 迁会话目录出错：`, e?.message || e); }
  }
  // 内核的会话目录缓存（5 分钟）：这个账号记着旧目录的直接丢掉，下次现算
  try { for (const [k, v] of dirCache) if (k.startsWith(ctx.key + '|') && v && v.dir && within(v.dir, from)) dirCache.delete(k); } catch {}
  const groupDirs = rebaseGroupDirs(ctx.key, map);
  out.changed = sp.changed || out.groups > 0 || out.calls > 0 || out.memory > 0 || groupDirs > 0 || Object.keys(out.drivers).length > 0;
  if (!out.changed) return out;
  if (sp.changed) noteSpaceChanged(ctx, { path: path.resolve(to), on: true, movedFrom: path.resolve(from) });
  else { try { markGroupsDirty(ctx.key); markDirty(ctx.key); } catch {} }
  console.log(`[collab] 工作目录挪了 ${from} → ${to}：协作空间 ${out.spaces}、工作组 ${out.groups}、调用 ${out.calls}、记忆台账 ${out.memory}`
    + Object.entries(out.drivers).map(([a, n]) => `、${a} 会话 ${n}`).join(''));
  return out;
}

/**
 * 自愈（见文件头）：saved = 存好的工作空间 [{ id, path }]（已经挪出临时对话地盘的）；isQuick(p) = p 在不在临时对话地盘里。
 * → [{ from, to, ...movePath 的结果 }]（只列真迁了的）。同步、不抛。
 */
export function healQuickMoves(ctx, saved, isQuick) {
  const done = [];
  try {
    const list = (Array.isArray(saved) ? saved : []).filter((p) => p && p.id && p.path && existsSync(p.path) && !isQuick(p.path));
    if (!list.length || typeof isQuick !== 'function') return done;
    const known = new Set();
    for (const s of readSpaces(ctx)) known.add(s.path);
    for (const r of recordsRaw(ctx)) if (r.space) known.add(r.space);
    for (const c of allCalls(ctx)) if (c.ws) known.add(c.ws);
    const pairs = new Map();   // pathKey(from) → { from, to }
    for (const k of known) {
      if (!pathKey(k) || !isQuick(k)) continue;
      const parts = path.resolve(k).split(/[\\/]+/);
      for (const p of list) {
        const i = parts.findIndex((seg) => seg.toLowerCase() === String(p.id).toLowerCase());
        if (i < 1) continue;
        const from = parts.slice(0, i + 1).join(path.sep);
        if (!isQuick(from) || existsSync(from) || pairs.has(pathKey(from))) continue;
        pairs.set(pathKey(from), { from, to: p.path });
      }
    }
    for (const { from, to } of pairs.values()) {
      const r = movePath(ctx, from, to);
      if (r.changed) done.push({ from, to, ...r });
    }
  } catch (e) { console.warn('[collab] 补迁存好的工作空间出错：', e?.message || e); }
  return done;
}
