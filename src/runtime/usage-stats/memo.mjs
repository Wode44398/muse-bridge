// 单文件汇总的持久缓存：(来源, 路径) → { m: mtime 毫秒, s: 字节数, sum }，落盘到 <ctx.dataDir>/usage-stats-cache.json。
// mtime 与大小都没变的文件不重读，重启后接着用（Claude 转录几 GB，首扫十几秒，之后只读新增或变动的那几个）。
// 键里带解析器版本：哪家的解析口径改了只让那一家重扫。缓存坏了 / 读不了一律从空开始，写不下去就只活在内存里。
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MEMO_NAME = 'usage-stats-cache.json';
const MEMO_VERSION = 1;

const memos = new Map();    // 缓存文件路径（没有 dataDir 时为 ''）→ memo

export function openMemo(dataDir) {
  const file = dataDir ? path.join(dataDir, MEMO_NAME) : '';
  let memo = memos.get(file);
  if (memo) return memo;
  memo = { file, entries: new Map(), dirty: false, ready: null };
  memo.ready = file ? loadMemo(memo) : Promise.resolve();
  memos.set(file, memo);
  return memo;
}

async function loadMemo(memo) {
  try {
    const saved = JSON.parse(await readFile(memo.file, 'utf8'));
    if (!saved || saved.v !== MEMO_VERSION || !saved.files || typeof saved.files !== 'object') return;
    for (const [k, e] of Object.entries(saved.files)) {
      if (e && typeof e === 'object' && typeof e.m === 'number' && typeof e.s === 'number') memo.entries.set(k, e);
    }
  } catch {
    // 不存在或损坏：从空开始
  }
}

export const memoKey = (source, file) => source + '|' + file;

export function memoGet(memo, key, st) {
  const e = memo.entries.get(key);
  return e && e.m === st.mtimeMs && e.s === st.size ? e : null;
}

export function memoPut(memo, key, st, sum) {
  memo.entries.set(key, { m: st.mtimeMs, s: st.size, sum });
  memo.dirty = true;
}

// 这一轮某个来源没再见到的文件（删了、挪出窗口了、解析器换了版本）清掉；prefix = '<来源>|'
export function memoPrune(memo, prefix, seen) {
  for (const k of memo.entries.keys()) {
    if (k.startsWith(prefix) && !seen.has(k)) { memo.entries.delete(k); memo.dirty = true; }
  }
}

export async function saveMemo(memo) {
  if (!memo.dirty || !memo.file) return;
  memo.dirty = false;
  const tmp = memo.file + '.tmp';
  try {
    await mkdir(path.dirname(memo.file), { recursive: true });
    await writeFile(tmp, JSON.stringify({ v: MEMO_VERSION, files: Object.fromEntries(memo.entries) }));
    await rename(tmp, memo.file);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export function _resetMemosForTest() { memos.clear(); }
