// 子会话开到哪个项目、卡片开会话时拼父会话那一轮的 ctx（从 runtime/session-family.mjs 拆出，12-05，逻辑原样）。
import path from 'node:path';
import * as claudeProjects from '../../claude-projects.mjs';
import { foldPath } from './worktree.mjs';

const idc = claudeProjects.identityCtx;

// start_session 的 project：项目 id、显示名（不分大小写）或项目目录的绝对路径 → 本身份项目表里的那一项。
// 只认这个身份自己的项目（成员看不到别人的；临时对话桶不算——一次性目录，不是「别的工作空间」）。
// 返回 { ok:true, project:{ id, name, path } } 或 { ok:false, reason }（reason 里列出能用的项目）。
export function resolveProject(ctx, v) {
  const want = String(v || '').trim();
  const list = projectChoices(ctx);
  if (!want) return { ok: false, reason: 'project 不能为空' };
  const lc = want.toLowerCase();
  let hits = list.filter((p) => p.id === want);
  if (!hits.length && path.isAbsolute(want)) hits = list.filter((p) => foldPath(p.path) === foldPath(want));
  if (!hits.length) hits = list.filter((p) => String(p.name || '').toLowerCase() === lc);
  if (hits.length > 1) return { ok: false, reason: `有 ${hits.length} 个项目都叫「${want}」，改用 id：${hits.map((p) => `${p.id}（${p.path}）`).join('、')}` };
  if (!hits.length) return { ok: false, reason: `没有叫「${want}」的项目。能用的项目：${list.map((p) => `「${p.name}」（id: ${p.id}）`).join('、') || '（无）'}` };
  const p = hits[0];
  let dir;
  try { dir = claudeProjects.authorizeProjectPath(idc(ctx), p.path); } catch (e) { return { ok: false, reason: `项目「${p.name}」的目录不可用：${(e && e.message) || e}` }; }
  return { ok: true, project: { id: p.id, name: p.name, path: dir } };
}
/** 这个身份能把子会话开过去的项目（不含临时对话桶）：resolveProject 与 list_sessions 用。 */
export function projectChoices(ctx) {
  try { return claudeProjects.listProjects(ctx.claudeProjects, idc(ctx)).filter((p) => !p.quick).map((p) => ({ id: p.id, name: p.name, path: p.path, def: !!p.def })); } catch { return []; }
}

// 卡片上点「开始」（走接口、不在父会话的轮里）：按父会话的 transcript 找回它的工作目录与 worktree，拼出「父会话那一轮的 ctx」。
export function parentCtxFor(ctx, parentSid) {
  ctx = idc(ctx);
  const proj = claudeProjects.locateSessionProject(ctx.claudeProjects, ctx, parentSid);
  if (!proj) return null;
  let cwd;
  try { cwd = claudeProjects.authorizeProjectPath(ctx, proj.path); } catch { return null; }
  return { ...ctx, cwd, homeRoot: ctx.cwd, worktree: proj.worktree ? { cwd, branch: proj.worktree.branch, name: proj.worktree.name, root: proj.worktree.root } : undefined };
}
