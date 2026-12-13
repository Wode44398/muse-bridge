<script>
  // 一块 Figma 玻璃（主页的入口方块 / 右上账户胶囊），各平台统一用它；没 WebGPU 才退回 SVG 折射 / 毛玻璃。
  // 材质＝桌面主页 Dock 的 Clear Glass（Figma「Notification」，同 FigmaGlassDock 去掉三道
  // LINEAR_BURN 描边）。渲染模块是原版资源，见 lib/figmaHomeGlass.svelte.js。
  //
  // 画布挂在宿主元素里，外扩 margin（渲染器要这圈余量采背景），再用 clip-path 裁回玻璃形状本身：
  // 宿主被 pressable / 弹跳缩放时玻璃跟着一起缩，外沿那圈拷出来的壁纸不会和底下真壁纸错位
  //（Figma 原稿的投影只有 2% 黑，裁掉看不出来）。圆角不做 Figma 平滑，与 CSS 裁切一致。
  // 宿主须是定位元素且自成层叠上下文（画布 z-index:-1 垫在宿主内容底下）。
  //
  // 背景＝玻璃背后那块壁纸，连同主页的暗角（.wp-veil）一起画进去——原来的 SVG 折射取的
  // backdrop 也带着暗角。rect 不传就量宿主：尺寸取布局尺寸、位置取包围盒中心，缩放动画中途量也准。
  import { onMount } from 'svelte';
  import { figmaRenderer, loadImage, homeGlass } from '../lib/figmaHomeGlass.svelte.js';

  // strength 0→1：折射与色散整体强度（主页入场「鼓包」），<1 时按半超采样画，省一半以上的 GPU
  let { bg = null, radius = 30, strength = 1, rect = null, remeasure = 0 } = $props();

  const M = 40;   // 与 NOTIFICATION_SCENE.margin 一致
  // 本组件靠画布自身的 CSS clip-path 按屏幕原生 DPR 裁回圆角；把渲染器的高光与内阴影掩码外扩 3 CSS px，
  // 避免 1-bit 非抗锯齿模板边把外侧暗底色经双线性采样渗进弧边高光，造成锯齿缺口。
  const EDGE_BLEED = 3;
  let canvas = $state();
  let geom = $state(null);   // 玻璃在视口里的未变换布局矩形 {x,y,w,h}（css px）
  let img = $state(null);
  let R = null, SCENE = null, ctx = null, alive = false, ready = $state(false), shown = true;
  let missed = false;   // 藏着时有一帧该画没画（背景 / 几何变了）：露面才需要补画
  let bgTex = null, bgKey = '', liveTex = null, liveOk = false, liveBg = null, work = null;
  // 逐帧背景直接从壁纸画布按整像素拷进纹理（不再经 2D 画布中转）；某台机器上这条走不通就退回 2D 中转（只记一次）
  let direct = true;
  let veilTex = null, veilKey = '';
  // 每帧不变的东西别每帧重建：场景对象按几何 / 强度缓存，画布的样式值没变就不写
  let sceneKey = '', sceneObj = null, styleKey = '';
  // 换成逐帧背景后、第一帧到之前先藏起来：流光的 WASM 引擎起得慢，画布上还留着换场前那张壁纸的玻璃
  let waiting = $state(false);

  function fail(e) {
    console.warn('[figmaHome] 退回原玻璃：', e?.message || e);   // i18n-ignore 只进控制台
    homeGlass.failed = true;
  }

  function measure() {
    if (!alive || !canvas) return;
    let g;
    if (rect) g = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
    else {
      const host = canvas.parentElement;
      const w = host?.offsetWidth, h = host?.offsetHeight;
      if (!w || !h) return;   // 宿主 display:none：等下次
      const b = host.getBoundingClientRect();
      g = { x: b.left + b.width / 2 - w / 2, y: b.top + b.height / 2 - h / 2, w, h };
    }
    const o = geom;
    if (!o || Math.abs(o.x - g.x) > 0.3 || Math.abs(o.y - g.y) > 0.3 || o.w !== g.w || o.h !== g.h) geom = g;
  }

  onMount(() => {
    alive = true;
    figmaRenderer().then(({ r, SCENE: S }) => {
      if (!alive) return;
      try { ctx = r.configure(canvas); } catch (e) { fail(e); return; }
      R = r; SCENE = S; ready = true;
    }, fail);
    const onR = () => measure();
    window.addEventListener('resize', onR);
    const ro = new ResizeObserver(onR);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    // 主页切到别的分页时整页 display:none（不卸载），玻璃还订阅着壁纸的每一帧：照旧位置每帧拷背景、
    // 渲染 5 块玻璃，画布却不上屏——真机（S25 Edge）上 GPU 队列越积越深，writeBuffer 一次堵 40ms，
    // 流光下每帧近 100ms，整个 app 掉到 10fps。看不见就不画，重新露面时重量位置；藏着期间真错过了一帧才补画——
    // 画布上还留着藏起来前那一帧，壁纸没动就是对的。无条件补画 = 返回主页那一帧 5 块玻璃各画一遍、还叫景深壁纸
    // 重画并被拷 5 份（真机约 25ms 主线程），全压在收回转场的头几帧上。
    const io = new IntersectionObserver((es) => {
      const v = es[es.length - 1]?.isIntersecting ?? true;
      if (v === shown) return;
      shown = v;
      if (v) { measure(); if (missed) schedule(); }
    });
    if (canvas.parentElement) io.observe(canvas.parentElement);
    // 入口网格靠 transform 居中、字体晚到会挪位：挂载后补量几次
    const timers = [0, 120, 360, 1000].map((ms) => setTimeout(measure, ms));
    // 安卓上 app 退到后台再回来，GPU 那边的画布资源可能已被回收（离屏 2D 画布丢上下文时 drawImage 静默不画）。
    // 回前台时作废背景缓存重画一次：只这一下，代价是每块玻璃重拷一遍壁纸。
    const onVis = () => { if (document.visibilityState === 'visible') { bgKey = ''; schedule(); } };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis); clearTimeout(retryTimer);
      window.removeEventListener('resize', onR); ro.disconnect(); io.disconnect(); timers.forEach(clearTimeout);
      bgTex?.destroy(); liveTex?.destroy(); veilTex?.destroy();
    };
  });

  $effect(() => { rect; remeasure; measure(); });

  // 静态壁纸：原图解码一次（几块玻璃共用）
  $effect(() => {
    const u = bg?.kind === 'image' ? bg.url : null;
    if (!u) { img = null; return; }
    loadImage(u).then((im) => { if (alive && bg?.url === u) img = im; }, () => {});
  });

  // 空间视差 / 流光：订阅每一帧（回调与它的绘制同一个任务，WebGL/WebGPU 缓冲这时还在）
  $effect(() => {
    if (bg?.kind !== 'live') { waiting = false; return; }
    liveOk = false;
    waiting = true;
    return bg.subscribe(onLive);
  });

  $effect(() => { ready; geom; img; strength; radius; bg; schedule(); });

  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (!alive || !ready || !geom) return;
      if (!shown) { missed = true; return; }
      missed = false;
      if (bg?.kind === 'live') { if (liveOk) paint(liveBg, strength < 1); bg.request?.(); }
      else paintStatic();
    });
  }

  // DPR 上限放到 4（覆盖 3× / 3.75× / 4× 高分手机屏，避免截断在 2× 后被合成器放大拉出锯齿）。
  // DPR ≤ 2 做 2× 超采样（copyTile 恰好 2×2 线性平均，同桌面 Dock）；DPR > 2 直接按原生 1:1 渲染
  // （总渲染倍率上限仍为 4×，与原先静态壁纸一致）。入场鼓包过渡（strength < 1）暂用 1× 原生分辨率。
  function dims(ramp = false) {
    const dpr = Math.min(4, window.devicePixelRatio || 1);
    const TW = geom.w + 2 * M, TH = geom.h + 2 * M;
    const S = !ramp && dpr <= 2 ? dpr * 2 : dpr;
    return { dpr, TW, TH, x0: geom.x - M, y0: geom.y - M, S, PW: Math.round(TW * S), PH: Math.round(TH * S) };
  }

  // 暗角：与 Home 的 .wp-veil 同一条 radial-gradient(125% 95% at 50% 42%, 透明 52%, 黑 .38 100%)
  function drawVeil(g, x0, y0, k) {
    const W = window.innerWidth, H = window.innerHeight;
    g.save();
    g.setTransform(k * 1.25 * W, 0, 0, k * 0.95 * H, (0.5 * W - x0) * k, (0.42 * H - y0) * k);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    gr.addColorStop(0.52, 'rgba(0,0,0,0)');
    gr.addColorStop(1, 'rgba(0,0,0,0.38)');
    g.fillStyle = gr;
    g.fillRect(-3, -3, 6, 6);
    g.restore();
  }

  function scratch(PW, PH) {
    if (!work || work.width !== PW || work.height !== PH) work = new OffscreenCanvas(PW, PH);
    const g = work.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, PW, PH);
    g.imageSmoothingQuality = 'high';
    return g;
  }
  function upload(tex, PW, PH) {
    const dev = R.device;
    if (!tex || tex.width !== PW || tex.height !== PH) {
      tex?.destroy();
      tex = dev.createTexture({ size: [PW, PH], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    }
    dev.queue.copyExternalImageToTexture({ source: work }, { texture: tex, premultipliedAlpha: true }, [PW, PH]);
    return tex;
  }

  // 背后的壁纸没画进离屏画布（尺寸为 0 算出 NaN、图没解码、2D 上下文丢了……drawImage 一律静默不画）时，
  // 玻璃会照着一张全透明的底去渲染 = 一块实心深灰方块，而明亮主页的图标是深色的，整块几乎看不见。
  // 以前这张空底还会按 bgKey 缓存下来、再也不重画（右上胶囊没重画所以不受影响）。现在：画完抽查中心一个像素
  //（壁纸不透明，正常必是满 alpha），没画上就不上传、不记缓存，换一块新画布过一会儿再试。
  let retries = 0, retryTimer = 0;
  function retryLater() {
    work = null;
    if (retryTimer || retries >= 8) return;
    retries++;
    retryTimer = setTimeout(() => { retryTimer = 0; if (alive) schedule(); }, 250 * retries);
  }

  function paintStatic() {
    if (!img) return;
    const ramp = strength < 1;
    const { TW, TH, x0, y0, S, PW, PH } = dims(ramp);
    let b = bg.box?.();
    if (!b || !(b.width > 0) || !(b.height > 0)) b = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const key = [bg.url, PW, PH, x0.toFixed(1), y0.toFixed(1), b.left, b.top, b.width, b.height].join();
    if (key !== bgKey) {
      // 壁纸 <img> 的 object-fit: cover（居中）映射：视口 css px → 原图像素
      const iw = img.naturalWidth, ih = img.naturalHeight;
      if (!(iw > 0) || !(ih > 0)) { retryLater(); return; }
      const s = Math.max(b.width / iw, b.height / ih);
      const offX = b.left + (b.width - iw * s) / 2, offY = b.top + (b.height - ih * s) / 2;
      const g = scratch(PW, PH);
      g.drawImage(img, (x0 - offX) / s, (y0 - offY) / s, TW / s, TH / s, 0, 0, PW, PH);
      drawVeil(g, x0, y0, S);
      let painted = false;
      try { painted = !g.isContextLost?.() && g.getImageData(PW >> 1, PH >> 1, 1, 1).data[3] > 0; } catch {}
      if (!painted) {
        console.warn('[figmaHome] 壁纸没画进玻璃背景，稍后重试');   // i18n-ignore 只进控制台
        retryLater();
        return;   // 画布上保留上一帧，别拿空底去渲染
      }
      retries = 0;
      try { bgTex = upload(bgTex, PW, PH); } catch (e) { fail(e); return; }
      bgKey = key;
    }
    paint({ texture: bgTex }, ramp);
  }

  // 一张至少 w×h、可当拷贝目标的纹理（尺寸变了才重建）
  function texFor(t, w, h) {
    if (t && t.width === w && t.height === h) return t;
    t?.destroy();
    return R.device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  }

  // 暗角单独烘成一张「黑 × 透明度」的纹理（按瓦片 2× 的分辨率，和原来画进 2D 中转画布时同一个尺寸、同一段代码），
  // 只在瓦片位置 / 视口尺寸变了时重烘；渲染器把它按 PREMULTIPLIED 盖在背景上，等于原来在中转画布上 source-over 画一层
  function veilFor(x0, y0, TW, TH, k) {
    const W = window.innerWidth, H = window.innerHeight;
    const key = [x0, y0, TW, TH, k, W, H].join();
    if (key === veilKey && veilTex) return veilTex;
    const bw = Math.round(TW * k), bh = Math.round(TH * k);
    const cv = new OffscreenCanvas(bw, bh);
    const g = cv.getContext('2d');
    drawVeil(g, x0, y0, k);
    veilTex = texFor(veilTex, bw, bh);
    R.device.queue.copyExternalImageToTexture({ source: cv }, { texture: veilTex, premultipliedAlpha: true }, [bw, bh]);
    veilKey = key;
    return veilTex;
  }

  // box：源画布在本页视口里的矩形（流光的画布在 iframe 里，自己量出来的是 iframe 内坐标）
  function onLive(src, box) {
    if (!alive || !ready || !geom) return;
    if (!shown) { missed = true; return; }
    box ||= src.getBoundingClientRect();
    const ramp = strength < 1;
    const { TW, TH, x0, y0, S } = dims(ramp);
    // 暗角与 2D 中转（退路）按 ≤ 2× 画：动态壁纸源画布本身封顶 2× 且后续会被 frost=6 模糊，
    // 由渲染器首步 copyTile 双线性铺满目标瓦片，避免高分屏每帧多出数倍 CPU/上传开销。
    const bgS = Math.min(2, S);
    const kx = src.width / (box.width || window.innerWidth), ky = src.height / (box.height || window.innerHeight);
    if (direct) {
      // 直接从壁纸画布拷：原来每块玻璃每帧都要 2D 画布 drawImage 一遍、画暗角、再整块上传，手机上光这一段就占掉
      // GPU 线程一大块。拷贝只能按整像素：先把瓦片在源画布上的范围外扩到整数、裁到源画布以内，再用 quad 告诉渲染器
      // 这一块在瓦片里的位置（小数部分的偏移、越出屏幕的部分都靠它对回去，越出的部分留透明，和 drawImage 一样）
      const sx0 = (x0 - box.left) * kx, sy0 = (y0 - box.top) * ky, sx1 = sx0 + TW * kx, sy1 = sy0 + TH * ky;
      const ix0 = Math.max(0, Math.floor(sx0)), iy0 = Math.max(0, Math.floor(sy0));
      const ix1 = Math.min(src.width, Math.ceil(sx1)), iy1 = Math.min(src.height, Math.ceil(sy1));
      if (ix1 - ix0 < 1 || iy1 - iy0 < 1) return;
      try {
        liveTex = texFor(liveTex, ix1 - ix0, iy1 - iy0);
        R.device.queue.copyExternalImageToTexture({ source: src, origin: { x: ix0, y: iy0 } }, { texture: liveTex, premultipliedAlpha: true }, [ix1 - ix0, iy1 - iy0]);
        const qx = (v) => ((v - sx0) / (sx1 - sx0)) * 2 - 1, qy = (v) => ((v - sy0) / (sy1 - sy0)) * 2 - 1;
        liveBg = { texture: liveTex, quad: [qx(ix0), qy(iy0), qx(ix1), qy(iy1)], veil: veilFor(x0, y0, TW, TH, bgS) };
      } catch (e) {
        console.warn('[figmaHome] 壁纸画布直拷不可用，改走 2D 中转：', e?.message || e);   // i18n-ignore 只进控制台
        direct = false; liveTex?.destroy(); liveTex = null;
      }
    }
    if (!direct) {
      const bw = Math.round(TW * bgS), bh = Math.round(TH * bgS);
      const g = scratch(bw, bh);
      g.drawImage(src, (x0 - box.left) * kx, (y0 - box.top) * ky, TW * kx, TH * ky, 0, 0, bw, bh);
      drawVeil(g, x0, y0, bgS);
      try { liveTex = upload(liveTex, bw, bh); } catch (e) { fail(e); return; }
      liveBg = { texture: liveTex };
    }
    liveOk = true;
    waiting = false;
    paint(liveBg, ramp);
  }

  // background = { texture, quad?, veil? }（见渲染器 render 第 0 步）
  function paint(background, ramp) {
    if (!background?.texture || !geom) return;
    const { dpr, TW, TH, S } = dims(ramp);
    const cw = Math.round(TW * dpr), ch = Math.round(TH * dpr);
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const r = Math.min(radius, geom.w / 2, geom.h / 2);
    const sk = `${TW}|${TH}|${r}`;
    if (sk !== styleKey) {
      styleKey = sk;
      Object.assign(canvas.style, { left: -M + 'px', top: -M + 'px', width: TW + 'px', height: TH + 'px', clipPath: `inset(${M}px round ${r}px)` });
    }
    const k = `${geom.w}|${geom.h}|${r}|${S}|${strength}`;
    if (k !== sceneKey || !sceneObj) {
      const scene = structuredClone(SCENE);
      scene.node = { w: geom.w, h: geom.h, radius: r, smoothing: 0 };
      scene.fillShadow.shadows = scene.fillShadow.shadows.filter((s) => s.blend !== 'LINEAR_BURN');
      scene.scale = S;
      scene.glass.refraction *= strength;
      scene.glass.dispersion *= strength;
      sceneKey = k; sceneObj = scene;
    }
    sceneObj.background = background;
    try { R.render(sceneObj, { context: ctx, pageColor: [0, 0, 0, 0], edgeBleed: EDGE_BLEED }); }
    catch (e) { fail(e); }
  }
</script>

<canvas bind:this={canvas} class="fg" style:visibility={waiting ? 'hidden' : null} aria-hidden="true"></canvas>

<style>
  .fg { position: absolute; z-index: -1; display: block; pointer-events: none; }
</style>
