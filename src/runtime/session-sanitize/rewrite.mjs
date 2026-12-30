import { promises as fsp } from 'node:fs';
import { rewriteTail, TAIL_MAX } from './rewrite-tail.mjs';
import { rewriteCopy } from './rewrite-copy.mjs';

/**
 * 按扫描结果改写。死块几乎总在上次清理之后新追加的那一段，所以常态是只改末尾；离末尾太远（多半是首次清理的旧会话）
 * 才整份重写到临时文件再换上去。返回 { ok:true, touched, dropped, size, scanned } 或 { ok:false, reason }：
 * size = 已确认干净时的文件大小，scanned = 其中最后一个完整行之后的位置。
 */
export async function rewriteWithout(file, hits, opts) {
  const { size } = await fsp.stat(file);
  const done = size - hits.first <= TAIL_MAX ? await rewriteTail(file, hits.first, opts) : null;
  return done || rewriteCopy(file, hits, opts);
}
