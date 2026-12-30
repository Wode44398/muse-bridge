// EPUB 解包与书目解析单测：node --test web/src/components/preview/epub/book.test.js
// 样例现场拼（zipSync）；XML 解析用 mammoth 带进来的 xmldom，浏览器里用的是 DOMParser。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import { openBook, resolveHref, decodeText } from './book.js';
import { dropDoctype, keepAttr } from './chapter.js';
import { splitImports } from './css.js';

const quiet = { errorHandler: { warning() {}, error() {}, fatalError(m) { throw new Error(m); } } };
const env = { unzip: unzipSync, parseXml: (s) => new DOMParser(quiet).parseFromString(s, 'application/xml') };

const CONTAINER = (p = 'OEBPS/content.opf') => `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${p}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
const page = (body) => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
const opf = ({ items, spine, meta = '', toc = '' }) => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>山间 笔记</dc:title><dc:creator>甲</dc:creator><dc:creator>乙</dc:creator><dc:language>zh</dc:language><dc:identifier>id-1</dc:identifier>${meta}</metadata>
  <manifest>${items}</manifest><spine${toc}>${spine}</spine></package>`;
const make = (files) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])));
const code = (c) => (e) => e.code === c;

const X = 'application/xhtml+xml';
const TWO = `<item id="a" href="a.xhtml" media-type="${X}"/><item id="b" href="b.xhtml" media-type="${X}"/>`;
const SPINE = '<itemref idref="a"/><itemref idref="b"/>';
const base = (over = {}) => ({
  'META-INF/container.xml': CONTAINER(), 'OEBPS/content.opf': opf({ items: TWO, spine: SPINE }),
  'OEBPS/a.xhtml': page('<p>第一章</p>'), 'OEBPS/b.xhtml': page('<p>第二章</p>'), ...over,
});

test('书内地址：相对路径、锚点、百分号编码；站外返回 null', () => {
  assert.deepEqual(resolveHref('OEBPS/text/a.xhtml', '../img/x%20y.png'), { path: 'OEBPS/img/x y.png', frag: '' });
  assert.deepEqual(resolveHref('OEBPS/a.xhtml', '#n1'), { path: 'OEBPS/a.xhtml', frag: 'n1' });
  assert.deepEqual(resolveHref('OEBPS/a.xhtml', 'b.xhtml?x=1#%E6%B3%A8'), { path: 'OEBPS/b.xhtml', frag: '注' });
  assert.deepEqual(resolveHref('a/b.xhtml', '../../../c.xhtml'), { path: 'c.xhtml', frag: '' });
  assert.equal(resolveHref('a.xhtml', 'https://example.com/'), null);
  assert.equal(resolveHref('a.xhtml', '//example.com/x'), null);
  assert.equal(resolveHref('a.xhtml', 'javascript:alert(1)'), null);
});

test('解码：BOM 与 XML 声明', () => {
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, 0x71, 0x5c)), '山');
  assert.equal(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61)), 'a');
  const gbk = new Uint8Array([...strToU8('<?xml version="1.0" encoding="gbk"?>'), 0xc9, 0xbd]);
  assert.ok(decodeText(gbk).endsWith('山'));
});

test('书目信息与阅读顺序', () => {
  const b = openBook(make(base()), env);
  assert.equal(b.meta.title, '山间 笔记');
  assert.deepEqual(b.meta.authors, ['甲', '乙']);
  assert.deepEqual(b.chapters.map((c) => c.path), ['OEBPS/a.xhtml', 'OEBPS/b.xhtml']);
  assert.deepEqual(b.toc, []);
  assert.equal(b.fixedLayout, false);
  assert.ok(b.text('OEBPS/b.xhtml').includes('第二章'));
});

test('EPUB3 nav：层级、无链接的分卷标题、命名实体', () => {
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
    <nav epub:type="landmarks"><ol><li><a href="b.xhtml">别处</a></li></ol></nav>
    <nav epub:type="toc"><ol><li><span>上卷</span><ol><li><a href="a.xhtml">一&nbsp;起</a></li><li><a href="b.xhtml#s2">二</a></li></ol></li></ol></nav></body></html>`;
  const b = openBook(make(base({
    'OEBPS/content.opf': opf({ items: `${TWO}<item id="n" href="nav.xhtml" media-type="${X}" properties="nav"/>`, spine: SPINE }), 'OEBPS/nav.xhtml': nav,
  })), env);
  assert.deepEqual(b.toc.map((x) => [x.id, x.title, x.depth, x.parent, x.kids, x.spine, x.frag]), [
    [0, '上卷', 0, -1, true, 0, ''], [1, '一 起', 1, 0, false, 0, ''], [2, '二', 1, 0, false, 1, 's2'],
  ]);
});

test('EPUB2 ncx；nav 是空的也退回 ncx', () => {
  const ncx = `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>
    <navPoint><navLabel><text>第一章</text></navLabel><content src="a.xhtml"/><navPoint><navLabel><text>一节</text></navLabel><content src="a.xhtml#x"/></navPoint></navPoint>
    <navPoint><navLabel><text>第二章</text></navLabel><content src="b.xhtml"/></navPoint></navMap></ncx>`;
  const items = `${TWO}<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`;
  const want = [['第一章', 0, 0, ''], ['一节', 1, 0, 'x'], ['第二章', 0, 1, '']];
  const pick = (b) => b.toc.map((x) => [x.title, x.depth, x.spine, x.frag]);
  assert.deepEqual(pick(openBook(make(base({ 'OEBPS/content.opf': opf({ items, spine: SPINE, toc: ' toc="ncx"' }), 'OEBPS/toc.ncx': ncx })), env)), want);
  assert.deepEqual(pick(openBook(make(base({
    'OEBPS/content.opf': opf({ items: `${items}<item id="n" href="nav.xhtml" media-type="${X}" properties="nav"/>`, spine: SPINE }),
    'OEBPS/toc.ncx': ncx, 'OEBPS/nav.xhtml': page('<nav><ol></ol></nav>'),
  })), env)), want);
});

test('路径大小写对不上、中文文件名', () => {
  const b = openBook(make({
    'META-INF/container.xml': CONTAINER('oebps/Content.opf'),
    'OEBPS/content.opf': opf({ items: `<item id="a" href="Text/%E7%AC%AC%E4%B8%80%E7%AB%A0.xhtml" media-type="${X}"/>`, spine: '<itemref idref="a"/>' }),
    'OEBPS/text/第一章.xhtml': page('<p>正文</p>'),
  }), env);
  assert.equal(b.chapters.length, 1);
  assert.ok(b.text(b.chapters[0].path).includes('正文'));
  assert.equal(b.spineOf('OEBPS/TEXT/第一章.xhtml'), 0);
});

test('加密：只混淆字体照常读，正文加密报 drm', () => {
  const enc = (alg, uri) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="${alg}"/><enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData></encryption>`;
  assert.equal(openBook(make(base({ 'META-INF/encryption.xml': enc('http://www.idpf.org/2008/embedding', 'OEBPS/f.otf') })), env).chapters.length, 2);
  assert.throws(() => openBook(make(base({ 'META-INF/encryption.xml': enc('http://www.w3.org/2001/04/xmlenc#aes128-cbc', 'OEBPS/a.xhtml') })), env), code('drm'));
});

test('坏文件：不是 zip、没有书目、没有正文', () => {
  assert.throws(() => openBook(strToU8('不是压缩包'), env), code('bad'));
  assert.throws(() => openBook(make({ 'a.txt': 'x' }), env), code('bad'));
  const gone = base(); delete gone['OEBPS/a.xhtml']; delete gone['OEBPS/b.xhtml'];
  assert.throws(() => openBook(make(gone), env), code('empty'));
});

test('固定版式标记；container 指错时按扩展名找书目', () => {
  const b = openBook(make(base({
    'META-INF/container.xml': CONTAINER('nowhere.opf'),
    'OEBPS/content.opf': opf({ items: TWO, spine: SPINE, meta: '<meta property="rendition:layout">pre-paginated</meta>' }),
  })), env);
  assert.equal(b.fixedLayout, true);
  assert.equal(b.chapters.length, 2);
});

test('阅读顺序：同一个文件只排一次', () => {
  const b = openBook(make(base({ 'OEBPS/content.opf': opf({
    items: `${TWO}<item id="a2" href="A.xhtml" media-type="${X}"/>`, spine: `${SPINE}<itemref idref="a"/><itemref idref="a2"/>`.repeat(50),
  }) })), env);
  assert.deepEqual(b.chapters.map((c) => c.path), ['OEBPS/a.xhtml', 'OEBPS/b.xhtml']);
});

test('声明的解压大小过大的条目当作没有', () => {
  // 中央目录里每条的偏移 24 是解压后大小
  const grow = (zip, name, size) => {
    const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let i = 0; i + 46 < zip.length; i++) {
      if (v.getUint32(i, true) !== 0x02014b50) continue;
      const len = v.getUint16(i + 28, true);
      if (new TextDecoder().decode(zip.subarray(i + 46, i + 46 + len)) === name) v.setUint32(i + 24, size, true);
    }
    return zip;
  };
  const MB = 1024 * 1024;
  const text = openBook(grow(make(base()), 'OEBPS/a.xhtml', 30 * MB), env);
  assert.deepEqual(text.chapters.map((c) => c.path), ['OEBPS/b.xhtml']);
  assert.equal(text.text('OEBPS/a.xhtml'), '');
  assert.equal(openBook(grow(make(base({ 'OEBPS/x.png': 'x' })), 'OEBPS/x.png', 100 * MB), env).has('OEBPS/x.png'), false);
});

test('同名条目：只解开登记的那一条', () => {
  // 两条等长的名字，把第二条在本地头和中央目录里都改成和第一条一样
  const zip = make(base({ 'OEBPS/z.xhtml': page('<p>冒名的</p>') }));
  const from = strToU8('OEBPS/z.xhtml'), to = strToU8('OEBPS/a.xhtml');
  let hits = 0, central = -1;
  for (let i = 0; i + from.length <= zip.length; i++) if (from.every((c, k) => zip[i + k] === c)) { zip.set(to, i); hits++; central = i - 46; }
  assert.equal(hits, 2);
  let opened = 0;
  const unzip = (b, o) => unzipSync(b, { filter: (f) => { const yes = o.filter(f); if (yes) opened++; return yes; } });
  // 冒名的那条声明 100 MB：登记时跳过，读的时候也不能解开
  new DataView(zip.buffer, zip.byteOffset, zip.byteLength).setUint32(central + 24, 100 * 1024 * 1024, true);
  const b = openBook(zip, { ...env, unzip });
  opened = 0;
  assert.ok(b.text('OEBPS/a.xhtml').includes('第一章'));
  assert.equal(opened, 1);
});

test('属性：会让浏览器去取东西的只留内嵌图片和本页引用', () => {
  const yes = [['img', false, 'src', 'data:image/png;base64,AA'], ['image', true, 'href', 'data:image/png;base64,AA'], ['a', false, 'href', 'https://example.com/'],
    ['use', true, 'href', '#g'], ['rect', true, 'fill', 'url(#g)'], ['rect', true, 'fill', "url( '#g' ) red"], ['rect', true, 'fill', '#fff'], ['g', true, 'transform', 'translate(1 2)'],
    ['image', true, 'data-ep-src', 'img/image (1).png'], ['path', true, 'aria-label', 'image(1)'], ['p', false, 'title', 'url(x)']];
  const no = [['img', false, 'src', 'https://example.com/a.png'], ['image', true, 'src', 'data:image/png;base64,AA'], ['image', true, 'xlink:href', 'a.png'], ['feimage', true, 'href', 'https://example.com/a.png'],
    ['rect', true, 'mask', 'url(https://example.com/a.svg#m)'], ['rect', true, 'filter', 'URL("//example.com/a.svg#m")'], ['rect', true, 'fill', 'u\\72l(https://example.com/a.svg#m)'],
    ['rect', true, 'mask', 'url(#a), url(https://example.com/a.svg#m)'], ['rect', true, 'mask', 'image-set("https://example.com/a.png" 1x)']];
  for (const a of yes) assert.equal(keepAttr(...a), true, a.join(' '));
  for (const a of no) assert.equal(keepAttr(...a), false, a.join(' '));
});

test('样式表开头的 @import', () => {
  const s = splitImports(`\ufeff/* 甲 */ @charset "utf-8"; <!-- @import url(a.css); @import "b.css" screen; @import url( 'c.css' ) print; @IMPORT 'd.css' amzn-kf8;\n/* @import "e.css"; */ p { color: red } @import "f.css";`.slice(1));
  assert.deepEqual(s.imports, ['a.css', 'b.css']);
  assert.ok(s.rest.startsWith('p { color: red }'));
  // 地址里带分号、又没加引号的（网页字体常这样写）
  assert.deepEqual(splitImports('@import url(https://example.com/css2?family=A:wght@400;700&display=swap);@import url(a.css) screen;p{}'), { imports: ['https://example.com/css2?family=A:wght@400;700&display=swap', 'a.css'], rest: 'p{}' });
  assert.deepEqual(splitImports('@import "a.css"'), { imports: ['a.css'], rest: '' });
  assert.deepEqual(splitImports('/* 没闭合 @import "a.css";'), { imports: [], rest: '' });
});

test('DOCTYPE：带内部子集的整段去掉，正文里的不动', () => {
  assert.equal(dropDoctype('<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "x.dtd"><html>[a]></html>'), '<?xml version="1.0"?><html>[a]></html>');
  assert.equal(dropDoctype('<!doctype html [<!ENTITY a "b">\n] ><html/>'), '<html/>');
  assert.equal(dropDoctype('<html><!DOCTYPE x></html>'), '<html><!DOCTYPE x></html>');
  assert.equal(dropDoctype('<!DOCTYPE html [<!ENTITY'), '<!DOCTYPE html [<!ENTITY');
});

test('构造出来的长文本不会卡住', () => {
  const t0 = performance.now();
  for (const s of ['/*'.repeat(500000), '<!--'.repeat(300000), '@import '.repeat(200000), '@import "a";'.repeat(100000), '@import url(' + ' '.repeat(1e6), '@import url(' + 'a'.repeat(1e6), '@import url(a' + ' '.repeat(1e6), '@charset "' + 'a'.repeat(1e6)]) splitImports(s);
  for (const s of ['<!DOCTYPE'.repeat(200000), '<!DOCTYPE ' + '['.repeat(1e6), '<!DOCTYPE a[>' + ']'.repeat(1e6), '<!DOCTYPE a[' + (']' + ' '.repeat(1000)).repeat(1000), '<'.repeat(1e6)]) dropDoctype(s);
  keepAttr('rect', true, 'fill', 'url('.repeat(300000));
  keepAttr('rect', true, 'fill', 'url(' + ' '.repeat(1e6) + '#');
  assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
});
