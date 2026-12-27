// 这次要检查哪些文件：默认是工作区相对 HEAD 的改动（含未跟踪的源码文件），--since 再加上那个提交以来的提交；
// 命令行直接给了路径就只看这些。只读 git，不改索引、不碰工作区。

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

// 未跟踪文件只在这些位置找：仓库根下另有上万个 .scratch / .tmp 的临时产物，跟检查无关
export const SOURCE_AREAS = ['src', 'modules', 'scripts', 'web', 'harness', 'package.json', 'package-lock.json'];

function git(root, args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const splitZ = (s) => s.split('\0').filter(Boolean);

export function verifyCommit(root, rev) {
  try { return git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim(); } catch { return null; }
}

// 不认改名：旧路径没了也是改动，只列新路径会让盯着旧路径的检查看不见
export function gitChanges(root, { since } = {}) {
  const set = new Set(splitZ(git(root, ['diff', '--name-only', '--no-renames', '-z', 'HEAD'])));
  for (const f of splitZ(git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...SOURCE_AREAS]))) set.add(f);
  if (since) for (const f of splitZ(git(root, ['diff', '--name-only', '--no-renames', '-z', since, 'HEAD']))) set.add(f);
  return [...set].sort();
}

// 建单测索引用：源码区里全部跟踪 + 未跟踪（不含忽略）的文件
export function listSourceFiles(root) {
  return splitZ(git(root, ['ls-files', '-co', '--exclude-standard', '-z', '--', ...SOURCE_AREAS]));
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

// 命令行给的路径 → 仓库相对路径（仓库外的保留绝对路径，给样稿检测用）；目录展开成里面的文件
export function normalizeArgs(root, args, cwd = process.cwd(), listUnder = (rel) => listSourceFilesUnder(root, rel)) {
  const out = new Set();
  for (const a of args) {
    const abs = path.resolve(cwd, a);
    const rel = path.relative(root, abs);
    const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    if (!inside && rel !== '') { out.add(toPosix(abs)); continue; }
    const relP = toPosix(rel);
    let isDir = false;
    try { isDir = statSync(abs).isDirectory(); } catch { /* 已删除的文件也算改动 */ }
    if (isDir || relP === '') for (const f of listUnder(relP)) out.add(f);
    else out.add(relP);
  }
  return [...out].sort();
}

function listSourceFilesUnder(root, rel) {
  return splitZ(git(root, ['ls-files', '-co', '--exclude-standard', '-z', '--', rel || '.']));
}

// 仓库外的路径若落在某个样稿目录里（往上找得到 src/demo.config.js），返回样稿目录
export function demoDirOf(p) {
  let dir = p;
  try { if (!statSync(p).isDirectory()) dir = path.dirname(p); } catch { dir = path.dirname(p); }
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, 'src', 'demo.config.js'))) return toPosix(dir);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
