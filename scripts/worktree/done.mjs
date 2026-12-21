// worktree.mjs done：确认一棵树可以收，再按「拆联接 → worktree remove → prune → 删分支」的顺序收掉。
// 每一步失败都停在原地，不做补救性的删除；已经做完的步骤会在报错里写明。
import fs from 'node:fs';
import path from 'node:path';
import { dirtyEntries, git, gitOut, listWorktrees, localBranches, samePath, uniqueCommitCount } from './git.mjs';
import { findLinks, removeLink } from './links.mjs';
import { BRANCH_PREFIX, DIR_PREFIX, KEEP_TREES, MAIN_REF } from './roles.mjs';
import { listProcesses, processesUsing } from './usage.mjs';

export class StopError extends Error {
  constructor(step, message, done = []) {
    super(message);
    this.step = step;
    this.done = done;
  }
}

// 认路径，也认目录名（cb-xxx 或 xxx）和分支名（feat/xxx 或 xxx）。
export function resolveWorktree(list, target) {
  if (fs.existsSync(target)) {
    const hit = list.find((w) => samePath(w.path, target));
    if (hit) return hit;
  }
  const lower = target.toLowerCase();
  const names = [lower, DIR_PREFIX + lower];
  const byDir = list.filter((w) => names.includes(path.basename(w.path).toLowerCase()));
  if (byDir.length === 1) return byDir[0];
  const byBranch = list.filter((w) => w.branch && [target, BRANCH_PREFIX + target].includes(w.branch));
  if (byBranch.length === 1) return byBranch[0];
  if (byDir.length + byBranch.length > 1) throw new Error(`「${target}」对应多棵树，请写完整路径`);
  throw new Error(`找不到 worktree「${target}」（git worktree list 里没有）`);
}

export async function doneWorktree({ repo, target, deleteBranch = false, allowStash = false, allowBusy = false, allowKeep = false, skipProcessCheck = false, log = () => {} }) {
  const done = [];
  const stop = (step, msg) => { throw new StopError(step, msg, done); };

  const list = await listWorktrees(repo);
  const wt = resolveWorktree(list, target);
  const name = path.basename(wt.path);
  log(`目标：${wt.path}（${wt.branch ? `分支 ${wt.branch}` : '游离 HEAD'}）`);

  if (wt.isMain) stop('认定目标', '这是主目录，不能收');
  if (KEEP_TREES[name] && !allowKeep) stop('认定目标', `${name} 是长期保留的树：${KEEP_TREES[name]}。确要收就加 --allow-keep`);
  if (wt.locked) stop('认定目标', `这棵树被锁定了：${wt.locked}。先问清是谁锁的`);

  if (wt.prunable || !fs.existsSync(wt.path)) {
    log('目录已经不在，只做 prune');
    await git(['worktree', 'prune'], { cwd: repo });
    done.push('prune');
    return { path: wt.path, branch: wt.branch, removed: true, branchDeleted: false, done };
  }

  log('[1/7] 检查未提交改动');
  const allDirty = await dirtyEntries(wt.path);
  const dirty = allDirty.filter((e) => !e.eolOnly);
  const eolOnly = allDirty.length - dirty.length;
  if (eolOnly) log(`  ${eolOnly} 个文件只差换行符（内容与提交一致），不算未提交改动`);
  if (dirty.length) {
    const sample = dirty.slice(0, 10).map((e) => `    ${e.xy} ${e.file}`).join('\n');
    const how = wt.branch
      ? `先在这棵树里提交到它自己的分支 ${wt.branch}（哪怕是 WIP 提交）`
      : '这棵树是游离 HEAD，先 git switch -c <分支名> 再提交';
    stop('检查未提交改动', `有 ${dirty.length} 处未提交改动，拒绝收：\n${sample}${dirty.length > 10 ? '\n    …' : ''}\n  ${how}`);
  }

  log('[2/7] 检查 stash');
  // stash 是整个仓库共用的，收树不会丢它；拦下来是因为它多半是这棵树上没做完的活。
  const stashOut = await gitOut(['stash', 'list', '--format=%gd\t%gs'], { cwd: repo });
  const mine = wt.branch
    ? stashOut.split('\n').filter(Boolean).filter((l) => {
      const subj = l.split('\t')[1] || '';
      return subj.startsWith(`WIP on ${wt.branch}:`) || subj.startsWith(`On ${wt.branch}:`);
    })
    : [];
  if (mine.length && !allowStash) {
    stop('检查 stash', `分支 ${wt.branch} 上有 ${mine.length} 条 stash：\n${mine.map((l) => '    ' + l).join('\n')}\n  先处理掉；确认不要了就加 --allow-stash（stash 本身仍留在仓库里）`);
  }

  log('[3/7] 检查只在这棵树上的提交');
  const branches = await localBranches(repo);
  const exceptRef = wt.branch ? `refs/heads/${wt.branch}` : null;
  const unique = await uniqueCommitCount(repo, wt.head, { mainRef: MAIN_REF, exceptRef, branches });
  let keepBranch = false;
  if (unique > 0) {
    if (!wt.branch) {
      stop('检查只在这棵树上的提交', `游离 HEAD 上有 ${unique} 个提交不在 main、远端或任何分支上，收掉就只剩 reflog。\n  先 git -C "${wt.path}" branch <分支名> 把它们挂到分支上`);
    }
    keepBranch = !deleteBranch;
    log(keepBranch
      ? `  分支 ${wt.branch} 有 ${unique} 个提交既没并入 main 也没推到远端：只删目录，保留分支`
      : `  分支 ${wt.branch} 有 ${unique} 个独有提交，按 --delete-branch 连分支一起删`);
  }

  log('[4/7] 检查有没有进程在用');
  if (!skipProcessCheck) {
    const procs = await listProcesses();
    const using = processesUsing(wt.path, procs);
    if (using === null) log('  进程表没拿到，跳过这项');
    else if (using.length && !allowBusy) {
      const lines = using.slice(0, 8).map((p) => `    ${p.pid} ${p.name}`).join('\n');
      stop('检查有没有进程在用', `有 ${using.length} 个进程的命令行指向这棵树，删到一半会被文件占用卡住：\n${lines}\n  等它们结束；确认无关就加 --allow-busy`);
    }
  }

  log('[5/7] 拆联接');
  const links = findLinks(wt.path);
  for (const l of links) {
    try {
      removeLink(l.path);
    } catch (e) {
      stop('拆联接', `${e.message}${done.length ? `\n  已拆：${done.join('、')}` : ''}`);
    }
    done.push(`拆联接 ${l.rel}`);
    log(`  已拆 ${l.rel}${l.target ? ` → ${l.target}（目标仍在）` : ''}`);
  }
  const left = findLinks(wt.path);
  if (left.length) stop('拆联接', `拆完仍剩 ${left.length} 个链接：${left.map((l) => l.rel).join('、')}`);
  if (!links.length) log('  没有联接');

  log('[6/7] git worktree remove');
  // 只差换行符的文件会让 git 认为树不干净而拒删；前面已确认没有真改动和未跟踪文件，这时才加 --force。
  const rmArgs = ['worktree', 'remove', ...(eolOnly ? ['--force'] : []), wt.path];
  const rm = await git(rmArgs, { cwd: repo, allowFail: true });
  if (rm.code !== 0) {
    stop('git worktree remove', `${(rm.stderr || rm.stdout).trim()}\n  联接已经拆掉；目录与分支都没动，处理完原因后重跑 done 即可（联接不会再拆一次）`);
  }
  done.push('worktree remove');

  log('[7/7] prune 与分支');
  await git(['worktree', 'prune'], { cwd: repo });
  done.push('prune');
  let branchDeleted = false;
  if (wt.branch && !keepBranch) {
    // 前面已自己核过独有提交；-d 只认「并入 HEAD 或上游」，推到远端但没并入的会被它误拒。
    const r = await git(['branch', '-D', wt.branch], { cwd: repo, allowFail: true });
    if (r.code !== 0) stop('删分支', `目录已收，分支 ${wt.branch} 没删掉：${(r.stderr || '').trim()}`);
    branchDeleted = true;
    done.push(`删分支 ${wt.branch}`);
    log(`  已删分支 ${wt.branch}（它的提交都在 main、远端或其他分支上）`);
  } else if (wt.branch) {
    log(`  保留分支 ${wt.branch}`);
  }
  return { path: wt.path, branch: wt.branch, removed: true, branchDeleted, keptBranch: keepBranch, done };
}
