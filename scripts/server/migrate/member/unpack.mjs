// 解开导出包。只认自己打出来的那种：普通文件加 pax 长名。链接、设备、跳出目录的路径一律拒绝，已有的文件不覆盖。
import { closeSync, createReadStream, mkdirSync, openSync, utimesSync, writeSync } from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { problem } from './pack.mjs';

export async function unpack(file, to) {
  const bad = why => problem('ARCHIVE_BROKEN', '导出包不完整或已损坏（' + why + '），未导入');
  let buf = Buffer.alloc(0), left = 0, pad = 0, fd = null, now = null, ext = null, extras = {}, ended = false; const made = new Set();
  const src = createReadStream(file), gz = src.pipe(createGunzip()); src.on('error', e => gz.destroy(e));
  const close = () => { if (fd === null) return; closeSync(fd); fd = null; utimesSync(now.file, now.at, now.at); };
  function open(h) {
    for (let sum = 0, i = 0; i <= 512; i++) { if (i === 512) { if (sum !== parseInt(h.toString('latin1', 148, 154), 8)) throw bad('校验和不对'); break; } sum += i >= 148 && i < 156 ? 32 : h[i]; }
    const type = String.fromCharCode(h[156]), size = extras.size ? Number(extras.size) : parseInt(h.toString('latin1', 124, 135), 8);
    if (!Number.isSafeInteger(size) || size < 0) throw bad('大小不对');
    left = size; pad = (512 - (size % 512)) % 512;
    if (type === 'x') { if (size > 1024 * 1024) throw bad('扩展头过长'); ext = []; return; }
    if (type !== '0') throw bad('有链接或特殊文件');
    const name = extras.path || h.toString('latin1', 0, 100).replace(/\0.*/s, ''); extras = {};
    const parts = name.split('/'); if (parts.some(s => !s || s === '.' || s === '..' || /[\0\\]/.test(s))) throw bad('路径不合要求');
    const out = path.join(to, ...parts), dir = path.dirname(out); if (!made.has(dir)) { mkdirSync(dir, { recursive: true, mode: 0o700 }); made.add(dir); }
    now = { file: out, at: parseInt(h.toString('latin1', 136, 147), 8) || 0 }; fd = openSync(out, 'wx', parseInt(h.toString('latin1', 100, 107), 8) & 0o100 ? 0o700 : 0o600);
  }
  function finish() {
    if (ext) { const b = Buffer.concat(ext); ext = null; for (let at = 0; at < b.length;) { const sp = b.indexOf(32, at), n = Number(b.toString('latin1', at, sp)); if (!(n > 0) || at + n > b.length) throw bad('扩展头不对'); const [k, ...v] = b.toString('utf8', sp + 1, at + n - 1).split('='); extras[k] = v.join('='); at += n; } } else close();
  }
  try {
    for await (const chunk of gz) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      let at = 0;
      while (at < buf.length && !ended) {
        if (left) { const n = Math.min(left, buf.length - at), part = buf.subarray(at, at + n); if (ext) ext.push(Buffer.from(part)); else for (let w = 0; w < n;) w += writeSync(fd, part, w, n - w); at += n; left -= n; if (!left) finish(); continue; }
        if (pad) { const n = Math.min(pad, buf.length - at); at += n; pad -= n; continue; }
        if (buf.length - at < 512) break;
        const h = buf.subarray(at, at + 512); at += 512;
        if (!h[0]) { ended = true; break; }
        open(h); if (!left) finish();
      }
      if (ended) break;   // 结尾之后不管还有什么都不看
      buf = buf.subarray(at);
    }
  } catch (e) { throw /^Z_/.test(e.code || '') ? bad('压缩数据不对') : e; } finally { if (fd !== null) closeSync(fd); src.destroy(); }
  if (!ended || left) throw bad('文件不完整');
}
