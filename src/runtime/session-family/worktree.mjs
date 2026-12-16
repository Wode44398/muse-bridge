// 子会话自己的 git worktree：切出来、没开成时收掉（从 runtime/session-family.mjs 拆出，12-05，逻辑原样）。
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readJson, writeJson } from '../../jsonfile.mjs';
import * as claudeProjects from '../../claude-projects.mjs';
import { createSessionWorktree, listWorktrees, storeFile as worktreeStoreFile } from '../../claude-worktrees.mjs';
import { claudeSetting } from '../claude-settings.mjs';
import { gitInvocation } from '../member-boundary.mjs';

const idc = claudeProjects.identityCtx;

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
// 成员目录里的仓库配置不可信：经 member-boundary 的 gitInvocation 加覆盖、剔凭据环境（主机自己的目录原样）
export function git(cwd, args, timeout = 60_000) {
  const inv = gitInvocation(cwd, args, GIT_ENV);
  return new Promise((resolve) => {
    execFile('git', inv.args, { cwd, env: inv.env, timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve(err ? { ok: false, out: '', err: String(stderr || err.message || err).trim() } : { ok: true, out: String(stdout ?? ''), err: '' });
    });
  });
}
export const foldPath = (p) => { const r = path.resolve(String(p || '')); return process.platform === 'win32' ? r.toLowerCase() : r; };

// 子会话自己的 worktree（官方 use_worktree，A3 §2）：位置 / 名字 / 分支前缀走 claude-worktrees.mjs 的现成逻辑，
// 这里只决定起点——fresh 从父会话的基线分支切（父会话自己是 worktree 会话 → 它当初从哪个分支切出来的；
// 普通目录的会话 → 当前分支），fork 从父会话分支的末端切（未提交的改动留在父会话）。
// 返回 { ok, wt, startBase:{ from, missing } }；missing = 起点缺父会话 HEAD 上的几个提交（官方 Gb 提示）。
export async function cutChildWorktree(ctx, parentSid, { fork, parentWt, hint }) {
  const proj = claudeProjects.locateSessionProject(ctx.claudeProjects, idc(ctx), parentSid);
  // reason 给模型（告诉它怎么改参数），userReason 给卡片（用户看得懂的话）
  if (!proj || proj.quick) return { ok: false, code: 'worktree', reason: '这个会话不在 git 仓库里，开不了独立 worktree；不带 use_worktree 让它共用这个目录', userReason: '此会话不在 git 仓库中，无法创建独立 worktree' };
  let startPoint;
  if (!fork && parentWt) {
    const rec = listWorktrees(ctx.claudeProjects).find((w) => foldPath(w.cwd) === foldPath(ctx.cwd));
    if (rec && rec.base && rec.base !== 'HEAD') startPoint = rec.base;
  }
  let wt;
  try {
    wt = await createSessionWorktree(ctx.claudeProjects, { id: proj.id, path: ctx.cwd }, { hint, startPoint, prefix: claudeSetting(ctx, 'branchPrefix') });
  } catch (e) { return { ok: false, code: 'worktree', reason: '创建 worktree 失败：' + ((e && e.message) || e) }; }
  let missing = 0;
  if (startPoint) {
    const r = await git(ctx.cwd, ['rev-list', '--count', startPoint + '..HEAD']);
    missing = r.ok ? Number(r.out.trim()) || 0 : 0;
  }
  return { ok: true, wt, startBase: { from: wt.base, missing } };
}
// 开都没开成的子会话：刚切出来的 worktree 与分支一并收掉（不是「删会话不删 worktree」那条方针的范围——里面什么都没有）。
// createSessionWorktree 记进 <claude-projects>-worktrees.json 的那条也删掉，免得留一条指向不存在路径的登记。
export async function dropChildWorktree(ctx, wt) {
  if (!wt) return;
  await git(ctx.cwd, ['worktree', 'remove', '--force', wt.root]);
  await git(ctx.cwd, ['branch', '-D', wt.branch]);
  try {
    const file = worktreeStoreFile(ctx.claudeProjects);
    const data = readJson(file, null);
    if (data && Array.isArray(data.worktrees)) {
      const keep = data.worktrees.filter((w) => !(w && typeof w.cwd === 'string' && foldPath(w.cwd) === foldPath(wt.cwd)));
      if (keep.length !== data.worktrees.length) writeJson(file, { ...data, worktrees: keep }, 2);
    }
  } catch {}
}
