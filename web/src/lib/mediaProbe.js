// 聊天卡片用的媒体小工具：时长格式化 + 限并发的元数据时长探测 + 限并发视频抽帧缩略图加载。
//
// 探测用一个不挂进文档的 <video>/<audio>（preload=metadata，只拉文件头那一小段），读到时长立刻
// 拆掉 src 释放连接；经 mediaProbeQueue 限制同时最多 2 个探测在途，避免多张视频卡同时抢占
// HTTP/1.1 连接池；超时 / 出错都静默返回 0（卡片就不显示时长，不影响点开播放）。
// 同一地址的结果按 key 记在内存里，滚动回来、重渲染都不再发请求；同时在探的请求合并成一个。

import { mediaProbeQueue, videoThumbQueue, isMediaLoaded, markMediaLoaded } from './mediaSlot.js';

const CACHE = new Map();   // key -> 秒（0 = 探过但没拿到）
const PENDING = new Map(); // key -> Promise<number>

/** 秒 → m:ss / h:mm:ss（与查看器 AudioPlayer 的格式一致） */
export function fmtDuration(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}

export function knownDuration(key) {
  return CACHE.get(key) || 0;
}

/** 记一个已知时长（比如迷你播放器真正加载完拿到的），之后的卡片直接用 */
export function rememberDuration(key, sec) {
  if (key && isFinite(sec) && sec > 0) CACHE.set(key, sec);
}

/**
 * 探时长。kind：'video' | 'audio'。返回秒（拿不到为 0）。
 * 流式 WAV 在部分 WebView 上报 Infinity：这里不去逼真时长（要多拉数据），直接当拿不到。
 */
export function probeDuration(key, url, kind = 'video', timeoutMs = 8000, queue = mediaProbeQueue) {
  if (!key || !url) return Promise.resolve(0);
  if (CACHE.has(key)) return Promise.resolve(CACHE.get(key));
  if (PENDING.has(key)) return PENDING.get(key);
  const p = (async () => {
    const release = queue ? await queue.acquire() : null;
    if (queue && !release) {
      PENDING.delete(key);
      return 0;
    }
    return await new Promise((resolve) => {
      let el = null, timer = 0, done = false;
      const finish = (sec) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { el?.removeAttribute('src'); el?.load(); } catch {}
        el = null;
        try { release?.(); } catch {}
        const v = isFinite(sec) && sec > 0 ? sec : 0;
        CACHE.set(key, v);
        PENDING.delete(key);
        resolve(v);
      };
      try {
        el = document.createElement(kind === 'audio' ? 'audio' : 'video');
        el.preload = 'metadata';
        el.muted = true;
        el.setAttribute('playsinline', '');
        el.dataset.noheal = '';
        el.onloadedmetadata = () => finish(el?.duration);
        el.onerror = () => finish(0);
        timer = setTimeout(() => finish(0), timeoutMs);
        el.src = url;
      } catch {
        finish(0);
      }
    });
  })();
  PENDING.set(key, p);
  return p;
}

/** 元素进入视口（含上下 300px 预读）才执行一次 fn；返回清理函数 */
export function whenVisible(el, fn) {
  if (!el) return () => {};
  if (typeof IntersectionObserver !== 'function') { fn(); return () => {}; }
  const io = new IntersectionObserver((ents) => {
    if (ents.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
  }, { rootMargin: '300px 0px' });
  io.observe(el);
  return () => io.disconnect();
}

/**
 * Svelte action：为触发服务端 ffmpeg 抽帧的视频缩略图 <img> 限并发（最多 2 个在途）。
 * 本地 blob/data 或本会话已加载过的地址直接同步设 src，零排队闪烁。
 */
export function queuedThumbSrc(node, initialUrl) {
  let curUrl = '';
  let stopVis = null;
  let ac = null;
  let release = null;

  const freeSlot = () => {
    const r = release;
    release = null;
    try { r?.(); } catch {}
  };
  const cancel = () => {
    try { stopVis?.(); } catch {}
    stopVis = null;
    try { ac?.abort(); } catch {}
    ac = null;
    freeSlot();
  };
  const onLoad = () => {
    if (curUrl) markMediaLoaded(curUrl);
    freeSlot();
  };
  const onError = () => { freeSlot(); };
  node.addEventListener('load', onLoad);
  node.addEventListener('error', onError);

  const apply = (nextUrl) => {
    const u = String(nextUrl || '');
    if (u === curUrl && node.getAttribute('src') === u) return;
    cancel();
    curUrl = u;
    if (!u) { node.removeAttribute('src'); return; }
    if (/^(blob:|data:)/i.test(u) || isMediaLoaded(u)) {
      node.src = u;
      return;
    }
    node.removeAttribute('src');
    const mine = new AbortController();
    ac = mine;
    stopVis = whenVisible(node, () => {
      stopVis = null;
      if (mine.signal.aborted) return;
      videoThumbQueue.acquire(mine.signal).then((rel) => {
        if (!rel) return;
        if (mine.signal.aborted || curUrl !== u) { rel(); return; }
        release = rel;
        node.src = u;
        if (node.complete && node.naturalWidth > 0) {
          markMediaLoaded(u);
          freeSlot();
        }
      });
    });
  };

  apply(initialUrl);
  return {
    update(nextUrl) { apply(nextUrl); },
    destroy() {
      cancel();
      node.removeEventListener('load', onLoad);
      node.removeEventListener('error', onError);
    },
  };
}
