import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { markClean, scanStart } from './cache.mjs';
import { rewriteWithout } from './rewrite.mjs';
import { scanDeadThinking } from './scan.mjs';

/**
 * 续聊前删掉转录里已清空的思考块。返回 { ok:true, touched, dropped }（touched = 0 表示文件没动过）或
 * { ok:false, reason }：失败时文件内容不变，这一次照常续聊，下一次再清。signal 中止时尽快退出（reason: 'aborted'）。
 * 只在没有 CLI 正在写这份转录时调用。
 */
export async function sanitizeSessionThinking(file, { signal } = {}) {
  const fail = (reason) => {
    console.warn(`[sanitize] ${path.basename(file).slice(0, 8)} 思考块未清理：${reason}`);
    return { ok: false, reason };
  };
  try {
    signal?.throwIfAborted();
    const st = await fsp.stat(file).catch(() => null);
    if (!st) return { ok: false, reason: 'unreadable' };
    const start = await scanStart(file, st);
    if (start < 0) return { ok: true, touched: 0, dropped: 0 };
    const hits = await scanDeadThinking(file, start, st.size, { signal });
    if (!hits.touched) {
      await markClean(file, { size: st.size, mtimeMs: st.mtimeMs, scanned: hits.done });
      return { ok: true, touched: 0, dropped: 0 };
    }
    const r = await rewriteWithout(file, hits, { signal });
    if (!r.ok) return fail(r.reason);
    const { mtimeMs } = await fsp.stat(file);
    await markClean(file, { size: r.size, mtimeMs, scanned: r.scanned }).catch(() => {});
    return { ok: true, touched: r.touched, dropped: r.dropped };
  } catch (e) {
    if (signal?.aborted) return { ok: false, reason: 'aborted' };
    return fail(String((e && (e.code || e.message)) || e));   // 系统错误的 message 里带完整路径，只留错误码
  }
}
