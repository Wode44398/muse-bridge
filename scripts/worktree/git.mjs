// 跑 git 的薄封装与仓库 / worktree 清单解析，三个子命令共用。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// core.quotepath=false：中文文件名不转成八进制转义；--no-optional-locks：status 不回写索引，
// audit 对真实仓库才算只读。
const BASE_ARGS = ['-c', 'core.quotepath=false', '--no-optional-locks'];

export function git(args, { cwd, env, input, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...BASE_ARGS, ...args], {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      if (code !== 0 && !allowFail) {
        const e = new Error(`git ${args.join(' ')} 失败（退出码 ${code}）：${(stderr || stdout || '').trim()}`);
        e.code = code; e.stdout = stdout; e.stderr = stderr;
        return reject(e);
      }
      resolve({ code, stdout, stderr });
    });
    if (input != null) child.stdin.end(input);
  });
}

export async function gitOut(args, opts) {
  return (await git(args, opts)).stdout.trim();
}

// Windows 上路径大小写不敏感，git 给的是正斜杠；统一成可比较的形式。
export function samePath(a, b) {
  return normPath(a) === normPath(b);
}

export function normPath(p) {
  const r = path.resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

// 主目录 = git-common-dir 的父目录；从任何一棵 worktree 里跑都能找回主目录。
export async function findMainRepo(startDir) {
  const common = await gitOut(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: startDir });
  const commonDir = path.resolve(common);
  return { repo: path.dirname(commonDir), commonDir };
}

export async function listWorktrees(repo) {
  const out = (await git(['worktree', 'list', '--porcelain', '-z'], { cwd: repo })).stdout;
  const list = [];
  let cur = null;
  for (const field of out.split('\0')) {
    if (field === '') { if (cur) list.push(cur); cur = null; continue; }
    const sp = field.indexOf(' ');
    const key = sp < 0 ? field : field.slice(0, sp);
    const val = sp < 0 ? '' : field.slice(sp + 1);
    if (key === 'worktree') { cur = { path: path.resolve(val), head: null, branch: null, detached: false, locked: null, prunable: null, bare: false }; continue; }
    if (!cur) continue;
    if (key === 'HEAD') cur.head = val;
    else if (key === 'branch') cur.branch = val.replace(/^refs\/heads\//, '');
    else if (key === 'detached') cur.detached = true;
    else if (key === 'bare') cur.bare = true;
    else if (key === 'locked') cur.locked = val || '（未写原因）';
    else if (key === 'prunable') cur.prunable = val || '（未写原因）';
  }
  if (cur) list.push(cur);
  if (list[0]) list[0].isMain = true;
  return list;
}

// worktree 自己的 git 目录（<common>/worktrees/<id>），主目录就是 common 本身。
export function worktreeGitDir(wtPath, commonDir) {
  const dotGit = path.join(wtPath, '.git');
  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (m) return path.resolve(wtPath, m[1].trim());
  } catch { /* 目录已不在 */ }
  return commonDir;
}

// porcelain v1 -z：每项「XY 路径」，改名项后面多跟一个原路径字段。
export async function dirtyEntries(wtPath) {
  const out = (await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { cwd: wtPath })).stdout;
  const fields = out.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    const xy = f.slice(0, 2);
    entries.push({ xy, file: f.slice(3) });
    if (xy[0] === 'R' || xy[0] === 'C') i++;
  }
  // status 报「改了」但 diff 为空的，是 autocrlf 下只差换行符：内容没变，丢了不算丢东西。
  if (entries.some((e) => e.xy === ' M')) {
    const real = new Set((await git(['diff', '--name-only', '-z'], { cwd: wtPath })).stdout.split('\0').filter(Boolean));
    for (const e of entries) if (e.xy === ' M' && !real.has(e.file)) e.eolOnly = true;
  }
  return entries;
}

export async function refExists(repo, ref) {
  return (await git(['show-ref', '--verify', '--quiet', ref], { cwd: repo, allowFail: true })).code === 0;
}

export async function localBranches(repo) {
  const out = await gitOut(['for-each-ref', '--format=%(refname)', 'refs/heads'], { cwd: repo });
  return out ? out.split('\n') : [];
}

// tip 上「既不在 main、也不在任何远端、也不在除 exceptRef 外的其他本地分支」的提交数：
// 这些提交只靠这一个引用（或游离 HEAD）活着，删了就只剩 reflog。
export async function uniqueCommitCount(repo, tip, { mainRef, exceptRef, branches }) {
  const others = (branches || await localBranches(repo)).filter((r) => r !== exceptRef);
  // 分支可能有上百条，走 stdin 免得撞 Windows 命令行长度上限；--remotes 要写在 --not 之后才是排除。
  const input = [tip, '--not', mainRef, '--remotes', ...others].join('\n') + '\n';
  return Number(await gitOut(['rev-list', '--count', '--stdin'], { cwd: repo, input }));
}

export async function isAncestor(repo, a, b) {
  return (await git(['merge-base', '--is-ancestor', a, b], { cwd: repo, allowFail: true })).code === 0;
}
