// 分页里的工作组（页内视图）：纯函数，无 rune，node --test 直接测。
//
// 四个分页的侧栏、文件夹行、输入框看的是同一份「页内视图」：仍是 viewCore.deriveView 出的那种视图（行的状态映射与主页通览
// 是同一个函数），只是喂进去的组表多了不活动的组（GET /api/collab/groups），再带上每个组的页内信息：
//   view.gmeta[gid] = { live /* 此刻在活动 */, fold /* 用户手动展开 true / 收起 false；没动过 null */,
//                       space /* 协作空间路径 */, spaceKey, cwd, lastAt }
// 这里管的是数据层（pages.svelte.js）与共用组件（components/collab/inpage）都要用的那几件事：
//   两份组表怎么并（mergeGroups）、文件夹怎么对到协作空间（spaceOfFolder）、一个协作空间有哪些组（groupsOfSpace）、
//   一页的侧栏里哪些会话收进块、块落在哪（blockPlan / pagePlan / arrangeRows）、一个组在某一页上展开不展开（groupShown）、
//   芯片与文件夹行上的计数（chipState / statsOfSpace）、「和谁共用」（sharedAgents）、派出卡的一行（outRow）。
// 判断口径都在这里：不是协作空间的文件夹、不在任何组里的会话，一律原样（方案第 6 节）。
//
// 三条约定（四个分页都照这个接，别各写各的）：
//   ① 先套摆法、再截「前 N 条」。页面把一个文件夹里的【全部】会话 id 一次交给 pagePlan / blockPlan，用 arrangeRows 排成要画的
//      东西（块算一行），然后才做自己的分页。反过来（先截前 N 条再问摆法）会出现块里一份、「再显示」出来的普通行里又一份。
//   ② 一个组在某一页上默认展开 = 它正在活动，或者这一页当前打开的会话在它里面；用户手动展开 / 收起过就以用户的为准（groupShown）。
//   ③ 派出卡里每一行的 id 在这张卡里唯一：有会话 id 的按会话，没有的（刚派出去、id 还在分配）按它在卡里的序号（outRow 的 key）。
import { findRow, segsOf, groupProgress, isRunning } from './viewCore.js';
import { AGENT_ORDER } from './agents.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => Number(v) || 0;

// —— 路径 ——
const WIN_DRIVE = /^[A-Za-z]:/;
/** 比较用的路径键（同服务端 src/collab/paths.mjs 的 pathKey）：反斜杠换正斜杠、去尾斜杠，带盘符 / UNC 的不分大小写。不是绝对路径回 ''。 */
export function pathKey(p) {
  if (typeof p !== 'string') return '';
  let s = p.trim().replace(/\\/g, '/');
  if (!s || !(WIN_DRIVE.test(s) || s.startsWith('/'))) return '';
  s = s.replace(/\/+$/, '') || '/';
  if (/^[A-Za-z]:$/.test(s)) s += '/';
  return WIN_DRIVE.test(s) || s.startsWith('//') ? s.toLowerCase() : s;
}
/** child 是不是 parent 本身或在它下面（两边都先过 pathKey）。 */
export function inDir(child, parent) {
  const c = pathKey(child), p = pathKey(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(p.endsWith('/') ? p : p + '/');
}

// —— 文件夹 → 协作空间 ——
/**
 * 这一页的一个文件夹（项目）落在哪个协作空间里：回总览里的那一条工作空间（带 collab），不是协作空间回 null。
 *   workspaces  总览的工作空间表（hub.workspaces）
 *   agent       这一页是哪一家
 *   folder      { id?, path? }：这一页自己的项目 id 与目录，有哪个给哪个
 * 先按项目 id：服务端已经把 worktree 归到主仓库那一条，前端自己算不出这一档。workspaces[].projects[agent] = { id, name[, ids] }：
 *   id 是这一家在这个键上记的第一个项目；ids（服务端补了才有）是同键的全部项目 id（含 id 本身）——同一个主仓库的第二个项目
 *  （worktree）靠它认；没有 ids 时只认 id。
 * 对不上再按路径：同一个目录或它的子目录，取最具体的那个协作空间（子目录项目、老服务端上同键的第二个项目靠这一步）。
 * 最后看参与名单，口径同服务端的 collabPolicy（src/collab/spaces.mjs）：collab.agents 是数组而且不含这一家 → 这一家不参与，
 * 回 null——这个文件夹在这一页上与没开协作完全相同（没有标识、芯片、块，别家的活动组也不出现）；agents 为 null = 全部参与。
 * 认的是最具体的那个空间：它不让这一家参与时不往外找（外层的协作空间不接手）。
 */
export function spaceOfFolder(workspaces, agent, folder) {
  const hit = folderSpace(workspaces, agent, folder);
  return hit && joinsSpace(hit, agent) ? hit : null;
}

/**
 * 同 spaceOfFolder 的前两步（按项目 id、再按路径取最具体的），但不看参与名单：这个文件夹落在哪个协作空间里，这一家不参与也给出来。
 * 文件夹菜单里的开关（spaceSwitchCore.js）靠它分清「还不是协作空间」与「是协作空间、这一家没参与」。
 */
export function folderSpace(workspaces, agent, folder) {
  const list = arr(workspaces);
  const id = folder && folder.id != null ? String(folder.id) : '';
  let hit = null;
  if (id && agent) {
    for (const w of list) {
      const p = w && w.collab && w.projects ? w.projects[agent] : null;
      if (p && ((p.id != null && String(p.id) === id) || (Array.isArray(p.ids) && p.ids.some((x) => String(x) === id)))) { hit = w; break; }
    }
  }
  const d = hit ? '' : pathKey(folder && folder.path);
  if (d) {
    let len = -1;
    for (const w of list) {
      if (!w || !w.collab) continue;
      for (const raw of [w.path, w.key]) {
        const p = pathKey(raw);
        if (p && p.length > len && inDir(d, p)) { hit = w; len = p.length; }
      }
    }
  }
  return hit;
}

/** 这一家参不参与这个协作空间（同服务端 collabPolicy）：名单没定（null）= 全部参与。 */
export function joinsSpace(space, agent) {
  if (!space || !space.collab) return false;
  const list = space.collab.agents;
  return !agent || !Array.isArray(list) || list.some((a) => String(a) === agent);
}

/**
 * 「和谁共用」：这个协作空间里参与的 agent 去掉本页这一家，照并列四家时的顺序。agents = 这个身份能用的（hub.agents，对象或 id 都行）。
 * 本页这一家不参与这个空间时回 []（对这一页来说它不是协作空间）。
 */
export function sharedAgents(space, agents, agent) {
  if (!space || !space.collab || !joinsSpace(space, agent)) return [];
  const allowed = arr(agents).map((a) => (a && typeof a === 'object' ? a.id : a)).filter(Boolean).map(String);
  const listed = Array.isArray(space.collab.agents) ? space.collab.agents.map(String) : allowed;
  const set = new Set(listed.filter((a) => a !== agent && (!allowed.length || allowed.includes(a))));
  return [...AGENT_ORDER.filter((a) => set.has(a)), ...[...set].filter((a) => !AGENT_ORDER.includes(a))];
}

// —— 归档的组（维护者 12-15：「既然都归档了，不应该直接不显示吗」）——
// 完整列表连归档的一起取（含闲置 7 天按归档算的 archived:'auto'）。归档的组不成块，它在各页里的会话（规划者 + 全部组员）
// 也不在侧栏出现：原来它们会退回成普通行 / 父子会话树，看着像协作空间坏了。此刻在跑的（active）不藏；搜索时各页照旧不套摆法，搜得到。
/**
 * 一份完整列表拆成两份：list = 喂给页内视图的（没归档的，或归档了但此刻在跑的），shelved = 归档的组里全部会话的 '<agent>:<会话 id>'。
 */
export function splitArchived(list) {
  const keep = [], shelved = new Set();
  for (const g of arr(list)) {
    if (!g || !g.id) continue;
    if (!g.archived || g.active === true) { keep.push(g); continue; }
    for (const p of [g.planner, ...arr(g.members)]) {
      if (p && p.agent && p.sessionId) shelved.add(`${p.agent}:${p.sessionId}`);
    }
  }
  return { list: keep, shelved };
}

// —— 会话列表自带的组信息（维护者 12-15：协作空间里不许先显示成父子会话树、再变成工作组块）——
// 四个分页的会话列表接口在每条会话上带 collab（服务端 src/collab/list-tags.mjs）：
//   { gid, role, group? }   在一个没归档的组里（group = 组摘要，形状同完整列表里的组、抹掉了「此刻在干活」的几项；
//                           同一个组在一份响应里只挂在第一条会话上）
//   { gid, shelved: true }  在归档的组里：侧栏里不出现
// 侧栏拿到会话的同一份数据就能排出块：组表（总线 / 完整列表）没到、取失败、被清空时，用它垫。
/**
 * 各页登记的会话列表 → 垫底用的组信息：
 *   sources = [{ agent, items, idOf }]：items = 这一页手上的全部会话，idOf(会话) → 会话 id
 * → { groups: Map<组 id, 组摘要>, sess: Map<'<agent>:<会话 id>', { gid, role }>, shelved: Set<'<agent>:<会话 id>'>, spaces: [工作空间条目] }
 *   同一个组在几处都有摘要时取最近有动静的那份（lastAt 大的）；spaces 由组摘要里的协作空间推出（形状同总览的 workspaces，
 *   没有各家项目 id——按路径认文件夹）。
 */
export function seedOf(sources) {
  const groups = new Map(), sess = new Map(), shelved = new Set();
  for (const src of arr(sources)) {
    if (!src || !src.agent) continue;
    const idOf = typeof src.idOf === 'function' ? src.idOf : (s) => s && s.id;
    for (const s of arr(src.items)) {
      const c = s && s.collab;
      if (!c || typeof c !== 'object' || !c.gid) continue;
      const id = String(idOf(s) ?? '');
      if (!id) continue;
      const ref = `${src.agent}:${id}`;
      if (c.shelved) { shelved.add(ref); continue; }
      sess.set(ref, { gid: String(c.gid), role: c.role === 'planner' ? 'planner' : 'member' });
      const g = c.group;
      if (g && g.id === c.gid) {
        const had = groups.get(g.id);
        if (!had || num(g.lastAt) > num(had.lastAt)) groups.set(g.id, g);
      }
    }
  }
  return { groups, sess, shelved, spaces: seedSpaces([...groups.values()]) };
}

/** 组摘要里的协作空间 → 工作空间条目（形状同总览的 workspaces：key / path / name / collab.agents；projects 为空）。 */
export function seedSpaces(groups) {
  const out = new Map();
  for (const g of arr(groups)) {
    const path = String((g && g.space) || '');
    const key = String((g && g.spaceKey) || '') || pathKey(path);
    if (!key || !path || out.has(key)) continue;
    out.set(key, {
      key, path, name: String(g.spaceName || '') || tailName(path), temp: false,
      collab: { since: 0, askFirst: false, agents: Array.isArray(g.spaceAgents) ? g.spaceAgents.map(String) : null, memory: null },
      projects: {},
    });
  }
  return [...out.values()];
}

/**
 * 认文件夹用的工作空间表：总览已经到了（ready）就只认总览的（它说不是协作空间的就不是）；还没到时总览那份（冷启动缓存的）
 * 加上会话列表推出来的协作空间（同键、同路径的不重复）。
 */
export function withSeedSpaces(workspaces, spaces, ready = false) {
  const list = arr(workspaces);
  if (ready || !arr(spaces).length) return list;
  const keys = new Set(list.map((w) => w && w.key));
  const paths = new Set(list.filter((w) => w && w.collab).map((w) => pathKey(w.path)).filter(Boolean));
  const add = arr(spaces).filter((w) => w && !keys.has(w.key) && !paths.has(pathKey(w.path)));
  return add.length ? [...list, ...add] : list;
}

/**
 * 会话列表里有、页内组表里没有的组（要补进视图的）。
 *   known  页内组表已有的组 id（mergeGroups 的 list）
 *   full   完整列表（GET /api/collab/groups，含归档的）真取到过时：它里面全部组的 id；since = 那一份到手的时刻。
 *          完整列表里有的组以它为准（归档的就是归档）；它里面没有、又不是在它之后才建的组，当作已经没了，不补。
 *          null = 还没真取到过（只有本机缓存、取失败、接口没了）：会话列表里有的都补。
 */
export function seedExtra(seed, { known = null, full = null, since = 0 } = {}) {
  const out = [];
  if (!seed || !(seed.groups instanceof Map)) return out;
  for (const [gid, g] of seed.groups) {
    if (known && known.has(gid)) continue;
    if (full && (full.has(gid) || num(g.createdAt) < since - 60_000)) continue;
    out.push(g);
  }
  return out;
}

/**
 * 侧栏里要藏起来的会话（'<agent>:<会话 id>'）：完整列表拆出来的归档组 + 会话列表标成归档的，去掉画在块里的组的会话
 *（同一条会话两份数据说法不一时，以画出来的块为准，不会出现块里有它、侧栏又把它藏掉）。list = 喂给视图的组表。
 */
export function shelvedOf(a, b, list) {
  const A = a instanceof Set ? a : new Set(), B = b instanceof Set ? b : new Set();
  if (!B.size) return A;
  const out = new Set([...A, ...B]);
  for (const g of arr(list)) for (const p of [g && g.planner, ...arr(g && g.members)]) if (p && p.agent && p.sessionId) out.delete(`${p.agent}:${p.sessionId}`);
  return out;
}

/** 这条会话在不在某个组里（不管成不成块）：会话列表自带的标记，或视图里它那一行有组。 */
export function inAnyGroup(view, seed, agent, sessionId) {
  if (!sessionId) return false;
  const ref = `${agent}:${sessionId}`;
  if (seed && ((seed.sess instanceof Map && seed.sess.has(ref)) || (seed.shelved instanceof Set && seed.shelved.has(ref)))) return true;
  const row = view ? findRow(view, { agent, sessionId }) : null;
  return !!(row && row.group);
}

// —— 两份组表 ——
/**
 * 活动的组（总线）与完整列表（接口）并成页内用的一份。
 *   active  总线 / 总览的组表：只含此刻在活动的，每次推送整份换
 *   idle    完整列表 { rev, list }：GET /api/collab/groups 的 groups（含不活动的、不含归档的）。rev 每拿到一份「干净」的新列表加一
 *           （干净 = 请求在路上时活动的那份没变过，见 pages.svelte.js）；还没拿到过传 null
 *   prev    上一次的返回值（首次传 null）
 *   fresh   完整列表里标着 active、而总线那份还没带上的组（Set<组 id>，可省）：新组先从接口里出现、组表的推送还没到的那一拍，
 *           照活动的算——不然它会先按不活动的收起、推送一到再展开。只在列表到手之后、下一份组表推送到之前给（见 pages.svelte.js）
 * → { list, live: Set<组 id>, kept: Map<组 id, rev> }
 *   list  喂给 deriveView 的组表：活动的在前（照总线的先后），其余按最近有动静的先后
 *   live  此刻在活动的组
 *   kept  刚从活动那份里消失、完整列表还没跟上的组：照它最后一次活动时的样子先留着（值 = 它消失时完整列表的 rev）。
 *         完整列表出了更新的一份（rev 变大）才认它——里面有就换成那一份里的，没有就摘掉。
 *         不这样的话「最后一名成员回报」那一拍，块会先散成普通行、等完整列表回来再合上。
 */
export function mergeGroups(active, idle, prev, fresh = null) {
  const act = arr(active).filter((g) => g && g.id);
  const live = new Set(act.map((g) => g.id));
  const rev = idle ? num(idle.rev) : 0;
  const wasLive = prev && prev.live instanceof Set ? prev.live : new Set();
  const wasKept = prev && prev.kept instanceof Map ? prev.kept : new Map();
  const kept = new Map();
  const seen = new Set(live);
  const rest = [];
  for (const g of arr(prev && prev.list)) {
    if (!g || seen.has(g.id) || !(wasLive.has(g.id) || wasKept.has(g.id))) continue;
    const since = wasKept.has(g.id) ? wasKept.get(g.id) : rev;
    if (idle && rev > since) continue;   // 完整列表已经更新过：照它办（下面那一段里有就用它的，没有就没了）
    seen.add(g.id);
    kept.set(g.id, since);
    rest.push(g);
  }
  for (const g of arr(idle && idle.list)) {
    if (!g || !g.id || seen.has(g.id)) continue;
    seen.add(g.id);
    rest.push(g);
    if (fresh instanceof Set && fresh.has(g.id) && g.active === true) live.add(g.id);
  }
  rest.sort((a, b) => num(b.lastAt) - num(a.lastAt));
  return { list: [...act, ...rest], live, kept };
}

/**
 * 存进本机缓存（冷启动 / 重连时先画组块用）的一份组表：组的结构（目标、规划者、成员、已回报、调用结局）照存，
 * 「此刻在干活」的那几项抹掉——成员的 live 是 working / background、在等网络恢复（offline）、规划者的 wake / waiting、counts.working。
 * 缓存可能是几小时前的：照存的话，早就结束的会话会先画成在跑、计时从「刚刚」数起，新数据一到再变回去。
 * 抹掉之后缓存态里没有在跑的行，在跑的等在跑表 / 总览来了再出现（只会从闲置变成运行，不会从运行闪回闲置）。
 * list = 组表（总线 / 总览 / 完整列表的形状），max = 最多存几个。
 */
export function stillGroups(list, max = 100) {
  return arr(list).filter((g) => g && g.id).slice(0, max).map((g) => ({
    ...g,
    ...(g.counts ? { counts: { ...g.counts, working: 0 } } : {}),
    ...(g.planner ? { planner: { ...g.planner, wake: false, waiting: 0 } } : {}),
    members: arr(g.members).map((m) => {
      const busy = !!m && (m.live === 'working' || m.live === 'background');
      if (!busy && !(m && m.offline)) return m;
      const { live, offline, ...rest } = m;
      return busy ? rest : { ...rest, live };
    }),
  }));
}

/**
 * 页内视图 = deriveView 的结果带上各组的页内信息（gmeta）。merged = mergeGroups 的返回值；
 * fold = 用户手动展开 / 收起过的组 { 组 id: true 展开 | false 收起 }（没动过的不在里面）。
 */
export function pageViewOf(view, merged, fold = null) {
  const gmeta = {};
  for (const g of arr(merged && merged.list)) {
    if (!view.groups[g.id]) continue;
    const u = fold ? fold[g.id] : undefined;
    gmeta[g.id] = {
      live: merged.live.has(g.id), fold: u === undefined || u === null ? null : !!u,
      space: String(g.space || ''), spaceKey: String(g.spaceKey || ''), cwd: String(g.cwd || ''), lastAt: num(g.lastAt),
      ...(g.archived ? { archived: true } : {}),
    };
  }
  return { ...view, gmeta };
}

const metaOf = (view, gid) => (view && view.gmeta && view.gmeta[gid]) || null;
/** 这个组此刻在不在活动（总线那份组表里有它；或者它刚从列表接口里出现、标着 active、推送还没到）。 */
export const groupLive = (view, gid) => { const m = metaOf(view, gid); return !!(m && m.live); };

/**
 * 一个协作空间的全部工作组（含不活动的）的 id，新建的在前。space = 总览里的那一条工作空间。
 * 一律按组的协作空间认（服务端补了 spaceKey 就用键，否则用路径）：推送里组的 ws 会被改成最具体的工作空间
 *（协作空间里的子目录项目），不能拿它当空间键。
 */
export function groupsOfSpace(view, space) {
  if (!view || !space) return [];
  const key = String(space.key || ''), path = pathKey(space.path);
  const out = [];
  for (const [gid, G] of Object.entries(view.groups || {})) {
    const m = metaOf(view, gid);
    let hit = false;
    if (m && m.spaceKey) hit = m.spaceKey === key;
    else if (m && m.space) { const p = pathKey(m.space); hit = !!p && (p === path || p === key); }
    else hit = !!key && G.ws === key;
    if (hit) out.push(gid);
  }
  return out.sort((a, b) => num(view.groups[b].createdAt) - num(view.groups[a].createdAt) || (a < b ? -1 : a > b ? 1 : 0));
}

// —— 住在别处（维护者 12-10）——
// 派活时可以指定成员在哪个文件夹里跑，成员会话就落在组的协作空间外面（比如 media 的组派了一名成员在 bridge build 里干活）。
// 摆法（pagePlan）只在组自己的协作空间里把会话收进块，所以这样的成员在它住的文件夹里是一条普通行——那一行要带个标记说明它属于
// 哪个组（AwayTag）；组块里它那一行也要说明它住在哪（GroupBlock 的 far）。
const tailName = (p) => { const s = String(p || '').replace(/[\\/]+$/, ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; };
function wsEntry(view, workspaces, key) {
  if (!key) return null;
  const w = arr(workspaces).find((x) => x && x.key === key);
  if (w) return { key, path: String(w.path || ''), name: String(w.name || '') };
  const v = arr(view && view.spaces).find((x) => x && x.id === key);
  return v ? { key, path: String(v.path || ''), name: String(v.name || '') } : null;
}
/**
 * 工作组所在的协作空间 → { key, path, name }；认不出来回 null。按组的协作空间认（服务端补了 spaceKey 就用键，否则用路径），
 * 同 groupsOfSpace；名字取总览里那一条工作空间的，没有就取路径的最后一段。workspaces = 总览的工作空间表（hub.workspaces）。
 */
export function groupHome(view, G, workspaces = null) {
  if (!view || !G) return null;
  const m = metaOf(view, G.id) || {};
  let w = m.spaceKey ? wsEntry(view, workspaces, m.spaceKey) : null;
  if (!w && m.space) {
    const p = pathKey(m.space);
    const hit = p ? arr(workspaces).find((x) => x && pathKey(x.path) === p) : null;
    w = hit ? { key: String(hit.key || ''), path: String(hit.path || ''), name: String(hit.name || '') } : { key: m.spaceKey || '', path: m.space, name: '' };
  }
  if (!w && G.ws) w = wsEntry(view, workspaces, G.ws);
  if (!w) return null;
  const name = w.name || tailName(w.path);
  return name ? { ...w, name } : null;
}
/**
 * 组里的这一行（视图里行的键）住在组的协作空间外面吗：是 → 它住的那个工作空间 { key, path, name }；不是、或认不出来 → null。
 * 认的是成员自己的工作目录（行的 cwd，服务端补的；视图里成员行的 ws 跟着组走，不能用）：落在组的协作空间目录里面
 *（子目录项目、worktree）都算住在里面。名字取包住这个目录、最具体的那一条工作空间的，没有就取目录的最后一段。
 */
export function memberAway(view, G, sid, workspaces = null) {
  const s = view && view.sess ? view.sess[sid] : null;
  if (!s || !G || !s.cwd) return null;
  const home = groupHome(view, G, workspaces);
  if (!home || !home.path) return null;
  if (inDir(s.cwd, home.path)) return null;
  let best = null, len = -1;
  const all = [...arr(workspaces).map((w) => w && { key: String(w.key || ''), path: String(w.path || ''), name: String(w.name || '') }),
    ...arr(view.spaces).map((w) => w && { key: String(w.id || ''), path: String(w.path || ''), name: String(w.name || '') })];
  for (const w of all) {
    if (!w || !w.path || w.key === '~temp') continue;
    const k = pathKey(w.path);
    if (k && k.length > len && inDir(s.cwd, w.path)) { best = w; len = k.length; }
  }
  return best ? { ...best, name: best.name || tailName(best.path) } : { key: '', path: s.cwd, name: tailName(s.cwd) };
}
/**
 * 侧栏里一条普通行（本页这一家的会话）要不要带「属于别处的工作组」的标记：它在一个成块的组里就要——摆法保证组自己的协作空间里
 * 同组的会话都收进了块，还以普通行出现的，就是住在组外面的成员（或这一家在那个空间里不参与、块画不出来）。一次派出都没记下的老组不带。
 * → { G, home（groupHome 的结果，可能为 null）, segs, done, total } | null
 */
export function awayOf(view, { agent = '', sessionId = '', workspaces = null } = {}) {
  const hit = groupOfSession(view, agent, sessionId);
  if (!hit) return null;
  const pr = groupProgress(view, hit.G);
  // 一次派出都没记下的组（调用台账之前的老会话自动成的组，「0/0」、没有环）不带：那是历史上的父子关系，挂上只是噪音
  if (!(pr.total > 0)) return null;
  return { G: hit.G, home: groupHome(view, hit.G, workspaces), segs: segsOf(view, hit.G), done: pr.done, total: pr.total };
}

/** 这个组成不成块：规划者那一行要在；规划者空缺而且不活动的不成块（空缺的组在活动时照样成块，头行是「待接任」）。 */
export function canBlock(view, G) {
  return !!view && !!G && !!view.sess[G.planner] && !(G.vacant && !groupLive(view, G.id));
}

// 本页没有会话在组里时，组要不要顶到文件夹最前：活动的都顶；规划者是后台会话的（quiet）只在有会话等人处理时才顶
const surfaces = (view, G) => groupLive(view, G.id) && (!G.quiet || [G.planner, ...arr(G.members)].some((sid) => view.sess[sid]?.st === 'need'));

// 组里属于这一家的会话 id：规划者在前，成员照组里的先后
function ownSessions(view, G, agent) {
  const out = [];
  for (const sid of [G.planner, ...arr(G.members)]) {
    const s = view.sess[sid];
    if (s && s.agent === agent && s.sessionId) out.push(String(s.sessionId));
  }
  return out;
}

/** 这条会话在哪个工作组里：{ G, row }（row = 视图里它那一行）；不在任何成块的组里回 null。 */
export function groupOfSession(view, agent, sessionId) {
  if (!view || !sessionId) return null;
  const row = findRow(view, { agent, sessionId });
  const G = row && row.group ? view.groups[row.group] : null;
  return G && canBlock(view, G) ? { G, row } : null;
}

/**
 * 这个组在某一页上是不是展开着（约定 ②）。用户手动展开 / 收起过：以用户的为准；没动过：正在活动的展开，
 * 这一页当前打开的会话（agent + sessionId）在它里面的也展开，其余收成头行一行。
 */
export function groupShown(view, gid, { agent = '', sessionId = '' } = {}) {
  if (!view || !view.groups || !view.groups[gid]) return false;
  const m = metaOf(view, gid);
  if (m && m.fold !== null && m.fold !== undefined) return !!m.fold;
  if (m ? m.live : view.groups[gid].open) return true;
  const hit = sessionId ? groupOfSession(view, agent, sessionId) : null;
  return !!hit && hit.G.id === gid;
}

// —— 侧栏里的块 ——
const emptyPlan = (space = null) => ({ space, anchors: new Map(), hidden: new Set(), top: [] });

/**
 * 一个文件夹里的块怎么摆（这个文件夹对应的协作空间在本页只有它一个时用；一个空间对上几个文件夹的见 pagePlan）。
 *   gids   这个文件夹所在协作空间的组（groupsOfSpace）
 *   agent  这一页是哪一家；ids = 这个文件夹里的【全部】会话 id，照列表的先后（约定 ①：不能是已经截过的前 N 条）
 * → { anchors: Map<会话 id, 组 id>, hidden: Set<会话 id>, top: [组 id] }
 *   anchors  每个组在本页最靠前的那条会话：块落在它的位置（那一行换成块）
 *   hidden   组里本页的其余会话：从普通行里摘掉（它们在块里）
 *   top      本页没有会话参与（或参与的会话不在这份列表里）、但正在活动的组：排在文件夹最前
 * 不成块的组（规划者空缺且不活动）里的会话照普通行；不在任何组里的会话不会进 anchors / hidden。
 */
export function blockPlan(view, gids, { agent = '', ids = [] } = {}) {
  const plan = emptyPlan();
  if (!view) return plan;
  const pos = new Map(arr(ids).map((id, i) => [String(id), i]));
  for (const gid of arr(gids)) {
    const G = view.groups[gid];
    if (!canBlock(view, G)) continue;
    const mine = ownSessions(view, G, agent).filter((id) => pos.has(id)).sort((a, b) => pos.get(a) - pos.get(b));
    if (mine.length) {
      plan.anchors.set(mine[0], gid);
      for (const id of mine.slice(1)) plan.hidden.add(id);
    } else if (surfaces(view, G)) plan.top.push(gid);
  }
  return plan;
}

/**
 * 一页的侧栏整体怎么摆。folders = 这一页全部文件夹 [{ id?, path?, ids }]，照侧栏的先后；
 * ids = 那个文件夹里的【全部】会话 id，照列表的先后（约定 ①：先套摆法、再截前 N 条）。
 * → 与 folders 等长的数组，每项 { space, anchors, hidden, top }（含义同 blockPlan；space = 这个文件夹所在的协作空间，
 *   不是协作空间、或这一家不参与那个空间时为 null——文件夹行出不出标识就看它）。
 * 一个协作空间在同一页里可能对上不止一个文件夹（根项目与它的子目录项目、主仓库与它的 worktree 项目）。每个文件夹的 space 都有
 *（都出标识），块只出现一次：
 *   本页有会话在组里的，块锚在侧栏里最靠前的那个文件夹里它最靠前的那条会话上；别的文件夹里同组的会话只摘行（hidden）、不再成块；
 *   没有的（只在活动时出现，top），只放进一个文件夹：路径包住组的工作目录且最长的那个，都包不住放第一个；
 *   规划者是后台会话的组（quiet）要有会话在等人处理才这样顶上来。
 */
export function pagePlan(view, workspaces, { agent = '', folders = [], shelved = null, current = '' } = {}) {
  const list = arr(folders);
  const plans = list.map((f) => emptyPlan(spaceOfFolder(workspaces, agent, f)));
  // 归档的组里的会话：协作空间里的文件夹直接摘掉（splitArchived）；这一页当前打开的那条留着，不然点进去侧栏里找不到它
  if (shelved instanceof Set && shelved.size) {
    list.forEach((f, i) => {
      if (!plans[i].space) return;
      for (const id of arr(f && f.ids)) {
        const sid = String(id);
        if (sid !== String(current || '') && shelved.has(`${agent}:${sid}`)) plans[i].hidden.add(sid);
      }
    });
  }
  if (!view) return plans;
  const bySpace = new Map();
  plans.forEach((p, i) => { if (p.space) { if (!bySpace.has(p.space.key)) bySpace.set(p.space.key, []); bySpace.get(p.space.key).push(i); } });
  const pos = list.map((f) => new Map(arr(f && f.ids).map((id, i) => [String(id), i])));
  for (const idxs of bySpace.values()) {
    for (const gid of groupsOfSpace(view, plans[idxs[0]].space)) {
      const G = view.groups[gid];
      if (!canBlock(view, G)) continue;
      const own = ownSessions(view, G, agent);
      let placed = false;
      for (const i of idxs) {
        const mine = own.filter((id) => pos[i].has(id)).sort((a, b) => pos[i].get(a) - pos[i].get(b));
        if (!mine.length) continue;
        if (!placed) { placed = true; plans[i].anchors.set(mine[0], gid); mine.shift(); }
        for (const id of mine) plans[i].hidden.add(id);
      }
      if (placed || !surfaces(view, G)) continue;
      const cwd = (metaOf(view, gid) || {}).cwd || '';
      let at = idxs[0], len = -1;
      for (const i of idxs) {
        const p = pathKey(list[i] && list[i].path);
        if (p && p.length > len && inDir(cwd, p)) { at = i; len = p.length; }
      }
      plans[at].top.push(gid);
    }
  }
  return plans;
}

/**
 * 照摆法把一个文件夹的会话列表排成要画的东西（约定 ①：先套摆法，页面再对结果做自己的「前 N 条」——块算一行）。
 *   plan  pagePlan / blockPlan 给这个文件夹的那一项
 *   rows  这个文件夹里的【全部】会话，照列表的先后（就是算摆法时交 ids 的那一份）；idOf(row) → 会话 id，缺省取 row.id
 * → [{ kind: 'group', gid, key, row } | { kind: 'row', key, row }]
 *   top 里的组排最前（key = 'top:<组 id>'，row 为 null）；锚点那条会话原位换成块（key 沿用那条会话的 id——它在列表里的位置
 *   与键都不变，row = 那条会话）；hidden 的会话不出现；其余照原样（key = 会话 id）。plan 为空或不是协作空间时就是原来的列表。
 */
export function arrangeRows(plan, rows, idOf = (r) => r && r.id) {
  const out = [];
  const anchors = plan && plan.anchors instanceof Map ? plan.anchors : null;
  const hidden = plan && plan.hidden instanceof Set ? plan.hidden : null;
  for (const gid of arr(plan && plan.top)) out.push({ kind: 'group', gid, key: 'top:' + gid, row: null });
  for (const row of arr(rows)) {
    const id = String(idOf(row) ?? '');
    if (hidden && hidden.has(id)) continue;
    if (anchors && anchors.has(id)) out.push({ kind: 'group', gid: anchors.get(id), key: id, row });
    else out.push({ kind: 'row', key: id, row });
  }
  return out;
}

// —— 计数 ——
/**
 * 协作空间此刻的计数 { run, need }（文件夹行收起时、芯片上用）。路径落在这个空间里的工作空间都算上——在跑的会话归的是
 * 最具体的那个工作空间（空间里的子目录项目）。算法同主页卡头：规划者自己这一轮已经结束、只在等成员回报的不算进 run；
 * 另外，不成块的组（规划者空缺且不活动）那一行「待接任」不算进 need——侧栏里看不见它，不能凭空挂一个数；
 * 规划者是后台会话、又没有人在等的组同理，整组不算。
 * workspaces = 总览的工作空间表（hub.workspaces）：协作空间套着协作空间时（父目录与子目录都开了协作），落在里面那个空间里的
 * 会话归里面那个（最深的），外面这个不重复数；不给就不做这一步。
 */
export function statsOfSpace(view, space, workspaces = null) {
  const out = { run: 0, need: 0 };
  if (!view || !space) return out;
  const key = String(space.key || ''), root = pathKey(space.path) || pathKey(key);
  const tally = (s, live) => {
    if (!s) return;
    if (s.st === 'need') { if (!(s.need && s.need.kind === 'vacant' && !live)) out.need++; }
    else if (isRunning(s)) out.run++;
  };
  // 这个空间里面更深的协作空间（各自的根）
  const inner = [];
  for (const w of arr(workspaces)) {
    if (!w || !w.collab || w.key === key) continue;
    const p = pathKey(w.path) || pathKey(w.key);
    if (p && root && p !== root && inDir(p, root)) inner.push(p);
  }
  for (const sp of arr(view.spaces)) {
    if (!(sp.id === key || (root && (inDir(sp.id, root) || inDir(sp.path, root))))) continue;
    if (sp.id !== key && inner.some((p) => inDir(sp.id, p) || inDir(sp.path, p))) continue;
    for (const gid of arr(sp.groups)) {
      const G = view.groups[gid];
      if (!G || (G.quiet && !surfaces(view, G))) continue;
      const live = groupLive(view, gid);
      for (const sid of [G.planner, ...arr(G.members)]) tally(view.sess[sid], live);
    }
    for (const sid of arr(sp.loose)) tally(view.sess[sid], true);
  }
  return out;
}

// 组已建立但尚未派出成员时保留入口，避免显示 0/0 或借用空间的计数。
export function chipState(view, { agent = '', sessionId = '' } = {}) {
  const hit = groupOfSession(view, agent, sessionId);
  if (!hit) return null;
  const { G } = hit;
  const { done, total } = groupProgress(view, G);
  return { mode: 'group', gid: G.id, goal: G.goal, segs: segsOf(view, G), done, total, ...(G.paused ? { paused: true } : {}) };
}

// —— 会话菜单里工作组的几项 ——
/**
 * 这个组此刻能做哪个整组操作：'pause' 有会话在跑、在等 | 'resume' 暂停着 | '' 都不出（没有东西可停；项目对话的组有自己的暂停）。
 */
export function groupAct(view, G) {
  if (!view || !G || G.kind === 'project') return '';
  if (G.paused) return 'resume';
  return [G.planner, ...arr(G.members)].some((id) => { const s = view.sess[id]; return !!s && (s.st === 'run' || s.st === 'bg' || (s.st === 'need' && s.need?.kind !== 'vacant')); }) ? 'pause' : '';
}

/**
 * 这条会话此刻在不在某个组里（菜单用）。同 inAnyGroup，只是会话列表自带的标记说它在、而那个组的真实成员里已经没有它时，以组为准：
 * 退组不会让会话列表重取，照旧标记算的话刚退出的会话就不能再加入。侧栏的摆法不用这一条——那边宁可多认一会儿，不闪回父子树。
 */
export function placedNow(view, seed, agent, sessionId) {
  if (!inAnyGroup(view, seed, agent, sessionId)) return false;
  const row = view ? findRow(view, { agent, sessionId }) : null;
  if (row && row.group) return true;
  const tag = seed && seed.sess instanceof Map ? seed.sess.get(`${agent}:${sessionId}`) : null;
  return !(tag && view && view.groups[tag.gid]);
}

/**
 * 一条会话在工作组这件事上能做什么：
 *   { group: 组 | null（它在里面的那个组）, act: groupAct 的结果, leave: 能不能退组（只有加入进来的能退）, join: [能加入的组] }
 *   space   这条会话所在的协作空间（spaceOfFolder 的结果，null = 不在协作空间里）
 *   placed  它已经在某个组里（含不成块、归档的组，见 placedNow）；parent 它有父会话——两种都不能加入
 * 能加入的组：同一协作空间、没归档、有规划者；项目对话的组只收自己开的讨论串；dimensio 的会话与 dimensio 规划者的组服务端不收。
 * 在活动的在前，其余按最近有动静的先后。
 */
export function sessionGroupOps(view, { agent = '', sessionId = '', space = null, placed = false, parent = false } = {}) {
  const hit = groupOfSession(view, agent, sessionId);
  const out = { group: hit ? hit.G : null, act: hit ? groupAct(view, hit.G) : '', leave: !!(hit && hit.row.joined), join: [] };
  if (hit || placed || parent || !view || !space || !sessionId || !agent || agent === 'dimensio') return out;
  out.join = groupsOfSpace(view, space).map((id) => view.groups[id]).filter((G) => {
    const P = view.sess[G.planner];
    return P && !G.vacant && G.kind !== 'project' && P.agent !== 'dimensio' && !(metaOf(view, G.id) || {}).archived;
  }).map((G) => ({ G, live: groupLive(view, G.id) ? 1 : 0, at: num((metaOf(view, G.id) || {}).lastAt) }))
    .sort((a, b) => b.live - a.live || b.at - a.at).map((x) => x.G);
  return out;
}

// —— 派出卡的一行 ——
const REPORTED_CALL = new Set(['done', 'collected']);
const FAILED_CALL = new Set(['failed', 'stopped', 'refused']);

/**
 * 派出卡里的一行 → Row 认的那种行对象（形状同视图里 sess 的一项），另带 src 说明状态是哪儿来的。从上往下，命中即止：
 *   'view'   页内视图里有这条会话（组员，或任何在跑 / 有未读结局的会话）：状态是活的
 *   'calls'  调用台账：done / collected → 已回报（seen）；failed / stopped / refused → 失败（err）
 *   'hint'   页面自己知道的 { busy, pending }：pending → 待处理（need，kind: 'pending'），busy → 运行中（run）
 *   'none'   都没有：只有标志与标题的单行（idle）
 * calls = 这条对话所在会话的调用（calls.svelte.js 的 callsOf，新的在前）；title = 派活时起的标题。
 * key = 这一行在卡里的序号（约定 ③）：还没拿到会话 id 的行拿它当 id（'out:<agent>:#<key>'），同一家、标题相同的两行也不撞；
 * 有会话 id 的行 id 按会话走（视图里有就是视图里那一行的键），与 key 无关——同一张卡里同一个会话只该出现一次（relayCore.outItem 已去重）。
 */
export function outRow(view, calls, { agent = '', sessionId = '', title = '', hint = null, key = 0 } = {}) {
  const a = String(agent || ''), id = String(sessionId || ''), tt = String(title || '');
  const base = {
    id: id ? `out:${a}:${id}` : `out:${a}:#${key}`, ref: id ? `${a}:${id}` : '', agent: a, sessionId: id, ws: '', group: null, role: 'member', title: tt,
    st: 'idle', need: null, step: null, t0: 0, calledBy: null, result: '', unreadAt: 0, depth: 2, src: 'none',
  };
  const row = id ? findRow(view, { agent: a, sessionId: id }) : null;
  if (row) return { ...row, title: tt || row.title, src: 'view' };
  if (id) {
    const c = arr(calls).find((x) => x && x.to && x.to.sid === id && (!x.to.agent || x.to.agent === a) && x.dir !== 'in');
    if (c && REPORTED_CALL.has(c.state)) return { ...base, st: 'seen', result: String(c.result || ''), t0: num(c.endedAt) || num(c.at), src: 'calls' };
    if (c && FAILED_CALL.has(c.state)) return { ...base, st: 'err', result: String(c.result || ''), t0: num(c.endedAt) || num(c.at), src: 'calls' };
  }
  if (hint && hint.pending) return { ...base, st: 'need', need: { kind: 'pending', text: '', mono: false }, src: 'hint' };
  if (hint && hint.busy) return { ...base, st: 'run', src: 'hint' };
  return base;
}

// —— 兄弟行的保尾截断 ——
// 同一组的几个成员标题开头相同、只有结尾不同（「dimensio personal agent 升级方案（Codex 稿）」「…（Antigravity 稿）」）时，
// 照常从尾部截断会截成一模一样。这里给每条标题算一个拆分点：共同开头一段（可收缩、超长带省略号）+ 区分的结尾一段（不收缩）。
// 切分按字素（Intl.Segmenter；没有时退回码点），中英混排、全角括号、emoji 不会从中间劈开。
const SEG = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const unitsOf = (s) => (SEG ? Array.from(SEG.segment(s), (x) => x.segment) : Array.from(s));
const OPENERS = new Set(['（', '(', '【', '[', '「', '『', '《', '〈', '“', '‘', '"', "'", '{', '<', '［', '｛']);
const WORDY = /^[\p{L}\p{N}_]$/u;
const isCjk = (u) => /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(u);
const wordy = (u) => WORDY.test(u) && !isCjk(u);

/**
 * 一组兄弟行的标题 → 每条一个拆分：{ head, tail }（head + tail === 原标题），或 null（照原样画、从尾部截断）。
 * 一条标题与任何一条兄弟的共同开头（按字素）≥ min，且去掉之后自己还剩结尾，才拆；拆分点取它与所有兄弟里最长的那段共同开头，
 * 再往回挪到一个顺眼的边界：开括号 / 引号归到结尾（「（Codex 稿）」整段留在后面），不从拉丁字母或数字组成的词中间断开
 *（挪了以后开头不足 min 就不挪）。没有共同开头的组整组都是 null，行为不变。
 */
export function splitTitles(titles, { min = 8 } = {}) {
  const list = arr(titles).map((t) => (typeof t === 'string' ? t : ''));
  const units = list.map(unitsOf);
  return units.map((u, i) => {
    let p = 0;
    units.forEach((v, j) => {
      if (j === i || list[j] === list[i]) return;
      let k = 0;
      while (k < u.length && k < v.length && u[k] === v[k]) k++;
      if (k > p) p = k;
    });
    if (p < min || p >= u.length) return null;
    let q = p;
    // 不从词中间断：前后两个字素都是拉丁字母 / 数字时，退到这个词的开头
    if (wordy(u[q - 1]) && wordy(u[q])) { while (q > 0 && wordy(u[q - 1])) q--; }
    // 开括号 / 引号跟着结尾走；空白留在开头那段的末尾（两段都按原样保留空白）
    while (q > 0 && OPENERS.has(u[q - 1])) q--;
    if (q < min) q = p;
    return { head: u.slice(0, q).join(''), tail: u.slice(q).join('') };
  });
}
