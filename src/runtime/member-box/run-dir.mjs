// 运行期的私有目录：放沙箱要挂的小文件，以及必须落成文件才能用的凭据（只在进程跑着的时候存在）。
// 必须在内存盘上——明文凭据不落硬盘；也必须只有服务用户进得去——同机别的系统用户不该看见。
//   systemd 单元写了 RuntimeDirectory= 时用它给的目录，否则用 /dev/shm 下自建的一个。
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../paths.mjs';

const TMPFS_MAGIC = 0x01021994, RAMFS_MAGIC = 0x858458f6;
const inMemory = (dir) => { try { const t = statfsSync(dir).type >>> 0; return t === TMPFS_MAGIC || t === RAMFS_MAGIC; } catch { return false; } };

let dir = '';
let problem = '';

function candidate() {
  const given = String(process.env.RUNTIME_DIRECTORY || '').split(':').find((p) => p.startsWith('/'));
  if (given && inMemory(given)) return path.join(given, 'member-box');
  const tag = createHash('sha256').update(DATA_ROOT).digest('hex').slice(0, 12);
  return `/dev/shm/bridge-${process.getuid()}-${tag}`;
}

/** 目录路径；建不出来就抛，原因给人看。 */
export function runDir() {
  if (dir) return dir;
  if (problem) throw new Error(problem);
  const want = candidate();
  try {
    if (!inMemory(path.dirname(want))) throw new Error(`${path.dirname(want)} 不在内存盘上`);
    try { mkdirSync(want, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // /dev/shm 谁都能写：同名目录可能是别人先占的。只认自己的、别人进不来的真目录
    const st = lstatSync(want);
    if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077)) throw new Error(`${want} 不是服务用户私有的目录`);
    dir = want;
    return dir;
  } catch (e) {
    problem = `准备不出运行期私有目录：${e.message}`;
    throw new Error(problem);
  }
}

/** 某个成员在里面的一块（建好、权限 700）。 */
export function memberRunDir(id, ...parts) {
  const p = path.join(runDir(), 'm', id, ...parts);
  mkdirSync(p, { recursive: true, mode: 0o700 });
  return p;
}
export function dropMemberRunDir(id) {
  if (!dir || !id || /[\\/]/.test(id) || id === '.' || id === '..') return;
  rmSync(path.join(dir, 'm', id), { recursive: true, force: true });
}
/** 上一条命留下的网络进程记录（net.mjs 据此收尾）。 */
export function reapable() {
  const base = path.join(runDir(), 'm');
  try { return readdirSync(base).map((id) => path.join(base, id, 'pasta.run')); } catch { return []; }
}
export function _resetRunDirForTest() { dir = ''; problem = ''; }
