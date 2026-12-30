// Claude 侧栏里的工作组块（全 agent 协作第二批）：一个项目的会话列表按工作组的摆法排（纯函数，无 rune，node:test 直接测）。
//
// 摆法由数据层给（lib/collab/pages.svelte.js 的 planPage：这一页【全部】项目一次问全 → 每个项目 { space, anchors, hidden, top }），
// 这里只做 Claude 侧栏自己的那一段：
//   · 这个项目不是协作空间（space 为 null，或协作功能没开）→ 列表原样（只按 keep 摘掉去收藏区的行），与没有这一层时逐字相同；
//   · 是协作空间 → 共用的 arrangeRows 排：锚点那条会话原位换成块的占位行，hidden 的会话不出现，top 的块排在项目最前。
//     收藏的会话照旧在收藏区平铺（keep 为假），但它若是锚点，块仍留在项目里（待定点 7：不把整块搬去收藏区）。
// 块的占位行：{ id, block, members }——id 沿用锚点那条会话的 id（top 的是 'top:<组 id>'），block = 组 id，
//   members = 本页在这个块里的会话 id（锚点 + 同组被摘掉的），当前打开的会话在块里时分页靠它把块补出来。
//   占位行没有 parentId：块不缩进；也不当任何行的父行——锚点名下不属于这个组的子会话（官方 Desktop 借来的血缘）照常平铺。
// 归组（nestFamilies）因此要认得占位行：famIds 是「能当父行的 id」，占位行不在里面。
// 协作空间里不出现父子会话树（维护者 12-15）：协作空间的项目里，在工作组里的会话（grouped，以会话列表自带的组信息为准，
// 组详情没到也认得出）不缩进挂在父会话下、名下也不挂别家子会话的叶子（solo）；父会话在组里的子会话也不缩进——
// 组里的父子关系由块来画，块画不出来时（组详情暂缺、规划者空缺）宁可平铺也不退回成树。普通项目照旧。
import { arrangeRows } from '../../collab/pagesCore.js';
import { sortByMtime } from '../../sessionsOrder.js';

/** 这一行是不是块的占位行。 */
export const isBlock = (s) => !!(s && s.block);

/** 一段列表里能当父行的会话 id（块的占位行不算）。 */
export const famIds = (list) => new Set((list || []).filter((s) => s && !s.block).map((s) => s.id));

/**
 * 侧栏的项目 → planPage 要的 folders：[{ id, path, ids }]，照侧栏的先后。
 * rowsOf = Map<项目 id, 这个项目的【全部】会话（照列表先后，含被收藏的）>（先套摆法、再截前 N 条）。
 * id 与 path 都给：Claude 页的项目 id 与服务端总览里 workspaces[].projects.claude.id 是同一张项目表（src/claude-projects.mjs 的 listProjects）。
 */
export function foldersOf(projects, rowsOf) {
  return (projects || []).map((p) => ({ id: p.id, path: p.path || '', ids: ((rowsOf && rowsOf.get(p.id)) || []).map((s) => s.id) }));
}

/**
 * 一个项目的会话照摆法排成侧栏的行（还没归一家子、还没按折叠摘）。
 *   plan   planPage 给这个项目的那一项（null / 不是协作空间：原样）
 *   rows   这个项目的【全部】会话，照列表先后（就是交给 planPage 的那一份）
 *   keep   (s) → 这条在项目里当普通行（收藏的、跟着根去收藏区的为假）
 *   gidOf  (会话 id) → 它所在的组 id（算 members 用；不给就只有锚点）
 * → 行的数组：普通行是原来的会话对象，块是占位行（见文件头）。
 */
export function blockRows(plan, rows, { keep = () => true, gidOf = null, grouped = null } = {}) {
  const list = rows || [];
  if (!plan || !plan.space) return list.filter(keep);
  const hidden = plan.hidden instanceof Set ? [...plan.hidden] : [];
  const out = [];
  for (const it of arrangeRows(plan, list)) {
    if (it.kind === 'row') { if (keep(it.row)) out.push(flatIn(it.row, grouped)); continue; }
    const members = it.row ? [it.row.id, ...(gidOf ? hidden.filter((id) => gidOf(id) === it.gid) : [])] : [];
    out.push({ id: it.key, block: it.gid, members });
  }
  return out;
}

/**
 * 协作空间里的一条普通行：它在组里（grouped(id) 为真）→ 不缩进、带 solo（不挂别家子会话的叶子）；它的父会话在组里 → 不缩进。
 * 其余原样（同一个对象）。grouped 不给就原样。
 */
export function flatIn(s, grouped = null) {
  if (!s || typeof grouped !== 'function') return s;
  const mine = grouped(s.id);
  if (!mine && !(s.parentId && grouped(s.parentId))) return s;
  const { parentId, ...rest } = s;
  return mine ? { ...rest, solo: true } : rest;
}

/**
 * 官方 Desktop 同款子会话树：同组里根在场就把子行紧贴在根下面（parentId 是顶层祖先，只缩一级）；一家子的位置＝其中最新那条的位置。
 * 根不在这一段（或根是块的占位行）时子会话照常平铺。
 */
export function nestFamilies(list) {
  if (!list.some((s) => s.parentId)) return list;
  const ids = famIds(list);
  const kids = new Map();
  for (const s of list) {
    if (!s.parentId || !ids.has(s.parentId)) continue;
    if (!kids.has(s.parentId)) kids.set(s.parentId, []);
    kids.get(s.parentId).push(s);
  }
  const out = [];
  const placed = new Set();
  for (const s of list) {
    const rootId = s.parentId && ids.has(s.parentId) ? s.parentId : s.id;
    if (placed.has(rootId)) continue;
    placed.add(rootId);
    out.push(rootId === s.id ? s : list.find((x) => x.id === rootId && !x.block));
    for (const k of kids.get(rootId) || []) out.push(k);
  }
  return out;
}

// —— 侧栏整条链（全部项目 → 归组 → 折叠 → 分页）的纯函数：sessionTree.svelte.js 按这个顺序串起来 ——

/**
 * 每个项目的【全部】会话（按时间新到旧；含被收藏、跟去收藏区的），Map<项目 id, 会话 []>。
 * 列表末尾接着首页附带的老行（收藏、一家子、别处要留的）与翻页拿回来的行，彼此不全按时间，所以每组重新排一遍。
 * skip(s) 为真的不进任何项目（临时对话）；归属对不上号的（过期缓存里的旧 id）兜进默认工作空间（def 标记，没有就第一个）。
 */
export function projectRows(projects, listed, skip = () => false) {
  const list = projects || [];
  const map = new Map(list.map((p) => [p.id, []]));
  const defId = (list.find((p) => p.def) || list[0])?.id ?? null;
  for (const s of listed || []) {
    if (skip(s)) continue;
    const key = (s.projectId && map.has(s.projectId)) ? s.projectId : defId;
    if (key != null) map.get(key).push(s);
  }
  for (const [id, rows] of map) map.set(id, sortByMtime(rows));
  return map;
}

/** 每个项目照摆法排、再归一家子（还没按折叠摘）：plans[i] 对 projects[i]（planPage 的结果；没开协作时每项都是空的）。 */
export function groupedRows(projects, all, plans, { keep = () => true, gidOf = null, grouped = null } = {}) {
  const map = new Map();
  (projects || []).forEach((p, i) => map.set(p.id, nestFamilies(blockRows(plans && plans[i], all.get(p.id), { keep, gidOf, grouped }))));
  return map;
}

/** 能挂别家子会话叶子的行：块的占位行与协作空间里在组里的会话（solo）不挂。 */
export const peerHost = (s) => !!s && !s.block && !s.solo;

/** 几段列表里挂在根下缩进的那些行（根是块的占位行时不算）。 */
export function childIdsOf(lists) {
  const out = new Set();
  for (const list of lists || []) {
    const ids = famIds(list);
    for (const s of list) if (s.parentId && ids.has(s.parentId)) out.add(s.id);
  }
  return out;
}

/** 按子会话折叠摘行：folded = 根 id → true；当前打开的那条子行折着也留下。 */
export function foldFamilies(list, folded = {}, curId = '') {
  if (!list.some((s) => s.parentId && folded[s.parentId])) return list;
  const ids = famIds(list);
  return list.filter((s) => !(s.parentId && folded[s.parentId] && ids.has(s.parentId) && s.id !== curId));
}

/**
 * 组内分页：先放 shown（没点过「显示更多」时为 page）条；截断点落在一家子中间时顺延到这家的子行放完；只剩 1 条就直接放出来；
 * 当前打开的会话（或它所在的块，curGid）折在后面时单独补在末尾。→ { rows, rest }
 */
export function pageOf(list, { shown = 0, page = 10, childIds = new Set(), curId = '', curGid = '' } = {}) {
  let n = shown || page;
  while (n < list.length && childIds.has(list[n].id)) n++;
  if (n >= list.length - 1) return { rows: list, rest: 0 };
  const rows = list.slice(0, n);
  const cur = curId ? list.find((s, i) => i >= n && rowHas(s, curId, curGid)) : null;
  return { rows: cur ? [...rows, cur] : rows, rest: list.length - rows.length };
}

/**
 * 这一行（普通行或块）里有没有这条会话：当前打开的会话折在「显示更多」后面时，把它所在的那一行补出来。
 * gid = 这条会话所在的组（数据层 groupOf 认的）：一个协作空间对上两个文件夹（主仓库与 worktree、根项目与子目录项目）时，
 * 块只落在其中一个文件夹里，members 里没有另一个文件夹的会话——按组认才找得到。
 */
export const rowHas = (s, id, gid = '') => !!id && !!s && (s.block ? (!!gid && s.block === gid) || (s.members || []).includes(id) : s.id === id);
