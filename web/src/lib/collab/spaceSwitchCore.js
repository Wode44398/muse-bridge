// 四个分页侧栏里「文件夹（项目 / 工作空间）菜单」的协作空间开关 · 纯函数（无 rune，node --test 直接测）。
//
// 口径四页同一份（判断在这里，怎么画由各页自己定——菜单的材质、图标、措辞跟着那一页的设计语言走，见各页的接入）：
//   · 这个文件夹不在任何协作空间里                 → 'off'：设为协作空间（把这个文件夹登记成协作空间）
//   · 在协作空间里，而且这一页的这一家参与          → 'on' ：取消协作空间（关掉那个协作空间；可能是这个文件夹自己，也可能是它的上级目录）
//   · 在协作空间里，但参与名单里没有这一页的这一家  → 'out'：加入协作空间（把这一家加进那个协作空间的参与名单）
// 「在不在、参不参与」与侧栏行尾的标识（SpaceBadge）是同一套判法（pagesCore.folderSpace + joinsSpace，spaceOfFolder 就是这两步）：菜单说它是，行尾就有标识。
// 请求体见 lib/collab/api.js 的 setSpace（POST /api/collab/space）。
import { folderSpace, joinsSpace, pathKey } from './pagesCore.js';

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
/** 路径的最后一段（没有名字时用它）。 */
export function leafName(p) {
  const parts = str(p).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : str(p);
}

// 这个协作空间是不是就是这个文件夹（而不是它的上级目录）：目录相同，或这一家在这个工作空间键上记的项目就是它（worktree 归主仓库的那一档）
function ownSpace(space, agent, folder) {
  const d = pathKey(folder && folder.path);
  if (d && (d === pathKey(space.path) || d === pathKey(space.key))) return true;
  const id = folder && folder.id != null ? String(folder.id) : '';
  const p = id && agent && space.projects ? space.projects[agent] : null;
  return !!p && ((p.id != null && String(p.id) === id) || (Array.isArray(p.ids) && p.ids.some((x) => String(x) === id)));
}

/**
 * 一个文件夹在某一页上的开关状态。
 *   workspaces  总览的工作空间表（hub.workspaces）
 *   agent       这一页是哪一家（'claude' | 'agy' | 'codex' | 'dimensio'）
 *   folder      { id?, path, name? }：这一页自己的项目 id、目录、显示名
 * → null（没有目录——认不出来的分组、没落盘的项目——出不了这一项）
 *   | { state, path, key, dir, name, folder, own, agents }
 *       state   'off' | 'on' | 'out'（见文件头）
 *       path    请求里用的路径：off 是这个文件夹自己的，on / out 是总览里那一条工作空间的（worktree 归主仓库时它可能不是登记的那个目录，
 *               发请求前按 key 向登记对一次，见 spaceSwitch.svelte.js）
 *       key     那个协作空间的工作空间键（off 时为 ''）
 *       dir     这个文件夹自己的目录
 *       name    那个协作空间的名字（off 时就是文件夹的名字）——确认框里说的是它
 *       folder  这个文件夹的名字
 *       own     协作空间就是这个文件夹（false = 这个文件夹在协作空间的子目录里）
 *       agents  out 时：加入之后的参与名单；其余为 null
 */
export function switchState(workspaces, agent, folder) {
  const path = str(folder && folder.path).trim();
  if (!pathKey(path)) return null;
  const fname = str(folder && folder.name).trim() || leafName(path);
  const here = { ...(folder || {}), path };
  const hit = folderSpace(workspaces, agent, here);
  if (!hit) return { state: 'off', path, key: '', dir: path, name: fname, folder: fname, own: true, agents: null };
  const sp = str(hit.path) || str(hit.key) || path;
  const base = { path: sp, key: str(hit.key), dir: path, name: str(hit.name) || leafName(sp), folder: fname, own: ownSpace(hit, agent, here) };
  if (joinsSpace(hit, agent)) return { state: 'on', ...base, agents: null };
  // 协作空间的参与名单里没有这一家：加入 = 把这一家加进名单（别家不动）
  const list = Array.isArray(hit.collab && hit.collab.agents) ? hit.collab.agents.map(String) : [];
  return { state: 'out', ...base, agents: [...new Set([...list, agent])] };
}

/** 点下去发的请求体（POST /api/collab/space）。path = 登记里对出来的准确目录（不给就用状态里的那个）。 */
export function switchBody(st, path = '') {
  if (!st) return null;
  const p = str(path) || st.path;
  if (st.state === 'on') return { path: p, on: false };
  if (st.state === 'out') return { path: p, on: true, agents: st.agents };
  return { path: p, on: true };
}

/**
 * 登记里这个协作空间的准确目录：spaces = GET /api/collab/spaces 的 spaces（[{ path, key }]）。
 * 认的先后：登记的就是这个文件夹自己的目录 → 登记的是总览那一条的目录 → 工作空间键相同（worktree 归主仓库的那一档；
 * 主仓库与它的 worktree 都登记了时，前两步已经把「这个文件夹自己的那一个」挑出来了）。
 * 对不上（登记没拿到、老服务端没有这条接口）回 ''，调用方用状态里的路径。
 */
export function registeredPath(st, spaces) {
  if (!st || st.state === 'off' || !Array.isArray(spaces)) return '';
  const list = spaces.filter((x) => x && typeof x.path === 'string' && x.path);
  const byPath = (p) => { const k = pathKey(p); return k ? list.find((x) => pathKey(x.path) === k) : null; };
  const hit = byPath(st.dir) || byPath(st.path) || (st.key ? list.find((x) => x.key && String(x.key) === st.key) : null);
  return hit ? hit.path : '';
}

/** 这一发要不要先确认：只有取消（关掉协作空间：参与名单、上限、记忆目录的设置一并清掉）。 */
export const switchNeedsConfirm = (st) => !!st && st.state === 'on';
