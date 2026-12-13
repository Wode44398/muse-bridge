// 协作内核的路径判定：路径键、同目录 / 子目录 / 同 git 主仓库，以及「工作空间键」。
//
// 从协作插件（bridge-plugins/plugins/claude-collab/lib/paths.mjs）原样搬来，另加三样给工作空间表用：
//   canonicalDir —— worktree 里的目录换算成主仓库里的同一处（worktree 归主仓库）；
//   wsKey        —— 工作空间键 = canonicalDir 的路径键；
//   matchRank    —— 一个 cwd 对一个文件夹的贴合度：同目录 3 > 子目录 2 > 同 git 主仓库 1 > 不相干 0。
// 只读 .git 文件 / 目录，不跑 git：在跑表的汇总是同步的，要当场判断。git 结果按目录缓存一分钟。
//
// 路径边界 roots（可省）：null / 不传 = 主机身份，不设边界（往上最多找 64 层，原样）；数组 = 沙箱身份能碰的根
//（principal.mjs allowedRoots，今天成员只有 ctx.cwd 一个）。给了边界时：往上找 .git 不越过 dir 所在的那个根；
// dir 不在任何根里当它不在 git 里；worktree 指向根外的主仓库时当它自成一库（主仓库的路径不外露）。
// 成员目录默认在程序目录的 users/ 下，而程序目录通常是个 git 克隆——不设边界就会把成员的文件夹归到主机仓库根。
import fs from 'node:fs';
import path from 'node:path';

const WIN_DRIVE = /^[A-Za-z]:/;

/** 比较用的键：反斜杠换正斜杠、去尾斜杠；带盘符的（Windows）不分大小写。不是绝对路径 → ''。 */
export function pathKey(p) {
  if (typeof p !== 'string') return '';
  let s = p.trim().replace(/\\/g, '/');
  if (!s || !(WIN_DRIVE.test(s) || s.startsWith('/'))) return '';
  s = s.replace(/\/+$/, '') || '/';
  if (/^[A-Za-z]:$/.test(s)) s += '/';
  return WIN_DRIVE.test(s) || s.startsWith('//') ? s.toLowerCase() : s;
}

export const samePath = (a, b) => { const x = pathKey(a); return !!x && x === pathKey(b); };

/** child 是不是 parent 本身或在它下面。 */
export function within(child, parent) {
  const c = pathKey(child), p = pathKey(parent);
  if (!c || !p) return false;
  if (c === p) return true;
  return c.startsWith(p.endsWith('/') ? p : p + '/');
}

export const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');

// ── git 主仓库 ──────────────────────────────────────────────────────────
const GIT_TTL = 60_000;
const gitCache = new Map();   // pathKey → { at, info }

/**
 * dir 所在的 git 工作树：{ main: 主仓库根, top: 这个工作树的根 } | null（不在 git 里）。
 * .git 是目录 → 主仓库就是这里；.git 是文件且指向 <主仓库>/.git/worktrees/<名> → 是那个主仓库的 worktree；
 * 别的（子模块之类）当它自成一库。
 */
/** dir 落在哪个根里（落在好几个里取最深的那个）；roots 不是数组 → null（不设边界）；都不在 → ''。 */
function ceilingOf(dir, roots) {
  if (!Array.isArray(roots)) return null;
  let best = '';
  for (const r of roots) {
    const rk = pathKey(r);
    if (rk && within(dir, r) && rk.length > pathKey(best).length) best = r;
  }
  return best;
}

export function gitInfo(dir, roots = null) {
  const k = pathKey(dir);
  if (!k) return null;
  const ceil = ceilingOf(dir, roots);
  if (ceil === '') return null;
  const ceilKey = ceil ? pathKey(ceil) : '';
  const ck = ceilKey ? `${k}\n${ceilKey}` : k;
  const hit = gitCache.get(ck);
  if (hit && Date.now() - hit.at < GIT_TTL) return hit.info;
  let info = null;
  let cur = path.resolve(dir);
  for (let i = 0; i < 64; i++) {
    const dotGit = path.join(cur, '.git');
    let st = null;
    try { st = fs.statSync(dotGit); } catch {}
    if (st && st.isDirectory()) { info = { main: cur, top: cur }; break; }
    if (st && st.isFile()) {
      let main = cur;
      try {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (m) {
          const gd = path.resolve(cur, m[1]);
          const w = /^(.*?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gd);
          if (w) main = w[1];
        }
      } catch {}
      info = { main, top: cur };
      break;
    }
    if (ceilKey && pathKey(cur) === ceilKey) break;   // 到了身份的根：不再往上
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  if (info && ceil && !within(info.main, ceil)) info = { main: info.top, top: info.top };
  gitCache.set(ck, { at: Date.now(), info });
  if (gitCache.size > 500) gitCache.delete(gitCache.keys().next().value);
  return info;
}

/** 在仓库里的相对位置（'' = 工作树根），比较用的键。 */
function relInRepo(dir, info) {
  const t = pathKey(info.top), d = pathKey(dir);
  if (d === t) return '';
  return d.startsWith(t.endsWith('/') ? t : t + '/') ? d.slice(t.length).replace(/^\/+/, '') : null;
}

/** cwd 属不属于协作文件夹 folder：本身、下面、同一 git 主仓库里落在 folder 对应位置之内的 worktree 目录。 */
export function belongsTo(cwd, folder) {
  if (!pathKey(cwd) || !pathKey(folder)) return false;
  if (within(cwd, folder)) return true;
  const a = gitInfo(cwd), b = gitInfo(folder);
  if (!a || !b || !samePath(a.main, b.main)) return false;
  const ra = relInRepo(cwd, a), rb = relInRepo(folder, b);
  if (ra == null || rb == null) return false;
  return rb === '' || ra === rb || ra.startsWith(rb + '/');
}

// ── 工作空间键 ──────────────────────────────────────────────────────────

/** worktree 里的目录 → 主仓库里的同一处（原生分隔符）；不在 worktree 里原样返回（resolve 过）。非绝对路径 → ''。roots 见文件头。 */
export function canonicalDir(p, roots = null) {
  if (!pathKey(p)) return '';
  const abs = path.resolve(p);
  const info = gitInfo(abs, roots);
  if (!info || samePath(info.main, info.top)) return abs;
  const rel = relInRepo(abs, info);
  return rel == null ? abs : (rel ? path.join(info.main, ...rel.split('/')) : info.main);
}

/** 工作空间键：canonicalDir 的路径键（worktree 归主仓库）。 */
export const wsKey = (p, roots = null) => pathKey(canonicalDir(p, roots));

/**
 * cwd 在 git 里就取主仓库根（worktree 也归它），否则就是 cwd 本身：在跑记录对不上任何工作空间时，按它现造一条。
 * 给了边界（沙箱身份）不用「同仓库」这一档：就是 cwd 本身（worktree 里的换算成主仓库里的同一处，且不出他的根）。
 */
export function fallbackRoot(cwd, roots = null) {
  if (!pathKey(cwd)) return '';
  if (Array.isArray(roots)) return canonicalDir(cwd, roots);
  const info = gitInfo(cwd);
  return info ? info.main : path.resolve(cwd);
}

/** cwd 对文件夹 folder 的贴合度：3 同目录（含 worktree 里的同一处）、2 在它下面、1 同一个 git 主仓库、0 不相干。roots 见文件头。 */
export function matchRank(cwd, folder, roots = null) {
  const c = wsKey(cwd, roots), f = wsKey(folder, roots);
  if (!c || !f) return 0;
  if (c === f) return 3;
  if (c.startsWith(f.endsWith('/') ? f : f + '/')) return 2;
  const a = gitInfo(cwd, roots), b = gitInfo(folder, roots);
  return a && b && samePath(a.main, b.main) ? 1 : 0;
}

export function _resetGitCache() { gitCache.clear(); }
