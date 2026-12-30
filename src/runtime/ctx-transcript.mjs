// 会话的上下文填充，从会话记录里还原。用量只在轮里记、粗填充只在内存里：早于这项记录的会话，服务端一重启就什么都没有了，
// 用量弹层里既没有占用条也没有压缩点滑块。记录末尾最近一次主对话调用的 usage 就是当时占了多少。
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { nativeWindow, windowKnown } from './ctx-usage.mjs';

const TAIL = 1024 * 1024;
const seen = new Map();   // 文件 → { sig, row }

const sum = (u) => ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((n, k) => n + (Number(u?.[k]) || 0), 0);

/** 记录末尾的若干行（从后往前找）→ { used, model, at } | null。最后一次是压缩的，按压缩后剩下的算。 */
export function fillOf(lines) {
  let after = 0, at = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i];
    if (!s.includes('"usage"') && !s.includes('compact_boundary')) continue;
    let r;
    try { r = JSON.parse(s); } catch { continue; }   // 截在半行上的那一条
    if (r.isSidechain) continue;
    const ts = Date.parse(r.timestamp) || 0;
    if (r.type === 'system' && r.subtype === 'compact_boundary' && !after) { after = Number(r.compactMetadata?.postTokens) || 0; at = ts; continue; }
    const model = r.type === 'assistant' ? String(r.message?.model || '') : '', used = sum(r.message?.usage);
    if (!used || !model || model === '<synthetic>') continue;
    return { used: after || used, model, at: at || ts };
  }
  return null;
}

/** → { used, total, pct, sessionId, at } | null；窗口多大说不准的型号不给。 */
export function contextFromTranscript(file, sessionId) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const st = fstatSync(fd), sig = st.size + ':' + st.mtimeMs, old = seen.get(file);
    if (old?.sig === sig) return old.row;
    const len = Math.min(TAIL, st.size), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, st.size - len);
    const hit = fillOf(buf.toString('utf8').split('\n'));
    const total = hit && windowKnown(hit.model) ? nativeWindow(hit.model) : 0;
    const row = total ? { used: hit.used, total, pct: Math.min(100, Math.round(hit.used / total * 100)), sessionId, at: hit.at } : null;
    seen.delete(file);
    seen.set(file, { sig, row });
    if (seen.size > 200) seen.delete(seen.keys().next().value);
    return row;
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
