// 成员身份的路径围栏：审批卡上批准的改文件 / 授权目录 / 额外权限，不许越出这个身份的工作空间。
// Windows 上没配沙箱时 workspace-write 会静默降成 readOnly，批准之后命令与补丁直接在沙箱外执行——
// 卡片批准就等于放行，所以越界的在弹卡之前就拒掉，不交给用户（成员本来也不该能批到工作空间外）。

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { allowedRoots } from '@bridge/core/runtime/principal.mjs';
import { fold } from '@bridge/core/project-paths.mjs';

// 还不存在的文件（新增）按最近一级已存在的上级目录取真实路径，联接 / 符号链接绕不出去
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (let i = 0; i < 64; i++) {
    if (existsSync(cur)) {
      let real;
      try { real = realpathSync.native(cur); } catch { real = cur; }
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    rest.push(path.basename(cur));
    cur = up;
  }
  return path.resolve(p);
}

function inside(root, target) {
  const r = fold(realish(root));
  const t = fold(realish(target));
  if (t === r) return true;
  const rel = path.relative(r, t);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 越界的路径（相对路径按 cwd 解析）。主机身份不设边界，恒为空。
 * @param {object} ctx
 * @param {string[]} paths
 * @param {string} [cwd]
 */
export function outsideRoots(ctx, paths, cwd) {
  const roots = allowedRoots(ctx);
  if (roots == null) return [];
  const base = cwd || ctx?.cwd || process.cwd();
  return (paths || []).filter((p) => {
    if (typeof p !== 'string' || !p) return false;
    const abs = path.isAbsolute(p) ? p : path.resolve(base, p);
    return !roots.some((r) => r && inside(r, abs));
  });
}

/**
 * 额外权限申请里点到的路径。glob、特殊路径这类无法在这里核对的，原样当越界处理（只对设边界的身份有影响）。
 * @returns {{ paths:string[], unverifiable:boolean }}
 */
export function permissionPaths(permissions) {
  const fsp = permissions?.fileSystem || {};
  const paths = [];
  let unverifiable = false;
  for (const p of [...(Array.isArray(fsp.write) ? fsp.write : []), ...(Array.isArray(fsp.read) ? fsp.read : [])]) if (typeof p === 'string') paths.push(p);
  for (const e of (Array.isArray(fsp.entries) ? fsp.entries : [])) {
    if (e?.access === 'deny') continue;
    if (e?.path?.type === 'path' && typeof e.path.path === 'string') paths.push(e.path.path);
    else if (e?.path) unverifiable = true;
  }
  return { paths, unverifiable };
}
