// 一章 XHTML → 可以放进影子根的 <body>：解析、清洗、改写地址。
//   · 图片地址换成 data-ep-src（包内路径），挂上页面时再换 blob——清洗过程中不会向服务器发请求；
//   · 章间链接换成 data-ep-to（「阅读顺序#锚点」），点击由查看器跳转；外链原样保留；包外图片不加载；
//   · 脚本、表单、音视频、内嵌框架一律去掉；行内样式按 css.js 的放行表筛一遍。
// 改写和筛查都写在 DOMPurify 的钩子里，也就是最后一次解析之后的节点上：先改好再交给它重新解析的话，
// 两次解析的结果可以被构造得不一样（大写标签名、<xmp> 里转义过的标签……），改写就被绕过去了。
import { resolveHref } from './book.js';
import { filterCss, pickDecls } from './css.js';

const XML_ENTITY = /^(amp|lt|gt|quot|apos)$/;
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
const PURIFY = {
  RETURN_DOM_FRAGMENT: true,
  SANITIZE_DOM: false,      // 影子根里的 id 不会成为 window / document 的属性，锚点名不必丢
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'option', 'audio', 'video', 'source', 'track', 'picture', 'dialog', 'template', 'feimage'],
  FORBID_ATTR: ['srcset', 'background', 'bgcolor', 'color', 'poster', 'usemap', 'popover', 'popovertarget', 'autofocus', 'contenteditable', 'target'],
};
const byName = (root, name) => [...root.getElementsByTagNameNS('*', name)];

let decoder = null;
const named = new Map();
function namedEntity(all, name) {
  if (XML_ENTITY.test(name)) return all;
  let v = named.get(name);
  if (v == null) {
    decoder ||= document.implementation.createHTMLDocument('').createElement('textarea');
    decoder.innerHTML = all;
    v = decoder.value === all ? `&amp;${name};` : decoder.value;
    if (named.size < 500) named.set(name, v);
  }
  return v;
}

/** 去掉正文前面的 DOCTYPE（连同 [ ] 里的内部子集） */
export function dropDoctype(s) {
  const m = /<!doctype|<[a-z]/i.exec(s);
  if (!m || m[0].length < 9) return s;
  const from = m.index + 9, gt = s.indexOf('>', from), sub = s.indexOf('[', from);
  if (gt < 0) return s;
  if (sub < 0 || sub > gt) return s.slice(0, m.index) + s.slice(gt + 1);
  const close = /\]\s*>/g;
  close.lastIndex = sub;
  return close.exec(s) ? s.slice(0, m.index) + s.slice(close.lastIndex) : s;
}

/** XHTML 优先按 XML 解析（自闭合的 <a id="x"/> 只有这样才对）；写坏了的退回 HTML 解析 */
function parse(src) {
  const text = dropDoctype(src);
  const doc = new DOMParser().parseFromString(text.replace(/&([a-z][a-z0-9]*);/gi, namedEntity).trimStart(), 'application/xhtml+xml');
  if (!doc.getElementsByTagName('parsererror').length && byName(doc, 'body').length) return doc;
  const html = text.replace(/^\s*<\?xml[^>]*>/i, '').replace(/<([a-z][\w:-]*)((?:\s[^<>]*?)?)\/>/gi, (all, tag, rest) => (VOID.test(tag) ? all : `<${tag}${rest}></${tag}>`));
  return new DOMParser().parseFromString(html, 'text/html');
}

const DATA_IMAGE = /^data:image\//i;
const TEXT_ATTR = /^(?:data-|aria-|(?:id|class|title|alt|name|style)$)/;
// 表现属性（fill、mask、filter……）的值按 CSS 解析：带地址的函数、能拼出函数名的反斜杠转义都不要，只留指向本页的 url(#…)
const ATTR_LOAD = /\\|(?:src|image|image-set|cross-fade|element|paint)\(|url\((?!["'\s]*#)/i;

/**
 * 一个属性留不留（在 rewrite 之后兜底）：凡是会让浏览器自己去取东西的，只留内嵌图片和本页内的引用。
 * @param {string} tag  本地名，小写
 * @param {boolean} foreign  SVG / MathML 里的元素
 */
export function keepAttr(tag, foreign, name, value) {
  if (name === 'src') return tag === 'img' && DATA_IMAGE.test(value);
  if (name === 'href' || name === 'xlink:href') return tag === 'a' || (tag === 'image' ? DATA_IMAGE.test(value) : value.startsWith('#'));
  return !foreign || TEXT_ATTR.test(name) || !ATTR_LOAD.test(value);
}

const MAX_SHEETS = 64;             // 一章最多用几份样式
const MAX_BOOK_CSS = 32 * 1024 * 1024;   // 全书筛出来的样式加起来最多多长，再往后的样式表不用了
const MAX_INLINE_CSS = 4 * 1024 * 1024;  // 一章里写在 <style> 里的（连同它 @import 的）加起来最多多长；按章算，翻回来重建时不累加
const NO_CSS = { layout: '', color: '' };

/** @param purify  专给这本书的一份 DOMPurify（这里要挂钩子，不能用全站共用的那份） */
export function createBuilder(book, purify) {
  const cssCache = new Map();      // 样式表在包里的条目 → { layout, color }
  let cssLen = 0;
  function cssOf(path, depth = 0) {
    const file = book.real(path);
    if (cssCache.has(file)) return cssCache.get(file);
    if (depth > 4 || !file || cssLen > MAX_BOOK_CSS) return null;
    cssCache.set(file, NO_CSS);    // 先占位：互相 @import 的到这里就断开
    const got = filterCss(book.text(path), (href) => { const to = resolveHref(path, href); return to ? cssOf(to.path, depth + 1) : null; });
    cssCache.set(file, got);
    cssLen += got.layout.length + got.color.length;
    return got;
  }
  const sheetCache = new Map();    // 同一份样式几百章共用一个 CSSStyleSheet
  function sheet(key, text) {
    if (!text) return null;
    let s = sheetCache.get(key);
    if (!s) { s = new CSSStyleSheet(); try { s.replaceSync(text); } catch {} if (key) sheetCache.set(key, s); }
    return s;
  }

  // —— 逐个元素改写（DOMPurify 走到它、还没查属性的时候）——
  let here = '', textOnly = false;   // 正在清洗的那一章的路径；只要文字时不算样式
  const probe = document.implementation.createHTMLDocument('').createElement('i');
  const inline = (s) => { if (!s) return ''; probe.style.cssText = s; return pickDecls(probe.style)[0]; };
  function rewrite(el) {
    for (const a of [...el.attributes]) if (/^data-ep-/i.test(a.name)) el.removeAttribute(a.name);
    const tag = el.localName;
    if (tag === 'img' || tag === 'image') {
      const raw = tag === 'img' ? el.getAttribute('src') : el.getAttribute('href') || el.getAttribute('xlink:href');
      if (raw && !DATA_IMAGE.test(raw)) {
        for (const n of ['src', 'href', 'xlink:href']) el.removeAttribute(n);
        const to = resolveHref(here, raw);
        if (to && book.has(to.path)) el.setAttribute('data-ep-src', to.path);
      }
    } else if (tag === 'a') {
      const raw = el.getAttribute('href') ?? el.getAttribute('xlink:href');
      const to = raw != null && resolveHref(here, raw);
      if (to) {
        el.removeAttribute('href'); el.removeAttribute('xlink:href');
        const n = book.spineOf(to.path);
        if (n >= 0) el.setAttribute('data-ep-to', `${n}#${to.frag}`);
      }
    }
    if (el.hasAttribute('style')) {
      const l = textOnly ? '' : inline(el.getAttribute('style'));
      if (l) el.setAttribute('style', l); else el.removeAttribute('style');
    }
  }
  purify.addHook('beforeSanitizeAttributes', (el) => { if (el.nodeType === 1) rewrite(el); });
  purify.addHook('uponSanitizeAttribute', (el, ev) => {
    if (!keepAttr(el.localName, el.namespaceURI !== 'http://www.w3.org/1999/xhtml', ev.attrName, ev.attrValue)) ev.keepAttr = false;
  });

  /**
   * @param {{ plain?: boolean }} [o]  plain = 只要文字（全书查找逐章过一遍时用），不处理样式
   * @returns {{ body: HTMLElement, layout: CSSStyleSheet[], color: CSSStyleSheet[] }}
   */
  function build(i, { plain = false } = {}) {
    const ch = book.chapters[i];
    const out = document.createElement('body');
    const layout = [], color = [];
    if (/^image\//.test(ch.type)) {
      const img = document.createElement('img');
      img.setAttribute('data-ep-src', ch.path);
      out.append(img);
      return { body: out, layout, color };
    }
    const doc = parse(book.text(ch.path));
    const src = byName(doc, 'body')[0];
    if (!src) return { body: out, layout, color };

    const use = (key, css) => {
      const l = sheet(key && key + '|l', css?.layout), c = sheet(key && key + '|c', css?.color);
      if (l) layout.push(l);
      if (c) color.push(c);
    };
    let left = plain ? 0 : MAX_SHEETS, room = MAX_INLINE_CSS;
    if (left) for (const el of doc.getElementsByTagNameNS('*', '*')) {
      if (el.localName === 'link' && /(^|\s)stylesheet(\s|$)/i.test(el.getAttribute('rel') || '') && !/alternate/i.test(el.getAttribute('rel'))) {
        const to = resolveHref(ch.path, el.getAttribute('href'));
        if (to) use(book.real(to.path), cssOf(to.path));
        if (!--left) break;
      } else if (el.localName === 'style') {   // 内嵌 SVG 里的也算：矢量软件导出的插图把填色写在那里
        const css = room > 0 ? filterCss(el.textContent, (href) => { const to = resolveHref(ch.path, href); return to ? cssOf(to.path, 1) : null; }) : NO_CSS;
        room -= css.layout.length + css.color.length;
        if (room >= 0) use('', css);
        if (!--left) break;
      }
    }

    // 搬进一份不联网的 HTML 文档里再序列化：XML 文档的 innerHTML 会写出自闭合标签，HTML 解析不认
    const work = document.implementation.createHTMLDocument('').importNode(src, true);
    for (const n of ['class', 'id', 'lang', 'dir']) if (work.getAttribute(n)) out.setAttribute(n, work.getAttribute(n));
    // <body> 自己的行内样式不带 !important：行内的压得过 flow.js 守边界的那几条
    const own = plain ? '' : inline(work.getAttribute('style'));
    if (own) out.style.cssText = own.replace(/!important/g, '');
    here = ch.path; textOnly = plain;
    out.append(purify.sanitize(work.innerHTML, PURIFY));
    for (const a of out.querySelectorAll('[data-ep-to]')) { a.setAttribute('role', 'link'); a.tabIndex = 0; }
    return { body: out, layout, color };
  }
  return { build };
}

// —— 正文的文字索引（查找用）——
const BLOCK = new Set(('ADDRESS ARTICLE ASIDE BLOCKQUOTE BODY CAPTION DD DETAILS DIV DL DT FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE '
  + 'SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL').split(' '));
const GAP = String.fromCharCode(1);   // 段落之间的隔断：查找不跨段匹配

/** @returns {{ text: string, nodes: Text[], at: number[] }} 行内标记切开的一句话在 text 里是连着的；注音（rt / rp）不算 */
export function indexText(body) {
  const nodes = [], at = [];
  let text = '', last = null;
  const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && /^r[tp]$/i.test(n.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType === 1) { if (n.tagName === 'BR') text += ' '; continue; }
    let b = n.parentElement;
    while (b && b !== body && !BLOCK.has(b.tagName)) b = b.parentElement;
    if (b !== last) { if (last) text += GAP; last = b; }
    nodes.push(n); at.push(text.length);
    text += n.data;
  }
  return { text, nodes, at };
}

/** text 里的 [start, start + len) → Range */
export function rangeOf(index, start, len) {
  const { nodes, at } = index;
  const locate = (pos) => { let lo = 0, hi = at.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (at[m] <= pos) lo = m; else hi = m - 1; } return lo; };
  if (!nodes.length) return null;
  const a = locate(start), b = locate(start + len - 1);
  const r = document.createRange();
  try {
    r.setStart(nodes[a], Math.min(nodes[a].length, start - at[a]));
    r.setEnd(nodes[b], Math.min(nodes[b].length, start + len - at[b]));
  } catch { return null; }
  return r;
}

/** 查询词 → 正则：空白按一段空白算（源文件里的换行与缩进不挡匹配） */
export function queryRe(q, caseSensitive) {
  const s = String(q || '').trim();
  if (!s) return null;
  return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), caseSensitive ? 'gu' : 'giu');
}
