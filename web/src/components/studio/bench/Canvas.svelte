<script>
  // 工作台的画布（方案 §13.3「画布」）：铺满中间，只有画面。
  //   位置只在一处算（modules/studio/bench/view.js）：画面、裁切标、蒙版、墨都读它，缩放时同一帧里写（一块画面一个驱动）。
  //   缩放：滚轮朝指针、双击在适应和 100% 间切换、空格或中键拖动、放大后在非画笔工具上拖动 = 平移、手机双指；
  //   倍数按对数走、平移按「倍数走了几成」插、途中不夹边界、smoothstep；键盘 0 / 1 / + / −。
  //   画面换尺寸（换到另一版、画幅预览新画框）时画框从旧尺寸弹过去；同尺寸的版本之间切换保留缩放（放大了对着看）。
  //   选取：涂抹（圆头粗线）/ 画圈（闭合面），一层同一浓度的墨；第二根手指落下时正在画的那一笔作废。
  //   墨（develop.js）盖在画面上：等结果、显影、退回。显影走完换上新图，等新图解码好才撤墨（不空一帧）。
  import { onMount, untrack, tick } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { fitArea, fitK, placeArt, zoomTarget, tweenZoom, clampPan, oneToOne, toNat, smoothstep, ZMAX, clamp, lerp } from '../../../modules/studio/bench/view.js';
  import { pathD, simplify, strokeOk } from '../../../modules/studio/bench/mask.js';
  import { bw, benchCtl, snapStrokes } from '../../../modules/studio/bench/state.svelte.js';
  import { SPRING, SPRING_SOFT, springEasing } from '../../../modules/studio/motion.js';
  import { quiet as quietOf } from '../wall/fx.js';
  import ArtImage from './ArtImage.svelte';
  import { assetDrag } from '../../../modules/studio/assetDrag.js';
  import { paintMarks } from './marks.js';
  import { developer } from './develop.js';

  let {
    asset = null, oncontextmenu,
    nat = { w: 1, h: 1 },          // 画框的像素尺寸（画幅预览时是新画框）
    inner = null,                  // 画幅预览：原图在新画框里占的位置 { x, y, w, h }（0–1）；null = 铺满
    src = '',                      // 这一版的图（preview 档）
    original = '',
    under = '',                    // 打开时墙上那张已经加载好的图（飞过来那一下先垫着）
    checker = false,               // 透明的一版：底下垫棋盘 / 白 / 墨
    compareSrc = '',               // 按着对照键时盖上来的上一版
    compareOriginal = '',
    sizeText = '', opText = '',    // 裁切标那一行
    pad = { t: 80, b: 40, x: 38 }, // 画面四周留白（上面让出胶囊、下面让出输入栏）
    drawing = false,               // 选取工具开着：在画面上拖 = 画蒙版
    mode = 'brush', brushW = 40,
    locked = false,                // 在等结果：不能画
    compact = false,
    paused = false,                // 这一页不在前面：墨不画
    onready = null,                // 第一张图画上去了（Bench 据此开始飞入）
    onmeasure = null,              // (src, w, h)：图的真实像素（作品缺宽高时用）
  } = $props();

  let boxEl = $state(), artEl = $state(), marksEl = $state(), inkCv = $state(), maskEl = $state();
  let zoom = 1, pan = { x: 0, y: 0 }, zooming = false, zRaf = 0;
  let natNow = null, morph = null;   // 画框换尺寸：{ from, to, t0 }
  const quiet = () => quietOf(boxEl);

  function area() { return fitArea(boxEl.clientWidth, boxEl.clientHeight, pad); }
  function rectNow(a) {
    if (morph) {
      const e = smoothstep(clamp((performance.now() - morph.t0) / 420, 0, 1));
      const p0 = placeArt(morph.from, a, 1, { x: 0, y: 0 }), p1 = placeArt(morph.to, a, zoom, pan);
      return { x: lerp(p0.x, p1.x, e), y: lerp(p0.y, p1.y, e), w: lerp(p0.w, p1.w, e), h: lerp(p0.h, p1.h, e), k: p1.k, e };
    }
    return placeArt(natNow, a, zoom, pan);
  }
  let drawMarksNext = false, markDelay = 0;
  /** 画面、裁切标、蒙版都在这里摆：一处算、同一帧写 */
  function layout() {
    if (!boxEl || !artEl || !natNow) return null;
    const a = area();
    if (a.W < 10 || a.H < 10) return null;
    if (!zooming && !morph) { if (zoom <= 1.001) { zoom = 1; pan = { x: 0, y: 0 }; } else pan = clampPan(pan, natNow, a, zoom); }
    const r = rectNow(a);
    artEl.style.left = r.x + 'px'; artEl.style.top = r.y + 'px'; artEl.style.width = r.w + 'px'; artEl.style.height = r.h + 'px';
    paintMarks(marksEl, r, { size: sizeText, op: compact ? opText : '' }, drawMarksNext, markDelay);
    drawMarksNext = false; markDelay = 0;
    const pct = Math.round(r.k * 100);
    if (bw.pct !== pct) bw.pct = pct;
    const zd = zoom > 1.001;
    if (bw.zoomed !== zd) bw.zoomed = zd;
    return r;
  }
  function morphTick() {
    const r = layout();
    if (morph && (!r || r.e >= 1)) { morph = null; layout(); return; }
    if (morph) requestAnimationFrame(morphTick);
  }

  // 画框尺寸变了：同尺寸不动；换尺寸从旧框弹到新框（缩放回到适应）
  $effect(() => {
    const n = { w: nat.w, h: nat.h };
    untrack(() => {
      const was = natNow;
      natNow = n;
      if (!was) { layout(); return; }
      if (was.w === n.w && was.h === n.h) return;
      const sameRatio = Math.abs(was.w / was.h - n.w / n.h) < 0.002;
      zoom = 1; pan = { x: 0, y: 0 };
      if (zRaf) { cancelAnimationFrame(zRaf); zRaf = 0; zooming = false; }
      if (sameRatio || quiet() || !artEl) { morph = null; layout(); return; }
      morph = { from: was, to: n, t0: performance.now() };
      drawMarksNext = true;
      requestAnimationFrame(morphTick);
    });
  });
  // 裁切标那一行的字变了（换版本）：重摆一次（内容没变不重建）
  $effect(() => { sizeText; opText; compact; untrack(layout); });
  // 留白变了（输入栏长高、换档）
  $effect(() => { pad.t; pad.b; pad.x; untrack(layout); });

  // —— 缩放 ——
  function zoomTo(z, { at = null, animate = false } = {}) {
    if (!natNow || !boxEl) return;
    const a = area();
    const z0 = zoom, p0 = { ...pan };
    const to = zoomTarget(z0, p0, z, at, natNow, a);
    if (!animate || quiet() || Math.abs(to.zoom - z0) < 1e-4) {
      if (zRaf) cancelAnimationFrame(zRaf);
      zRaf = 0; zooming = false; zoom = to.zoom; pan = to.pan; layout(); return;
    }
    if (zRaf) cancelAnimationFrame(zRaf);
    zooming = true;
    const t0 = performance.now();
    const step = (now) => {
      const e = smoothstep(clamp((now - t0) / 420, 0, 1));
      const s = tweenZoom(z0, p0, to.zoom, to.pan, e);
      zoom = s.zoom; pan = s.pan;
      if (e >= 1) { zoom = to.zoom; pan = to.pan; zooming = false; zRaf = 0; layout(); return; }
      layout();
      zRaf = requestAnimationFrame(step);
    };
    zRaf = requestAnimationFrame(step);
  }
  const zoomBy = (f, opt) => zoomTo(zoom * f, opt);
  function zoomToggle(opt = {}) { if (!natNow) return; zoomTo(zoom > 1.001 ? 1 : oneToOne(natNow, area()), { animate: true, ...opt }); }
  function panBy(dx, dy) { if (zoom <= 1.001) return; pan = { x: pan.x + dx, y: pan.y + dy }; layout(); }
  onMount(() => {
    Object.assign(benchCtl, {
      zoomBy: (f) => zoomBy(f, { animate: true }),
      zoomToggle: () => zoomToggle(),
      zoomFit: () => zoomTo(1, { animate: true }),
      zoomOne: () => { if (natNow) zoomTo(1 / (fitK(natNow, area()) || 1), { animate: true }); },
    });
    const ro = new ResizeObserver(() => layout());
    ro.observe(boxEl);
    return () => { ro.disconnect(); if (zRaf) cancelAnimationFrame(zRaf); Object.assign(benchCtl, { zoomBy: null, zoomToggle: null, zoomFit: null, zoomOne: null }); };
  });

  const local = (e) => { const r = boxEl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function onWheel(e) {
    if (!natNow) return;
    e.preventDefault();
    // 触控板双指捏合在浏览器里是 ctrl + 滚轮，步子给大一点
    zoomTo(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)), { at: local(e) });
  }
  function onDbl(e) { if (locked || e.target.closest?.('button')) return; zoomToggle({ at: local(e) }); }

  // —— 指针：两指 = 缩放 + 平移；空格 / 中键 = 拖画布；选取工具 = 画；其余工具放大后 = 拖画布 ——
  let space = false, gesture = false;
  const pts = new Map();
  let pinch = null, drag = null;
  function boxDown(e) {
    pts.set(e.pointerId, local(e));
    if (pts.size === 2) {
      const [p, q] = [...pts.values()];
      pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, m: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] };
      gesture = true; abortStroke();
    } else if (e.button === 1 || space) { drag = local(e); gesture = true; boxEl.classList.add('panning'); e.preventDefault(); }
  }
  function boxMove(e) {
    if (!pts.has(e.pointerId)) return;
    const cur = local(e); pts.set(e.pointerId, cur);
    if (pinch && pts.size >= 2) {
      const [p, q] = [...pts.values()], m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], d = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
      zoomTo(zoom * d / pinch.d, { at: m });
      panBy(m[0] - pinch.m[0], m[1] - pinch.m[1]);
      pinch = { d, m };
    } else if (drag) { panBy(cur[0] - drag[0], cur[1] - drag[1]); drag = cur; }
  }
  function boxUp(e) {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (!pts.size) { drag = null; boxEl?.classList.remove('panning'); setTimeout(() => { gesture = false; }); }
  }

  // 画蒙版
  let cur = null;                 // 正在画的一笔 { mode, w, pts }
  let liveD = $state(''), liveMode = $state('brush'), liveW = $state(0);
  let cursor = $state(null);      // 鼠标端笔刷的圆圈（画面像素坐标）
  let hitDrag = null;
  function natPt(e) { return toNat(e.clientX, e.clientY, artEl.getBoundingClientRect(), natNow); }
  // 画笔和放大后的平移优先，按住 Alt 可以直接拖出，不必切换工具或还原比例。
  function canDrag(e) {
    return e.pointerType === 'mouse' && !gesture && !space && (e.altKey || (!drawing && zoom <= 1.001));
  }
  function hitDown(e) {
    if (gesture || e.button !== 0 || space || locked || canDrag(e)) return;
    if (!drawing) { if (zoom > 1.001) { hitDrag = [e.clientX, e.clientY]; try { e.currentTarget.setPointerCapture(e.pointerId); } catch {} } return; }
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    cur = { mode, w: brushW, pts: [natPt(e)] };
    liveMode = mode; liveW = brushW; liveD = pathD(cur.pts);
  }
  function hitMove(e) {
    if (hitDrag) { panBy(e.clientX - hitDrag[0], e.clientY - hitDrag[1]); hitDrag = [e.clientX, e.clientY]; return; }
    if (gesture) return;
    const p = drawing && natNow ? natPt(e) : null;
    cursor = drawing && mode === 'brush' && e.pointerType === 'mouse' ? p : null;
    if (!cur || !p) return;
    cur.pts.push(p);
    liveD = pathD(cur.pts);
  }
  function hitUp() {
    hitDrag = null;
    if (!cur) return;
    const s = { mode: cur.mode, w: cur.w, pts: simplify(cur.pts, Math.max(1, (natNow?.w || 1000) / 900)) };
    cur = null; liveD = '';
    if (!strokeOk(s)) return;
    snapStrokes();
    bw.strokes = [...bw.strokes, s];
  }
  function abortStroke() { cur = null; liveD = ''; hitDrag = null; }
  function hitLeave() { cursor = null; }

  function onKey(e) {
    const tg = e.target;
    if (tg?.isContentEditable || tg?.closest?.('input, textarea, [contenteditable]')) return;
    if (e.key === ' ' && !e.repeat) { space = true; boxEl?.classList.add('can-pan'); e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '0') zoomTo(1, { animate: true });
    else if (e.key === '1') benchCtl.zoomOne?.();
    else if (e.key === '=' || e.key === '+') zoomBy(1.5, { animate: true });
    else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.5, { animate: true });
  }
  function onKeyUp(e) { if (e.key === ' ') { space = false; boxEl?.classList.remove('can-pan'); } }

  // —— 图层：这一版的图；换版本时新图在上面淡入，解码好了再撤旧的 ——
  let layers = $state([]);        // 原图和预览图绑定在同一层，迟到的原图不能换掉新版本
  let lseq = 0, swapNext = null;  // 显影完换图：{ src, done }——这一层不淡入，画上去后撤墨
  let firstDone = $state(false);
  $effect(() => {
    const s = src, full = original;
    untrack(() => {
      if (!s) return;
      if (layers.at(-1)?.src === s && layers.at(-1)?.original === full) return;
      const swap = swapNext?.src === s;
      layers = [...layers, { key: ++lseq, src: s, original: full, fade: layers.length > 0 && !swap && !quiet(), swap }];
    });
  });
  function layerReady(l, layer, img) {
    if (img.naturalWidth) onmeasure?.(l.src, img.naturalWidth, img.naturalHeight);
    const settle = () => {
      const i = layers.findIndex((x) => x.key === l.key);
      if (i > 0) layers = layers.slice(i);
      if (l.swap && swapNext?.src === l.src) { const fn = swapNext.done; swapNext = null; fn(); }
      if (!firstDone) { firstDone = true; onready?.(); }
    };
    // 淡入跟着版本走，原图在动画中途就绪也不重新播放。
    if (!l.fade || !layer.isConnected) { settle(); return; }
    const a = layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'cubic-bezier(.16,1,.3,1)' });
    a.finished.then(settle, settle);
  }

  // —— 墨 ——
  let inkOn = $state(false), dev = null;
  function fitSize() {
    if (!boxEl || !natNow) return { w: 2, h: 2 };
    const a = area(), k = fitK(natNow, a);
    return { w: Math.max(2, natNow.w * k), h: Math.max(2, natNow.h * k) };
  }
  /** 开始等结果：seed 让同一个任务每次墨形一样；target() 回该晕到多少；region 只在选区里 */
  export async function inkStart({ seed, target, region = null }) {
    inkOn = true;
    await tick();
    if (!inkCv) return;
    dev ||= developer(inkCv, { compact, dark: () => !!boxEl?.closest('.studio-root')?.classList.contains('dark'), quiet, paused: () => paused, overlay: () => maskEl });
    const s = fitSize();
    dev.start({ w: s.w, h: s.h, seed, target, region });
  }
  /** 结果到了：先解码，显影走完把新图换上去，等它画出来再撤墨 */
  export async function inkReveal(url, swap) {
    if (!dev?.active) { swap(); return; }
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try { await img.decode(); } catch {}
    if (!dev?.active) { swap(); return; }
    await dev.reveal(img);
    await new Promise((resolve) => {
      // 新地址和此刻一样（同一张图）：不会新起一层，直接收
      if (layers.at(-1)?.src === url) { swap(); resolve(); return; }
      swapNext = { src: url, done: resolve };
      swap();
      // 万一新图一直出不来，别让墨的最后一帧永远盖在上面
      setTimeout(() => { if (swapNext?.done === resolve) { swapNext = null; resolve(); } }, 2500);
    });
    dev?.stop(); inkOn = false;
  }
  /** 没成：墨退回去 */
  export async function inkBack() {
    if (!dev?.active) { inkOn = false; return; }
    await dev.back();
    inkOn = false;
  }
  export function inkStop() { dev?.stop(); inkOn = false; }
  $effect(() => () => { dev?.stop(); dev = null; });

  // —— 飞入 / 飞回（同一张图原地放大，不另造替身）——
  export function artRect() { return artEl?.getBoundingClientRect() || null; }
  export function flyFrom(from) {
    if (!artEl || !from?.width || quiet()) return;
    const to = artEl.getBoundingClientRect();
    if (!to.width) return;
    artEl.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
      { transform: 'none' },
    ], { duration: SPRING.ms + 120, easing: springEasing(SPRING) });
    // 裁切标和飞入同一帧起，延时到画面快落定才画
    drawMarksNext = true; markDelay = Math.round(SPRING.ms * 0.7); layout();
  }
  export function flyTo(to) {
    if (!artEl || quiet()) return Promise.resolve();
    artEl.getAnimations().forEach((a) => a.cancel());
    const from = artEl.getBoundingClientRect();
    if (!from.width) return Promise.resolve();
    const kf = to?.width
      ? [{ transform: 'none' }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})` }]
      : [{ transform: 'none', opacity: 1 }, { transform: 'scale(.96)', opacity: 0 }];
    const a = artEl.animate(kf, { duration: to?.width ? SPRING_SOFT.ms : 180, easing: to?.width ? springEasing(SPRING_SOFT) : 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
    return a.finished.catch(() => {});
  }
  export const redraw = () => { drawMarksNext = true; layout(); };

  const strokeEls = $derived(bw.strokes);
  // 斜纹的周期跟着画面像素走（屏幕上约 7–9px 一道），缩放时和画面一起放大
  const hatch = $derived(Math.max(6, Math.round(Math.max(nat.w, nat.h) / 64)));
  const innerStyle = $derived(inner ? `left:${inner.x * 100}%;top:${inner.y * 100}%;width:${inner.w * 100}%;height:${inner.h * 100}%` : '');
</script>

<svelte:window onkeydown={onKey} onkeyup={onKeyUp} />

<div class="bw-box" bind:this={boxEl} onwheel={onWheel} ondblclick={onDbl} role="presentation"
  onpointerdowncapture={boxDown} onpointermovecapture={boxMove} onpointerupcapture={boxUp} onpointercancelcapture={boxUp}>
  <svg class="bw-marks" bind:this={marksEl} aria-hidden="true"></svg>
  <div class="bw-art" bind:this={artEl} class:drawing class:brush={drawing && mode === 'brush'} class:pen={drawing && mode === 'lasso'}>
    <div class="bw-frame" class:checker={checker && bw.cutBg === 'checker'} class:light={checker && bw.cutBg === 'light'} class:dark={checker && bw.cutBg === 'dark'} class:ext={!!inner}>
      <div class="bw-img" style={innerStyle}>
        {#if under && !firstDone}<img class="bw-ly" src={under} alt="" aria-hidden="true" draggable="false" />{/if}
        {#each layers as l (l.key)}
          <ArtImage src={l.src} original={l.original} current={l.key === layers.at(-1)?.key}
            onready={(layer, img) => layerReady(l, layer, img)} />
        {/each}
      </div>
      {#if compareSrc}
        <div class="bw-cmp">
          {#key compareSrc}
            <ArtImage src={compareSrc} original={compareOriginal} alt={tc('studio', '上一版')} />
          {/key}
        </div>
      {/if}
      {#if inkOn}<canvas class="bw-ink" bind:this={inkCv} aria-hidden="true"></canvas>{/if}
      {#if !inner}
        <svg class="bw-mask" bind:this={maskEl} viewBox="0 0 {nat.w} {nat.h}" preserveAspectRatio="none" aria-hidden="true">
          <!-- 蒙版用墨、纸两色的斜纹画：单一颜色的半透明层在夜景上（或白底上）会看不见，斜纹在什么画面上都认得出涂了哪里 -->
          <defs>
            <pattern id="bw-hatch" patternUnits="userSpaceOnUse" width={hatch} height={hatch} patternTransform="rotate(45)">
              <rect class="h0" width={hatch} height={hatch} /><rect class="h1" width={hatch / 2} height={hatch} />
            </pattern>
          </defs>
          <g class="bw-paint">
            {#each strokeEls as s, i (i)}
              {#if s.mode === 'lasso'}<path d={pathD(s.pts, true)} class="fill" style:fill="url(#bw-hatch)" />{:else}<path d={pathD(s.pts)} style:stroke-width={s.w} style:stroke="url(#bw-hatch)" />{/if}
            {/each}
            {#if liveD && liveMode === 'brush'}<path d={liveD} style:stroke-width={liveW} style:stroke="url(#bw-hatch)" />{/if}
          </g>
          {#if liveD && liveMode === 'lasso'}
            <path class="lasso-halo" d={liveD} vector-effect="non-scaling-stroke" />
            <path class="lasso" d={liveD} vector-effect="non-scaling-stroke" />
          {/if}
          {#if cursor}
            <circle class="cur" cx={cursor[0]} cy={cursor[1]} r={brushW / 2} vector-effect="non-scaling-stroke" />
            <circle class="cur2" cx={cursor[0]} cy={cursor[1]} r={brushW / 2} vector-effect="non-scaling-stroke" />
          {/if}
        </svg>
      {/if}
    </div>
    <div class="bw-hit" role="presentation" {oncontextmenu} use:assetDrag={{ asset, allow: canDrag }}
      onpointerdown={hitDown} onpointermove={hitMove} onpointerup={hitUp} onpointercancel={hitUp} onpointerleave={hitLeave}></div>
  </div>
</div>
