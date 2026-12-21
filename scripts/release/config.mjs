// 发版队列用到的几个位置：主目录（签出 main 的那棵工作树）、执行者专用的出包工作树、状态目录。
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runSync } from './run.mjs';

const scriptRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 各会话轮流用的出包工作树：执行者不碰，免得和手工出包的会话互相切走
const SHARED_WORKTREES = /^cb-apk\d+$/i;

// 从别的工作树里跑本脚本也要落到主目录：主目录是正式服的程序目录，升号要快进进它的 main
export function findMainWorktree(from) {
  const r = runSync('git', ['-C', from, 'worktree', 'list', '--porcelain']);
  if (r.code !== 0) return null;
  let cur = null;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = path.resolve(line.slice(9));
    else if (line === 'branch refs/heads/main' && cur) return cur;
  }
  return null;
}

export function resolveConfig(opts = {}, env = process.env, { productionRoot } = {}) {
  const prod = path.resolve(productionRoot || findMainWorktree(scriptRepo) || scriptRepo);
  const repo = path.resolve(opts.repo || env.BRIDGE_RELEASE_REPO || prod);
  const worktree = path.resolve(opts.worktree || env.BRIDGE_RELEASE_WORKTREE || path.join(path.dirname(repo), 'cb-release'));
  const stateDir = path.resolve(opts['state-dir'] || env.BRIDGE_RELEASE_STATE || path.join(os.tmpdir(), 'bridge-release'));
  if (worktree.toLowerCase() === repo.toLowerCase()) throw new Error('出包工作树不能是主目录');
  if (SHARED_WORKTREES.test(path.basename(worktree))) throw new Error(`${worktree} 是各会话共用的出包工作树，执行者要用自己专用的一棵`);
  const lu = opts['live-url'];
  const liveUrl = lu == null ? 'http://127.0.0.1:8787/api/app/version' : lu === 'none' ? '' : lu;
  // 正式 = 主目录就是本脚本所在仓库签出 main 的那棵工作树（正式服的程序目录）；彩排用的仓库副本不排重启、不写共用日志
  const production = repo.toLowerCase() === prod.toLowerCase();
  return { repo, worktree, stateDir, liveUrl, production, noRestart: !!opts['no-restart'] };
}

// 执行者的命令行参数：位置全部显式带上，不依赖执行者自己的环境推导出同样的结果
export function executorArgs(cfg) {
  // --no-restart 不传给执行者：它是登记方这一条请求的要求，记在票据上（执行者可能还要处理别人的请求）
  return ['run', '--repo', cfg.repo, '--worktree', cfg.worktree, '--state-dir', cfg.stateDir, '--live-url', cfg.liveUrl || 'none'];
}
