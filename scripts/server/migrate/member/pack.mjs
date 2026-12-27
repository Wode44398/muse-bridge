// 认导出包：包头就是第一个条目，不用解开整个包。
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';

export const problem = (code, message) => Object.assign(new Error(message), { code });
export const PACK_NAME = /^bridge-member-[\w.-]{1,120}\.tar\.gz$/;

export async function peek(file) {
  const bad = () => problem('INVALID_PACK', '不是可识别的成员导出包');
  let buf = Buffer.alloc(0), size = -1;
  const src = createReadStream(file, { end: 1024 * 1024 }), gz = src.pipe(createGunzip());
  src.on('error', e => gz.destroy(e));
  try {
    for await (const b of gz) {
      buf = Buffer.concat([buf, b]);
      if (size < 0 && buf.length >= 512) { if (buf.toString('latin1', 0, 100).replace(/\0.*/s, '') !== 'move-in/package.json') throw bad(); size = parseInt(buf.toString('latin1', 124, 135), 8); if (!(size > 0 && size < 64 * 1024)) throw bad(); }
      if (size > 0 && buf.length >= 512 + size) break;
    }
  } catch (e) { if (e.code === 'ENOENT') throw problem('INVALID_PACK', '没有找到这个导出包'); if (['EACCES', 'EPERM'].includes(e.code)) throw problem('INVALID_PACK', '当前系统账号读不了这个导出包，请先改它的属主或权限'); if (!(size > 0 && buf.length >= 512 + size)) throw bad(); } finally { src.destroy(); gz.destroy(); }
  let v; try { v = JSON.parse(buf.toString('utf8', 512, 512 + size)); } catch { throw bad(); }
  if (v?.format !== 1 || !/^[0-9a-f]{32}$/.test(v.source || '') || !Number.isSafeInteger(v.files) || !Number.isSafeInteger(v.bytes) || !v.counts || typeof v.account?.name !== 'string' || typeof v.account.id !== 'string' || typeof v.target?.kind !== 'string') throw bad();
  return v;
}
