// 逐行读 JSONL 转录：Claude 用量卡（code-stats.mjs）与设置 › 用量（usage-stats/）共用。
// 流式读、按块 await：几 GB 的转录不整读进内存，单块处理完就让出事件循环。
//
// \n、\r\n、单独的 \r 都是换行（\r\n 被分块切开也只算一次）；空行不回调；超长行整行丢弃；
// 不剥离 BOM（流按 UTF-8 解码，开头的 U+FEFF 会留在第一行里）。
import { createReadStream } from 'node:fs';
import zlib from 'node:zlib';

const MAX_LINE_UNITS = 16777216;         // 单行超过 16 Mi 个 UTF-16 码元整行丢弃
const LINE_BREAK = /[\r\n]/g;
const CR = 13;
const LF = 10;

// chunks：产出字符串块的异步可迭代对象
export async function forEachLineOf(chunks, onLine, onRemainder = onLine) {
  let line = '';
  let overflow = false;        // 当前行已超长：剩余部分丢到下一个换行为止
  let crAtChunkEnd = false;    // 上一块以 \r 收尾：本块开头的 \n 与它是同一次换行
  for await (const chunk of chunks) {
    if (!chunk.length) continue;
    let i = 0;
    if (crAtChunkEnd) {
      crAtChunkEnd = false;
      if (chunk.charCodeAt(0) === LF) i = 1;
    }
    while (i < chunk.length) {
      LINE_BREAK.lastIndex = i;
      const hit = LINE_BREAK.exec(chunk);
      const end = hit ? hit.index : chunk.length;
      if (!overflow) {
        if (line.length + (end - i) > MAX_LINE_UNITS) {
          overflow = true;
          line = '';
        } else {
          line += chunk.slice(i, end);
        }
      }
      if (!hit) break;
      if (!overflow && line) onLine(line);
      line = '';
      overflow = false;
      if (chunk.charCodeAt(end) === CR) {
        if (end + 1 === chunk.length) {
          crAtChunkEnd = true;
          i = end + 1;
        } else {
          i = chunk.charCodeAt(end + 1) === LF ? end + 2 : end + 1;
        }
      } else {
        i = end + 1;
      }
    }
  }
  if (!overflow && line) onRemainder(line);
}

export function forEachLine(file, onLine, { highWaterMark = 1 << 20 } = {}) {
  return forEachLineOf(createReadStream(file, { encoding: 'utf8', highWaterMark }), onLine);
}

// Codex 把旧的 rollout 压成 .jsonl.zst：边解压边读。Node 没有 zstd（22.15 之前）时抛错，由调用方当「这份读不了」。
export async function forEachLineZstd(file, onLine, { highWaterMark = 1 << 20 } = {}) {
  if (typeof zlib.createZstdDecompress !== 'function') throw new Error('zstd unsupported');
  const src = createReadStream(file, { highWaterMark });
  const unzip = zlib.createZstdDecompress();
  src.on('error', (e) => unzip.destroy(e));
  src.pipe(unzip);
  unzip.setEncoding('utf8');
  try {
    await forEachLineOf(unzip, onLine);
  } finally {
    src.destroy();
    unzip.destroy();
  }
}
