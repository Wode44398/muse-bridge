// 演出副本的依赖：按 package-lock.json 的哈希放进 <runtime>/_deps/<包>-<哈希>/node_modules，各 commit 的副本用目录联接
// （junction）指过去。锁文件没变的 commit 共用一份，不必每拍一支片子都装一遍。
//
// 装法优先从本仓库现成的 node_modules 拷（锁文件哈希一致才拷）：离线可用，原生模块（node-pty）也不用重新编；
// 哈希对不上才在缓存目录里 npm ci。缓存目录写完 .stage-ok 才算数，装到一半中断的会被下次清掉重装。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

// '' = 根目录（服务端）；web = bridge 前端；harness/web = dimensio 前端源码（bridge 前端经 @hx 别名编进来，要它的依赖）
export const DEP_PACKAGES = ['', 'web', 'harness/web'];

const lockHash = (dir) => {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'package-lock.json'))).digest('hex').slice(0, 12); } catch { return ''; }
};

function copyTree(src, dst, log) {
  if (process.platform === 'win32') {
    // robocopy：退出码 < 8 都算成功
    const r = spawnSync('robocopy', [src, dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/MT:16', '/R:1', '/W:1'], { stdio: 'ignore', windowsHide: true });
    if (r.status == null || r.status >= 8) throw new Error(`robocopy 失败（${r.status}）：${src}`);
  } else {
    execFileSync('cp', ['-a', src + '/.', dst]);
  }
  log(`  依赖：从本仓库拷了 ${path.relative(path.dirname(path.dirname(src)), src) || src}`);
}

function npmCi(work, log) {
  log(`  依赖：npm ci（${work}）`);
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: work, stdio: 'inherit', shell: process.platform === 'win32', windowsHide: true });
  if (r.status !== 0) throw new Error(`npm ci 失败：${work}`);
}

function ensureLink(linkPath, target) {
  try {
    const st = fs.lstatSync(linkPath);
    const cur = st.isSymbolicLink() ? fs.readlinkSync(linkPath).replace(/^\\\\\?\\/, '') : '';
    if (cur && path.resolve(path.dirname(linkPath), cur).toLowerCase() === path.resolve(target).toLowerCase()) return;
    // 只删链接本身：真目录（有人在副本里手动装过）不动，报错让人看一眼
    if (!st.isSymbolicLink()) throw new Error(`${linkPath} 是真目录，不是演出脚本建的联接，先手动处理`);
    fs.unlinkSync(linkPath);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // 刚拷完的大目录常被杀毒 / 索引短暂攥着，建联接会 EBUSY：退避重试几秒
  for (let i = 0; ; i++) {
    try { fs.symlinkSync(target, linkPath, 'junction'); return; } catch (e) {
      if (i >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * (i + 1));
    }
  }
}

/** 给 dir（某个 commit 的导出副本）把各包的 node_modules 接好。repo = 本仓库（拷现成依赖用）。 */
export function ensureDeps({ runtime, dir, repo, log = console.log }) {
  const cacheRoot = path.join(runtime, '_deps');
  fs.mkdirSync(cacheRoot, { recursive: true });
  for (const pkg of DEP_PACKAGES) {
    const pdir = path.join(dir, pkg);
    const hash = lockHash(pdir);
    if (!hash) continue;
    const slug = (pkg || 'root').replace(/[\\/]/g, '-');
    const cache = path.join(cacheRoot, `${slug}-${hash}`);
    const mods = path.join(cache, 'node_modules');
    if (!fs.existsSync(path.join(cache, '.stage-ok'))) {
      // 直接装进缓存目录、最后写 .stage-ok：Windows 上刚写完的大目录常被杀毒 / 索引攥着，整目录改名会 EPERM
      const work = cache;
      fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(work, { recursive: true });
      const mine = path.join(repo, pkg);
      if (lockHash(mine) === hash && fs.existsSync(path.join(mine, 'node_modules'))) {
        copyTree(path.join(mine, 'node_modules'), path.join(work, 'node_modules'), log);
      } else {
        for (const f of ['package.json', 'package-lock.json', '.npmrc']) if (fs.existsSync(path.join(pdir, f))) fs.copyFileSync(path.join(pdir, f), path.join(work, f));
        npmCi(work, log);
      }
      fs.writeFileSync(path.join(work, '.stage-ok'), new Date().toISOString());
    }
    ensureLink(path.join(pdir, 'node_modules'), mods);
  }
}
