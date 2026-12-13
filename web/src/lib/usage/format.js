// 用量页写数字和日期的几样小工具。日期按界面语言（中文「11月12日 周四」，英文「Nov 12 Thu」）。
import { isEn, locale } from '../i18n.js';

const trim = (s) => s.replace(/\.0+$|(\.\d*[1-9])0+$/, '$1');

/** 紧凑写法，三位有效数字：34.8B / 3.48B / 348M / 34.8K / 3,480 */
export function compact(n) {
  if (!isFinite(n) || n <= 0) return '0';
  for (const [u, s] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (n >= u * 10 || (u > 1e3 && n >= u)) { const v = n / u; return trim(v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + s; }
  }
  return Math.round(n).toLocaleString('en-US');
}
export const full = (n) => Math.round(n || 0).toLocaleString('en-US');
export const pct = (x) => (!(x > 0) ? '0%' : x < 0.001 ? '<0.1%' : x < 0.1 ? trim((x * 100).toFixed(1)) + '%' : Math.round(x * 100) + '%');

let mdFmt = null, mFmt = null, wdFmt = null, fmtLang = '';
function fmts() {
  const l = locale();
  if (l !== fmtLang) {
    fmtLang = l;
    // 中文：带日的用 long（numeric 会写成「11/12」，long 才是「11月12日」）；只有月份时反过来，long 是「十一月」，numeric 才是「11月」
    mdFmt = new Intl.DateTimeFormat(l, { month: isEn() ? 'short' : 'long', day: 'numeric' });
    mFmt = new Intl.DateTimeFormat(l, { month: isEn() ? 'short' : 'numeric' });
    wdFmt = new Intl.DateTimeFormat(l, { weekday: 'short' });
  }
  return { mdFmt, mFmt, wdFmt };
}
/** 11月12日 / Nov 12 */
export const monthDay = (date) => fmts().mdFmt.format(date);
/** 11月 / Nov */
export const monthName = (date) => fmts().mFmt.format(date);
/** 周四 / Thu */
export const weekday = (date) => fmts().wdFmt.format(date);
let rowFmt = null, rowLang = '';
/** 星期几的行标（周一排第一）：一 二 … 日 / M T W … */
export function weekRowLabels() {
  const l = locale();
  if (l !== rowLang) { rowLang = l; rowFmt = new Intl.DateTimeFormat(l, { weekday: 'narrow' }); }
  // 2024-01-01 是周一
  return Array.from({ length: 7 }, (_, i) => rowFmt.format(new Date(2024, 0, 1 + i)));
}
export const hh = (h) => String(((h % 24) + 24) % 24).padStart(2, '0') + ':00';
