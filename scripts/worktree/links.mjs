// 目录联接的建、找、拆。拆这一步是整个工具存在的主要原因：worktree 里的 node_modules 是指回主目录的联接，
// 递归删除或 git worktree remove 若顺着联接走下去，删掉的是主目录的依赖。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 主目录里存在才建；四个 node_modules 是每棵树都要的，没有它们跑不了测试和构建。
export const DEFAULT_LINKS = ['node_modules', 'web/node_modules', 'harness/node_modules', 'harness/web/node_modules'];
// 出包才用：.bin 里是 cloudflared / codex 等二进制，android/.toolchain 是 JDK 与 Gradle。
export const APK_LINKS = ['.bin', 'android/.toolchain'];
// 出包要的本机配置，gitignore 掉了，新树里没有，只能拷。
export const APK_COPIES = ['android/local.properties'];

export function createLinks(mainRepo, wtPath, rels) {
  const results = [];
  for (const rel of rels) {
    const target = path.join(mainRepo, rel);
    const link = path.join(wtPath, rel);
    if (!fs.existsSync(target)) { results.push({ rel, status: 'skipped', reason: '主目录里没有' }); continue; }
    if (!fs.existsSync(path.dirname(link))) { results.push({ rel, status: 'skipped', reason: '这个提交里没有上级目录' }); continue; }
    if (lexists(link)) { results.push({ rel, status: 'skipped', reason: '树里已有同名项' }); continue; }
    // junction 不要管理员权限，非 Windows 上 Node 会忽略这个类型、建普通符号链接。
    fs.symlinkSync(target, link, 'junction');
    results.push({ rel, status: 'linked', target });
  }
  return results;
}

export function copyFiles(mainRepo, wtPath, rels) {
  const results = [];
  for (const rel of rels) {
    const src = path.join(mainRepo, rel);
    const dst = path.join(wtPath, rel);
    if (!fs.existsSync(src)) { results.push({ rel, status: 'skipped', reason: '主目录里没有' }); continue; }
    if (!fs.existsSync(path.dirname(dst))) { results.push({ rel, status: 'skipped', reason: '这个提交里没有上级目录' }); continue; }
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    results.push({ rel, status: 'copied' });
  }
  return results;
}

function lexists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function readTarget(p) {
  try { return path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch { return null; }
}

// 全树遍历、不跟进任何链接：只看几个已知位置会漏掉别人手工挂在深处的联接，漏一个就可能删穿。
// Windows 上 junction 和目录符号链接在 Dirent 里都报 isSymbolicLink。
export function findLinks(root) {
  const found = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (dir === root && e.name === '.git') continue;
      if (e.isSymbolicLink()) found.push({ path: p, rel: path.relative(root, p), target: readTarget(p) });
      else if (e.isDirectory()) stack.push(p);
    }
  }
  return found.sort((a, b) => b.rel.length - a.rel.length);
}

// 只删链接本身。先确认它确实是链接；cmd 的 rmdir 不带 /s 时碰到真目录会因「不是空的」失败，是第二道保险。
export function removeLink(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { throw new Error(`${p} 不存在`); }
  if (!st.isSymbolicLink()) throw new Error(`${p} 是真目录或文件，不是联接，拒绝删除`);
  const target = readTarget(p);
  const targetExisted = target ? fs.existsSync(target) : false;
  const isDirLink = isDirectoryLink(p);
  if (!isDirLink) {
    fs.unlinkSync(p);
  } else if (process.platform === 'win32' && !/[%"^]/.test(p)) {
    // /s 让 cmd 只剥最外一层引号，路径里的空格和 & 都按字面量处理。
    execFileSync('cmd.exe', ['/d', '/s', '/c', `"rmdir "${p}""`], { windowsVerbatimArguments: true, stdio: 'pipe', windowsHide: true });
  } else {
    // RemoveDirectoryW / POSIX rmdir 对链接都只去掉链接；POSIX 上目录符号链接要 unlink。
    if (process.platform === 'win32') fs.rmdirSync(p); else fs.unlinkSync(p);
  }
  if (lexists(p)) throw new Error(`${p} 删除后仍然存在`);
  if (targetExisted && !fs.existsSync(target)) throw new Error(`拆掉 ${p} 后它指向的 ${target} 不见了，立即停止`);
  return { path: p, target };
}

function isDirectoryLink(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return true; } // 目标已不在的联接按目录联接处理
}
