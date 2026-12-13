// /s/ 直链的路径守卫：铸链与每次取件都过一遍。
//
// /s/ 发的是原文件（不像 /w/ 拷一份进桶），是唯一不经鉴权就能拿到工作空间字节的路径，所以比工作空间读接口多三道：
// ① 按真实路径（解开符号链接 / 目录联接 / 8.3 短名）复核仍在根内——字面 safeJoin 挡得住 ..，挡不住根里一个指向外面的链接；
// ② bridge 数据根顶层的文件（config.json 里有登录令牌，各 *.json 是登记簿）与 secrets/ 不许公开；
// ③ 沙箱身份（成员、插件沙箱）的系统目录 .bridge（= 该身份的 dataDir）里只放行内容区：临时对话桶 quickchat/、
//    另存的工作区 workspaces/、聊天上传 uploads/、Media Studio 作品 media/；其余（顶层的登记簿、claude/ 下 CLI 的
//    设置与凭据、会话记录……）不许公开。按身份的 dataDir 判，不按这次的根判——根可以经 ws 指进 .bridge 里面，
//    那时相对根的路径里已经没有 .bridge 这一段了。
// 取件时再跑一遍：铸链之后有人把文件换成链接，也走不出根。

import path from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { safeJoin, withinRoot } from '../../runtime/http-file.mjs';
import { ROOT } from '../../config/index.mjs';

const real = (p) => (realpathSync.native ? realpathSync.native(p) : realpathSync(p));
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const realOr = (p) => { try { return real(p); } catch { return path.resolve(p); } };
const norm = (seg) => seg.toLowerCase().replace(/[. ]+$/, '');
const sysSeg = (seg) => norm(seg) === '.bridge';
const CONTENT_DIRS = new Set(['quickchat', 'workspaces', 'uploads', 'media']);
const segsOf = (from, to) => path.relative(from, to).split(/[\\/]+/).filter(Boolean);

// 目标落在沙箱身份的系统目录里、又不在内容区 → 不许公开。内容区里再套一层 .bridge 也不许。
function sysBlocked(sysDir, realRoot, target) {
  const sys = fold(realOr(sysDir));
  if (withinRoot(sys, fold(target))) {
    const segs = segsOf(sys, fold(target));
    return segs.length < 2 || !CONTENT_DIRS.has(norm(segs[0])) || segs.slice(1).some(sysSeg);
  }
  return segsOf(realRoot, target).some(sysSeg);
}

// root + rel → { abs, real, st } 或 { status, error }。sysDir = 沙箱身份的 dataDir（要护 .bridge），主机身份不传。
export function resolveShareFile(root, rel, { sysDir = '' } = {}) {
  const abs = safeJoin(root, String(rel || ''));
  if (!abs || abs === path.resolve(root)) return { status: 403, error: 'forbidden' };
  let target;
  try { target = real(abs); } catch { return { status: 404, error: 'not found' }; }
  const realRoot = realOr(root);
  if (!withinRoot(fold(realRoot), fold(target))) return { status: 403, error: '路径越界（经链接指到了工作区外面）' };
  const dataRoot = fold(realOr(ROOT));
  if (fold(path.dirname(target)) === dataRoot || withinRoot(path.join(dataRoot, 'secrets'), fold(target))) {
    return { status: 403, error: 'bridge 自己的数据文件不能公开分享' };
  }
  if (sysDir && sysBlocked(sysDir, realRoot, target)) return { status: 403, error: '系统目录 .bridge 里的文件不能公开分享' };
  let st;
  try { st = statSync(target); } catch { return { status: 404, error: 'not found' }; }
  return { abs, real: target, st };
}
