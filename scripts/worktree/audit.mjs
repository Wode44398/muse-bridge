// worktree.mjs audit：只读盘点。git 一律带 --no-optional-locks，判断「内容是否已在 main」用的 merge-tree
// 会写出树对象，改道到临时对象目录，真实仓库一个字节不写。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirtyEntries, git, gitOut, isAncestor, listWorktrees, localBranches, uniqueCommitCount, worktreeGitDir } from './git.mjs';
import { KEEP_TREES, MAIN_REF } from './roles.mjs';
import { listProcesses, usageSignals } from './usage.mjs';

export const KINDS = {
  keep: '保留',
  commit: '需先提交',
  branch: '需先建分支',
  ready: '可以直接收',
  dirOnly: '可收目录、保留分支',
};

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// 合进 main 后树不变 = 这条线的内容已经在 main 里（压缩合并、cherry-pick、按路径搬运都认得出来）。
async function contentInMain(repo, tip, mainTree, env) {
  const r = await git(['merge-tree', '--write-tree', MAIN_REF, tip], { cwd: repo, env, allowFail: true });
  if (r.code !== 0) return false; // 有冲突 = 至少有一处 main 里没有
  return r.stdout.split('\n')[0].trim() === mainTree;
}

export async function auditWorktrees({ repo, commonDir, now = Date.now(), withProcesses = true }) {
  const list = await listWorktrees(repo);
  const branches = await localBranches(repo);
  const mainTree = await gitOut(['rev-parse', `${MAIN_REF}^{tree}`], { cwd: repo });
  const procs = withProcesses ? await listProcesses() : [];
  const tmpObjects = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-audit-objects-'));
  const objEnv = {
    GIT_OBJECT_DIRECTORY: tmpObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(commonDir, 'objects'),
  };
  try {
    const rows = await pool(list, 6, async (wt) => {
      const row = {
        path: wt.path, name: path.basename(wt.path), branch: wt.branch, head: wt.head,
        isMain: !!wt.isMain, locked: wt.locked, exists: fs.existsSync(wt.path) && !wt.prunable,
        dirty: null, dirtySample: [], lastCommitDays: null, merged: null, ahead: null, unique: null,
        usage: { state: '未知', reasons: [] }, kind: null, advice: '',
      };
      if (wt.head) {
        const ct = Number(await gitOut(['show', '-s', '--format=%ct', wt.head], { cwd: repo }));
        row.lastCommitDays = Math.floor((now / 1000 - ct) / 86400);
        if (await isAncestor(repo, wt.head, MAIN_REF)) { row.merged = '已并入'; row.ahead = 0; } else {
          row.ahead = Number(await gitOut(['rev-list', '--count', wt.head, '--not', MAIN_REF], { cwd: repo }));
          row.merged = await contentInMain(repo, wt.head, mainTree, objEnv) ? '内容已在 main' : '未并入';
        }
        row.unique = row.ahead === 0 ? 0 : await uniqueCommitCount(repo, wt.head, {
          mainRef: MAIN_REF, exceptRef: wt.branch ? `refs/heads/${wt.branch}` : null, branches,
        });
      }
      if (row.exists) {
        try {
          const all = await dirtyEntries(wt.path);
          const d = all.filter((e) => !e.eolOnly);
          row.dirty = d.length;
          row.eolOnly = all.length - d.length;
          row.dirtySample = d.slice(0, 5).map((e) => `${e.xy} ${e.file}`);
          row.usage = usageSignals({ wtPath: wt.path, gitDir: worktreeGitDir(wt.path, commonDir), dirty: d, procs, now });
        } catch (e) {
          row.dirty = null;
          row.error = e.message.split('\n')[0];
        }
      }
      Object.assign(row, advise(row));
      return row;
    });
    return { generatedAt: new Date(now).toISOString(), repo, rows, summary: summarize(rows) };
  } finally {
    fs.rmSync(tmpObjects, { recursive: true, force: true });
  }
}

export function advise(r) {
  if (r.isMain) return { kind: 'keep', advice: '主目录' };
  if (!r.exists) return { kind: 'ready', advice: '目录已不在，done 只做 prune' };
  if (KEEP_TREES[r.name]) return { kind: 'keep', advice: KEEP_TREES[r.name] };
  if (r.locked) return { kind: 'keep', advice: `已锁定：${r.locked}` };
  if (r.dirty === null) return { kind: 'keep', advice: `读不出状态：${r.error || '未知原因'}` };
  if (r.dirty > 0) return { kind: 'commit', advice: `${r.dirty} 处未提交改动，先提交到${r.branch ? `分支 ${r.branch}` : '新分支（游离 HEAD）'}` };
  if (!r.branch && r.unique > 0) return { kind: 'branch', advice: `游离 HEAD 上 ${r.unique} 个提交不在任何分支，先挂到分支上` };
  if (r.usage.state === '有') return { kind: 'keep', advice: `正在使用：${r.usage.reasons.join('；')}` };
  if (r.unique === 0) {
    const why = r.merged === '已并入' ? '已并入 main' : r.ahead > 0 && r.merged !== '未并入' ? '内容已在 main' : '提交都在 main、远端或其他分支上';
    return { kind: 'ready', advice: `${why}${r.branch ? '，done 会连分支一起删' : ''}` };
  }
  if (r.merged === '内容已在 main') {
    return { kind: 'ready', advice: `内容已在 main（非快进合入），分支 ${r.unique} 个提交 done 默认保留，确认后可加 --delete-branch` };
  }
  return { kind: 'dirOnly', advice: `分支有 ${r.unique} 个未并入也未推送的提交，done 只删目录` };
}

export function summarize(rows) {
  const byKind = Object.fromEntries(Object.keys(KINDS).map((k) => [k, 0]));
  for (const r of rows) byKind[r.kind]++;
  return {
    total: rows.length,
    byKind,
    dirty: rows.filter((r) => r.dirty > 0).length,
    stale30: rows.filter((r) => r.lastCommitDays !== null && r.lastCommitDays > 30).length,
    unmerged: rows.filter((r) => r.merged === '未并入').length,
    inUse: rows.filter((r) => r.usage.state === '有').length,
    usageUnknown: rows.filter((r) => r.usage.state === '未知' && r.exists).length,
    detached: rows.filter((r) => !r.branch).length,
  };
}

export function formatAudit({ rows, summary }) {
  const lines = [];
  for (const r of rows) {
    lines.push([
      r.path,
      r.branch || '(游离)',
      r.dirty === null ? '未提交:?' : r.dirty ? `未提交:${r.dirty}` : '干净',
      r.lastCommitDays === null ? '?天' : `${r.lastCommitDays}天`,
      r.merged ?? '?',
      `在用:${r.usage.state}`,
      `${KINDS[r.kind]}（${r.advice}）`,
    ].join(' | '));
  }
  const s = summary;
  lines.push('');
  lines.push(`共 ${s.total} 棵：${Object.entries(s.byKind).map(([k, n]) => `${KINDS[k]} ${n}`).join('，')}`);
  lines.push(`有未提交改动 ${s.dirty}，最后提交超过 30 天 ${s.stale30}，未并入 main ${s.unmerged}，游离 HEAD ${s.detached}，有在用迹象 ${s.inUse}，在用判断不了 ${s.usageUnknown}`);
  return lines.join('\n');
}
