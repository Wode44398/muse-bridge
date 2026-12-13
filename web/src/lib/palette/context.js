// 呼出那一刻带进来的上下文：页面上选中的一段文字，或剪贴板里的一个链接。
// 剪贴板只在浏览器已经给了读取权限时才读（桌面客户端里默认就有）：不为这个弹授权框。
const MAX = 2000;

/** 页面上此刻选中的文字（鼠标选区；触屏自绘的选区不进浏览器，这里拿不到）。 */
export function selectedText() {
  try {
    const s = String(window.getSelection?.()?.toString() || '').replace(/\s+/g, ' ').trim();
    return Array.from(s).length >= 4 ? s.slice(0, MAX) : '';
  } catch { return ''; }
}

const URL_RE = /^https?:\/\/[^\s]{4,2000}$/i;
/** 剪贴板里要是一个链接就回它；没权限、读不到、不是链接都回 ''。 */
export async function clipboardUrl() {
  try {
    if (!navigator.clipboard?.readText || !navigator.permissions?.query) return '';
    const p = await navigator.permissions.query({ name: 'clipboard-read' });
    if (p.state !== 'granted') return '';
    const s = String(await navigator.clipboard.readText() || '').trim();
    return URL_RE.test(s) ? s : '';
  } catch { return ''; }
}

export const hostOf = (url) => { try { return new URL(url).host; } catch { return url; } };

/** 呼出时取上下文：选中的文字优先；没有再看剪贴板。回 { kind: 'text', text } | { kind: 'url', url, host } | null */
export async function grabContext() {
  const text = selectedText();
  if (text) return { kind: 'text', text };
  const url = await clipboardUrl();
  return url ? { kind: 'url', url, host: hostOf(url) } : null;
}
