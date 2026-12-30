// 公开凭证式文件分享（capability URL）：把工作空间里的一个文件发成公网直链 /s/<token>，
// 给只认 URL 的外部服务（生图 / 生视频平台的参考图、webhook、云端转码）和群机器人用。
//
//   POST /api/share         （登录鉴权）body { path, ttlSeconds? | ttlHours?, password?, maxDownloads?, inline?, ws? }
//        → { ok, token, name, size, mime, path:'/s/<token>', url?, expiresAt, maxDownloads?, locked }
//   GET|HEAD /s/<token>     （公开）文件字节：Content-Type / Content-Length / Content-Disposition，支持 Range；
//        带 ETag / Last-Modified，认 If-Range 与 If-None-Match
//   GET  /api/share/list    （登录鉴权）自己铸的 /s/ 直链与 /w/ 分享空间；主机带 all=1 看全部
//   POST /api/share/revoke  （登录鉴权）body { token } → 作废一条 /s/ 或 /w/，之后立即 404
//
// 安全模型 = 能力 URL，同 pv-<token> 预览子域：token 是 128bit 随机串、猜不出；铸链本身受正常鉴权把关
// （只能给自己工作区内的文件铸链）。这是唯一不经鉴权就能拿到工作空间字节的路径，所以：① 只认铸链时存下的
// {root, rel}，取件时绝不接受客户端传入路径；② 铸链和每次取件都过 share/link-guard.mjs（真实路径在根内、
// 数据根与 .bridge 不出）；③ token 带有效期与可选的取件次数，到了即删。

import path from 'node:path';
import crypto from 'node:crypto';
import { requireCtx } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import { mimeType, streamFile, fileEtag, isNotModified, effectiveRange, validatorHeaders } from '../runtime/http-file.mjs';
import { shareOrigin } from '../config/index.mjs';
import { can } from '../runtime/principal.mjs';
import { makePwRec, checkPw, allowAttempt, clearAttempts, gateHtml, goneHtml, pageLang } from './share-gate.mjs';
import { hasLockedShareSpace, unlockShareSpace, listShareSpaces, revokeShareSpace } from './share-space.mjs';
import { authorizeProjectPath } from '../project-paths.mjs';
import * as links from './share/link-store.mjs';
import { resolveShareFile } from './share/link-guard.mjs';

// 不传有效期时 7 天：只为兼容直接调这个接口的老调用方（群机器人走的是 /api/share-space，不受它影响）；
// 插件 ctx.share.file 与 agent 操作都显式传 1 小时。
const DEFAULT_TTL_S = 7 * 24 * 3600;
const MIN_TTL_S = 60;
const MAX_TTL_S = 30 * 24 * 3600;      // 上限 30 天
const MAX_DOWNLOADS = 100;
const MAX_SHARE = 2_000_000_000;       // 单文件上限 2GB（流式，不占内存）

// 浏览器能安全内联展示的类型（点开即预览，其它缺省强制下载）。
const INLINE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'mp4', 'webm', 'mov', 'm4v', 'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'pdf', 'txt', 'md', 'markdown', 'json', 'csv', 'log']);

const bad = (res, code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(msg); };
const okJson = (res, obj) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const publicUrl = (rel) => (shareOrigin() ? shareOrigin() + rel : null);

// 返回秒数；带了 ttlSeconds / ttlHours 却不是有限数时返回 null（报 400，不悄悄退回 7 天缺省）
export function ttlSecondsOf(body) {
  if (body.ttlSeconds != null && !Number.isFinite(body.ttlSeconds)) return null;
  if (body.ttlHours != null && !Number.isFinite(body.ttlHours)) return null;
  if (Number.isFinite(body.ttlSeconds)) return Math.max(MIN_TTL_S, Math.min(MAX_TTL_S, Math.round(body.ttlSeconds)));
  if (Number.isFinite(body.ttlHours)) return Math.max(1, Math.min(MAX_TTL_S / 3600, Math.round(body.ttlHours))) * 3600;
  return DEFAULT_TTL_S;
}

// POST /api/share —— 为调用者工作区内某文件铸一枚下载 token。
async function handleMint(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body; try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  if (body.ws) {
    if (!ctx.shell) return bad(res, 403, 'workspace tools require Pro');
    try { ctx = { ...ctx, cwd: authorizeProjectPath(ctx, body.ws) }; }
    catch (e) { return bad(res, e?.status || 403, e?.message || 'forbidden'); }
  }
  const ttl = ttlSecondsOf(body);
  if (ttl == null) return bad(res, 400, '有效期必须为秒数');
  const root = path.resolve(ctx.cwd);
  // 按身份的 dataDir 护 .bridge，不按 ws 换过的根（见 link-guard.mjs ③）
  const sysDir = ctx.sandbox && ctx.dataDir ? path.resolve(ctx.dataDir) : '';
  const hit = resolveShareFile(root, body.path, { sysDir });
  if (hit.error) return bad(res, hit.status, hit.error);
  if (hit.st.isDirectory()) return bad(res, 400, '仅可分享文件，不支持文件夹');
  if (hit.st.size > MAX_SHARE) return bad(res, 413, '文件过大（分享上限 2 GB）');
  // 可选分享密码：存 scrypt 哈希 + 解锁凭证，取件时凭 ?k=<unlock> 或 HTTP Basic 放行（见 share-gate.mjs）。
  const pw = typeof body.password === 'string' ? body.password.trim() : '';
  if (pw.length > 64) return bad(res, 400, '密码过长（上限 64 字符）');
  let maxDownloads = 0;
  if (body.maxDownloads != null) {
    maxDownloads = Number(body.maxDownloads);
    if (!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > MAX_DOWNLOADS) return bad(res, 400, `取件次数必须为 1–${MAX_DOWNLOADS} 的整数`);
  }
  const rel = path.relative(root, hit.abs).split(path.sep).join('/');
  const now = Date.now();
  const token = crypto.randomBytes(16).toString('base64url');   // ~128bit，不可猜
  const rec = links.put(token, {
    root, rel, name: path.basename(hit.abs), owner: ctx.key, ...(sysDir ? { sysDir } : {}),
    size: hit.st.size, mime: mimeType(hit.abs, { safe: true }),
    createdAt: now, expiresAt: now + ttl * 1000, hits: 0,
    ...(maxDownloads ? { maxDownloads, downloads: 0 } : {}),
    ...(typeof body.inline === 'boolean' ? { inline: body.inline } : {}),
    ...(pw ? await makePwRec(pw) : {}),
  });
  const relUrl = '/s/' + token;
  okJson(res, {
    ok: true, token, name: rec.name, size: rec.size, mime: rec.mime, path: relUrl, url: publicUrl(relUrl),
    expiresAt: rec.expiresAt, ...(maxDownloads ? { maxDownloads } : {}), locked: !!pw,
  });
}

// POST /api/share-unlock —— 公开（它就是密码闸本身）：验对密码换 unlock 凭证 k。
// 同时服务 /s/（本 store）与 /w/（share-space store），token 128bit 随机不会撞。
async function handleUnlock(req, res) {
  let body; try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  const token = String(body.token || '').trim();
  const password = String(body.password || '');
  if (!token || !password) return bad(res, 400, 'missing token/password');
  const { rec } = links.lookup(token);
  const liveFile = !!(rec && rec.pwHash);
  const liveSpace = !liveFile && hasLockedShareSpace(token);
  // Only real locked shares get a token bucket. Random public input must not be
  // able to grow the attempts table without bound.
  if (!liveFile && !liveSpace) return bad(res, 403, '密码不正确');
  if (!allowAttempt(token)) return bad(res, 429, '尝试过于频繁，请稍后重试');
  let k = null;
  if (liveFile) {
    k = await checkPw(rec, password) ? rec.unlock : null;
  } else {
    k = await unlockShareSpace(token, password);
  }
  if (!k) return bad(res, 403, '密码不正确');
  clearAttempts(token);
  okJson(res, { ok: true, k });
}

const GONE_PAGE = goneHtml('file');
const GONE_PAGE_EN = goneHtml('file', 'en');   // 浏览器语言不是中文的访客（见 pageLang）
// 不存在 / 撤销 = 404；知道是过期或次数用完 = 410
const gone = (res, status = 404) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(pageLang(res.req) === 'en' ? GONE_PAGE_EN : GONE_PAGE); };

// 带密码的直链：浏览器走密码页换 ?k=；外部服务这类程序拿不到密码页，可以用 HTTP Basic（用户名随意、口令 = 密码）。
// 返回 'ok' | 'gate'（出密码页）| 'denied'（Basic 口令错）| 'limited'（试太多，与 /api/share-unlock 同一个限速桶）
async function passGate(req, url, token, rec) {
  if (!rec.pwHash) return 'ok';
  if ((url.searchParams.get('k') || '') === rec.unlock) return 'ok';
  const m = /^Basic\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return 'gate';
  if (!allowAttempt(token)) return 'limited';
  let pass = '';
  try { const s = Buffer.from(m[1], 'base64').toString('utf8'); pass = s.slice(s.indexOf(':') + 1); } catch {}
  if (pass && await checkPw(rec, pass)) { clearAttempts(token); return 'ok'; }
  return 'denied';
}

// 取件方摘要（来源 IP + UA）：续段免计次只认用掉那次计次的同一方。只有 socket 对端是回环（本机 cloudflared
// 转进来的）才认 CF-Connecting-IP，直连时这个头可以随便伪造。
const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
function clientOf(req) {
  const sock = String(req.socket?.remoteAddress || '');
  const ip = isLoopback(sock) ? String(req.headers['cf-connecting-ip'] || sock).trim() : sock;
  return crypto.createHash('sha256').update(ip + '|' + String(req.headers['user-agent'] || '')).digest('base64url').slice(0, 16);
}

function dispositionOf(rec, ext, url) {
  if (url.searchParams.get('dl') === '1' || rec.inline === false) return true;
  if (rec.inline === true) return false;
  return !INLINE.has(ext);
}

// GET|HEAD /s/<token> —— 公开下载。只认存下的 {root, rel}，绝不吃客户端路径。
async function handleServe(req, res, url) {
  let token = '';
  try { token = decodeURIComponent(url.pathname.slice(3)); } catch { return gone(res); }
  const { rec, state } = links.lookup(token);
  if (!rec) return gone(res, state === 'missing' ? 404 : 410);
  const gate = await passGate(req, url, token, rec);
  if (gate === 'gate') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(gateHtml('/s/', token, pageLang(req)));
    return;
  }
  if (gate === 'limited') {
    res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '600', 'Cache-Control': 'no-store' });
    res.end('尝试过于频繁，请稍后重试');
    return;
  }
  if (gate === 'denied') {
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'WWW-Authenticate': 'Basic realm="share", charset="UTF-8"', 'Cache-Control': 'no-store' });
    res.end('密码不正确');
    return;
  }
  // 纵深复核：铸链之后文件被换成指向外面的链接，或存储被篡改，都走不出 root
  const hit = resolveShareFile(rec.root, rec.rel, { sysDir: rec.sysDir || (rec.sys ? path.join(rec.root, '.bridge') : '') });
  if (hit.error || hit.st.isDirectory()) return gone(res);
  const st = hit.st;
  const ext = path.extname(hit.abs).slice(1).toLowerCase();
  const ct = mimeType(hit.abs, { safe: true });
  const download = dispositionOf(rec, ext, url);
  const headers = { 'X-Content-Type-Options': 'nosniff' };
  if (req.method === 'HEAD') {
    // HEAD 不读文件、不计次：外部服务常先探一下类型和大小。次数已用完（只剩续传窗口）就按已失效回
    if (links.isClosing(rec)) return gone(res, 410);
    res.writeHead(200, {
      ...headers, ...validatorHeaders(st), 'Content-Type': ct, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=30',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(rec.name)}`,
    });
    res.end();
    return;
  }
  // 只有真会发出字节的请求才计次：304、416 都不发。起点要按生效的区间算——If-Range 对不上时发的是整份，
  // 照请求里的 Range 当续段放行，拿过一次的人就能用对不上的 If-Range 反复取整份
  if (!isNotModified(req, fileEtag(st))) {
    const range = effectiveRange(req, st);
    if (!range?.unsatisfiable && !links.admit(rec, range ? range.start : 0, clientOf(req))) return gone(res, 410);
  }
  streamFile(req, res, hit.real, {
    stat: st,
    contentType: ct,
    cacheControl: 'private, max-age=30',
    highWaterMark: 1 << 20,
    headers,
    validators: true,
    downloadName: rec.name,
    download,
  });
}

// 一条登记 → 列表项（不含 root、密码哈希等内部字段）
function fileItem(token, rec) {
  const p = '/s/' + token;
  return {
    kind: 'file', token, name: rec.name, rel: rec.rel, size: rec.size, mime: rec.mime || mimeType(rec.name, { safe: true }),
    path: p, url: publicUrl(p), createdAt: rec.createdAt, expiresAt: rec.expiresAt, hits: rec.hits || 0,
    ...(rec.maxDownloads ? { maxDownloads: rec.maxDownloads, downloads: rec.downloads || 0 } : {}),
    locked: !!rec.pwHash, ...(rec.owner ? { owner: rec.owner } : {}),
  };
}

// GET /api/share/list —— 自己铸的直链与分享空间（新的在前）。主机带 all=1 看全部人的。
function handleList(req, res, url, identify) {
  const ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  const all = url.searchParams.get('all') === '1' && can(ctx, 'server.manage');
  const mine = (rec) => all || rec.owner === ctx.key;
  const files = links.entries(mine).map(([tok, rec]) => fileItem(tok, rec));
  const spaces = listShareSpaces(mine).map((s) => ({ ...s, url: publicUrl(s.path) }));
  okJson(res, { links: [...files, ...spaces].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)) });
}

// POST /api/share/revoke —— 作废一条 /s/ 或 /w/。只能撤自己铸的；主机能撤任何人的。
async function handleRevoke(req, res, identify) {
  const ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body; try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  const token = String(body.token || '').trim();
  if (!token) return bad(res, 400, 'missing token');
  const admin = can(ctx, 'server.manage');
  const rec = links.get(token);
  if (rec) {
    if (!admin && rec.owner !== ctx.key) return bad(res, 404, '未找到该链接');
    links.remove(token);
    return okJson(res, { ok: true, kind: 'file', token });
  }
  const r = await revokeShareSpace(token, admin ? null : ctx.key);
  if (!r) return bad(res, 404, '未找到该链接');
  okJson(res, { ok: true, kind: 'space', token });
}

// 删号时作废这个属主铸过的全部 /s/ 直链（runtime/account-lifecycle.mjs 按名字探测并调用）
export function revokeSharesOf(ownerKey) { return links.removeOwner(ownerKey); }

export function registerShareRoutes(router, { identify }) {
  router.on('POST', '/api/share', (req, res) => handleMint(req, res, identify));
  router.on('GET', '/api/share/list', (req, res, url) => handleList(req, res, url, identify));
  router.on('POST', '/api/share/revoke', (req, res) => handleRevoke(req, res, identify));
  router.on('POST', '/api/share-unlock', (req, res) => handleUnlock(req, res));   // 公开：密码换 k 凭证（/s/ + /w/ 共用）
  // /s/<token> 的 token 是动态段，mini-router 只做精确匹配 → 用中间件按前缀接管。
  // 放行非 /s/ 请求（返回 undefined 继续分派）；命中则处理并 return false 截停。
  router.use(async (req, res, url) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !url.pathname.startsWith('/s/') || url.pathname.length <= 3) return;
    await handleServe(req, res, url);
    return false;
  });
}
