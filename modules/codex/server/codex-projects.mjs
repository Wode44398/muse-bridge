// Local Codex projects for the Codex page.
//
// A project is intentionally small: a stable id, a display name, and an existing
// directory on the bridge host. The directory becomes the Codex thread/turn cwd. Stores
// are per identity (`ROOT/codex-projects.json` for admin, `.bridge/...` for users),
// so project ids and paths never cross accounts.

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import { authorizeProjectPath, fold } from '@bridge/core/project-paths.mjs';

// 路径授权与位置列表已搬进核心 project-paths.mjs；这里照旧转出，老引用不用改。
export { authorizeProjectPath, projectLocations } from '@bridge/core/project-paths.mjs';

const MAX_PROJECTS = 200;

// order：侧栏里拖出来的显示顺序（项目 id 的数组）。没排过 = 空数组，列表照「最近添加的在前」。
function readStore(file) {
  const data = readJson(file, { projects: [] });
  return {
    projects: Array.isArray(data.projects) ? data.projects : [],
    order: Array.isArray(data.order) ? data.order.filter((x) => typeof x === 'string') : [],
  };
}

function cleanName(name, dir) {
  const fallback = path.basename(dir) || dir;
  return String(name || fallback).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) || fallback;
}

// 显示名默认 = 工作空间文件夹名，可以在侧栏的项目菜单里改（与 Claude 分页同规矩：改的名字存 label，留空 = 恢复文件夹名）。
// 存量条目里的 name 是早年遗留字段，留在盘上不动、不参与显示；盘根等 basename 为空时退回完整路径。
const dirLabel = (p) => path.basename(path.resolve(p || '')) || String(p || '');
const labelOf = (p) => (typeof p.label === 'string' && p.label.trim() ? p.label.trim() : dirLabel(p.path));

// 侧栏里「移除」的项目只打上 removed（见 deleteProject）：不再列出来，但按 id 仍找得到。
const valid = (p) => p && typeof p.id === 'string' && typeof p.path === 'string';
const active = (p) => valid(p) && !p.removed;

// 先后：没排过的（新添加的）照「最近添加的在前」排在最上面，后面是用户拖好的顺序。一次都没排过时就是原来的样子。
export function listProjects(file) {
  const store = readStore(file);
  const rank = new Map(store.order.map((id, i) => [id, i]));
  return store.projects
    .filter(active)
    .sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : -1, rb = rank.has(b.id) ? rank.get(b.id) : -1;
      if (ra !== rb) return ra - rb;
      return (b.updated || b.created || 0) - (a.updated || a.created || 0);
    })
    .map((p) => ({ ...p, name: labelOf(p) }));
}

// 项目当前分支，直接读 .git/HEAD 而不 spawn git：列表一次可能几十个项目，起进程太贵。
// 项目可能是仓库的子目录，所以向上找 .git；.git 是文件（worktree / submodule）时跟 gitdir:。
// 游离 HEAD 给短哈希；不是仓库、读不了都回 null。
export function gitBranchOf(dir) {
  let at = path.resolve(String(dir || ''));
  for (let depth = 0; depth < 32 && at; depth++) {
    const dotGit = path.join(at, '.git');
    let head = null;
    try {
      head = readFileSync(path.join(dotGit, 'HEAD'), 'utf8');
    } catch {
      try {
        const link = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
        if (link) head = readFileSync(path.join(path.resolve(at, link[1].trim()), 'HEAD'), 'utf8');
      } catch {}
    }
    if (head != null) {
      const ref = /^ref:\s*refs\/heads\/(.+)$/m.exec(head);
      if (ref) return ref[1].trim();
      const sha = /^[0-9a-f]{40,64}/i.exec(head.trim());
      return sha ? sha[0].slice(0, 7) : null;
    }
    const up = path.dirname(at);
    if (up === at) break;
    at = up;
  }
  return null;
}

/** 列表加上各项目的当前分支（不是仓库的不带 branch）。 */
export function listProjectsWithBranch(file) {
  return listProjects(file).map((p) => {
    const branch = gitBranchOf(p.path);
    return branch ? { ...p, branch } : p;
  });
}

// 按 id 取项目——线程钉在它的项目 id 上，续聊、取产物、协作转来的消息都靠这里认目录，所以从侧栏移除了的也照样给
//（带 removed: true）；要「侧栏里有的」用 listProjects。
export function getProject(file, id) {
  const pid = String(id || '');
  const p = readStore(file).projects.find((x) => valid(x) && x.id === pid);
  return p ? { ...p, name: labelOf(p) } : null;
}

export function createProject(file, ctx, input = {}) {
  const dir = authorizeProjectPath(ctx, input.path);
  const store = readStore(file);
  const same = store.projects.find((p) => fold(path.resolve(p.path || '')) === fold(dir));
  if (same) {
    // 以前从侧栏移除过的同一个文件夹：原样接回来（id 不变，它名下的线程回到这个项目下），算刚添加的
    if (same.removed) {
      delete same.removed;
      same.updated = Date.now();
      writeJson(file, store, 2);
    }
    return same;
  }
  if (store.projects.filter(active).length >= MAX_PROJECTS) throw Object.assign(new Error('项目数量已达上限'), { status: 400 });
  const now = Date.now();
  const project = { id: crypto.randomUUID(), name: cleanName(input.name, dir), path: dir, created: now, updated: now };
  store.projects.push(project);
  writeJson(file, store, 2);
  return project;
}

// 侧栏项目菜单「重命名」：只改侧栏里的显示名（存 label），目录与线程都不动；留空或改回文件夹名 = 去掉 label。
export function renameProject(file, id, name) {
  const store = readStore(file);
  const p = store.projects.find((x) => active(x) && x.id === String(id || ''));
  if (!p) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const clean = String(name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
  if (clean && clean !== dirLabel(p.path)) p.label = clean;
  else delete p.label;
  writeJson(file, store, 2);
  return { ...p, name: labelOf(p) };
}

// 侧栏项目菜单「移除项目」：只是不再列出来（文件夹不动，线程记录也不删——它们在侧栏里按原来的项目名归成一组）。
// 条目留在表里、打上 removed：它名下的线程钉着这个 id，照样能续聊、取产物；之后重新添加同一个文件夹时接回原来的 id（见 createProject）。
// 回被移除的那一条；本来就不在侧栏里回 null。
export function deleteProject(file, id) {
  const store = readStore(file);
  const pid = String(id || '');
  const p = store.projects.find((x) => active(x) && x.id === pid);
  if (!p) return null;
  p.removed = true;
  store.order = store.order.filter((x) => x !== pid);
  writeJson(file, store, 2);
  return p;
}

// 侧栏拖放排序：记下用户排好的显示顺序。只收认得的 id（去重、丢掉已移除的）；没列进来的项目（之后新添加的）排在最上面。
export function projectOrder(file) {
  return readStore(file).order;
}
export function setProjectOrder(file, ids) {
  if (!Array.isArray(ids)) throw Object.assign(new Error('ids 必须是数组'), { status: 400 });
  const store = readStore(file);
  const known = new Set(store.projects.filter(active).map((p) => p.id));
  const seen = new Set();
  const order = [];
  for (const raw of ids) {
    const id = String(raw || '');
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  store.order = order;
  writeJson(file, store, 2);
  return order;
}
