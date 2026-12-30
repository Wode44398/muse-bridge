// 只改末尾一段：从第一处死块起往后重写，前面的字节一个不碰。
//
// 慢的部分（读、解析、拼好新内容）都是异步的；真正动文件的「核对没变 → 写入 → 截断」是一段同步代码，中间没有 await，
// 本进程里的追加（改标题、中断留痕）插不进来。别的进程在写入与截断之间追加时，大小会对不上，就把旧内容写回去、重读再来；
// 只剩最后一次核对与截断之间几微秒的空当，靠「刚有人写过就先等一等」避开（common.mjs 的 stillWriting）。
//
// 进程被杀在这一段中间会怎样：新内容后面补换行补到和旧内容一样长，一次写完，所以杀在「写入」与「截断」之间，留下的是
// 完整的新内容加一串空行，读转录的各方都跳过空行。只有系统把这一次写操作从中间截断时才会留下接缝，
// 范围限在 TAIL_MAX 以内；这一段越短越不可能，所以更大的改写不走这里。
import fs, { promises as fsp } from 'node:fs';
import { cleanLine, deadLine } from './blocks.mjs';
import { BUSY, CHANGED, TRIES, stillWriting } from './common.mjs';
import { lineObj } from '../session-jsonl.mjs';

export const TAIL_MAX = 16 << 20;
// 子行偶尔会比父行先写进文件：第一处死块往前再多看这么长，把那样的子行也接好。
const LOOKBACK = 1 << 20;
const YIELD_EVERY = 1 << 20;

const NL = Buffer.from('\n');
const breathe = () => new Promise((r) => setImmediate(r));

async function readAt(fh, pos, length) {
  const buf = Buffer.allocUnsafe(length);
  for (let got = 0; got < length;) {
    const { bytesRead } = await fh.read(buf, got, length - got, pos + got);
    if (!bytesRead) return null;
    got += bytesRead;
  }
  return buf;
}

// 逐行走一遍 buf[from..]，每过 1MB 让出一次事件循环。onLine(line, at, 有没有换行)。
async function eachLine(buf, from, onLine) {
  let since = 0;
  for (let at = from; at < buf.length;) {
    const nl = buf.indexOf(10, at);
    const end = nl < 0 ? buf.length : nl;
    onLine(buf.subarray(at, end), at, nl >= 0);
    if ((since += end - at) > YIELD_EVERY) { since = 0; await breathe(); }
    at = end + 1;
  }
}

// 这一段清理后的样子。cut = 从 buf 的哪个位置起不一样；fresh = 从那里起的新内容；half = 末尾半行的长度。
async function cleanChunk(buf, from) {
  const dead = new Map(), drop = new Map();
  let dropped = 0, half = 0;
  await eachLine(buf, from, (line, at, whole) => {
    const d = deadLine(line);
    if (d) {
      dead.set(at, d);
      if (!d.rest.length) { dropped++; if (d.o.uuid != null) drop.set(d.o.uuid, d.o.parentUuid ?? null); }
    }
    if (!whole && !lineObj(line)) half = line.length;
  });
  let cut = -1;
  const parts = [];
  if (dead.size) await eachLine(buf, from, (line, at, whole) => {
    const next = cleanLine(line, dead.get(at) || null, drop);
    if (cut < 0) { if (next === line) return; cut = at; }
    if (next) { parts.push(next); if (whole) parts.push(NL); }
  });
  return { touched: dead.size, dropped, half, cut, fresh: Buffer.concat(parts) };
}

function writeAll(fd, buf, pos) {
  for (let n = 0; n < buf.length;) {
    const wrote = fs.writeSync(fd, buf, n, buf.length - n, pos + n);
    if (!wrote) throw new Error('会话记录写入失败');
    n += wrote;
  }
}

// 整个函数同步。回 false = 文件已经不是读进来时的样子，什么都没改（或已改回去）。
function commit(fd, st, at, before, after) {
  const now = fs.fstatSync(fd);
  if (now.size !== st.size || now.mtimeMs !== st.mtimeMs) return false;
  const padded = Buffer.alloc(before.length, 10);
  after.copy(padded);
  let kept = false;
  try {
    writeAll(fd, padded, at);
    if (fs.fstatSync(fd).size === st.size) {
      fs.ftruncateSync(fd, at + after.length);
      kept = true;
    }
  } finally {
    if (!kept) writeAll(fd, before, at);
  }
  return kept;
}

/** first = 第一处死块所在行的起始位置。返回形状见 rewrite.mjs；null = 这一段不适合就地改，该走整份重写。 */
export async function rewriteTail(file, first, { signal } = {}) {
  const fh = await fsp.open(file, 'r+');
  try {
    for (let i = 0; i < TRIES; i++) {
      signal?.throwIfAborted();
      const st = await fh.stat();
      if (st.size <= first) return CHANGED;
      if (st.size - first > TAIL_MAX) return null;
      // 多读前一个字节：它是换行的话，LOOKBACK 处正好是行首
      const base = Math.max(0, first - LOOKBACK - 1);
      const buf = await readAt(fh, base, st.size - base);
      if (!buf) continue;
      const from = base ? buf.indexOf(10) + 1 : 0;
      if (base && !from) return CHANGED;
      const r = await cleanChunk(buf, from);
      if (!r.touched) return CHANGED;
      const before = buf.subarray(r.cut);
      if (r.fresh.length > before.length) return null;   // 重新序列化反而变长：就地写会越过原来的末尾，可能盖掉刚追加的内容
      if (await stillWriting(st.mtimeMs, r.half, signal)) continue;
      signal?.throwIfAborted();
      if (!commit(fh.fd, st, base + r.cut, before, r.fresh)) continue;
      const size = base + r.cut + r.fresh.length;
      return { ok: true, touched: r.touched, dropped: r.dropped, size, scanned: size - r.half };
    }
    return BUSY;
  } finally { await fh.close().catch(() => {}); }
}
