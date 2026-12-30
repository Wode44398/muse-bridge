// EPUB 解包与书目解析：zip → container.xml → OPF（书目信息、清单、阅读顺序）→ 目录（EPUB3 nav / EPUB2 ncx）。
// 只碰 zip 与 XML，不碰页面 DOM：解压函数和 XML 解析器都由调用方传入，node 里能直接测。
// 正文与图片按需解压（漫画动辄几百 MB，不能一次全解开），原始字节留在内存里。

const FONT_OBFUSCATION = /idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/i;
// 声明的解压后大小上限，超过的当没有这个条目（防压缩炸弹）。文字要整份过解析器，另设一档
const MAX_ENTRY = 64 * 1024 * 1024, MAX_TEXT = 24 * 1024 * 1024;
const MAX_CHAPTERS = 20000;

const fail = (code, message) => Object.assign(new Error(message || code), { code });

// —— XML 小工具（按本地名找，不管前缀；node 端的 XML 解析器没有 querySelector）——
const all = (root, name) => (root ? Array.from(root.getElementsByTagNameNS('*', name)) : []);
const first = (root, name) => all(root, name)[0] || null;
const childEls = (el) => { const out = []; for (let n = el?.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n); return out; };
const kid = (el, name) => childEls(el).find((n) => n.localName === name) || null;
// 目录与书目文件里常混进 HTML 的命名实体，XML 解析器不认、整份就废了：先换成字符
const NAMED = { nbsp: 160, ndash: 8211, mdash: 8212, hellip: 8230, middot: 183, bull: 8226, lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, copy: 169, reg: 174, trade: 8482, times: 215, eacute: 233, egrave: 232, agrave: 224, ccedil: 231, ouml: 246, uuml: 252, auml: 228 };
const plainEntities = (s) => s.replace(/&([a-z][a-z0-9]*);/gi, (m, n) => (/^(amp|lt|gt|quot|apos)$/.test(n) ? m : n in NAMED ? String.fromCharCode(NAMED[n]) : ' '));
const textOf = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();

/** 按 BOM / XML 声明里的编码解码（老书有 UTF-16 与 GBK 的） */
export function decodeText(u8) {
  if (!u8) return '';
  let enc = 'utf-8';
  if (u8[0] === 0xff && u8[1] === 0xfe) enc = 'utf-16le';
  else if (u8[0] === 0xfe && u8[1] === 0xff) enc = 'utf-16be';
  else if (!(u8[0] === 0xef && u8[1] === 0xbb)) {
    let head = '';
    for (let i = 0; i < Math.min(200, u8.length); i++) head += String.fromCharCode(u8[i]);
    enc = /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1] || enc;
  }
  try { return new TextDecoder(enc).decode(u8); } catch { return new TextDecoder().decode(u8); }
}

const unescapePct = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * 书内地址 → { path, frag }；站外地址（带协议或 // 开头）→ null。
 * @param {string} base 写着这个地址的那个文件在包里的路径
 */
export function resolveHref(base, href) {
  const raw = String(href || '').trim();
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) return null;
  const hash = raw.indexOf('#');
  const frag = hash >= 0 ? unescapePct(raw.slice(hash + 1)) : '';
  const file = unescapePct((hash >= 0 ? raw.slice(0, hash) : raw).split('?')[0]);
  if (!file) return { path: base, frag };
  const parts = file.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const p of file.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop(); else parts.push(p);
  }
  return { path: parts.join('/'), frag };
}

// —— zip ——
// 全部字符都在 Latin-1 内、且含非 ASCII
const latin1High = (s) => { let hi = false; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 0xff) return false; if (c > 0x7f) hi = true; } return hi; };

function openZip(bytes, unzip) {
  const names = new Map();     // 规范化路径 → { name（包里原样的条目名）, no（第几条）, size }
  const lower = new Map();
  let count = 0;
  try {
    unzip(bytes, { filter: (f) => {
      const no = count++;
      if (!f.name.endsWith('/') && (f.compression === 0 || f.compression === 8) && f.originalSize <= MAX_ENTRY) {
        let p = f.name.replace(/\\/g, '/').replace(/^\.?\/+/, '');
        // 打包工具没打 UTF-8 标记时条目名会按 Latin-1 解出来：能当 UTF-8 重解就重解
        if (latin1High(p)) {
          try { p = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(p, (c) => c.charCodeAt(0))); } catch {}
        }
        names.set(p, { name: f.name, no, size: f.originalSize });
        lower.set(p.toLowerCase(), p);
      }
      return false;
    } });
  } catch (e) { throw fail('bad', String(e?.message || e)); }
  // 大小写对不上的书不少（在 Windows 上做的），按不分大小写兜底
  const real = (p) => (names.has(p) ? p : lower.get(String(p).toLowerCase()) || '');
  return {
    names, real,
    size: (p) => names.get(real(p))?.size || 0,
    /** @returns {Map<string, Uint8Array>} 键是传进来的路径 */
    read(paths) {
      const want = new Map();
      for (const p of paths) { const e = names.get(real(p)); if (e) want.set(e.name, { no: e.no, ps: [...(want.get(e.name)?.ps || []), p] }); }
      const out = new Map();
      if (!want.size) return out;
      // 按第几条认，不能只按名字：包里可以有两条同名的，登记时因为太大被跳过的那条会跟着一起解开
      let no = 0;
      const got = unzip(bytes, { filter: (f) => want.get(f.name)?.no === no++ });
      for (const [name, { ps }] of want) if (got[name]) for (const p of ps) out.set(p, got[name]);
      return out;
    },
  };
}

// —— 目录 ——
// 两种目录都摊平成 PdfSidebar 的条目：{ id, title, depth, parent, kids, page, spine, frag }
function flatten(nodes, spineOf) {
  const items = [];
  const walk = (list, depth, parent) => {
    for (const n of list) {
      const id = items.length;
      items.push({ id, title: n.title, depth, parent, kids: n.kids.length > 0, page: 0, spine: n.path ? spineOf(n.path) : -1, frag: n.frag });
      walk(n.kids, depth + 1, id);
    }
  };
  walk(nodes, 0, -1);
  // 分卷标题常常没有链接：点它就去它下面第一个有去处的条目
  for (let i = items.length - 2; i >= 0; i--) {
    if (items[i].spine < 0 && items[i + 1].spine >= 0) { items[i].spine = items[i + 1].spine; items[i].frag = items[i + 1].frag; }
  }
  return items.filter((it) => it.spine >= 0).length ? items : [];
}

function readNav(doc, path) {
  const navs = all(doc, 'nav');
  const isToc = (n) => Array.from(n.attributes || []).some((a) => /(^|:)type$/.test(a.name) && /(^|\s)toc(\s|$)/.test(a.value)) || n.getAttribute('role') === 'doc-toc';
  const nav = navs.find(isToc) || navs[0];
  const list = (ol) => childEls(ol).filter((n) => n.localName === 'li').map((li) => {
    const label = kid(li, 'a') || kid(li, 'span') || first(li, 'a');
    const to = label?.getAttribute('href') ? resolveHref(path, label.getAttribute('href')) : null;
    const sub = kid(li, 'ol');
    return { title: textOf(label) || textOf(li), path: to?.path || '', frag: to?.frag || '', kids: sub ? list(sub) : [] };
  }).filter((n) => n.title || n.kids.length);
  const ol = nav && first(nav, 'ol');
  return ol ? list(ol) : [];
}

function readNcx(doc, path) {
  const list = (el) => childEls(el).filter((n) => n.localName === 'navPoint').map((np) => {
    const src = kid(np, 'content')?.getAttribute('src');
    const to = src ? resolveHref(path, src) : null;
    return { title: textOf(kid(np, 'navLabel')), path: to?.path || '', frag: to?.frag || '', kids: list(np) };
  }).filter((n) => n.title || n.kids.length);
  const map = first(doc, 'navMap');
  return map ? list(map) : [];
}

/**
 * @param {ArrayBuffer | Uint8Array} buf
 * @param {{ unzip: Function, parseXml: (text: string) => Document }} env  unzip = fflate 的 unzipSync
 * @returns {{
 *   meta: { title, authors: string[], publisher, language, date, id },
 *   chapters: Array<{ path, type, size }>,
 *   toc: Array<{ id, title, depth, parent, kids, page, spine, frag }>,
 *   total: number, fixedLayout: boolean,
 *   spineOf(path): number, has(path): boolean, real(path): string（包里的条目名，没有就是空串）, typeOf(path): string, read(paths): Map, text(path): string,
 * }}
 * 抛出的错误带 code：bad（不是 zip 或缺书目文件）· drm（正文加密）· empty（没有可读的正文）
 */
export function openBook(buf, { unzip, parseXml }) {
  const zip = openZip(buf instanceof Uint8Array ? buf : new Uint8Array(buf), unzip);
  const text = (p) => (zip.size(p) > MAX_TEXT ? '' : decodeText(zip.read([p]).get(p)));
  const xml = (p) => { const s = zip.real(p) ? text(p) : ''; if (!s) return null; try { return parseXml(plainEntities(s.charCodeAt(0) === 0xfeff ? s.slice(1) : s).trimStart()); } catch { return null; } };

  const container = xml('META-INF/container.xml');
  const declared = all(container, 'rootfile').map((r) => resolveHref('', r.getAttribute('full-path'))?.path).find((p) => p && zip.real(p));
  const opfPath = declared || [...zip.names.keys()].find((p) => /\.opf$/i.test(p));
  const opf = opfPath && xml(opfPath);
  if (!opf || !first(opf, 'spine')) throw fail('bad', 'missing package document');

  // 书目信息
  const md = first(opf, 'metadata');
  const one = (name) => textOf(first(md, name));
  const meta = {
    title: one('title'), authors: all(md, 'creator').map(textOf).filter(Boolean),
    publisher: one('publisher'), language: one('language'), date: one('date'), id: one('identifier'),
  };
  const fixedLayout = all(md, 'meta').some((m) => m.getAttribute('property') === 'rendition:layout' && textOf(m) === 'pre-paginated');

  // 清单与阅读顺序
  const items = new Map();
  const types = new Map();
  for (const it of all(first(opf, 'manifest'), 'item')) {
    const path = resolveHref(opfPath, it.getAttribute('href'))?.path;
    if (!path) continue;
    const rec = { path, type: (it.getAttribute('media-type') || '').toLowerCase(), props: ` ${it.getAttribute('properties') || ''} ` };
    items.set(it.getAttribute('id'), rec);
    types.set(path, rec.type);
  }
  const spineEl = first(opf, 'spine');
  const chapters = [], seen = new Set();   // 规范不许同一个文件排两次，重复的只认第一次
  for (const r of all(spineEl, 'itemref')) {
    const it = items.get(r.getAttribute('idref'));
    const file = it && zip.real(it.path), size = file ? zip.size(file) : 0;
    if (!file || seen.has(file) || (size > MAX_TEXT && !/^image\//.test(it.type))) continue;
    seen.add(file);
    chapters.push({ path: it.path, type: it.type, size: Math.max(400, size) });
    if (chapters.length >= MAX_CHAPTERS) break;
  }
  if (!chapters.length) throw fail('empty', 'no readable content');

  // 加密：只混淆了字体的照常读；正文加密的是 DRM，解不开
  const locked = new Set();
  for (const d of all(xml('META-INF/encryption.xml'), 'EncryptedData')) {
    if (FONT_OBFUSCATION.test(first(d, 'EncryptionMethod')?.getAttribute('Algorithm') || '')) continue;
    for (const c of all(d, 'CipherReference')) { const p = resolveHref('', c.getAttribute('URI'))?.path; if (p) locked.add(p.toLowerCase()); }
  }
  if (chapters.some((c) => locked.has(c.path.toLowerCase()))) throw fail('drm', 'encrypted content');

  const at = new Map();
  chapters.forEach((c, i) => { const k = c.path.toLowerCase(); if (!at.has(k)) at.set(k, i); });
  const spineOf = (p) => at.get(String(p).toLowerCase()) ?? -1;

  // 目录：EPUB3 的 nav 优先，没有或是空的再用 ncx
  const navItem = [...items.values()].find((it) => it.props.includes(' nav '));
  const ncxItem = items.get(spineEl.getAttribute('toc')) || [...items.values()].find((it) => it.type === 'application/x-dtbncx+xml');
  let toc = [];
  const navDoc = navItem && xml(navItem.path);
  if (navDoc) toc = flatten(readNav(navDoc, navItem.path), spineOf);
  const ncxDoc = !toc.length && ncxItem ? xml(ncxItem.path) : null;
  if (ncxDoc) toc = flatten(readNcx(ncxDoc, ncxItem.path), spineOf);

  return {
    meta, chapters, toc, fixedLayout, spineOf, text,
    total: chapters.reduce((n, c) => n + c.size, 0),
    has: (p) => !!zip.real(p), real: zip.real,
    typeOf: (p) => types.get(p) || '',
    read: (paths) => zip.read(paths),
  };
}
