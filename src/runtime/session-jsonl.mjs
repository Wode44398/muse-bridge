// transcript（jsonl）的分块读取：历史重建缓存（routes/sessions/history-cache.mjs）、会话信息面板的「输出内容」
// （session-outputs.mjs）、续聊前的清理（session-sanitize/）与回滚锚点共用。一份转录可以到几百 MB，整份读成字符串会把
// 事件循环卡住几秒到几十秒，超过 512MB 直接抛错，所以读会话转录一律走这里，不要 readFileSync。
// jsonl 只追加，增量读的几处都记住「消化到哪个字节」，文件变长只读新增的完整行；已消化部分末尾的几十个字节用来认
// 「是不是被改写过」（改写了就整份重来）。
import { promises as fsp } from 'node:fs';

const CHUNK = 1 << 20;
export const TAIL_BYTES = 64;

/**
 * [start, end) 按 1MB 一块读，一批一批交出行：{ lines: Buffer[], done, open }。done = 这批最后一行之后的位置；
 * lines 只在处理这一批期间有效，要留就自己拷一份。
 * 末尾没换行的那一截：本身已是一个完整的 JSON（文件最后一行没写换行）就照样算一行、位置推到 end（这一批的 open 为真）——
 * 之后文件再长，从这里读到的第一行是个空行，自然跳过；解析不了的半行（CLI 正在写）不算，留给下一次。
 * 跨块的行先攒片段、遇到换行才拼一次：每块都重拼的话，单行几十 MB（内嵌图片）时代价是平方级的。
 */
export async function* readJsonlBatches(file, start, end, { signal } = {}) {
  if (end <= start) return;
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(CHUNK, end - start));
    let pos = start, carry = [], carried = 0;
    while (pos < end) {
      signal?.throwIfAborted();
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, end - pos), pos);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      const lines = [];
      let s = 0, nl;
      while ((nl = chunk.indexOf(10, s)) >= 0) {
        const part = chunk.subarray(s, nl);
        if (carried) { carry.push(part); lines.push(Buffer.concat(carry)); carry = []; carried = 0; }
        else lines.push(part);
        s = nl + 1;
      }
      if (s < bytesRead) { carry.push(Buffer.from(chunk.subarray(s))); carried += bytesRead - s; }
      if (lines.length) yield { lines, done: pos + s, open: false };
      pos += bytesRead;
    }
    if (carried && pos >= end) {
      const last = Buffer.concat(carry);
      let whole = false;
      try { JSON.parse(lineStr(last)); whole = true; } catch {}
      if (whole) yield { lines: [last], done: end, open: true };
    }
  } finally { await fh.close().catch(() => {}); }
}

/**
 * [start, end) 里的完整行逐个交给 onLine(Buffer，只在回调里有效)，返回最后一个完整行之后的位置。
 * 块与块之间 await 读盘，自然让出事件循环；signal 中止时抛它的 reason。末尾半行的规则见 readJsonlBatches。
 */
export async function readJsonlLines(file, start, end, onLine, opts) {
  let done = start;
  for await (const batch of readJsonlBatches(file, start, end, opts)) {
    for (const line of batch.lines) onLine(line);
    done = batch.done;
  }
  return done;
}

/**
 * 从文件末尾往前逐行交给 onLine(Buffer，只在回调里有效)，回调返回 true 就停：找「最后一条……」用，读多少取决于它离末尾多远，
 * 与文件多大无关。末尾没换行的那一截与正读同规则。返回是不是回调叫停的；读到一半文件被截短就抛错。
 */
export async function readJsonlLinesBack(file, onLine, { chunk = 256 * 1024 } = {}) {
  const fh = await fsp.open(file, 'r');
  try {
    let pos = (await fh.stat()).size;
    if (!pos) return false;
    const buf = Buffer.allocUnsafe(Math.min(chunk, pos));
    let parts = [];    // 还没碰到行首的那一行，按读到的顺序攒（后面的片段在前）
    let tail = true;   // 还在文件最后一个换行之后
    const emit = (head) => {
      const line = parts.length ? Buffer.concat([head, ...parts.reverse()]) : head;
      parts = [];
      if (tail) {
        tail = false;
        try { JSON.parse(lineStr(line)); } catch { return false; }
      }
      return onLine(line) === true;
    };
    while (pos > 0) {
      const want = Math.min(buf.length, pos);
      pos -= want;
      for (let got = 0; got < want;) {
        const { bytesRead } = await fh.read(buf, got, want - got, pos + got);
        if (!bytesRead) throw new Error('文件在读取期间被截短');
        got += bytesRead;
      }
      let end = want, nl;
      while (end > 0 && (nl = buf.lastIndexOf(10, end - 1)) >= 0) {
        if (emit(buf.subarray(nl + 1, end))) return true;
        end = nl;
      }
      if (end > 0) parts.push(Buffer.from(buf.subarray(0, end)));
    }
    return emit(Buffer.alloc(0));
  } finally { await fh.close().catch(() => {}); }
}

/** 一行的文本（去掉 \r）。 */
export const lineStr = (b) => (b.length && b[b.length - 1] === 13 ? b.subarray(0, b.length - 1) : b).toString('utf8');
/** 一行解析成对象；不是合法 JSON 回 null。 */
export const lineObj = (b) => { try { return JSON.parse(lineStr(b)); } catch { return null; } };

/** off 之前的最后 TAIL_BYTES 个字节（续读前核对「已消化部分没被改写」）。 */
export async function readTail(file, off) {
  const len = Math.min(TAIL_BYTES, off);
  if (len <= 0) return Buffer.alloc(0);
  const fh = await fsp.open(file, 'r');
  try { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, off - len); return b.subarray(0, bytesRead); }
  finally { await fh.close().catch(() => {}); }
}
