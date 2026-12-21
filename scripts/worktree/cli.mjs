// 命令行解析与三个子命令的输出。入口 scripts/worktree.mjs 只调这里的 main。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditWorktrees, formatAudit } from './audit.mjs';
import { StopError, doneWorktree } from './done.mjs';
import { findMainRepo } from './git.mjs';
import { newWorktree } from './new.mjs';

export const USAGE = `用法：
  node scripts/worktree.mjs new <名字> [--base <提交或分支>] [--detach] [--dir <父目录>] [--branch <分支名>] [--apk] [--link <相对路径>]…
      建 <父目录>/cb-<名字>（默认父目录是主目录的上一级），分支 feat/<名字>，基线默认 main；
      挂 node_modules、web/node_modules、harness/node_modules、harness/web/node_modules 的联接（主目录里有才挂）。
      --apk 另挂 .bin、android/.toolchain 并拷 android/local.properties（出包用）。
  node scripts/worktree.mjs done <路径或名字> [--delete-branch] [--allow-stash] [--allow-busy] [--allow-keep]
      查未提交改动、stash、独有提交、占用进程，通过后拆联接、git worktree remove、prune；
      分支上的提交都在 main / 远端 / 其他分支上才连分支删，否则保留分支（--delete-branch 强制删）。
  node scripts/worktree.mjs audit [--json]
      只读盘点所有 worktree 并给出建议。
公共选项：--repo <路径> 指定仓库（默认是本脚本所在的仓库）。`;

const FLAGS = new Set(['--detach', '--apk', '--delete-branch', '--allow-stash', '--allow-busy', '--allow-keep', '--json', '--help', '-h']);
const VALUED = new Set(['--base', '--dir', '--branch', '--link', '--repo']);

export function parseArgs(argv) {
  const opts = { _: [], link: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) { opts[a.replace(/^-+/, '')] = true; continue; }
    if (VALUED.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} 后面要跟值`);
      const k = a.slice(2);
      if (k === 'link') opts.link.push(v); else opts[k] = v;
      continue;
    }
    if (a.startsWith('-')) throw new Error(`不认识的选项 ${a}`);
    opts._.push(a);
  }
  return opts;
}

export async function main(argv, { out = console.log, err = console.error } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { err(e.message); err(USAGE); return 2; }
  const [cmd, target] = opts._;
  if (!cmd || opts.help || opts.h) { out(USAGE); return cmd ? 0 : 2; }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const { repo, commonDir } = await findMainRepo(path.resolve(opts.repo || scriptDir));

  try {
    if (cmd === 'new') {
      if (!target) throw new Error('new 要给名字');
      const r = await newWorktree({ repo, name: target, base: opts.base || 'main', detach: !!opts.detach, dir: opts.dir, branch: opts.branch, apk: !!opts.apk, links: opts.link, log: out });
      out(r.path);
      return 0;
    }
    if (cmd === 'done') {
      if (!target) throw new Error('done 要给路径或名字');
      const r = await doneWorktree({ repo, target, deleteBranch: !!opts['delete-branch'], allowStash: !!opts['allow-stash'], allowBusy: !!opts['allow-busy'], allowKeep: !!opts['allow-keep'], log: out });
      out(`完成：已收 ${r.path}${r.branch ? (r.branchDeleted ? `，已删分支 ${r.branch}` : `，分支 ${r.branch} 保留`) : ''}`);
      return 0;
    }
    if (cmd === 'audit') {
      const r = await auditWorktrees({ repo, commonDir });
      out(opts.json ? JSON.stringify(r, null, 2) : formatAudit(r));
      return 0;
    }
    err(`不认识的子命令 ${cmd}`);
    err(USAGE);
    return 2;
  } catch (e) {
    if (e instanceof StopError) {
      err(`停在「${e.step}」：${e.message}`);
      if (e.done.length) err(`停下前已完成：${e.done.join('、')}`);
      return 1;
    }
    err(e.message);
    return 1;
  }
}
