// bridge 工作空间文件图标。一份定义出三档尺寸：
//   xs（≤22px）  只画字形：24 网格线稿 + 一处颜色，给电脑端列表行、菜单、传输行
//   s （23–47px）外形 + 字形：线宽按像素补粗，不出扩展名
//   l （≥48px）  外形 + 字形 + 扩展名小字 + 落影
// 颜色全走 CSS 变量（fileIcons.css 的 --fi-* / --fo-* / --pg-*），明暗切换不用重画。
// 字形里的类：i=墨线  i2=淡墨线  p=色块  ps=色线  ip=色块加墨边  f2=淡墨块
// 四个分页共用，所以色板不带哪一家的强调色（没有橙）；设计稿与取舍见 bridge build/bridge前端设计/file-icons-demo。
// 样式在 lib/fileIcons.css，由各入口（main.js / quick.js / solo.js）全局引入：本模块不 import 样式，node 测试才直接跑得了。
// 扩展名归类以 lib/fileKinds.js 为准：这里的表只管「画成哪一种」，表里没有的扩展名按 fileKinds 的图标大类兜底。
import { extOf, iconKindOf } from './fileKinds.js';

const KIND_FALLBACK = { image: 'image', video: 'video', audio: 'audio', pdf: 'pdf', doc: 'doc', sheet: 'sheet', slide: 'slide', md: 'md', html: 'web', zip: 'zip', code: 'code', text: 'text', font: 'font', book: 'book', design: 'design', app: 'app' };

// ── 字形（24 网格，圆头圆角）────────────────────────────────────────────
const G = {
  md: '<path class="i" d="M3.5 16.75v-9.5l4.1 4.9 4.1-4.9v9.5"/><path class="i" d="M18 7.25v9M14.9 13.4l3.1 3.35 3.1-3.35"/>',
  doc: '<rect class="p" x="4.25" y="4.4" width="9.25" height="3.7" rx="1.3"/><path class="i" d="M5 13h14M5 18h8.5"/>',
  text: '<path class="i2" d="M5 6.75h14M5 12h14M5 17.25h8"/>',
  log: '<circle class="p" cx="5.6" cy="6.75" r="1.55"/><circle class="f2" cx="5.6" cy="12" r="1.55"/><circle class="f2" cx="5.6" cy="17.25" r="1.55"/><path class="i2" d="M10.25 6.75H19M10.25 12H19M10.25 17.25h5"/>',
  pdf: '<rect class="p" x="4.25" y="3.75" width="7.5" height="7.5" rx="1.7"/><path class="i" d="M15.25 5.25h4M15.25 9.75h4M5 15h14M5 19.5h9"/>',
  sheet: '<path class="p" d="M4 9.75V7.4A2.4 2.4 0 0 1 6.4 5h11.2A2.4 2.4 0 0 1 20 7.4v2.35Z"/><rect class="i" x="4" y="5" width="16" height="14" rx="2.4"/><path class="i" d="M4 9.75h16M4 14.4h16M10 9.75V19"/>',
  slide: '<rect class="i" x="3.5" y="4.5" width="17" height="12" rx="2.4"/><path class="i" d="M12 16.5v3M8.5 19.5h7"/><path class="p" d="M12 10.5V7.2a3.3 3.3 0 1 1-3.3 3.3Z"/>',
  book: '<path class="i" d="M5.25 18.5V6A2.25 2.25 0 0 1 7.5 3.75h11.25v13H7.5a2.25 2.25 0 0 0-2.25 2.25Zm0 0A1.75 1.75 0 0 0 7 20.25h11.75"/><path class="p" d="M11.75 3.75h4v7.25l-2-1.7-2 1.7Z"/>',
  code: '<path class="i" d="M8.25 7.25 3.75 12l4.5 4.75M15.75 7.25 20.25 12l-4.5 4.75"/><path class="ps" d="M13.5 5.5l-3 13"/>',
  style: '<path class="i" d="M9.5 4.75 8 19.25M16 4.75l-1.5 14.5M4.75 9.5h15"/><path class="ps" d="M4.25 14.5h15"/>',
  data: '<path class="i" d="M9.25 4.75c-2 0-2.9.95-2.9 2.75v1.9c0 1.45-.75 2.35-2.1 2.6 1.35.25 2.1 1.15 2.1 2.6v1.9c0 1.8.9 2.75 2.9 2.75M14.75 4.75c2 0 2.9.95 2.9 2.75v1.9c0 1.45.75 2.35 2.1 2.6-1.35.25-2.1 1.15-2.1 2.6v1.9c0 1.8-.9 2.75-2.9 2.75"/><circle class="p" cx="12" cy="9.4" r="1.5"/><circle class="p" cx="12" cy="14.6" r="1.5"/>',
  config: '<path class="i" d="M4.5 8h6.5M18.5 8h1M4.5 16h1M13 16h6.5"/><circle class="p" cx="14.75" cy="8" r="2.7"/><circle class="p" cx="9.25" cy="16" r="2.7"/>',
  shell: '<path class="i" d="M5 7l5.25 5L5 17"/><path class="ps" d="M12.75 17.25h6.5"/>',
  db: '<path class="i" d="M5 7.25v9.5c0 1.5 3.1 2.75 7 2.75s7-1.25 7-2.75v-9.5"/><path class="i" d="M5 12c0 1.5 3.1 2.75 7 2.75s7-1.25 7-2.75"/><ellipse class="ip" cx="12" cy="7.25" rx="7" ry="2.75"/>',
  diff: '<path class="i" d="M12 3.75v8.5M7.75 8h8.5"/><path class="ps" d="M7.75 18.25h8.5"/>',
  lock: '<rect class="i" x="5" y="10.5" width="14" height="9.75" rx="2.4"/><path class="i" d="M8.25 10.5V8a3.75 3.75 0 0 1 7.5 0v2.5"/><circle class="p" cx="12" cy="15.4" r="1.9"/>',
  binary: '<rect class="i" x="6.75" y="6.75" width="10.5" height="10.5" rx="2.2"/><path class="i" d="M9.75 3.75v3M14.25 3.75v3M9.75 17.25v3M14.25 17.25v3M3.75 9.75h3M3.75 14.25h3M17.25 9.75h3M17.25 14.25h3"/><rect class="p" x="9.9" y="9.9" width="4.2" height="4.2" rx="1"/>',
  web: '<circle class="i" cx="12" cy="12" r="8.25"/><path class="ip" d="M12 3.75c2.3 2.4 3.4 5.15 3.4 8.25s-1.1 5.85-3.4 8.25C9.7 17.85 8.6 15.1 8.6 12S9.7 6.15 12 3.75Z"/><path class="i" d="M3.75 12h16.5"/>',
  zip: '<path class="i" d="M9 3.75h3M12 7.1h3M9 10.45h3"/><rect class="p" x="8.3" y="13.4" width="7.4" height="7.6" rx="2.4"/><path class="k" d="M12 16.2v2"/>',
  disc: '<circle class="i" cx="12" cy="12" r="8.25"/><circle class="p" cx="12" cy="12" r="2.8"/><path class="i" d="M12 7a5 5 0 0 1 5 5"/>',
  font: '<path class="i" d="M3.5 18.5 8.25 6 13 18.5M5.4 14.25h5.7"/><circle class="ps" cx="17.4" cy="15.6" r="2.9"/><path class="ps" d="M20.3 12.4v6.1"/>',
  design: '<path class="i" d="M6 18C6 10.5 10.5 6 18 6"/><rect class="p" x="3.6" y="15.6" width="4.8" height="4.8" rx="1.3"/><rect class="p" x="15.6" y="3.6" width="4.8" height="4.8" rx="1.3"/>',
  model3d: '<path class="ip" d="M12 3.75l7 4-7 4.25-7-4.25Z"/><path class="i" d="M5 7.75v8.5l7 4 7-4v-8.5M12 12v8.25"/>',
  cert: '<circle class="ip" cx="8" cy="12" r="3.75"/><path class="i" d="M11.75 12h8.5M17 12v3.25M20.25 12v2.25"/>',
  cal: '<rect class="i" x="4" y="5.5" width="16" height="14" rx="2.6"/><path class="i" d="M4 10.25h16M8.5 3.75V7M15.5 3.75V7"/><rect class="p" x="12.4" y="12.6" width="4.4" height="4.4" rx="1.2"/>',
  contact: '<rect class="i" x="3.5" y="5" width="17" height="14" rx="2.6"/><circle class="p" cx="9" cy="10.3" r="2.35"/><path class="i" d="M5.9 16.2c.55-1.5 1.6-2.3 3.1-2.3s2.55.8 3.1 2.3M15.25 10h2.5M15.25 14h2.5"/>',
  mail: '<rect class="i" x="3.5" y="5.5" width="17" height="13" rx="2.6"/><path class="i" d="M4.25 7.75 12 13.5l7.75-5.75"/><circle class="p" cx="12" cy="13.3" r="2.5"/>',
  subtitle: '<rect class="i" x="3.5" y="5.25" width="17" height="13.5" rx="2.8"/><path class="i" d="M7.25 10.6h3.5M13.5 10.6h3.25"/><path class="ps" d="M7.25 14.9h9.5"/>',
  link: '<path class="i" d="M17.25 13.75v4a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5h4"/><path class="ps" d="M13.75 4.75h5.5v5.5M19 5l-7.5 7.5"/>',
  audio: '<path class="i" d="M4.5 10v4M8.25 7v10M15.75 8.25v7.5M19.5 10.5v3"/><path class="ps" d="M12 4.25v15.5"/>',
  app: '<rect class="i" x="4.75" y="4.75" width="6" height="6" rx="1.8"/><rect class="i" x="13.25" y="4.75" width="6" height="6" rx="1.8"/><rect class="i" x="4.75" y="13.25" width="6" height="6" rx="1.8"/><circle class="p" cx="16.25" cy="16.25" r="3.4"/>',
  exe: '<path class="p" d="M3.5 9.5V7.6A2.6 2.6 0 0 1 6.1 5h11.8a2.6 2.6 0 0 1 2.6 2.6v1.9Z"/><rect class="i" x="3.5" y="5" width="17" height="14" rx="2.6"/><path class="i" d="M3.5 9.5h17"/>',
};
// xs 档另画的（外形本身就是字形的那几类）
const PAGE = '<path class="i" d="M7 3.75h6.6l4.65 4.65V18a2.25 2.25 0 0 1-2.25 2.25H7A2.25 2.25 0 0 1 4.75 18V6A2.25 2.25 0 0 1 7 3.75Z"/><path class="i" d="M13.5 3.9V8.5h4.6"/>';
const XS = {
  image: '<rect class="i" x="3.5" y="5" width="17" height="14" rx="2.6"/><path class="i" d="M3.9 15.7l4.3-4.1a1.5 1.5 0 0 1 2.1 0l6.2 6.1"/><circle class="p" cx="15.6" cy="9.6" r="2"/>',
  video: '<rect class="i" x="3.5" y="5" width="17" height="14" rx="2.6"/><path class="p" d="M10 9.1v5.8a.6.6 0 0 0 .92.5l4.5-2.9a.6.6 0 0 0 0-1l-4.5-2.9a.6.6 0 0 0-.92.5Z"/>',
  zip: '<rect class="i" x="4.75" y="3.75" width="14.5" height="16.5" rx="2.4"/><path class="i" d="M12 3.75v1.5M12 7.25v1.5"/><rect class="p" x="9.9" y="11.4" width="4.2" height="5.2" rx="1.3"/>',
  file: PAGE,
};

// ── 文件夹正面压的线稿（24 网格，只用墨）────────────────────────────────
const B = {
  ws: '<path d="M5.4 14.6a6.6 6.6 0 0 1 13.2 0" stroke-width="3.1" stroke-linecap="butt"/><path d="M2.75 14.6h18.5" stroke-width="1.15"/><path d="M7.3 17.2a6.6 6.6 0 0 0 9.4 0" stroke-width="1.15" opacity=".45"/>',
  home: '<path d="M4.5 11.25 12 4.5l7.5 6.75M6.5 10v9h11v-9"/>',
  download: '<path d="M12 4.5V14M7.75 10 12 14.25 16.25 10M5 19.25h14"/>',
  docs: '<path d="M6 7h12M6 12h12M6 17h7"/>',
  pictures: '<path d="M3.75 17.75l5-4.75a1.5 1.5 0 0 1 2.1 0l3.4 3.3M13 15l2.1-2a1.5 1.5 0 0 1 2.1 0l3.05 2.95"/><circle cx="15.75" cy="7.5" r="2"/>',
  music: '<path d="M9 17.5V6.6l10-2.1v10.9"/><circle cx="6.8" cy="17.5" r="2.2"/><circle cx="16.8" cy="15.4" r="2.2"/>',
  video: '<path d="M8.5 6v12a.8.8 0 0 0 1.2.7l9.6-6a.8.8 0 0 0 0-1.4l-9.6-6a.8.8 0 0 0-1.2.7Z"/>',
  desktop: '<rect x="3.5" y="4.75" width="17" height="11.75" rx="2.4"/><path d="M12 16.5v3M8.5 19.5h7"/>',
  repo: '<circle cx="7" cy="6.25" r="2.1"/><circle cx="7" cy="17.75" r="2.1"/><circle cx="17" cy="9.25" r="2.1"/><path d="M7 8.35v7.3M17 11.35v.4a3 3 0 0 1-3 3H9.1"/>',
  session: '<circle cx="12" cy="12" r="5"/><circle class="bf" cx="12" cy="12" r="1.9"/>',
  shared: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1.5-1.5"/>',
  trash: '<path d="M5 7h14M10 4h4"/><path d="M7 7l.8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7"/>',
  memory: '<path d="M7 4.5h10a2 2 0 0 1 2 2v13l-7-3.6-7 3.6v-13a2 2 0 0 1 2-2Z"/>',
};

// ── 位置（24 网格，墨线 + 一处颜色）─────────────────────────────────────
const LOC = {
  ws: { pg: 'ink', svg: '<path class="i" d="M5.4 14.6a6.6 6.6 0 0 1 13.2 0" stroke-width="3.1" stroke-linecap="butt"/><path class="i" d="M2.75 14.6h18.5" stroke-width="1.15"/><path class="i" d="M7.3 17.2a6.6 6.6 0 0 0 9.4 0" stroke-width="1.15" opacity=".45"/>' },
  home: { pg: 'sand', svg: '<path class="i" d="M4.5 11.25 12 4.5l7.5 6.75M6.5 10v9.25h11V10"/><rect class="p" x="10.1" y="12.9" width="3.8" height="6.35" rx="1.1"/>' },
  drive: { pg: 'green', svg: '<rect class="i" x="3.5" y="6.5" width="17" height="11" rx="2.6"/><path class="i" d="M11.25 13.9h5.5"/><circle class="p" cx="7.5" cy="13.9" r="1.6"/>' },
  phone: { pg: 'blue', svg: '<rect class="i" x="7" y="2.75" width="10" height="18.5" rx="2.6"/><path class="ps" d="M10.5 18.1h3"/>' },
  pc: { pg: 'blue', svg: '<rect class="i" x="3" y="4" width="18" height="12.5" rx="2.2"/><path class="i" d="M9 20.25h6M12 16.5v3.75"/><path class="ps" d="M6.75 12.75h4"/>' },
  server: { pg: 'green', svg: '<rect class="i" x="4" y="4.25" width="16" height="6.5" rx="2"/><rect class="i" x="4" y="13.25" width="16" height="6.5" rx="2"/><circle class="p" cx="7.6" cy="7.5" r="1.45"/><circle class="p" cx="7.6" cy="16.5" r="1.45"/><path class="i" d="M12 7.5h4.5M12 16.5h4.5"/>' },
  // 对话文件夹（本会话的工作目录）：普通文件夹，右上角让出一个缺口放一颗色点——「当前会话在这儿」。
  // 以前是实心紫色四角星（满街 AI 产品的闪光符号，2026-12-04 维护者：AI 味太大）。设计稿：bridge前端设计/files-side-demo
  session: { pg: 'blue', svg: '<path class="i" d="M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h3.38A4.1 4.1 0 0 0 20.5 9.75V17.4a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6Z"/><circle class="p" cx="19.1" cy="5.9" r="2.5"/>' },
  trash: { pg: 'red', svg: '<path class="i" d="M5 7h14M10 4h4"/><path class="i" d="M7 7l.8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7"/><path class="ps" d="M10.25 11v5M13.75 11v5"/>' },
};

// ── 类型表：id → 外形 / 颜色 / 字形 / 名字 / 扩展名 ─────────────────────
// shape：sheet 笺（竖幅折角）· card 片（横幅，图片视频，缩略图就长在这个框里）· square 方（音频）· tile 瓦（安装包）
const TYPES = [
  // 文稿
  ['md', 'sheet', 'ink', 'md', 'md markdown mdown mkd mkdn'],
  ['doc', 'sheet', 'blue', 'doc', 'doc docx docm odt rtf pages wps'],
  ['sheet', 'sheet', 'green', 'sheet', 'xls xlsx xlsm ods csv tsv numbers et'],
  ['slide', 'sheet', 'slate', 'slide', 'ppt pptx pptm ppsx odp key pps dps'],
  ['pdf', 'sheet', 'red', 'pdf', 'pdf'],
  ['text', 'sheet', 'gray', 'text', 'txt text rst adoc asciidoc org'],
  ['log', 'sheet', 'gray', 'log', 'log out'],
  ['book', 'sheet', 'brown', 'book', 'epub mobi azw azw3 fb2 djvu cbz cbr'],
  // 媒体
  ['image', 'card', 'sand', 'image', 'png jpg jpeg jpe jfif gif webp bmp avif ico apng svg heic heif tif tiff cr2 cr3 nef arw dng raf orf rw2'],
  ['video', 'card', 'indigo', 'video', 'mp4 m4v mov webm mkv avi 3gp ogv mts m2ts flv wmv rm rmvb vob'],
  ['audio', 'square', 'rose', 'audio', 'mp3 wav m4a aac flac ogg oga opus amr weba wma ape aiff aif mid midi'],
  ['subtitle', 'sheet', 'indigo', 'subtitle', 'srt vtt ass ssa sub lrc'],
  ['design', 'sheet', 'rose', 'design', 'psd ai sketch fig xd afdesign afphoto kra xcf'],
  ['model3d', 'sheet', 'teal', 'model3d', 'obj stl glb gltf fbx blend step stp 3mf usdz'],
  ['font', 'sheet', 'ink', 'font', 'ttf otf woff woff2 eot ttc'],
  // 代码与数据
  ['code', 'sheet', 'violet', 'code', 'js mjs cjs jsx ts mts cts tsx py pyw pyi rb go rs java kt kts scala groovy gradle swift c h cpp cc cxx hpp hh cs m mm php lua pl r dart vue svelte astro tex zig ex exs erl hs clj lisp el jl asm vim vb fs sol proto graphql gql cmake mk dockerfile tf hcl nix ipynb'],
  ['web', 'sheet', 'blue', 'web', 'html htm xhtml'],
  ['style', 'sheet', 'violet', 'style', 'css scss sass less styl stylus'],
  ['data', 'sheet', 'teal', 'data', 'json jsonc json5 ndjson jsonl geojson yaml yml toml xml xsd xsl plist rss atom webmanifest har'],
  ['config', 'sheet', 'teal', 'config', 'ini cfg conf cnf properties prefs inf reg env gitignore gitattributes gitmodules dockerignore npmignore editorconfig npmrc nvmrc yarnrc'],
  ['shell', 'sheet', 'green', 'shell', 'sh bash zsh fish ksh command bat cmd ps1 psm1 psd1'],
  ['db', 'sheet', 'blue', 'db', 'sql psql db sqlite sqlite3 parquet feather arrow avro mdb'],
  ['diff', 'sheet', 'red', 'diff', 'diff patch'],
  ['lock', 'sheet', 'gray', 'lock', 'lock'],
  ['binary', 'sheet', 'gray', 'binary', 'bin dat dll so dylib o a lib class wasm pyc sys'],
  // 压缩与安装
  ['zip', 'sheet', 'sand', 'zip', 'zip rar 7z tar gz tgz bz2 tbz2 xz txz zst lz lzma cab'],
  ['disc', 'sheet', 'gray', 'disc', 'iso dmg img vhd vhdx vmdk'],
  ['app', 'tile', 'green', 'app', 'apk aab ipa appimage deb rpm'],
  ['exe', 'tile', 'blue', 'exe', 'exe msi msix appx com scr'],
  // 其他
  ['cert', 'sheet', 'sand', 'cert', 'pem crt cer key p12 pfx pub gpg asc'],
  ['cal', 'sheet', 'red', 'cal', 'ics'],
  ['contact', 'sheet', 'teal', 'contact', 'vcf vcard'],
  ['mail', 'sheet', 'red', 'mail', 'eml msg'],
  ['link', 'sheet', 'blue', 'link', 'lnk url webloc'],
  ['file', 'sheet', 'gray', null, ''],
].map(([id, shape, pg, glyph, exts]) => ({ id, shape, pg, glyph, exts: exts ? exts.split(' ') : [] }));
const BY_ID = Object.fromEntries(TYPES.map((t) => [t.id, t]));
const BY_EXT = Object.create(null);
for (const t of TYPES) for (const e of t.exts) BY_EXT[e] = t;
// 「key」在 Keynote 与密钥之间有歧义：按演示文稿算（和 lib/fileKinds.js 一致），证书那边仍认 pem / crt 等
BY_EXT.key = BY_ID.slide;
// 没有扩展名的整名
const BY_NAME = Object.create(null);
const names = (list, id) => { for (const n of list.split(' ')) BY_NAME[n] = BY_ID[id]; };
names('dockerfile containerfile makefile gnumakefile jenkinsfile vagrantfile gemfile rakefile podfile cmakelists.txt', 'code');
names('procfile caddyfile justfile .gitignore .gitattributes .gitmodules .gitkeep .dockerignore .npmignore .eslintignore .prettierignore .editorconfig .npmrc .nvmrc .yarnrc .htaccess .prettierrc .eslintrc .babelrc', 'config');
names('.bashrc .bash_profile .zshrc .zprofile .profile', 'shell');
names('license licence copying notice authors contributors readme changelog changes history todo version codeowners install', 'text');

export function resolve(name) {
  const b = (String(name || '').split(/[\\/]/).pop() || '').toLowerCase();
  if (BY_NAME[b]) return BY_NAME[b];
  if (/^\.env(\..+)?$/.test(b)) return BY_ID.config;
  return BY_EXT[extOf(b)] || BY_ID[KIND_FALLBACK[iconKindOf(b)]] || BY_ID.file;
}
// 文件夹按名字认的几个（真接入时主目录 / 对话文件夹 / 分享中由服务端或宿主告诉，不靠名字）
const DIR_NAMES = [
  [/^(downloads?|下载)$/i, 'download'], [/^(documents?|文档|文稿|笔记)$/i, 'docs'],
  [/^(dcim|camera|pictures?|photos?|screenshots?|wallpapers?|gallery|相册|相机|照片|图片|截图|截屏|壁纸|图库)$/i, 'pictures'],
  [/^(music|音乐|audio)$/i, 'music'], [/^(videos?|movies?|视频|录屏|电影)$/i, 'video'], [/^(desktop|桌面)$/i, 'desktop'],
  [/^(memory|记忆)$/i, 'memory'],
];
export function dirBadge(name) { for (const [re, b] of DIR_NAMES) if (re.test(String(name || '').trim())) return b; return ''; }

// ── 外形（64 网格）──────────────────────────────────────────────────────
const SHEET = 'M16 5h22.2a2 2 0 0 1 1.4.6l12.8 12.8a2 2 0 0 1 .6 1.4V54a5 5 0 0 1-5 5H16a5 5 0 0 1-5-5V10a5 5 0 0 1 5-5Z';
const FOLD = 'M39.1 5.4V15a4 4 0 0 0 4 4h9.5Z';
const FOLDER_BACK = 'M6 15.2a5 5 0 0 1 5-5h11.9a4 4 0 0 1 3 1.36l2.2 2.5a4 4 0 0 0 3 1.36H53a5 5 0 0 1 5 5V49a5 5 0 0 1-5 5H11a5 5 0 0 1-5-5Z';
const FOLDER_FRONT = 'M6 27.3a4.6 4.6 0 0 1 4.6-4.6h42.8a4.6 4.6 0 0 1 4.6 4.6V49a5 5 0 0 1-5 5H11a5 5 0 0 1-5-5Z';
const n = (x) => +x.toFixed(2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function glyphGroup(inner, k, cx, cy, sw, cls = 'g') {
  return `<g class="${cls}" transform="translate(${n(cx - 12 * k)} ${n(cy - 12 * k)}) scale(${k})" stroke-width="${n(sw)}" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
}
const wrap = (size, vb, tier, id, pg, inner, extra = '') =>
  `<svg class="fi fi-${tier}${extra}" data-k="${id}" width="${size}" height="${size}" viewBox="0 0 ${vb} ${vb}" style="--p:var(--pg-${pg})" aria-hidden="true">${inner}</svg>`;

/** 文件图标。name：文件名；size：要画的边长（像素），决定用哪一档。 */
export function fileIcon(name, { size = 32, type = null } = {}) {
  const t = type ? BY_ID[type] : resolve(name);
  if (size <= 22) {
    const inner = XS[t.id] || G[t.glyph] || XS.file;
    return wrap(size, 24, 'xs', t.id, t.pg, `<g stroke-width="${size <= 16 ? 1.8 : 1.7}" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`);
  }
  const l = size >= 48;
  const u = size / 64;                                   // 一格多少像素
  const hair = clamp(size / 56, 1, 1.7) / u;             // 外形描边约 1px，大尺寸到 1.7px
  const tpx = Math.max(1.35, size * (l ? 0.0245 : 0.0305)); // 字形线宽（像素）：小尺寸补粗，大尺寸收细
  const shadow = (d, attrs = '') => (l
    ? `<g class="sh"><path d="${d}" ${attrs} transform="translate(0 3.4)" opacity=".5"/><path d="${d}" ${attrs} transform="translate(0 1.5)"/></g>`
    : `<g class="sh"><path d="${d}" ${attrs} transform="translate(0 1.3)"/></g>`);
  const rect = (x, y, w, h, r) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}Z`;
  let body = '';
  if (t.shape === 'sheet') {
    const ext = extOf(name).toUpperCase();
    const label = l && size >= 56 && ext && ext.length <= 5 ? ext : '';
    const k = label ? 1.12 : 1.25, cy = label ? 32.4 : 37.6;
    body = shadow(SHEET) + `<path class="pp" d="${SHEET}" stroke-width="${n(hair)}"/><path class="fd" d="${FOLD}" stroke-width="${n(hair)}" stroke-linejoin="round"/>`;
    if (t.glyph) body += glyphGroup(G[t.glyph], k, 32, cy, tpx / (k * u));
    if (label) body += `<text class="lb" x="32" y="54.2" text-anchor="middle" font-size="${label.length > 4 ? 6.6 : 7.4}">${label}</text>`;
  } else if (t.shape === 'card') {
    const d = rect(6, 12, 52, 40, 6.5), sw = n(tpx / u);
    body = shadow(d) + `<path class="pp" d="${d}" stroke-width="${n(hair)}"/>`;
    if (t.id === 'image') {
      body += `<g stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"><path class="i" d="M11.5 44.5l9.6-9.3a3.3 3.3 0 0 1 4.6 0l9.6 9.3"/><path class="i" d="M33 39.7l4.6-4.5a3.3 3.3 0 0 1 4.6 0l10.3 10"/><circle class="p" cx="42.6" cy="23.6" r="4.5"/></g>`;
    } else {
      body += (size >= 40 ? `<g class="i2" stroke-width="2.5" stroke-linecap="round"><path d="M12.6 18.2h39" stroke-dasharray="0.01 6.46"/><path d="M12.6 45.8h39" stroke-dasharray="0.01 6.46"/></g>` : '')
        + `<path class="p" d="M27 24.4v15.2a1.7 1.7 0 0 0 2.6 1.44l12.1-7.6a1.7 1.7 0 0 0 0-2.88l-12.1-7.6A1.7 1.7 0 0 0 27 24.4Z"/>`;
    }
  } else {
    const tile = t.shape === 'tile';
    const d = rect(10, 10, 44, 44, tile ? 12.5 : 8.5), k = tile ? 1.16 : 1.3;
    body = shadow(d) + `<path class="pp" d="${d}" stroke-width="${n(hair)}"/>` + glyphGroup(G[t.glyph], k, 32, 32, tpx / (k * u));
  }
  return wrap(size, 64, l ? 'l' : 's', t.id, t.pg, body);
}

/** 文件夹。badge：正面压的线稿（B 的键）；empty：里面没东西；hidden：隐藏项；open：拖放目标张开。 */
export function folderIcon({ size = 32, badge = '', empty = false, hidden = false, open = false } = {}) {
  if (size <= 22) {
    const inner = '<path class="fo-fr" d="M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h6.1a2.6 2.6 0 0 1 2.6 2.6v7.7a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6z"/><path class="fo-ln" d="M3.5 10.5h17"/>';
    return wrap(size, 24, 'xs', 'dir', 'ink', `<g stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`, ' fo' + (hidden ? ' fo-hidden' : ''));
  }
  const l = size >= 48, u = size / 64;
  const hair = n(clamp(size / 56, 1, 1.7) / u);
  const tpx = Math.max(1.3, size * (l ? 0.0235 : 0.028));
  let body = l
    ? `<g class="sh"><path d="${FOLDER_BACK}" transform="translate(0 3.4)" opacity=".5"/><path d="${FOLDER_BACK}" transform="translate(0 1.5)"/></g>`
    : `<g class="sh"><path d="${FOLDER_BACK}" transform="translate(0 1.3)"/></g>`;
  body += `<path class="fo-bk" d="${FOLDER_BACK}" stroke-width="${hair}"/>`;
  if (!empty) body += `<path class="fo-pp" d="M13.5 18.6h37a2.6 2.6 0 0 1 2.6 2.6V34H10.9V21.2a2.6 2.6 0 0 1 2.6-2.6Z" stroke-width="${n(hair * .8)}"/>`;
  let front = `<path class="fo-fr" d="${FOLDER_FRONT}" stroke-width="${hair}"/><path class="fo-hi" d="M10.8 ${n(22.7 + hair)}h42.4" stroke-width="${n(hair)}" stroke-linecap="round"/>`;
  if (badge && B[badge]) {
    const k = l ? .9 : .86;
    front += glyphGroup(B[badge], k, 32, 38.4, tpx / (k * u), 'b');
  }
  body += `<g class="fo-front">${front}</g>`;
  return wrap(size, 64, l ? 'l' : 's', 'dir', 'ink', body, ' fo' + (hidden ? ' fo-hidden' : '') + (open ? ' fo-open' : '') + (empty ? ' fo-empty' : ''));
}

/** 位置（工作空间 / 主目录 / 盘 / 手机 / 这台电脑 / 服务器 / 对话文件夹 / 回收站）：永远是 24 网格线稿 */
export function locIcon(id, { size = 20 } = {}) {
  const L = LOC[id] || LOC.drive;
  return wrap(size, 24, 'xs', 'loc-' + id, L.pg, `<g stroke-width="${size >= 28 ? 1.5 : 1.7}" stroke-linecap="round" stroke-linejoin="round">${L.svg}</g>`);
}

/** 位置 id → 位置字形的键（服务端 /api/project/locations 的 id：ws / home / 各盘符；认不出的按盘画） */
export function locKind(id) {
  const s = String(id || '');
  return ['ws', 'home', 'session', 'phone', 'pc', 'server', 'trash'].includes(s) ? s : 'drive';
}
export { TYPES, BY_ID, LOC, B };
