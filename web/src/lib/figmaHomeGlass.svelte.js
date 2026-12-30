// 主页玻璃用的 WebGPU 设备与渲染模块；用不用得了引擎那套玻璃也在这里判断。
// 画玻璃的是 components/collab/glass 的引擎（Dock、右上账户胶囊、协作通览一套果冻玻璃）；这里管两件事：
//   · 全页共用一个 WebGPU 设备（只有真走这条路才建）；命令面板那几块用的原版 Figma 玻璃渲染器
//     （visuals/modules/figma-glass/renderer.js，懒加载）也跟这个设备走；
//   · Home 与 LoginCard 之间共享「画不画、是不是原生画」。
// 哪套都画不了、设备反复丢失时 homeGlass.failed = true（引擎设），两个主页退回 SVG 折射 / WebGL / 毛玻璃（硬件退路）。

import { NO_SVG_BACKDROP } from './liquidGlass.js';

const HAS_GPU = typeof navigator !== 'undefined' && !!navigator.gpu;
/** 没有 WebGPU、或它起不来时，用 WebGL2 画同一份着色器（collab/glass/jelly/gl.js）。只给 WebKit：
 *  别的内核这时退到 SVG 折射，WebKit 没有那一档，直接就是磨砂 */
export const GL_OK = NO_SVG_BACKDROP && typeof WebGL2RenderingContext !== 'undefined';
/** 引擎的玻璃在这台机器上有没有得画（真起不来时再看 homeGlass.failed） */
export const GLASS_OK = HAS_GPU || GL_OK;

// on：玻璃由引擎画（网页自己画或原生画）；native：原生壁纸接管（lib/nativeHome），画的是原生
export const homeGlass = $state({ on: false, failed: false, native: false });

/** 原版玻璃渲染模块（{ FigmaGlassRenderer, NOTIFICATION_SCENE }）；加载失败 → null */
export function loadFigmaGlass() {
  return import('../visuals/modules/figma-glass/renderer.js').catch((e) => {
    console.error('[visuals] 玻璃渲染模块加载失败：', e?.message || e);
    return null;
  });
}

let pending = null;
export function figmaRenderer() {
  if (!pending) {
    const mine = (async () => {
      const m = await loadFigmaGlass();
      if (!m) throw new Error('WebGPU 玻璃模块不可用');   // i18n-ignore 只进 console.warn
      const { FigmaGlassRenderer, NOTIFICATION_SCENE } = m;
      const r = await FigmaGlassRenderer.create(null);
      r.device.lost.then((info) => {
        console.warn('[homeGlass] GPU 设备丢失：', info?.message);   // i18n-ignore 只进控制台
        if (pending === mine) pending = null;   // 作废，下一次 figmaRenderer() 重新建；重试还是换退路由玻璃引擎定
      });
      return { r, SCENE: NOTIFICATION_SCENE };
    })();
    // 建设备失败（模块加载不了 / 没有适配器）也别把失败缓存住
    mine.catch(() => { if (pending === mine) pending = null; });
    pending = mine;
  }
  return pending;
}

// 壁纸原图解码一次，几块玻璃共用
const images = new Map();
export function loadImage(url) {
  if (!images.has(url)) {
    images.set(url, new Promise((res, rej) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => (im.decode ? im.decode().then(() => res(im), () => res(im)) : res(im));
      im.onerror = () => { images.delete(url); rej(new Error('load ' + url)); };
      im.src = url;
    }));
  }
  return images.get(url);
}
