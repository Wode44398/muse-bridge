// 工作空间 · 桌面版（FilesDesktop）的缩略图：进视野才取（IntersectionObserver），首屏主动补一轮；
// 云端走服务端缩略档，桌面壳的本机文件向系统要——图片 / 视频 / 文稿首页是真缩略图，程序与快捷方式保留系统图标，其余直接画类型图标。
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { onMount, untrack } from 'svelte';
import { cloudFileUrl } from '../../../lib/preview.svelte.js';
import { nativeWorkspaceThumbnail } from '../../../lib/nativeDesktop.js';
import { cloudThumbable } from '../../../lib/fileGrid.js';
import { nativeThumbWanted } from './fdLook.js';

// 已经显示过的图地址：换视图 / 重排后同一张图再出现，直接显示，不再淡入一遍
const LOADED = new Set();

export function createFdThumbs(P) {
  let io = null;
  onMount(() => {
    io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        const p = en.target.__fd;
        if (p) loadThumb(p);
      }
    }, { rootMargin: '160px' });
    return () => { io?.disconnect(); io = null; };
  });
  // 列表 48；图标视图按图标边长 × 设备像素比取 160 / 320 / 512 三档（云端 512 走 640 的 grid 档）
  const thumbSize = () => {
    if (P.view !== 'grid') return 48;
    const px = P.icGen * Math.min(3, globalThis.devicePixelRatio || 1);
    return px <= 160 ? 160 : px <= 320 ? 320 : 512;
  };
  const thumbKey = (rel) => rel + '@' + thumbSize();
  // 这一项要不要图：''＝不要（直接画类型图标），'thumb'＝真缩略图，'sys'＝系统图标（只有桌面壳的本机文件有）
  const thumbMode = (it) => {
    if (!it || it.isDir || it.busy) return '';
    const grid = P.view === 'grid';
    if (!P.nativeFs) return cloudThumbable(it.name, grid) ? 'thumb' : '';
    return nativeThumbWanted(it.name, grid);
  };
  const thumbUrl = (it) => (thumbMode(it) ? P.thumbs[thumbKey(it.rel)] || '' : '');
  async function loadThumb(p) {
    const key = thumbKey(p.rel);
    if (p.isDir || P.thumbs[key] !== undefined) return;
    const mode = thumbMode(p);
    if (!mode) return;
    P.thumbs[key] = '';   // 占位防重复请求
    if (!P.nativeFs) {
      const grid = P.view === 'grid';
      P.thumbs[key] = cloudFileUrl(p.rel, { thumb: !grid || thumbSize() < 512, grid: grid && thumbSize() >= 512, mt: p.mtime, ws: P.wsRoot });
      return;
    }
    try {
      const r = await nativeWorkspaceThumbnail(p.rel, thumbSize(), p.locationId);
      // 系统对没有缩略图的类型回落成 32 / 48 的类型图标：要真缩略图的那几类拿到它等于没拿到，退回类型图标
      if (r?.dataUrl && (mode === 'sys' || !(r.width > 0 && r.width <= 64 && r.height <= 64 && thumbSize() > 64))) P.thumbs[key] = r.dataUrl;
    } catch {}
  }
  // 首屏主动水合（Explorer 式：可见图标即时出，不等滚动）；滚动后的长尾仍靠 IO 懒取。
  function hydrateEager(list) {
    for (const it of list.filter((x) => !x.isDir).slice(0, 40)) loadThumb({ rel: it.rel, name: it.name, mtime: it.mtime, isDir: false, locationId: P.locationId });
  }
  // 视图切换（list 48px ↔ grid 160px 两档缓存独立）后，给当前列表按新尺寸补一轮。
  // untrack：hydrateEager 内部读写 thumbs，不能让它成为本效果的依赖（否则每张图回来都重跑）。
  $effect(() => { P.view; P.icGen; const list = P.rows; untrack(() => hydrateEager(list)); });
  // 缩略图加载失败（云端 404 / 解码失败）：这一档记成空串，退回类型图标，也不再重试
  function thumbBad(rel) { P.thumbs[thumbKey(rel)] = ''; }
  // 图到了：淡入；列表行里 48 档拿到的若只是系统的类型小图标（≤32），同样不当缩略图用
  function thumbOk(e, it) {
    const im = e.currentTarget;
    if (P.nativeFs && thumbMode(it) === 'thumb' && im.naturalWidth <= 32 && im.naturalHeight <= 32) { thumbBad(it.rel); return; }
    LOADED.add(im.currentSrc || im.src);
    im.classList.add('ok');
  }
  const thumbSeen = (url) => LOADED.has(url);
  function thumbWatch(node, p) {
    node.__fd = p;
    const arm = () => { if (io && !p.isDir && untrack(() => P.thumbs[thumbKey(p.rel)]) === undefined) io.observe(node); };
    arm();
    return {
      update(np) { node.__fd = p = np; io?.unobserve(node); arm(); },
      destroy() { io?.unobserve(node); },
    };
  }

  return {
    get hydrateEager() { return hydrateEager; },
    get thumbBad() { return thumbBad; },
    get thumbOk() { return thumbOk; },
    get thumbSeen() { return thumbSeen; },
    get thumbUrl() { return thumbUrl; },
    get thumbWatch() { return thumbWatch; },
  };
}
