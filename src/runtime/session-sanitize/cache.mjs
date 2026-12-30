// 每份转录确认干净到了哪个字节，下一次续聊只扫新增的部分。只在内存里：重启后从头扫一遍，几百 MB 也就半秒、不卡事件循环。
import { readTail } from '../session-jsonl.mjs';

const MAX = 256;
const clean = new Map();   // file → { size, mtimeMs, scanned, tail }；Map 的插入序当 LRU

/** 这次该从哪个字节扫起；-1 = 和上次一模一样，不用扫。 */
export async function scanStart(file, st) {
  const e = clean.get(file);
  if (!e) return 0;
  clean.delete(file); clean.set(file, e);
  if (e.size === st.size && e.mtimeMs === st.mtimeMs) return -1;
  if (st.size > e.size && (await readTail(file, e.scanned)).equals(e.tail)) return e.scanned;
  clean.delete(file);   // 变短，或已扫过的部分被改写过
  return 0;
}

/** scanned 之前都干净；size / mtimeMs 是得出这个结论时文件的样子（后来又长了的，下一次从 scanned 接着扫）。 */
export async function markClean(file, { size, mtimeMs, scanned }) {
  const tail = await readTail(file, scanned);
  clean.delete(file);
  clean.set(file, { size, mtimeMs, scanned, tail });
  while (clean.size > MAX) clean.delete(clean.keys().next().value);
}
