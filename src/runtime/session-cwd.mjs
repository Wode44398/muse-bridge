// 会话的起始 cwd 与「同一个 transcript 目录对应多个项目」时的归属裁决。
//
// Claude Code 的目录键 = 绝对路径里非 [a-zA-Z0-9] 一律换成 '-'（paths.mjs sessionsDir），所以两个同级、
// 同字数的纯中文文件夹会算出同一个键、共用一个 transcript 目录。按「文件落在哪个目录」反推项目在这种情况下
// 必然把一边的会话全归到另一边（续聊的 cwd 也跟着跑错目录）。目录键是由会话启动时的 cwd 算出来的，所以
// 归属看 transcript 里记的【第一个】cwd。
//
// 只在碰撞的目录里才读文件；jsonl 只追加，第一个 cwd 写下就不会再变，按文件路径缓存，读一次就够。
import path from 'node:path';
import { openSync, readSync, closeSync, promises as fsp } from 'node:fs';
import { sessionsDir } from './paths.mjs';

const CHUNK = 64 * 1024;
// 第一行就是一条超长消息（贴了大图）时 cwd 可能在很靠后的位置，再往后读也只读到这里
const MAX_BYTES = 1024 * 1024;
const CACHE_MAX = 20000;

const fold = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const cache = new Map();   // fold(file) -> cwd（只记读到了的；还没写出 cwd 的新文件下次再读）

// 已读到的文本 → 第一个顶层 cwd；done=true 表示已到文件尾或读够了
function scan(text, done) {
  const end = done ? text.length : text.lastIndexOf('\n');
  if (end > 0) {
    for (const line of text.slice(0, end).split('\n')) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd;
    }
  }
  if (!done) return undefined;
  // 读够了还没有完整的一行：Claude Code 每行的 cwd 字段排在 message 前面，从截断的行首里抠
  const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text);
  if (m) { try { const v = JSON.parse(m[1]); if (v) return v; } catch {} }
  return null;
}

function remember(file, cwd) {
  if (!cwd) return cwd || null;
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(fold(file), cwd);
  return cwd;
}

/** transcript 里记的第一个 cwd（同步）；读不到 → null。 */
export function sessionStartCwd(file) {
  const k = fold(file);
  if (cache.has(k)) return cache.get(k);
  let fd;
  try {
    fd = openSync(file, 'r');
    const parts = [];
    let pos = 0;
    for (;;) {
      const buf = Buffer.alloc(CHUNK);
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (n > 0) { parts.push(buf.subarray(0, n)); pos += n; }
      const done = n < CHUNK || pos >= MAX_BYTES;
      const r = scan(Buffer.concat(parts).toString('utf8'), done);
      if (r !== undefined) return remember(file, r);
    }
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}

/** 同上，异步（会话列表的扫盘走这个，不占主线程）。 */
export async function sessionStartCwdAsync(file) {
  const k = fold(file);
  if (cache.has(k)) return cache.get(k);
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const parts = [];
    let pos = 0;
    for (;;) {
      const buf = Buffer.alloc(CHUNK);
      const { bytesRead: n } = await fh.read(buf, 0, CHUNK, pos);
      if (n > 0) { parts.push(buf.subarray(0, n)); pos += n; }
      const done = n < CHUNK || pos >= MAX_BYTES;
      const r = scan(Buffer.concat(parts).toString('utf8'), done);
      if (r !== undefined) return remember(file, r);
    }
  } catch { return null; } finally { try { await fh?.close(); } catch {} }
}

/** 候选（带 path 的项目或 scope，按优先顺序）里挑 path 与 cwd 相同的那个；没有就退回第一个。 */
export function pickByCwd(cands, cwd, pathOf = (c) => c.path) {
  if (cwd) {
    const want = fold(cwd);
    for (const c of cands) { try { if (fold(pathOf(c)) === want) return c; } catch {} }
  }
  return cands[0];
}

/** transcript 目录的比较键（Windows 上大小写不敏感）。 */
export function dirKey(cwd, configDir) {
  const dir = sessionsDir(cwd, configDir);
  return process.platform === 'win32' ? dir.toLowerCase() : dir;
}
