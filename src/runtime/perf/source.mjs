// 性能监控报告里的代码位置（app-main-Ab12.js 第 N 个字符）→ 那一处的一小段产物代码，拿它去源码里一搜就知道是谁。
// 产物随 App 打包，每版的文件名都不同，所以按记录里的版本号打开当时那一版 apk 来取；那一版已经清掉就给不出。
import path from 'node:path';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { DATA_ROOT, PROGRAM_ROOT } from '../paths.mjs';

/** 只读 zip 里的一个文件（按文件名找，不看目录）。认不出、没有回 null */
export function readZipEntry(file, base) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return null; }
  try {
    const size = fstatSync(fd).size;
    const grab = (at, len) => { const b = Buffer.alloc(len); const n = readSync(fd, b, 0, len, at); return b.subarray(0, n); };
    const tail = grab(Math.max(0, size - 66_000), Math.min(size, 66_000));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) return null;
    const dir = grab(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
    for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50;) {
      const nameLen = dir.readUInt16LE(p + 28), name = dir.toString('utf8', p + 46, p + 46 + nameLen);
      if (name.slice(name.lastIndexOf('/') + 1) === base) {
        const method = dir.readUInt16LE(p + 10), packed = dir.readUInt32LE(p + 20), at = dir.readUInt32LE(p + 42);
        const head = grab(at, 30);
        const data = grab(at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), packed);
        return method === 8 ? inflateRawSync(data) : method === 0 ? data : null;
      }
      p += 46 + nameLen + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
    }
    return null;
  } catch { return null; } finally { closeSync(fd); }
}

/** 一次分析用一份：同一个文件只解一遍 @param {{ dirs?: string[] }} [o] */
export function createSource({ dirs = [PROGRAM_ROOT, path.join(DATA_ROOT, 'app')] } = {}) {
  const texts = new Map();
  function text(app, file) {
    const key = `${app}/${file}`;
    if (!texts.has(key)) {
      const apk = Number.isInteger(app) && /^[\w.-]+\.(m?js|html)$/.test(file) ? dirs.map((d) => path.join(d, `ClaudeBridge-offline-${app}.apk`)).find((f) => existsSync(f)) : null;
      texts.set(key, (apk && readZipEntry(apk, file)?.toString('utf8')) || '');
    }
    return texts.get(key);
  }
  return {
    /** where：'文件:字符位置'（长帧给的）或 '文件:行:列'（调用栈给的） */
    codeAt(app, where) {
      const m = /^([^:]+):(-?\d+)(?::(\d+))?$/.exec(String(where || ''));
      if (!m || Number(m[2]) < 0) return '';
      const s = text(app, m[1]);
      if (!s) return '';
      let at = Number(m[2]);
      if (m[3]) {
        let line = 1, from = 0;
        while (line < at) { const n = s.indexOf('\n', from); if (n < 0) return ''; from = n + 1; line++; }
        at = from + Number(m[3]) - 1;
      }
      return s.slice(Math.max(0, at - 40), at + 160).replace(/\s+/g, ' ').trim();
    },
  };
}
