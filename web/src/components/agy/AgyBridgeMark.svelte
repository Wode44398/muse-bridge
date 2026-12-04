<script>
  // 回 bridge 主页键里的月桥标。动作挂在最近的按钮上（lib/agy/bridge-mark.js），这里只画几何。
  import { onMount } from 'svelte';
  import { BM, armBridge } from '../../lib/agy/bridge-mark.js';

  let svgEl = $state(null);
  let archEl = $state(null);
  let reflEl = $state(null);
  let reflPathEl = $state(null);
  let waterEl = $state(null);
  const uid = 'agybm' + Math.random().toString(36).slice(2, 8);
  const g = BM;
  const mh = g.wy + g.line / 2 + 8;

  onMount(() => {
    const host = svgEl?.closest('button, a');
    if (!host) return;
    return armBridge(host, { arch: archEl, refl: reflEl, reflPath: reflPathEl, water: waterEl });
  });
</script>

<svg bind:this={svgEl} class="agy-bm" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
  <defs>
    <linearGradient id="{uid}g" gradientUnits="userSpaceOnUse" x1="0" y1={g.wy} x2="0" y2={g.wy + g.R + g.refl / 2}>
      <stop offset="0" stop-color="currentColor" />
      <stop offset="1" stop-color="currentColor" stop-opacity=".2" />
    </linearGradient>
    <!-- 拱脚被水面切平；拱浮起后露出圆头 -->
    <mask id="{uid}m" maskUnits="userSpaceOnUse" x="-4" y="-8" width="28" height={mh}>
      <rect x="-4" y="-8" width="28" height={mh} fill="#fff" />
    </mask>
  </defs>
  <g bind:this={reflEl}>
    <path bind:this={reflPathEl} d="M{g.cx + g.R} {g.wy}A{g.R} {g.R} 0 0 1 {g.cx - g.R} {g.wy}" pathLength="180" stroke="url(#{uid}g)" stroke-width={g.refl} stroke-linecap="round" />
  </g>
  <path bind:this={waterEl} d="M{g.cx - g.half} {g.wy}H{g.cx + g.half}" stroke-width={g.line} stroke-linecap="round" />
  <g mask="url(#{uid}m)">
    <path bind:this={archEl} d="M{g.cx - g.R} {g.wy}A{g.R} {g.R} 0 0 1 {g.cx + g.R} {g.wy}" stroke-width={g.arch} stroke-linecap="round" />
  </g>
</svg>

<style>
  .agy-bm { width: 26px; height: 26px; flex: none; overflow: visible; display: block; }
  @media (pointer: coarse) { .agy-bm { width: 28px; height: 28px; } }
</style>
