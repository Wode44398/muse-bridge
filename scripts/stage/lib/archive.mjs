// 按 commit 把仓库导出成一份独立目录（git archive）。不建 worktree：worktree 会往本仓库的 .git 里登记，
// 演出目录归录制方所有、可能随手删掉，留下一堆失效的 worktree 记录。
//
// tar 自己解：Windows 的 bsdtar 对中文路径参数、Git Bash 的 GNU tar 对 `E:\…`（当成远程主机）都靠不住。
// git archive 只产出 ustar + pax 扩展头（长路径），解这几种就够。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function resolveRev(repo, rev) {
  return execFileSync('git', ['-C', repo, 'rev-parse', '--verify', `${rev}^{commit}`], { encoding: 'utf8' }).trim();
}

/** 导出到 dir；dir/.stage-rev.json 里已是这个 commit 就跳过。返回是否新导出。 */
export function exportRev(repo, sha, dir) {
  const stamp = path.join(dir, '.stage-rev.json');
  try { if (JSON.parse(fs.readFileSync(stamp, 'utf8')).sha === sha) return false; } catch { /* 没导出过 */ }
  if (fs.existsSync(dir)) throw new Error(`目录已存在但不是这个 commit 的导出：${dir}（换个目录或先删掉它）`);
  const tmp = `${dir}.partial-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const buf = execFileSync('git', ['-C', repo, 'archive', '--format=tar', sha], { maxBuffer: 1 << 30 });
  extractTar(buf, tmp);
  fs.writeFileSync(path.join(tmp, '.stage-rev.json'), JSON.stringify({ sha, exportedAt: new Date().toISOString() }, null, 2));
  renameRetry(tmp, dir);
  return true;
}

// Windows 上刚写完的目录常被杀毒 / 索引短暂攥着，改名会 EPERM：退避重试几秒
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * (i + 1));
    }
  }
}

const str = (b, off, len) => {
  const s = b.subarray(off, off + len);
  const z = s.indexOf(0);
  return s.subarray(0, z < 0 ? len : z).toString('utf8');
};
const oct = (b, off, len) => parseInt(str(b, off, len).trim() || '0', 8);

function parsePax(body) {
  const out = {};
  let i = 0;
  while (i < body.length) {
    const sp = body.indexOf(0x20, i);
    if (sp < 0) break;
    const len = parseInt(body.subarray(i, sp).toString('utf8'), 10);
    if (!len) break;
    const rec = body.subarray(sp + 1, i + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

export function extractTar(buf, dest) {
  const root = path.resolve(dest);
  let off = 0;
  let pax = {};
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = oct(h, 124, 12);
    const type = String.fromCharCode(h[156] || 0x30);
    const prefix = str(h, 345, 155);
    let name = str(h, 0, 100);
    if (prefix) name = prefix + '/' + name;
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;

    if (type === 'g') continue;                       // 全局头（git 放 commit id）
    if (type === 'x') { pax = parsePax(body); continue; }
    if (pax.path) name = pax.path;
    const linkTarget = pax.linkpath || str(h, 157, 100);
    pax = {};

    const target = path.resolve(root, name);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`归档里有越界路径：${name}`);
    if (type === '5') { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (type === '2') {
      // 仓库里的符号链接：Windows 上建链接要特权，写成一个记着目标的普通文件（与 core.symlinks=false 的检出一致）
      fs.writeFileSync(target, linkTarget);
      continue;
    }
    if (type === '0' || type === '\0' || type === '7') fs.writeFileSync(target, body);
  }
}
