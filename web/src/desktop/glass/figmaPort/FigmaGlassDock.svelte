<script>
  // 桌面主页 Dock 的 WebGPU 玻璃体。渲染模块（FigmaGlassRenderer / NOTIFICATION_SCENE）是原版资源
  // （清单 modules.figmaGlass，见 lib/figmaHomeGlass.svelte.js 的 loadFigmaGlass）。
  // 没有 WebGPU / 模块加载失败 → onready(false)，父级照用 GlassScene / domGlass 玻璃（硬件退路）。
  //
  // 几何：一张 WebGPU 画布盖住 Dock + 四周 margin（投影要 15 模糊 + 8 下移的余量），
  // 叠在壁纸画布之上、暗角遮罩之下；四边 16px 羽化，与底下的壁纸无缝相接。
  // 玻璃背后的「背景图层」两种来源：
  //   静态壁纸（GlassScene）：src 图片按 GlassScene FS_BG 同一 cover 映射裁出这块；
  //   空间视差（SpatialLayer，live）：父级在视差层每画完一帧时【同步】调 onSourceDraw(canvas)，
  //     直接从 WebGL 画布拷走这块（绘制缓冲只在那个任务里有效），玻璃里的折射跟着视差走。
  //   流体壁纸（flux iframe，live）：同一条路，画布在 iframe 里，父级把 iframe 的视口偏移一并传进来。
  //
  // 就绪（第一帧真画出来）才 onready(true)，父级再撤掉原来的玻璃——不闪。
  // 没有模块 / WebGPU 不可用 / 设备丢失 / 渲染失败 → onready(false)，父级继续用原玻璃。
  import { onMount } from 'svelte';
  import { figmaRenderer } from '../../../lib/figmaHomeGlass.svelte.js';
  import { wallpaperBitmap } from '../../../lib/wallpaperBitmap.js';

  // edgeLines：Figma 原稿「Fill + Shadow」层的三道 LINEAR_BURN 描边投影（外扩 0.5 的 0.8 灰环 + 左右 ±1.25 的
  // 0.816 灰边）。三道叠加把外沿 0.5 单位减成纯黑——深色底上几乎看不见，亮壁纸上是一圈细黑边。
  // 维护者 09-24 要求去掉：默认关（有意偏离原稿），true 恢复原稿。
  let {
    src = '', live = false, rect = null, radius = 23, smoothing = 0.6, edgeLines = false,
    onready = () => {}, requestSource = () => {}, onlost = null,
  } = $props();

  let NOTIFICATION_SCENE = null;   // 模块加载后才有
  let M = 40;                      // = NOTIFICATION_SCENE.margin（模块到了以它为准）
  let canvas = $state();
  let renderer = $state(null);
  let ctx = null;                  // 本画布的上屏 context（设备是全页共用的那一个）
  let img = $state(null);          // { source, width, height }：wallpaperBitmap 解好的位图
  let alive = false;
  let reported = false;
  let liveTex = null, liveKey = '';

  // 设备与渲染管线全页共用一份（figmaRenderer，手机主页的玻璃块也用它）：切明暗 / 换壁纸形态时 Dock 整个重挂，
  // 之前每次挂载都 requestDevice 一个新设备、重编全部管线，卸载时再 destroy——暗→明那一下 GPU 进程被堵几百毫秒
  // 就有它一份。现在重挂只是给新画布 configure 一个上屏 context，卸载时 unconfigure，设备留着下次用。
  onMount(() => {
    alive = true;
    (async () => {
      try {
        if (!navigator.gpu) throw new Error('WebGPU 不可用');   // i18n-ignore 只进 console.warn，不上屏
        const { r, SCENE } = await figmaRenderer();
        if (!alive) return;
        NOTIFICATION_SCENE = SCENE;
        M = NOTIFICATION_SCENE.margin;
        ctx = r.configure(canvas);
        // 设备丢失（GPU 进程崩溃/重启）：先回退原玻璃，再请父级整组重建（figmaRenderer 会换一个新设备）
        r.device.lost.then((i) => {
          if (!alive) return;
          console.warn('[figmaPort] GPU 设备丢失，回退原玻璃：', i.message);
          onready(false);
          if (i.reason !== 'destroyed') onlost?.();
        });
        renderer = r;
      } catch (e) {
        console.warn('[figmaPort] 回退原玻璃：', e?.message || e);
        onready(false);
      }
    })();
    return () => { alive = false; liveTex?.destroy(); liveTex = null; try { ctx?.unconfigure(); } catch {} ctx = null; };
  });

  // 静态壁纸：换图就拿解好的位图（wallpaperBitmap 在后台线程解码、与 GlassScene 共用一份；
  // 之前 drawImage 一张刚 onload 的 <img> 会在主线程再同步解码一遍原图，~90ms）
  $effect(() => {
    if (live || !src) { img = null; return; }
    const want = src;
    wallpaperBitmap(want).then((b) => { if (alive && src === want) img = b; }, () => {});
  });

  // 几何 / 形状 / 背景变化 → 重画。live 模式向视差层要一帧新画面（经 onSourceDraw 回来）
  $effect(() => {
    rect; img; radius; smoothing; renderer;
    if (!renderer || !rect) return;
    // 当场画：推到下一帧的话拖窗口时 Dock 本体已挪、玻璃还在旧位置，一抖一抖
    if (live) requestSource(); else paintStatic();
  });

  function tileGeom() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);   // 与壁纸层同上限
    const TW = rect.w + 2 * M, TH = rect.h + 2 * M;
    return { dpr, TW, TH, x0: rect.x - M, y0: rect.y - M };
  }

  // 静态壁纸：和下面的视差 / 流体同一条路——只把 Dock 那块从位图里直接拷进 WebGPU 纹理，缩放交给渲染器的
  // copyTile 双线性。之前先把整张原图（1200 万像素）drawImage 进一块 OffscreenCanvas 2D（imageSmoothingQuality:'high'），
  // Skia 头一次要把整张图传上显存、生成整套 mipmap：冷启动后第一次暗→明，GPU 光栅线程连着堵 105 + 131ms。
  function paintStatic() {
    if (!alive || !renderer || !ctx || !rect || !img || !canvas) return;
    // GlassScene FS_BG 的 cover 映射：图按 s 倍铺满视口、居中；视口 css px → 图片像素 = (px - off) / s
    const vw = window.innerWidth, vh = window.innerHeight;
    const iw = img.width, ih = img.height;
    const s = Math.max(vw / iw, vh / ih);
    copyTileFrom(img.source, iw, ih, (vw - iw * s) / 2, (vh - ih * s) / 2, 1 / s, 1 / s);
  }

  // 视差层 / 流体壁纸刚画完一帧（同一任务内）：拷走 Dock 那块当背景图层，立即重画玻璃。
  // origin：src 所在文档的视口在本页的位置（iframe 里的画布传 iframe 的 rect，本页画布不传）
  export function onSourceDraw(src, origin = null) {
    if (!alive || !renderer || !ctx || !rect || !canvas || !live) return;
    const box = src.getBoundingClientRect();
    // 画布像素 / css px，两个轴分开算：flux 按自己的分辨率出图，缓冲宽高比不一定等于视口
    const kx = src.width / (box.width || window.innerWidth), ky = src.height / (box.height || window.innerHeight);
    copyTileFrom(src, src.width, src.height, box.left + (origin?.left || 0), box.top + (origin?.top || 0), kx, ky);
  }

  // 把源图里对应 Dock 瓦片（视口 css 矩形 x0,y0,TW,TH）的那块拷进背景纹理并重画玻璃。
  // (bx, by)：源图左上角在视口里的 css 位置；kx / ky：源图像素 / css px
  function copyTileFrom(src, srcW, srcH, bx, by, kx, ky) {
    const { TW, TH, x0, y0 } = tileGeom();
    const sx = Math.round((x0 - bx) * kx), sy = Math.round((y0 - by) * ky);
    const sw = Math.max(1, Math.round(TW * kx)), sh = Math.max(1, Math.round(TH * ky));
    // 越出视口 / 图外的部分（Dock 贴底时下方余量）留透明，看不见
    const ix0 = Math.max(0, sx), iy0 = Math.max(0, sy);
    const ix1 = Math.min(srcW, sx + sw), iy1 = Math.min(srcH, sy + sh);
    if (ix1 <= ix0 || iy1 <= iy0) return;
    const dev = renderer.device;
    const key = [sw, sh, sx, sy, srcW, srcH].join(',');
    if (!liveTex || key !== liveKey) {
      liveTex?.destroy();
      liveTex = dev.createTexture({ size: [sw, sh], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
      liveKey = key;
    }
    try {
      dev.queue.copyExternalImageToTexture(
        { source: src, origin: [ix0, iy0] },
        { texture: liveTex, origin: [ix0 - sx, iy0 - sy], premultipliedAlpha: true },
        [ix1 - ix0, iy1 - iy0]);
    } catch (e) {
      console.warn('[figmaPort] 取壁纸画面失败，回退原玻璃：', e?.message || e);
      onready(false);
      return;
    }
    paint(liveTex);   // 背景纹理任意分辨率：渲染器用 copyTile 双线性铺满瓦片
  }

  function paint(bgTex) {
    const { dpr, TW, TH, x0, y0 } = tileGeom();
    Object.assign(canvas.style, { left: x0 + 'px', top: y0 + 'px', width: TW + 'px', height: TH + 'px' });
    const cw = Math.round(TW * dpr), ch = Math.round(TH * dpr);
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const scene = structuredClone(NOTIFICATION_SCENE);
    scene.node = { w: rect.w, h: rect.h, radius, smoothing };
    if (!edgeLines) scene.fillShadow.shadows = scene.fillShadow.shadows.filter((s) => s.blend !== 'LINEAR_BURN');
    scene.scale = 2 * dpr;   // 和 Figma 一样超采样 2×，上屏时 copyTile 双线性缩回
    scene.background = { texture: bgTex };
    try {
      renderer.render(scene, { pageColor: [0, 0, 0, 0], context: ctx });
    } catch (e) {
      console.warn('[figmaPort] 渲染失败，回退原玻璃：', e?.message || e);
      onready(false);
      return;
    }
    if (!reported) { reported = true; onready(true); }
  }
</script>

<canvas bind:this={canvas} class="fgd" aria-hidden="true"></canvas>

<style>
  .fgd {
    position: fixed; z-index: 0; pointer-events: none; display: block;
    /* 四边 16px 羽化：与底下壁纸无缝衔接（投影外沿距画布边 ≥ 17px，不受影响） */
    -webkit-mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 16px), transparent),
                        linear-gradient(to bottom, transparent, #000 16px, #000 calc(100% - 16px), transparent);
    -webkit-mask-composite: source-in;
    mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 16px), transparent),
                linear-gradient(to bottom, transparent, #000 16px, #000 calc(100% - 16px), transparent);
    mask-composite: intersect;
  }
</style>
