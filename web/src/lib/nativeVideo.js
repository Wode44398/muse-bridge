// 手机 App 里视频交给原生播放器（Media3 ExoPlayer + SurfaceView，HDR 直通）：网页这一半。
// 接口约定（v1）见 docs/native-video-player.md；原生在 android/…/vp/（VpController / VpView）。
//
// 这里管：能力检测、「这一项原生能不能直接取到」、按约定组 nvOpen 的参数（绝对地址、局域网代理地址还原、隧道备用线路、
// 续播、倍速、鉴权头）、接原生派来的 bridge-nv 事件——收起时回卡片矩形（nvRect）、记续播（同网页播放器：≥30 秒才记、
// 播完清掉）、⋮ 里的文件操作（nvReply）。
// 两个入口：openPreview（lib/preview.svelte.js，App 级打开视频直接交过来，从缩略图长出来）与
// 查看器里的卡片（components/preview/NativeVideoCard.svelte，点播放才交，从卡片画面长出来）。
//
// 不 import preview.svelte.js（它 import 这里）：要动查看器状态的地方由调用方传回调进来。

import { nativeUrls, isOffline } from './server.js';
import { authHeaders } from './api.js';
import { resumeStore, loadAvPrefs, RESUME_MIN } from './avUtil.js';
import { startDownload, hasNativeDownload } from './downloads.svelte.js';
import { hasShare, shareFile, hasOpenWith, openWith, hasReveal, localReveal } from './localfs.js';
import { lang, t } from './i18n.js';

const AS = () => (typeof window !== 'undefined' ? window.AndroidStore : null);
const LS = (() => { try { return window.localStorage; } catch { return null; } })();
const resume = resumeStore(LS);   // 和 VideoPlayer 同一张续播表（pv.resume）
const r1 = (v) => Math.round(v * 10) / 10;

// —— 能力 ——
// 版本号：新 apk 才有 nvVersion。拿到 ≥1 就记住；拿不到的隔一秒再问（壳注入的桥在页面脚本之前就位，这里只是不每次都跨桥）
let ver = 0, verAt = -1e9;
export function nvVersion() {
  if (ver >= 1) return ver;
  const now = Date.now();
  if (now - verAt < 1000) return ver;
  verAt = now;
  try { ver = Number(AS()?.nvVersion?.()) || 0; } catch { ver = 0; }
  return ver;
}
// 触屏（和查看器的 touch 同一口径：不是「能悬停 + 精确指针」）
const isTouch = () => { try { return !window.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch { return false; } };
/** apk 里有原生播放器、并且是触屏 */
export function nvAvailable() { return isTouch() && nvVersion() >= 1; }

/** 续播键（同 VideoPlayer：不随文件版本变） */
export const nvKey = (it) => it?.resumeKey || it?.cacheKey || it?.key || '';

// 手机本地（SAF / 整机文件）且没有 dataUrl：原生按 rel 自己解析成 content://
const localRel = (it) => (it?.saveTarget?.origin === 'local' && !it.dataUrl && it.saveTarget.rel ? String(it.saveTarget.rel) : '');

// 原生能直接取的地址：http(s)，且不在 App 自己的页面源上（appassets 下除了局域网代理——nativeUrls 已还原——
// 就是 /__localfile 这类只有 WebView 认得的地址）。返回 [主, 备?] 或 null
function fetchable(url) {
  const u = nativeUrls(url);
  if (!u) return null;
  if (isOffline()) { try { if (new URL(u[0]).origin === location.origin) return null; } catch { return null; } }
  return u;
}

/** 这一项原生能不能直接取到（blob: / data: 的视频照旧走网页播放器） */
export function nvCanTake(it) {
  if (!it || it.kind !== 'video') return false;
  if (it.origin === 'local' || it.saveTarget?.origin === 'local') return !!localRel(it);
  return !!fetchable(it.url);
}

// —— 卡片 / 原生交回来的东西 ——
// 媒体信息（卡片预取：时长、尺寸、同名字幕），按续播键记；组包时补进去
const info = new Map();
export function nvNote(it, patch) {
  const k = nvKey(it);
  if (!k || !patch) return;
  info.set(k, { ...(info.get(k) || {}), ...patch });
}
export const nvKnown = (it) => info.has(nvKey(it));
export const nvInfo = (it) => info.get(nvKey(it)) || null;

// 原生收起时交回的 { t, dur, frame, ended }：卡片重挂（翻走再翻回来、查看器重开）也接着显示那一帧。
// frame 是整帧 JPEG 的 dataURL（一两百 KB），只留最近几条
const last = new Map();
function keepLast(key, v) {
  last.delete(key);
  last.set(key, v);
  while (last.size > 6) last.delete(last.keys().next().value);
}
export const nvLast = (it) => last.get(nvKey(it)) || null;

// 挂着的卡片：{ key, rect() → {x,y,w,h,r,fit}|null, onClosing(last), onClosed() }。原生收起时按续播键找卡片要矩形
const cards = new Set();
export function nvRegisterCard(c) { cards.add(c); return () => cards.delete(c); }

/** 把调用方给的矩形（对象或返回矩形的函数；{x,y,w,h} 或 DOMRect）规整成约定的 {x,y,w,h,r}；不在屏上给 null */
export function nvRectOf(src, radius = 0) {
  let r = src;
  if (typeof r === 'function') { try { r = r(); } catch { r = null; } }
  if (!r) return null;
  const x = +r.x, y = +r.y, w = +(r.w ?? r.width), h = +(r.h ?? r.height);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  const vw = window.innerWidth, vh = window.innerHeight;
  if (x + w <= 0 || y + h <= 0 || x >= vw || y >= vh) return null;
  return { x: r1(x), y: r1(y), w: r1(w), h: r1(h), r: Number.isFinite(+r.r) ? +r.r : radius };
}

// —— 组包 ——
// ⋮ 里这一项能做的文件操作：网页这边真能做的才给（同查看器 ⋮ 的通用项，kit/actions.js commonMenu）
function actsOf(it) {
  const out = [];
  const rel = localRel(it);
  const net = !rel && !!fetchable(it.url);
  if (it.downloadHref && hasNativeDownload() && nativeUrls(it.downloadHref)) out.push('download');
  if (hasShare() && (rel || net)) out.push('share');
  if (hasOpenWith() && (rel || net)) out.push('openWith');
  // 在文件夹中显示：只有手机本地文件能做（系统文件管理器打开所在文件夹）；工作空间里的文件网页这边定位不过去，不给
  if (rel && hasReveal()) out.push('reveal');
  return out;
}
function buildItem(it) {
  const key = nvKey(it), rel = localRel(it);
  const o = { key, name: it.name || '', urls: rel ? [] : fetchable(it.url) || [] };
  if (rel) o.local = rel;
  else {
    const s = it.streamUrl ? fetchable(it.streamUrl) : null;
    if (s) o.stream = s;
    const p = it.streamProbeUrl ? fetchable(it.streamProbeUrl) : null;
    if (p) o.probe = p[0];
  }
  // 海报：本地视频的海报是 /__localfile 衍生档，原生取不到（它有 rel，自己抽帧）
  const ps = it.poster && it.poster !== it.url ? fetchable(it.poster) : null;
  if (ps) o.poster = ps[0];
  const m = info.get(key) || {};
  const dur = Number(it.duration) > 0 ? +it.duration : Number(m.dur) > 0 ? +m.dur : 0;
  if (dur) o.dur = dur;
  const w = Number(it.width) || Number(m.w) || 0, h = Number(it.height) || Number(m.h) || 0;
  if (w > 0 && h > 0) { o.w = w; o.h = h; }
  if (Number.isFinite(it.size) && it.size >= 0) o.size = it.size;
  if (Number(it.mtime) > 0) o.mtime = +it.mtime;
  if (Array.isArray(m.subs) && m.subs.length) o.subs = m.subs;
  const a = actsOf(it);
  if (a.length) o.acts = a;
  return o;
}
// 「从 x:xx 继续」：同 VideoPlayer 的 offerResume（≥30 秒、离结尾超过 10 秒）
function resumeAt(it) {
  const r = resume.get(nvKey(it));
  const d = Number(it.duration) || Number(info.get(nvKey(it))?.dur) || 0;
  if (!r || !(r.t >= RESUME_MIN) || (d > 0 && r.t >= d - 10)) return 0;
  return r1(r.t);
}

// —— 交接 ——
// 当前这次交接：{ id, src（交出去的原条目）, keys, index, origin(i) → 矩形, onItem(i, d), onClosed(d) }
let sess = null;
export const nvActive = () => !!sess;

/**
 * 交给原生播放器。items = 查看器条目（只放原生能取到的视频，顺序不变）；index = 先放哪一项。
 * opts：rect（画面此刻的矩形，经 nvRectOf 规整过的）、fit、frame、t（从第几秒开始）、
 *       origin(i)（卡片不在时第 i 项收回到哪：直接打开时的缩略图）、onItem(i, d)、onClosed(d)。
 * 返回 false = 原生没接（旧 apk / 正在开 / 参数不对），调用方照旧自己播。
 */
export function nvOpen(items, index, opts = {}) {
  const S = AS();
  if (!S || typeof S.nvOpen !== 'function' || !Array.isArray(items) || !items[index]) return false;
  const id = 'nv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const it = items[index];
  const p = { id, index, items: items.map(buildItem), play: true, fit: opts.fit === 'cover' ? 'cover' : 'contain', lang: lang() === 'en' ? 'en' : 'zh' };
  if (opts.t > 0) p.t = r1(opts.t);
  else { const at = resumeAt(it); if (at > 0) p.resume = at; }
  if (opts.rect) p.rect = { x: opts.rect.x, y: opts.rect.y, w: opts.rect.w, h: opts.rect.h, r: opts.rect.r || 0 };
  if (opts.frame && /^data:image\//.test(opts.frame)) p.frame = opts.frame;
  const rate = loadAvPrefs(LS).rate;
  if (rate !== 1) p.rate = rate;
  const hd = authHeaders();
  if (Object.keys(hd).length) p.headers = hd;
  let ok = false;
  try { const r = S.nvOpen(JSON.stringify(p)); ok = r === true || r === 'true'; } catch { ok = false; }
  if (!ok) return false;
  sess = { id, src: items.slice(), keys: p.items.map((x) => x.key), index, origin: opts.origin || null, onItem: opts.onItem || null, onClosed: opts.onClosed || null };
  return true;
}

/** 网页要求原生收起（页面要重载 / 退出登录）；原生照常发 closing / closed */
export function nvCloseAll() {
  const s = sess;
  if (!s) return;
  try { AS()?.nvClose?.(s.id); } catch {}
}

// 事件里的下标：越界就按续播键找
function idxOf(s, d) {
  const i = Number(d.index);
  if (Number.isInteger(i) && i >= 0 && i < s.keys.length && (!d.key || s.keys[i] === d.key)) return i;
  const j = d.key ? s.keys.indexOf(d.key) : -1;
  return j >= 0 ? j : Math.max(0, Math.min(s.keys.length - 1, Number.isInteger(i) ? i : 0));
}

// 续播记账（同 VideoPlayer：≥30 秒才记，播完清掉）。不认交接编号也照记——页面重载后原生可能还开着
function noteResume(d) {
  const key = typeof d.key === 'string' ? d.key : '';
  if (!key) return;
  if (d.ended) { resume.clear(key); return; }
  const tt = Number(d.t);
  if (tt >= RESUME_MIN) resume.set(key, tt, Number(d.dur) || 0);
}

// 收起：先让卡片换上交回的那一帧（同步改状态），再量矩形回 nvRect。约定是 150ms 内回：
// 等一帧让查看器把换到的那一项挂上（列表换过项时），后台页面不出帧就由 60ms 的计时兜底
function replyRect(d, s) {
  let sent = false;
  const send = () => {
    if (sent) return;
    sent = true;
    let r = null;
    try {
      for (const c of cards) if (c.key === d.key && (r = c.rect?.())) break;
      if (!r && s?.origin) { const o = s.origin(idxOf(s, d)); if (o) r = o; }
    } catch { r = null; }
    try { AS()?.nvRect?.(d.id, r ? JSON.stringify(r) : 'null'); } catch {}
  };
  try { requestAnimationFrame(send); } catch {}
  setTimeout(send, 60);
}

function toast(text, kind) { import('./toast.svelte.js').then((m) => m.showToast(text, kind)).catch(() => {}); }

// ⋮ 里点了文件操作。reveal 是原生先收起再发的，失败只能在网页上提示；其余回 nvReply 由原生提示
function doAct(d, s) {
  const act = String(d.act || '');
  const reply = (o) => { try { AS()?.nvReply?.(d.id, JSON.stringify({ act, ...o })); } catch {} };
  const it = s ? s.src[idxOf(s, d)] : null;
  if (!it || (d.key && nvKey(it) !== d.key)) { reply({ error: t('打开失败') }); return; }
  const rel = localRel(it);
  if (act === 'download') {
    const id = it.downloadHref ? startDownload({ url: it.downloadHref, name: it.name, quiet: true }) : false;
    reply(id ? { dl: String(id) } : { error: t('下载失败') });
  } else if (act === 'share' || act === 'openWith') {
    const u = rel ? '' : fetchable(it.url)?.[0] || '';
    const ok = (rel || u) && (act === 'share' ? shareFile(u, rel, it.name, !!rel) : openWith(u, rel, it.name, !!rel));
    reply(ok ? { ok: true } : { error: act === 'share' ? t('分享失败') : t('打开失败') });
  } else if (act === 'reveal') {
    const ok = !!rel && localReveal(rel);
    if (!ok) toast(t('无法打开文件管理器'), 'err');
    reply(ok ? { ok: true } : { error: t('无法打开文件管理器') });
  } else reply({ error: t('暂不支持') });
}

function onEvent(e) {
  const d = e?.detail;
  if (!d || typeof d !== 'object' || typeof d.id !== 'string') return;
  const s = sess && sess.id === d.id ? sess : null;
  switch (d.type) {
    case 'open': break;   // 盖上了：卡片不占屏幕常亮 / 媒体会话，没什么要交
    case 'pos': if (s) s.index = idxOf(s, d); noteResume(d); break;
    case 'item':
      if (!s) break;
      s.index = idxOf(s, d);
      try { s.onItem?.(s.index, d); } catch {}
      break;
    case 'closing': {
      noteResume(d);
      if (typeof d.key === 'string' && d.key) {
        const v = { t: Math.max(0, Number(d.t) || 0), dur: Math.max(0, Number(d.dur) || 0), frame: typeof d.frame === 'string' && /^data:image\//.test(d.frame) ? d.frame : '', ended: !!d.ended };
        keepLast(d.key, v);
        for (const c of cards) if (c.key === d.key) { try { c.onClosing?.(v); } catch {} }
      }
      replyRect(d, s);
      break;
    }
    case 'closed':
      noteResume(d);
      for (const c of cards) if (c.key === d.key) { try { c.onClosed?.(); } catch {} }
      if (!s) break;
      sess = null;
      try { s.onClosed?.(d); } catch {}
      break;
    case 'act': doAct(d, s); break;
    default: break;
  }
}

if (typeof window !== 'undefined') {
  // 开发时热更新会重跑本模块：先摘掉上一份监听
  try { window.__bridgeNvOff?.(); } catch {}
  const onHide = () => nvCloseAll();
  window.addEventListener('bridge-nv', onEvent);
  window.addEventListener('pagehide', onHide);
  window.__bridgeNvOff = () => { window.removeEventListener('bridge-nv', onEvent); window.removeEventListener('pagehide', onHide); };
}
