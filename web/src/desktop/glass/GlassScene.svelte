<script>
  // 引擎甲：WebGL 统一玻璃合成器（批2）。
  // 壁纸与所有玻璃件渲进同一个 GL 场景：真透镜折射（圆透镜剖面，边缘吸入外侧景物+全域微放大）、
  // 菲涅尔边缘增亮、定向高光、RGB 色散、泊松磨砂、柔影、内侧发丝描边、去带噪。
  // 彻底绕开「同屏 backdrop-filter 数量」限制——玻璃件数量只受 draw call 约束。
  // 用法（批4 主页 / 画廊）：
  //   <GlassScene src={wallpaperUrl} getPanes={() => panes} />
  //   panes: [{ x,y,w,h, radius,bevel,refract,disp,frost,glow,tint:[r,g,b,a] }]（canvas 内 css px）
  //   动态源传 source=<canvas|video>（每帧上传纹理）；玻璃上的文字/图标是普通 DOM，叠在本组件之上。
  import { onMount } from 'svelte';
  import { frameLevel, LOW_FRAME_MS } from './attention.js';
  import { wallpaperBitmap } from '../../lib/wallpaperBitmap.js';
  import { VS, FS_BG, FS_PANE } from './glassShaders.js';   // 着色器在这里，空闲预编译（prewarmGlassShaders）用同一份

  // onlost：GL 上下文丢失（GPU 进程崩溃/重启、驱动重置）。丢了的画布不会自愈、只剩一块白，
  // 由父级换一张新画布重建（DesktopHome 的 gpuEpoch）。
  let { src = '', source = null, getPanes = () => [], fallback = '#141413', onlost = null } = $props();

  let canvas = $state();
  let loadSrc = null, loadedSrc = '';   // onMount 里建好 GL 后挂上；下方 $effect 跟 src 换图


  onMount(() => {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) { canvas.style.background = fallback; onlost?.(); return () => {}; }
    let disposed = false;
    const onLost = () => { if (!disposed) onlost?.(); };
    canvas.addEventListener('webglcontextlost', onLost);

    function compile(type, srcCode) {
      const s = gl.createShader(type);
      gl.shaderSource(s, srcCode); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('glass shader: ' + gl.getShaderInfoLog(s));
      return s;
    }
    function program(fs) {
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('glass link: ' + gl.getProgramInfoLog(p));
      return p;
    }
    const pBg = program(FS_BG), pPane = program(FS_PANE);
    const U = (p, n) => gl.getUniformLocation(p, n);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    let texW = 0, texH = 0, ready = false;
    const dynamic = () => Boolean(source);
    // src 会变（静态壁纸换静态壁纸时组件不重建）：新图加载完才换纹理，旧图撑到那一刻不闪；
    // 加载期间又切了就丢弃。之前只在挂载时读一次 src → 换壁纸只有 Dock 那块（FigmaGlassDock 自己响应 src）变了。
    // 图走 wallpaperBitmap：解码在浏览器后台线程、与 Dock 玻璃共用一份。之前 onload 里直接拿 <img> 去 texImage2D，
    // 主线程当场同步解码 1200 万像素原图（~90ms），是主页暗→明掉帧的第一刀。
    loadSrc = (url) => {
      if (!url) return;
      loadedSrc = url;
      wallpaperBitmap(url).then(({ source, width, height }) => {
        if (disposed || url !== loadedSrc) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        texW = width; texH = height; ready = true; dirty = true;
        render();   // 不等下一帧：主页刚挂上时这一帧就该有图
      }, () => {});
    };
    loadSrc(src);

    let cssW = 0, cssH = 0, dirty = true, lastHash = '';
    let raf = 0, lastTs = 0;
    function startLoop() {
      if (!raf && cssW > 0 && cssH > 0) raf = requestAnimationFrame(frame);
    }
    function stopLoop() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    }
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cssW = canvas.clientWidth; cssH = canvas.clientHeight;
      // 主页隐藏（display:none）时尺寸为 0，停掉 RAF 避免在后台分页每帧空唤醒主线程
      if (!cssW || !cssH) { stopLoop(); return; }
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      // 改 width/height 会当场清空画布；等下一帧 RAF 再画，拖窗口时每次尺寸变化都闪一帧黑 → 同步补画
      dirty = true; render();
      startLoop();
    });
    ro.observe(canvas);

    // 窗口失焦 / 不可见超过 5 秒降帧（attention.js）：动态源每帧都要重传纹理，挂在后台也满帧跑 GPU 不值；
    // 改尺寸走 ResizeObserver 直接 render()，不受这里限速
    function frame(ts) {
      raf = 0;
      if (!cssW || !cssH) return;
      raf = requestAnimationFrame(frame);
      const lv = frameLevel();
      if (lv === 'off' || (lv === 'low' && ts - lastTs < LOW_FRAME_MS)) return;
      lastTs = ts;
      render();
    }
    function render() {
      if (!cssW || !cssH) return;
      if (dynamic() && source.width) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        texW = source.width; texH = source.height; ready = true; dirty = true;
      }
      if (!ready) return;
      const panes = getPanes() || [];
      const hash = panes.map((q) => `${q.x},${q.y},${q.w},${q.h},${q.refract},${q.disp},${q.frost},${q.frostRel},${q.glow},${q.radius},${q.bevel},${q.sat},${q.lift},${q.sheen},${q.zoom},${q.dispBand},${q.lens ? 1 : 0}`).join('|');
      if (!dirty && hash === lastHash) return;   // 静态场景不空转 GPU
      lastHash = hash; dirty = false;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(pBg);
      gl.uniform2f(U(pBg, 'uRes'), cssW, cssH);
      gl.uniform4f(U(pBg, 'uQuad'), 0, 0, cssW, cssH);
      gl.uniform2f(U(pBg, 'uTexSize'), texW, texH);
      gl.uniform1i(U(pBg, 'uTex'), 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.useProgram(pPane);
      gl.uniform2f(U(pPane, 'uRes'), cssW, cssH);
      gl.uniform2f(U(pPane, 'uTexSize'), texW, texH);
      gl.uniform1i(U(pPane, 'uTex'), 0);
      const M = 34;   // 柔影外沿
      for (const q of panes) {
        gl.uniform4f(U(pPane, 'uQuad'), q.x - M, q.y - M, q.w + M * 2, q.h + M * 2);
        gl.uniform4f(U(pPane, 'uRect'), q.x, q.y, q.w, q.h);
        gl.uniform1f(U(pPane, 'uRad'), q.radius ?? 22);
        gl.uniform1f(U(pPane, 'uBevel'), q.bevel ?? 20);
        gl.uniform1f(U(pPane, 'uRefract'), q.refract ?? 26);
        gl.uniform1f(U(pPane, 'uDisp'), q.disp ?? 0.3);
        // frostRel=原版语义（磨砂随件尺寸缩放，blur=短边×比例）；缺省回落绝对 px
        gl.uniform1f(U(pPane, 'uFrost'), q.frostRel ? q.frostRel * Math.min(q.w, q.h) : (q.frost ?? 0));
        gl.uniform1f(U(pPane, 'uGlow'), q.glow ?? 0.6);
        gl.uniform1f(U(pPane, 'uSat'), q.sat ?? 1.0);
        gl.uniform1f(U(pPane, 'uLift'), q.lift ?? 0.0);
        gl.uniform1f(U(pPane, 'uSheen'), q.sheen ?? 0.0);
        gl.uniform1f(U(pPane, 'uZoom'), q.zoom ?? 0.035);
        gl.uniform1f(U(pPane, 'uDispBand'), q.dispBand ?? 1.0);
        gl.uniform1f(U(pPane, 'uLens'), q.lens ? 1.0 : 0.0);
        const t = q.tint || [1, 1, 1, 0.05];
        gl.uniform4f(U(pPane, 'uTint'), t[0], t[1], t[2], t[3]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    cssW = canvas.clientWidth; cssH = canvas.clientHeight;
    startLoop();

    return () => {
      disposed = true;   // 下面主动 loseContext 也会派发 webglcontextlost，别当成崩溃
      loadSrc = null;
      canvas.removeEventListener('webglcontextlost', onLost);
      stopLoop();
      ro.disconnect();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  });
  $effect(() => { const u = src; if (loadSrc && u !== loadedSrc) loadSrc(u); });
</script>

<canvas bind:this={canvas} class="gs" aria-hidden="true"></canvas>

<style>
  .gs { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
</style>
