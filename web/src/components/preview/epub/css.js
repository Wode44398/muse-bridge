// 书自带样式的筛选：正文画在影子根里，样式漏不出去；但书的 CSS 是外来内容，只放行排版类属性。
//   · 定位、背景图、动画、字体文件一概不要（盖住界面、外连、改全局字体）；
//   · 颜色单独成一份：亮色主题照书来，暗色主题不用（书是按白纸配的色，搬到暗纸上会看不见）。
// 解析交给浏览器的 CSSOM，不自己切字符串；开头的 @import 例外（构造出来的样式表不认它），由 splitImports 取走。

const MAX_CSS = 2 * 1024 * 1024;   // 一份样式的原文、筛出来的结果各自的长度上限（真书没有超过几百 KB 的）

const LAYOUT = new Set(('display float clear box-sizing vertical-align text-align text-align-last text-indent text-transform text-decoration-line '
  + 'text-decoration-style letter-spacing word-spacing white-space white-space-collapse text-wrap-mode word-break line-break hyphens font-family font-size font-style '
  + 'font-weight font-variant-caps font-variant-numeric font-variant-position line-height width height min-width max-width min-height max-height margin-top margin-right '
  + 'margin-bottom margin-left padding-top padding-right padding-bottom padding-left list-style-type list-style-position border-collapse border-spacing caption-side '
  + 'empty-cells table-layout border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style '
  + 'border-left-style border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius text-emphasis-style ruby-position '
  + 'column-count column-width column-gap '
  // 内嵌 SVG 插图的画法（只画在自己那块画布里；引用别的文件一样不放行）
  + 'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin stop-color stop-opacity opacity text-anchor').split(' '));
const COLOR = new Set('color background-color border-top-color border-right-color border-bottom-color border-left-color text-decoration-color text-emphasis-color'.split(' '));

// 不放行的值：带地址的（指向本页的 url(#…) 除外，SVG 插图的渐变填充靠它）；以及 var() 这类要等渲染时才代入的——浏览器把它们按原文留着，
// 没闭合的引号、括号会跟着拼进结果，把后面的规则搅乱（书自己的变量本来也没放行，留着没有用）
const BAD_VALUE = /\\|(?:src|image|image-set|cross-fade|element|paint|var|env|attr|if|inherit|--[\w-]+)\(|url\((?!["'\s]*#)/i;

/** 从一份声明里挑出放行的属性 → [排版, 颜色] 两段 CSS 文本 */
export function pickDecls(style) {
  let layout = '', color = '';
  for (let i = 0; i < style.length; i++) {
    const p = style[i];
    const kind = LAYOUT.has(p) ? 1 : COLOR.has(p) ? 2 : 0;
    if (!kind) continue;
    let v = style.getPropertyValue(p);
    if (!v || BAD_VALUE.test(v)) continue;
    // 书里点名的字体多半没装：末尾补上界面字体，免得掉回浏览器的缺省宋体 / Times
    if (p === 'font-family' && !/^(inherit|initial|unset|revert)/.test(v)) v += ', var(--ep-font)';
    const d = `${p}:${v}${style.getPropertyPriority(p) ? '!important' : ''};`;
    if (kind === 1) layout += d; else color += d;
  }
  return [layout, color];
}

function walk(rules, out, room) {
  for (const r of rules) {
    if (room.left <= 0) break;
    if (typeof CSSMediaRule !== 'undefined' && r instanceof CSSMediaRule) {
      const cond = r.media.mediaText;
      if (OTHER_MEDIA.test(cond)) continue;
      const sub = { layout: '', color: '' };
      walk(r.cssRules, sub, room);
      if (sub.layout) out.layout += `@media ${cond}{${sub.layout}}`;
      if (sub.color) out.color += `@media ${cond}{${sub.color}}`;
    } else if (r.selectorText && r.style) {
      if (/:host|::part|::slotted/i.test(r.selectorText)) continue;
      const [l, c] = pickDecls(r.style);
      if (l) out.layout += `${r.selectorText}{${l}}`;
      if (c) out.color += `${r.selectorText}{${c}}`;
      room.left -= l.length + c.length + (l || c ? r.selectorText.length : 0);
    }
  }
  return out;
}

const OTHER_MEDIA = /\bprint\b|\bamzn-/i;   // 只给打印、只给 Kindle 的

/** 跳过空白、注释和 <!-- -->。没闭合的注释一直吞到末尾（和浏览器一致） */
function skip(s, i) {
  for (;;) {
    while (i < s.length && s.charCodeAt(i) <= 32) i++;
    if (s.startsWith('/*', i)) { const e = s.indexOf('*/', i + 2); if (e < 0) return s.length; i = e + 2; }
    else if (s.startsWith('<!--', i)) i += 4;
    else if (s.startsWith('-->', i)) i += 3;
    else return i;
  }
}

/**
 * 样式表开头的 @import（按规范只有开头的才算数）→ 地址列表 + 剩下的原文。
 * 一条一条往前走、不回头：书是外来文件，整篇跑正则会被构造出来的内容拖成平方级。
 */
export function splitImports(s) {
  const imports = [];
  const stmt = /@(?:charset\s+["'][^"';]*["']\s*;|import\s*(?:url\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^"'()\s]+))\s*\)|"([^"\n]*)"|'([^'\n]*)')([^;]*);?)/iy;
  for (let i = 0; ;) {
    i = skip(s, i);
    stmt.lastIndex = i;
    const m = stmt.exec(s);
    if (!m) return { imports, rest: s.slice(i) };
    i = stmt.lastIndex;
    const href = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (href && !OTHER_MEDIA.test(m[6])) imports.push(href);
  }
}

/**
 * @param {string} text  样式表原文
 * @param {(href: string) => ({ layout: string, color: string } | null)} [load]  取 @import 指向的那份（返回筛选好的 { layout, color }，取不到返回 null）
 * @returns {{ layout: string, color: string }}
 */
export function filterCss(text, load = () => null) {
  const out = { layout: '', color: '' };
  const { imports, rest } = splitImports(String(text || '').slice(0, MAX_CSS));
  for (const href of imports) {
    const sub = load(href);
    if (sub && out.layout.length + out.color.length + sub.layout.length + sub.color.length > MAX_CSS) break;
    if (sub) { out.layout += sub.layout; out.color += sub.color; }
  }
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rest);
    walk(sheet.cssRules, out, { left: MAX_CSS });
  } catch {}
  return out;
}
