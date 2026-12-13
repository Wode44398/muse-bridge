// 路径的真实落点（围栏与写保护共用的小工具，不依赖 bridge 的其余模块）。
//
// 为什么要用 realpathSync.native：非原生的 realpathSync 只解析符号链接 / 联接，不展开 Windows 的 8.3 短名，
// 也不认 NTFS 的数据流写法——成员写 <根>\BRIDGE~1\routines.json、<根>\.bridge::$INDEX_ALLOCATION\routines.json，
// 字面路径里都没有 .bridge 这一段，按段名判的写保护就漏了（第 5 期复核，已实证）。原生版本走系统调用拿最终路径，
// 短名、数据流写法、联接一并还原成真实的长名路径。
//
//   resolveNearest(abs, { P, real, lstat })
//       目标的真实落点，三种结论：
//         { path }   目标存在 → 它的真实路径；不存在 → 最近的已存在上级取真实路径、拼上剩下的部分
//         { none }   整条路径一级都不存在（连盘符 / 根都没有）
//         { unsure } 没能得出结论：某一级自己存在（lstat 得到）而真实路径取不到——悬空的符号链接 / 重解析点、读不了的——
//                    或往上找的层数超出上限。调用方按「不在里面」处理（第 4 期复核：原来上限 256 层用尽回 null、被当成在里面，
//                    联接后面挂 260 层不存在的目录就能写出去；悬空的文件符号链接被跳过、往上找到的上级在里面就放行）
//       P 是 path.win32 / path.posix（同调用方）；real 默认 realpathSync.native，沙箱围栏为保持原判定传非原生的；lstat 可注入（测试）
//   nearestRealPath(abs, opts)         同上，只要路径：{ path } → 路径，其余 → null
//   realPathOr(abs, fallback)          realpathSync.native 取不到就回 fallback（给「根本身」用：根按字面与真实路径各认一次）
//   winSegment(seg)                    Windows 上按段名判之前的归一：去掉数据流后缀（a.jsonl::$DATA、.git:$I30:$INDEX_ALLOCATION
//                                      指的就是 a.jsonl、.git）、去掉尾部的点与空格（经 Win32 接口写文件的程序会去掉它们，
//                                      .bridge.\routines.json 落进 .bridge）、转小写。还不存在的那几段系统调用解析不了，只能这样字面归一
//   winNormalPath(P, p)                整条路径逐段做上面的归一（不转小写；盘符段与 . / .. 不动），给「相对数据目录」这类整路径比较用
import { realpathSync, lstatSync } from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 4096;

export function resolveNearest(abs, { P = path, real = realpathSync.native, lstat = lstatSync } = {}) {
  let cur = abs;
  const rest = [];
  for (let i = 0; i < MAX_DEPTH; i++) {
    try { return { path: P.resolve(real(cur), ...rest) }; } catch {}
    // 真实路径取不到：这一级自己在不在？在（是链接 / 重解析点、或读不了）= 得不出结论；确实不存在才往上找
    try { lstat(cur); return { unsure: true }; } catch (e) {
      const code = e && e.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return { unsure: true };
    }
    const up = P.dirname(cur);
    if (up === cur) return { none: true };
    rest.unshift(P.basename(cur));
    cur = up;
  }
  return { unsure: true };
}

export function nearestRealPath(abs, opts = {}) {
  const r = resolveNearest(abs, opts);
  return r.path || null;
}

export function realPathOr(abs, fallback = abs) {
  try { return realpathSync.native(abs); } catch { return fallback; }
}

const stripWin = (seg) => String(seg).replace(/:.*$/s, '').replace(/[. ]+$/, '');
export const winSegment = (seg) => {
  const s = String(seg);
  if (s === '.' || s === '..') return s;
  return stripWin(s).toLowerCase();
};

export function winNormalPath(P, p) {
  const parts = String(p).split(/[\\/]/);
  return parts.map((seg, i) => {
    if (seg === '' || seg === '.' || seg === '..' || (i === 0 && /^[a-zA-Z]:$/.test(seg))) return seg;
    const s = stripWin(seg);
    return s === '' ? seg : s;
  }).join(P.sep);
}
