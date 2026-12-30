// 任务记录（<账号目录>/jobs.json）的读写。幂等键、排队任务、上游任务号都在这一个文件里，读错一次的代价是重复下单：
//   · 只读一遍，读到什么就用什么。先探一下能不能读、再读第二遍的话，两遍之间被占住就会拿到空表；
//   · 文件不存在 = 新账号；读不出来、内容损坏都抛错，绝不当成空的——当成空的，同一个键会再下一单，下次落盘还把原文件盖掉；
//   · 写入先刷盘再改名：断电后留下全零或半截的文件，等于把整份记录弄丢；
//   · 旧版写入不刷盘，留下的坏文件里没有幂等键和排队任务要保护，它自己也是当成空的：升级后头一次运行遇到就改名留底、照常受理。

import path from 'node:path';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { corrupted, unreadable } from './errors.mjs';
import { firstRun } from './instance.mjs';

// 杀毒、索引、备份占着文件多是一瞬间的事；受理任务是同步的，只能原地等
export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const loggedAt = new Map();
// 写不进时每秒重试一次，同一个文件一分钟最多记一行
function complain(file, text) {
  const now = Date.now();
  if (now - (loggedAt.get(file) || 0) < 60_000) return;
  loggedAt.set(file, now);
  console.error(text);
}

/** 文件现在的样子（改过没有就看它变没变）；没有这个文件回 ''。 */
export function sigOf(file) {
  try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return ''; }
}

/** 读全部记录。没有文件回 []；读不出来抛 unreadable，内容损坏抛 corrupted（原文件不动）。 */
export function readRecords(file, tries = 4) {
  let text;
  for (let i = 1; ; i++) {
    try { text = readFileSync(file, 'utf8'); break; }
    catch (e) {
      // 数据目录整个不见了（网络盘掉线）不是新账号
      if (e?.code === 'ENOENT' && existsSync(DATA_ROOT)) return [];
      if (i >= tries) throw unreadable();
      pause(20);
    }
  }
  let list = null;
  try { list = JSON.parse(text.replace(/^\uFEFF/, ''))?.jobs; } catch {}
  if (Array.isArray(list)) return list;
  if (firstRun()) {
    const kept = `${file}.corrupt-${Date.now()}`;
    try {
      renameSync(file, kept);
      console.error(`[studio] 升级前的任务记录文件已损坏，已改名为 ${kept}，按没有历史任务继续。作品不受影响。`);
      return [];
    } catch {}
  }
  complain(file, `[studio] 任务记录文件已损坏：${file}。文件保持原样，恢复之前不受理这个账号的生成任务，以免重复计费。请从备份恢复；没有备份时将它改名，任务功能随即恢复，但历史任务、排队中的任务和幂等键不再保留。`);
  throw corrupted();
}

// 有的共享目录、虚拟盘不支持刷盘：内容已经写进去了，不能因此一个任务都不受理。磁盘满、读写出错不在此列。
// EISDIR 是 Windows 上「这个设备不支持刷盘」报出来的样子；文件是自己刚打开写的，不会真是目录
const NO_SYNC = new Set(['EINVAL', 'ENOTSUP', 'ENOSYS', 'EPERM', 'EISDIR']);
/** 整份写回；回写成后的 sigOf，没写成回 ''（不抛，原文件不动）。 */
export function writeRecords(file, list) {
  const tmp = `${file}.${process.pid}.tmp`;
  let fd = null;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    fd = openSync(tmp, 'w');
    writeFileSync(fd, JSON.stringify({ jobs: list }));
    try { fsyncSync(fd); } catch (e) { if (!NO_SYNC.has(e?.code)) throw e; }
    closeSync(fd); fd = null;
    renameSync(tmp, file);
    loggedAt.delete(file);
    return sigOf(file) || 'written';
  } catch (e) {
    if (fd !== null) try { closeSync(fd); } catch {}
    try { rmSync(tmp, { force: true }); } catch {}
    complain(file, `[studio] 任务记录写入失败：${file}（${e?.code || e?.message || e}）`);
    return '';
  }
}
