<script>
  // Persistent 的样子（往 ∞ 拉的时候也是它）：整条填充换成深紫流场 + 绕轨粒子，滑块和 ∞ 由一个透镜形状画——
  // 离得远是两个圆，近了长出颈连成一块，锁定时一起鼓一下。
  // 状态全在 O（拉条每帧写：x 滑块中心、w 全宽、gap 滑块离 ∞、join 锁定程度、prog 撑住进度、tint 着色、fast 速度档），
  // 这里不进响应式：O.render() 由拉条同步调用，粒子循环自己跑，两边都画同一份状态，不差一帧。
  import { onMount } from 'svelte';
  import MaxFill from './MaxFill.svelte';
  import { lensPath, capOpacity, drawOrbit, stepOrbit } from '../../../lib/codex/picker/power-geometry.js';

  let { O, ticks = [], still = false } = $props();
  let fillEl = $state(null);
  let pathEl = $state(null);
  let circleEl = $state(null);
  let lensEl = $state(null);
  let canvas = $state(null);
  const field = { redraw: null };
  let lastTint = -1;

  function render() {
    if (!fillEl || !pathEl) return;
    const gap = O.gap;
    // 右端也收圆：平时被滑块 / 透镜盖住，万一露出来（淡出时滑块已经走了）也不是直角
    fillEl.style.clipPath = `inset(0 ${Math.max(0, O.w - O.x).toFixed(2)}px 0 0 round 12px)`;
    if (O.tint !== lastTint) {
      lastTint = O.tint;
      fillEl.style.setProperty('--pf-tint', O.tint.toFixed(3));
      fillEl.style.setProperty('--pf-opacity', (1 - 0.28 * O.tint).toFixed(3));
      if (still) field.redraw?.();
    }
    lensEl.style.opacity = O.off ? '0' : '';
    circleEl.setAttribute('opacity', capOpacity(gap).toFixed(3));
    pathEl.setAttribute('d', lensPath(gap, O.wobble || 0));
  }

  onMount(() => {
    // 快速拉进拉出时上一层还在淡出、这一层已经挂上：收尾时只清自己挂的，别把新一层的钩子也摘了
    // （摘了以后拉条推不动新一层，它的填充停在原地、露出直角）
    const drop = () => {
      if (O.render === render) O.render = null;
      if (O.wake === wake) O.wake = null;
    };
    let wake = null;
    O.render = render;
    O.wobble = 0;
    render();
    if (still || !canvas) return drop;
    const ctx = canvas.getContext('2d');
    if (!ctx) return drop;
    let w = 0;
    let raf = 0;
    let last = 0;
    // 打开时已经锁定着：不补放锁定那一下的亮光和鼓包
    const st = { k: O.join, hold: 0, orbit: 0, speed: O.fast ? 1.8 : 1, since: O.join > 0 ? -Infinity : null };
    const step = (now) => {
      raf = 0;
      const dt = Math.min(50, Math.max(0, now - last));
      last = now;
      const r = stepOrbit(st, now, dt, O);
      O.wobble = r.wobble;
      ctx.clearRect(0, 0, w, 24);
      render();
      if (r.idle) return;
      drawOrbit(ctx, w, ticks, st.hold, st.orbit, st.k, r.sweep);
      raf = requestAnimationFrame(step);
    };
    wake = () => {
      if (raf || !w || !(O.gap < 32 || st.k > 0)) return;
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
    O.wake = wake;
    const ro = new ResizeObserver(([e]) => {
      w = e.contentRect.width;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.ceil(w * dpr);
      canvas.height = 24 * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = getComputedStyle(canvas).color;
      wake();
    });
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      const mine = O.render === render;
      drop();
      if (mine) O.wobble = 0;
    };
  });
</script>

<div class="orbit" aria-hidden="true">
  <div class="fill" bind:this={fillEl}>
    <MaxFill tinted lum={() => -0.16 * O.tint} {still} ctl={field} />
    {#if !still}<canvas class="pts" bind:this={canvas}></canvas>{/if}
  </div>
  <svg class="lens" viewBox="-14 -14 28 28" bind:this={lensEl}><circle r="14" opacity="0" bind:this={circleEl} /><path bind:this={pathEl} /></svg>
</div>

<style>
  .orbit { position: absolute; inset: 0; pointer-events: none; z-index: 1; }
  .fill { position: absolute; inset: 2px 0; overflow: hidden; background: var(--cxs-blue); }
  .pts { position: absolute; z-index: 3; left: 0; top: 50%; width: 100%; height: 24px; translate: 0 -50%; color: #fff; }
  .lens {
    position: absolute; right: 0; top: 50%; width: 28px; height: 28px; translate: 0 -50%; overflow: visible;
    fill: #fff; stroke: var(--border-heavy); stroke-width: .5px; filter: drop-shadow(0 0 1px rgb(0 0 0 / .12));
  }
</style>
