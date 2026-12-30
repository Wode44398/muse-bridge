// 整份重写用的临时文件：起名、登记本进程正在写的、清掉遗留的。
// 临时文件是会话原文的副本，写到一半进程被杀就会留在会话目录里，界面上看不到；下次整份重写同一份、或删除这个会话时来收。
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const writing = new Set();
// 在写的临时文件一直有新内容进来，这么久没动过的，写它的进程一定不在了。
const IDLE_MS = 3600_000;

export function openTemp(file) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writing.add(tmp);
  return tmp;
}
export const closeTemp = (tmp) => writing.delete(tmp);

/**
 * 清掉 file（<会话>.jsonl）遗留的临时文件；还有人在写的不碰（另一个 bridge 可能正用着同一个目录）。不抛错。
 * 进程号还在、或者名字里没有进程号（旧版的固定名 <会话>.jsonl.tmp）时，看多久没动过：进程号会被别的程序重新用上。
 * all：会话已经删除，原文的副本一份都不留。别处正在写的也删——原文件没了，那一份换不上去；本进程在写的由它自己收。
 */
export async function sweepTemps(file, { all = false } = {}) {
  const dir = path.dirname(file), prefix = path.basename(file) + '.';
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    const m = name.startsWith(prefix) && /^(?:(\d+)\.[0-9a-f]{8}\.)?tmp$/.exec(name.slice(prefix.length));
    if (!m) continue;
    const tmp = path.join(dir, name);
    if (writing.has(tmp)) continue;
    if (!all && !(m[1] && exited(+m[1])) && !(await idle(tmp))) continue;
    await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

function exited(pid) {
  if (pid === process.pid) return true;   // 本进程在写的上面已经跳过，剩下的是进程号相同的上一个进程留的
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

const idle = (tmp) => fsp.stat(tmp).then((st) => Date.now() - st.mtimeMs > IDLE_MS, () => false);
