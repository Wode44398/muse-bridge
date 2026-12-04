// 把文本文件的全文读出来塞进消息（开子会话的 files 参数，mcp/session-tools.mjs）。
// 只收文本；编码按 UTF-8 → UTF-16（带 BOM）→ GB18030 的顺序认——网上下的 txt（小说、旧文档）常是 GBK。
import { promises as fsp } from 'node:fs';
import path from 'node:path';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|tiff?|ico|pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|exe|dll)$/i;
const utf8 = new TextDecoder('utf-8', { fatal: true });
let gb = null;
try { gb = new TextDecoder('gb18030'); } catch { /* 没有完整 ICU 的 Node：只认 UTF-8 */ }

/** Buffer → 文本 | null（像二进制）。 */
export function decodeText(buf) {
  if (!buf || !buf.length) return '';
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) return null;
  try { return utf8.decode(buf).replace(/^﻿/, ''); } catch {}
  if (gb) { try { return gb.decode(buf); } catch {} }
  return null;
}

const WHY = { missing: '找不到', dir: '是文件夹', binary: '不是文本文件' };
const esc = (s) => String(s).replace(/"/g, '&quot;');

/**
 * 依次读 paths（绝对路径或相对 cwd），拼成一串 <document> 块。
 * fence(abs) → 不许读时返回原因（沙箱身份的路径围栏），否则 null。cap = 总字数上限。
 * → { text, used: [绝对路径], skipped: [{ path, why }], chars }
 */
export async function inlineTextFiles(paths, { cwd = '', cap = Infinity, fence = null } = {}) {
  const blocks = [], used = [], skipped = [];
  let chars = 0;
  for (const raw of paths || []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const p = path.resolve(cwd || '.', raw.trim());
    const denied = fence ? fence(p) : null;
    if (denied) { skipped.push({ path: p, why: denied }); continue; }
    let st;
    try { st = await fsp.stat(p); } catch { skipped.push({ path: p, why: WHY.missing }); continue; }
    if (st.isDirectory()) { skipped.push({ path: p, why: WHY.dir }); continue; }
    if (IMAGE_EXT.test(p)) { skipped.push({ path: p, why: WHY.binary }); continue; }
    const text = decodeText(await fsp.readFile(p));
    if (text == null) { skipped.push({ path: p, why: WHY.binary }); continue; }
    if (chars + text.length > cap) { skipped.push({ path: p, why: `加上它一共超过 ${cap} 字的上限` }); continue; }
    chars += text.length;
    used.push(p);
    blocks.push(`<document name="${esc(path.basename(p))}" path="${esc(p)}">\n${text.trim()}\n</document>`);
  }
  return { text: blocks.join('\n\n'), used, skipped, chars };
}
