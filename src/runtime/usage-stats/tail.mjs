// 用上次完整行的字节位置续读。保留首尾校验值可识别原地重写、回退和换号后换成较短的副本。
// 只在首扫、压缩文件或检查点失效时从头解析。末尾的半行留给下一次，不能把聊天片段写入游标。
import { open } from 'node:fs/promises';
import { forEachLineOf } from '../jsonl-lines.mjs';
import { hash } from './ledger.mjs';

async function edge(fd, end) {
  const len = Math.min(256, end);
  const buf = Buffer.alloc(2 * len);
  for (const [off, pos] of [[0, 0], [len, end - len]]) {
    const r = await fd.read(buf, off, len, pos);
    if (r.bytesRead !== len) throw new Error('统计期间记录已被截短');
  }
  return hash(buf);
}

export async function readTail(file, state, onLine) {
  const { start, end, fd } = state;
  if (end <= start) return;
  const stream = fd.createReadStream({ start, end: end - 1, autoClose: false, highWaterMark: 1 << 20 });
  let bytes = 0, last = start;
  async function* chunks() {
    const decoder = new TextDecoder();
    for await (const buf of stream) {
      const i = Math.max(buf.lastIndexOf(10), buf.lastIndexOf(13));
      if (i >= 0) last = start + bytes + i + 1;
      bytes += buf.length;
      yield decoder.decode(buf, { stream: true });
    }
    yield decoder.decode();
  }
  await forEachLineOf(chunks(), onLine, line => {
    try { JSON.parse(line); } catch { return; }
    onLine(line);
    last = end;
  });
  if (bytes !== end - start) throw new Error('统计期间记录已被截短');
  state.offset = last;
}

export async function parseRecord(src, cand, cursor) {
  const { file, st } = cand;
  if (!file.endsWith('.jsonl')) return { sum: await src.summarize(file, cand), bytes: st.size };
  const fd = await open(file, 'r');
  try {
    const end = st.size;
    const resume = cursor?.offset > 0 && cursor.offset <= end && cursor.edge === await edge(fd, cursor.offset);
    const start = resume ? cursor.offset : 0;
    const state = { fd, start, end, offset: start, data: resume ? cursor.data : {} };
    const sum = await src.summarize(file, cand, state);
    const mark = await edge(fd, state.offset);
    return { sum, bytes: end - start, cursor: { edge: mark, offset: state.offset, data: state.data } };
  } finally { await fd.close(); }
}
