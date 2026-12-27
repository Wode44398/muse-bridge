// @ts-check
// 位置 { page, arg?, tab?, row? } 与字符串地址「页[:参数][#标签][@行]」互转。
// 跨窗口的通道（分屏格、快速提问小窗、深链）只收字符串，所以一出外壳就换成地址。
// 参数一律 encodeURIComponent：协作空间的键里可能有 : # / @ 和中文。

/** @typedef {import('../manifest/types').Loc} Loc */

const PAGE = /^[a-z][a-z0-9-]*(?:\/[a-z0-9-]+)+$/;
const ADDR = /^([^:#@]+)(?::([^#@]*))?(?:#([^@]*))?(?:@(.*))?$/s;

/** 落单的半个代理对会让 encodeURIComponent 抛错；这种键本来也读不出原样，换成替代符 @param {string} s */
const enc = (s) => encodeURIComponent(s.toWellFormed ? s.toWellFormed() : s);

/** @param {string} s @returns {boolean} */
export const isPageId = (s) => PAGE.test(s);

/** @param {Loc} loc @returns {string} */
export function formatLoc({ page, arg, tab, row }) {
  return page + (arg ? ':' + enc(String(arg)) : '') + (tab ? '#' + enc(tab) : '') + (row ? '@' + enc(row) : '');
}

/** 不是地址（旧分区名、乱写的）回 null @param {unknown} s @returns {Loc | null} */
export function parseLoc(s) {
  if (typeof s !== 'string') return null;
  const m = ADDR.exec(s);
  if (!m || !PAGE.test(m[1])) return null;
  try {
    /** @type {Loc} */
    const loc = { page: m[1] };
    if (m[2]) loc.arg = decodeURIComponent(m[2]);
    if (m[3]) loc.tab = decodeURIComponent(m[3]);
    if (m[4]) loc.row = decodeURIComponent(m[4]);
    return loc;
  } catch { return null; }   // 残缺的 %xx
}

/** openSettings() 收的几种写法统一成字符串：对象换成地址，空值和别的类型当没指定 @param {unknown} target @returns {string | null} */
export function toAddress(target) {
  if (typeof target === 'string') return target || null;
  const o = /** @type {any} */ (target);
  return o && typeof o === 'object' && typeof o.page === 'string' ? formatLoc(o) : null;
}

/** 同一页、同一个对象（不比标签和行） @param {Loc | undefined} a @param {Loc | undefined} b */
export const samePage = (a, b) => !!a && !!b && a.page === b.page && (a.arg || '') === (b.arg || '');
