import path from 'node:path';
import { closeSync, createReadStream, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { Readable, pipeline } from 'node:stream';

export const MIME_TYPES = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yaml: 'application/yaml; charset=utf-8',
  yml: 'application/yaml; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus',
  weba: 'audio/webm',
  oga: 'audio/ogg',
  amr: 'audio/amr',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  apk: 'application/vnd.android.package-archive',
});

// These types can execute script, style, or active markup when served from the
// bridge origin. File-preview/download endpoints use safe=true and expose source
// text instead; metadata sent to an agent can still request the real MIME.
const ACTIVE_TEXT_EXTENSIONS = new Set([
  'html', 'htm', 'svg', 'xml', 'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx', 'css',
  'vue', 'py', 'rb', 'go', 'rs', 'sh', 'bat', 'ps1', 'ini', 'toml', 'conf',
  'env', 'sql', 'yaml', 'yml',
]);

export function fileExtension(name = '') {
  return path.extname(String(name)).slice(1).toLowerCase();
}

export function mimeType(name, { safe = false, fallback = 'application/octet-stream' } = {}) {
  const ext = fileExtension(name);
  if (safe && ACTIVE_TEXT_EXTENSIONS.has(ext)) return 'text/plain; charset=utf-8';
  return MIME_TYPES[ext] || fallback;
}

// Preserve the established workspace semantics: client traversal and drive
// segments are discarded, then the rebuilt path is checked under the root.
// 「target 是不是落在 root 之内」的字面前缀判定。
//
// 必须走这个函数、别再手写 `startsWith(root + path.sep)`：**盘根**（'D:\'）经 path.resolve
// 出来【自带】尾分隔符，再拼一个就成了 'D:\\'，于是它的任何子路径都过不了前缀判定。
// 症状：「新建项目」位置栏点进 C:/D: 下的【任何】文件夹都 HTTP 403（不分名字，
// 'Program Files' 与 '.Root' 一样中招），而盘根自己因为 target===base 反而列得出来，
// 看起来就像「只有这个文件夹坏了」。
export function withinRoot(root, target) {
  const base = path.resolve(root);
  const abs = path.resolve(target);
  if (abs === base) return true;
  return abs.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

export function safeJoin(root, rel) {
  const base = path.resolve(root);
  const parts = String(rel || '')
    .split(/[\\/]+/)
    .filter((part) => part && part !== '.' && part !== '..' && !/^[a-zA-Z]:$/.test(part));
  const target = path.resolve(base, ...parts);
  return withinRoot(base, target) ? target : null;
}

export function isPathInside(file, root, { resolveLinks = true } = {}) {
  if (!root) return false;
  try {
    const base = resolveLinks ? realpathSync(root) : path.resolve(root);
    const target = resolveLinks ? realpathSync(file) : path.resolve(file);
    const rel = path.relative(base, target);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

// One RFC 7233 byte range only. Multi-range requests are rejected instead of
// being partially/misleadingly honored. Returns null when there is no Range.
export function parseByteRange(value, total) {
  if (value === undefined || value === null || value === '') return null;
  if (!Number.isSafeInteger(total) || total <= 0) return { unsatisfiable: true };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(value).trim());
  if (!match || (!match[1] && !match[2])) return { unsatisfiable: true };

  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { unsatisfiable: true };
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }

  const start = Number(match[1]);
  let end = match[2] ? Number(match[2]) : total - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || start >= total || end < start) return { unsatisfiable: true };
  end = Math.min(end, total - 1);
  return { start, end };
}

// 强 ETag：大小 + 毫秒 mtime（同名覆盖必然变其一）
export const fileEtag = (st) => '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
function ifRangeMatches(v, etag, st) {
  if (v.startsWith('"') || v.startsWith('W/')) return v === etag;   // 弱 ETag 不能用于 If-Range
  const t = Date.parse(v);
  return Number.isFinite(t) && Math.floor(st.mtimeMs / 1000) * 1000 <= t;
}
// 条件请求的两个判断。按次计数的分享直链在发文件之前就要知道「这次会不会发字节、从哪里发起」，
// 与 streamFile 共用同一份，两处结论才不会分叉（分叉就是少计或多计一次）。
export const validatorHeaders = (st, etag = fileEtag(st)) => ({ ETag: etag, 'Last-Modified': new Date(st.mtimeMs).toUTCString() });
export function isNotModified(req, etag) {
  const inm = req.headers['if-none-match'];
  return !!inm && String(inm).split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}
// 真正生效的区间：If-Range 对不上时 Range 整个不算数（返回 null，按整份发）；其余同 parseByteRange
export function effectiveRange(req, st, { etag = fileEtag(st), total = st.size } = {}) {
  const range = req.headers.range;
  const ifRange = req.headers['if-range'];
  if (range && ifRange && !ifRangeMatches(String(ifRange).trim(), etag, st)) return null;
  return parseByteRange(range, total);
}

// —— wav 播放视图 ——
// Lyria 出的音乐在 data 块后面还挂着一个 C2PA 块（内容凭证，约 7.7KB）。浏览器的 wav 解析器读完头会跳到文件尾去读它，
// 文件一大（实测 16MB 起；6MB 的整段已在缓冲里，不用另取），安卓 WebView 的媒体加载器就停住：
// 不出元数据、不报错、也不再发请求，播放键一直转（12-10，S25 / Fold 实测，局域网代理和隧道一样；去掉尾块 44ms 出时长）。
// 所以给播放用的响应只发到 data 块末尾，RIFF 头里的总长跟着改；磁盘上的原文件不动（下载 / 另存仍是原样）。
// 只认 data 块长度在文件范围内的：流式写出的 wav 常把 data 长度写成占位大数，这种不改。
const wavViews = new Map();   // file → { size, mtimeMs, view }
export function wavPlayableView(file, st) {
  if (!/\.wav$/i.test(String(file)) || !st || st.size < 44) return null;
  const hit = wavViews.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.view;
  let view = null;
  let fd = null;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(Math.min(st.size, 1 << 16));
    readSync(fd, head, 0, head.length, 0);
    if (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE') {
      let off = 12;
      while (off + 8 <= head.length) {
        const id = head.toString('ascii', off, off + 4);
        const len = head.readUInt32LE(off + 4);
        if (id === 'data') {
          const end = off + 8 + len + (len & 1);
          if (len > 0 && end < st.size) {
            const h = Buffer.from(head.subarray(0, 8));
            h.writeUInt32LE(end - 8, 4);
            view = { size: end, head: h };
          }
          break;
        }
        off += 8 + len + (len & 1);
      }
    }
  } catch { view = null; } finally { if (fd !== null) try { closeSync(fd); } catch {} }
  if (wavViews.size > 200) wavViews.clear();
  wavViews.set(file, { size: st.size, mtimeMs: st.mtimeMs, view });
  return view;
}
async function* viewChunks(file, view, start, end, readOptions) {
  const n = view.head.length;
  if (start < n) yield view.head.subarray(start, Math.min(n, end + 1));
  if (end >= n) yield* createReadStream(file, { ...readOptions, start: Math.max(start, n), end });
}

export function streamFile(req, res, file, options = {}) {
  const st = options.stat || statSync(file);
  if (!st.isFile()) throw Object.assign(new Error('not found'), { status: 404 });
  if (options.cleanup) res.once('close', () => { try { options.cleanup(); } catch {} });

  const rangeEnabled = options.range !== false;
  const headers = {
    'Content-Type': options.contentType || mimeType(options.name || file, { safe: options.safeMime !== false }),
    ...(rangeEnabled ? { 'Accept-Ranges': 'bytes' } : {}),
    ...(options.cacheControl ? { 'Cache-Control': options.cacheControl } : {}),
    ...(options.headers || {}),
  };
  if (options.disposition) headers['Content-Disposition'] = options.disposition;
  else if (options.downloadName) {
    headers['Content-Disposition'] = `${options.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(options.downloadName)}`;
  }

  // wav 播放视图（options.wavPlayable）：data 块后面挂着的块不发，见 wavPlayableView
  const view = options.wavPlayable ? wavPlayableView(file, st) : null;
  const total = view ? view.size : st.size;

  // validators：URL 只含路径、文件会被同名覆盖的接口（会话产物）带上 ETag / Last-Modified，配 no-cache 每次回源校验：
  // 没变回 304，变了给新字节；If-Range 对不上（缓存的是旧版本的分段）就忽略 Range 整份重发，免得新旧字节拼在一起。
  // 播放视图和原文件是两份不同的内容，ETag 加后缀区分；要先得出最终的 ETag 再去比对，否则认不出自己发出去的那个
  const etag = view ? fileEtag(st).replace(/"$/, '-p"') : fileEtag(st);
  if (options.validators) {
    const validators = validatorHeaders(st, etag);
    Object.assign(headers, validators);
    if (isNotModified(req, etag)) {
      res.writeHead(304, { ...validators, ...(headers['Cache-Control'] ? { 'Cache-Control': headers['Cache-Control'] } : {}) });
      res.end();
      return { status: 304 };
    }
  }

  const range = !rangeEnabled ? null
    : options.validators ? effectiveRange(req, st, { etag, total }) : parseByteRange(req.headers.range, total);
  if (range?.unsatisfiable) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${total}`, 'Content-Length': 0 });
    res.end();
    return { status: 416 };
  }

  const readOptions = options.highWaterMark ? { highWaterMark: options.highWaterMark } : {};
  const body = (start, end) => (view ? Readable.from(viewChunks(file, view, start, end, readOptions)) : createReadStream(file, { ...readOptions, start, end }));
  if (range) {
    const { start, end } = range;
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    pipeline(body(start, end), res, () => {});
    return { status: 206, start, end };
  }

  res.writeHead(200, { ...headers, 'Content-Length': total });
  // 0 字节（刚新建的空文件）：没有可读区间，createReadStream({ end: -1 }) 会同步抛 ERR_OUT_OF_RANGE，直接结束
  if (total === 0) { res.end(); return { status: 200 }; }
  pipeline(body(0, total - 1), res, () => {});
  return { status: 200 };
}
