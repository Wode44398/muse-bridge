<script>
  // Ultra / Persistent 的填充：底下一层蓝→紫渐变（Persistent 再叠一层深紫，按着色程度显出来），上面是 WebGL 流场，
  // 用 luminosity 混合——场只贡献明暗，颜色取底下那层。reveal：刚拨进 Ultra 时从滑块往左铺开（2 秒）。
  import { onMount } from 'svelte';
  import { mountField } from '../../../lib/codex/picker/max-field.js';

  let { tinted = false, reveal = false, lum = null, still = false, ctl = null } = $props();
  let canvas = $state(null);

  onMount(() => {
    const f = mountField(canvas, { lum, still });
    if (ctl) ctl.redraw = () => f?.redraw();
    return () => { f?.destroy(); if (ctl) ctl.redraw = null; };
  });
</script>

<span class="mf" aria-hidden="true" data-reveal={reveal ? '' : undefined}>
  <span class="mask" class:tinted><canvas bind:this={canvas}></canvas></span>
</span>

<style>
  /* 揭开的位置要能逐帧插值，得先登记成 <percentage> */
  @property --cx-mf-pos { syntax: '<percentage>'; inherits: false; initial-value: 0%; }
  .mf { position: absolute; inset: -1px; z-index: 2; pointer-events: none; }
  .mask {
    position: absolute; inset: 0; contain: paint; isolation: isolate;
    background: linear-gradient(90deg,
      color-mix(in srgb, var(--cxs-blue) 60%, var(--cxs-purple)),
      var(--cxs-purple) 55%,
      color-mix(in srgb, var(--cxs-purple) 72%, var(--cxs-blue)));
    -webkit-mask-image: linear-gradient(90deg, transparent calc(var(--cx-mf-pos) - 120px), #000 var(--cx-mf-pos), #000 100%);
    mask-image: linear-gradient(90deg, transparent calc(var(--cx-mf-pos) - 120px), #000 var(--cx-mf-pos), #000 100%);
    -webkit-mask-size: 100% 100%; mask-size: 100% 100%;
    -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat;
  }
  .mf[data-reveal] .mask { animation: cx-mf-reveal calc(var(--k, 1) * 2s) ease both; }
  @keyframes cx-mf-reveal { from { --cx-mf-pos: 100%; } to { --cx-mf-pos: 0%; } }
  /* Persistent：深紫两段交替，着色程度（--pf-tint，0..1）决定它压过蓝紫渐变多少 */
  .mask.tinted::before {
    content: ''; position: absolute; inset: 0; z-index: -1;
    background: linear-gradient(90deg, #3f226a 0% 20%, var(--cxs-persist) 43%, #3f226a 65% 84%, var(--cxs-persist) 100%);
    opacity: var(--pf-tint, 0);
  }
  canvas { display: block; width: 100%; height: 100%; opacity: var(--pf-opacity, 1); mix-blend-mode: luminosity; }
</style>
