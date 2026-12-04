// 复制文字到剪贴板（各处「复制」按钮共用）。
// navigator.clipboard 只在安全来源里有（HTTPS、localhost）：用局域网 http://<服务端IP>:8787 打开网页端或桌面客户端时
// 它是 undefined，只调它就会一律「复制失败」（GitHub bridge#6）。所以先试它，不在或被拒就退回隐藏 textarea +
// execCommand('copy')——这条在 http 页面里照样能用。返回是否复制成功，调用方据此提示「已复制 / 复制失败」。
export async function copyText(text) {
  const s = String(text ?? '');
  if (!s) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch {}
  return copyTextLegacy(s);
}

// 老办法：放一个看不见的 textarea、选中、execCommand('copy')。要在点击的那一下里调用（浏览器只认用户手势）。
export function copyTextLegacy(text) {
  if (typeof document === 'undefined' || !document.body) return false;
  const s = String(text ?? '');
  const ta = document.createElement('textarea');
  ta.value = s;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, s.length);   // iOS Safari 只认 setSelectionRange
    ok = document.execCommand('copy');
  } catch {}
  ta.remove();
  return ok;
}
