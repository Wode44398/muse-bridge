// 桌面主页静态壁纸的「解码一次、几层共用」（2026-11-27 切明暗掉帧修复）。
//
// 之前 GlassScene（WebGL 壁纸 + 玻璃）和 FigmaGlassDock（WebGPU Dock 玻璃）各自 new Image() 加载同一张图，
// 再分别 texImage2D / drawImage——这两步都会在主线程上【同步】把 JPEG 解码一遍（多洛米蒂 3992×3000，
// 一次约 90ms），暗→明切一次就在主线程卡两回，外加上传。
// 现在：fetch 成 Blob → createImageBitmap 在浏览器的解码线程里解好，按 url 缓存这份位图，两层直接拿来上传 / 绘制，
// 主线程不再解码。homeTheme 的预热（启动空闲时、点切换时的 prepare）也走这里，切过去时位图通常已经就绪。
//
// 返回 Promise<{ source, width, height }>：source 是 ImageBitmap（退路是已解码的 <img>），两种都能直接交给
// texImage2D / drawImage。失败的条目会从缓存里拿掉，下次重试。
// 位图不主动 close()：Dock 玻璃在窗口尺寸 / Dock 位置变化时会反复拿它重画；缓存只留最近几张，旧的交给 GC。

const MAX = 3;
const cache = new Map();   // url → Promise<{ source, width, height }>

async function viaBitmap(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'from-image' });
  return { source: bmp, width: bmp.width, height: bmp.height };
}

// 退路（老内核没有 createImageBitmap(Blob)、或 fetch 不了这个地址）：<img> + decode()，decode() 也是异步解码
function viaImage(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.decoding = 'async';
    const done = () => resolve({ source: im, width: im.naturalWidth, height: im.naturalHeight });
    im.onload = () => (im.decode ? im.decode().then(done, done) : done());
    im.onerror = () => reject(new Error('load ' + url));
    im.src = url;
  });
}

export function wallpaperBitmap(url) {
  if (!url) return Promise.reject(new Error('no url'));
  let p = cache.get(url);
  if (p) {
    cache.delete(url); cache.set(url, p);   // 挪到最新
    return p;
  }
  p = (typeof createImageBitmap === 'function' ? viaBitmap(url).catch(() => viaImage(url)) : viaImage(url));
  p.catch(() => { if (cache.get(url) === p) cache.delete(url); });
  cache.set(url, p);
  while (cache.size > MAX) cache.delete(cache.keys().next().value);
  return p;
}
