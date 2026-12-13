<script>
  // Claude 页的速度档：菜单底部一行，左边「Speed」，右边一条只有图形的小分段（空心闪电 / 闪电 / 双闪电）。
  // 照搬样稿 bridge前端设计/未实装/speed-tier-demo/src/claude/SpeedSeg.svelte（12-12 定稿）；档名只进 aria-label 与 title，不上界面。
  // tiers = 这个型号能选的档（lib/speedTier.js 的 tiersOf，两段或三段）；value = 实际生效的档；onpick(档) 改「想要的档」。
  // 浅灰轨道 + 一块白色滑块，中性灰、不带颜色；选中靠滑块与图形的浓淡。
  // 动效：滑块位置、沿运动方向的拉伸、按下微缩、各段图形的浓淡，都在一个 rAF 里由同一根弹簧推；途中再点从当下接着走。
  import { onDestroy } from 'svelte';
  import { reduced } from '../lib/motion.js';
  import { TIER_NAME, speedSvg } from '../lib/speedTier.js';

  let { tiers, value, onpick } = $props();

  const K = 560, ZETA = 0.8, STEP = 1 / 240;
  const C = 2 * ZETA * Math.sqrt(K);
  let root = $state(null), thumb = $state(null);
  const cells = [];
  let segW = 0;
  const S = { x: NaN, v: 0, target: 0, press: 1, pressV: 0, pressTo: 1, raf: 0, last: -1 };
  const idx = $derived(Math.max(0, tiers.indexOf(value)));

  function measure() {
    if (!root) return;
    segW = (root.clientWidth - 4) / tiers.length;
    if (thumb) thumb.style.width = segW + 'px';
  }
  function paint() {
    if (!thumb) return;
    const sx = 1 + Math.min(0.09, Math.abs(S.v) / 7000);
    thumb.style.transform = `translate3d(${S.x.toFixed(2)}px,0,0) scale(${(sx * S.press).toFixed(4)},${S.press.toFixed(4)})`;
    for (let j = 0; j < cells.length; j++) {
      const a = Math.max(0, Math.min(1, 1 - Math.abs(S.x - j * segW) / segW));
      cells[j]?.style.setProperty('--on', a.toFixed(3));
    }
  }
  function frame(t) {
    S.raf = 0;
    const dt = S.last < 0 ? 1 / 60 : Math.min(0.064, (t - S.last) / 1000);
    S.last = t;
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      S.v += (-K * (S.x - S.target) - C * S.v) * h;
      S.x += S.v * h;
      S.pressV += (-900 * (S.press - S.pressTo) - 42 * S.pressV) * h;
      S.press += S.pressV * h;
    }
    const still = Math.abs(S.x - S.target) < 0.05 && Math.abs(S.v) < 2 && Math.abs(S.press - S.pressTo) < 1e-4 && Math.abs(S.pressV) < 1e-3;
    if (still) { S.x = S.target; S.v = 0; S.press = S.pressTo; S.pressV = 0; S.last = -1; paint(); return; }
    paint();
    S.raf = requestAnimationFrame(frame);
  }
  function kick() { if (!S.raf) { S.last = -1; S.raf = requestAnimationFrame(frame); } }

  // 档数变了（换到只有 Fast 的型号）：格子宽一起变，滑块直接摆到新位置——不从旧格子的位置滑过来（那一帧会落在轨道外，再被拉回）
  let lastN = 0;
  $effect(() => {
    const i = idx, n = tiers.length;
    if (!root) return;
    measure();
    S.target = i * segW;
    const snap = n !== lastN;
    lastN = n;
    if (snap || Number.isNaN(S.x) || reduced()) { S.x = S.target; S.v = 0; paint(); return; }
    kick();
  });
  $effect(() => {
    if (!root) return;
    const ro = new ResizeObserver(() => { measure(); S.target = idx * segW; S.x = S.target; S.v = 0; paint(); });
    ro.observe(root);
    return () => ro.disconnect();
  });
  onDestroy(() => { if (S.raf) cancelAnimationFrame(S.raf); });

  function down(i) { if (i === idx && !reduced()) { S.pressTo = 0.94; kick(); } }
  function up() { if (S.pressTo !== 1) { S.pressTo = 1; kick(); } }
  function pick(i) { up(); if (tiers[i] !== value) onpick(tiers[i]); }
  function onKey(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const n = Math.max(0, Math.min(tiers.length - 1, idx + (e.key === 'ArrowRight' ? 1 : -1)));
    pick(n);
    cells[n]?.focus();
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div class="sp" role="radiogroup" aria-label="Speed" bind:this={root} onkeydown={onKey}>
  <span class="sp-thumb" bind:this={thumb} aria-hidden="true"></span>
  {#each tiers as t, i (t)}
    <button class="sp-seg" role="radio" data-tier={t} aria-checked={t === value} aria-label={TIER_NAME[t]} title={TIER_NAME[t]} tabindex={t === value ? 0 : -1} data-mm-stay
      bind:this={cells[i]} onpointerdown={() => down(i)} onpointerup={up} onpointerleave={up} onpointercancel={up} onclick={() => pick(i)}>
      {@html speedSvg(t)}
    </button>
  {/each}
</div>

<style>
  .sp { position: relative; flex: none; display: flex; padding: 2px; border-radius: 9px; background: var(--hover); touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  .sp-thumb { position: absolute; left: 2px; top: 2px; bottom: 2px; border-radius: 7px; will-change: transform; pointer-events: none;
    background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .10), 0 0 0 .5px rgba(0, 0, 0, .08); }
  :global(html[data-theme="dark"]) .sp-thumb { background: rgba(255, 255, 255, .14); box-shadow: 0 1px 2px rgba(0, 0, 0, .3), inset 0 0 0 .5px rgba(255, 255, 255, .06); }
  .sp-seg { position: relative; width: 34px; height: 24px; display: grid; place-items: center; border-radius: 7px; --on: 0;
    color: color-mix(in srgb, var(--text) calc(var(--on) * 100%), var(--muted)); }
  .sp-seg :global(svg) { width: 15px; height: 15px; }
  .sp-seg:focus-visible { outline: none; box-shadow: inset 0 0 0 1.5px var(--muted); }
  @media (pointer: coarse) { .sp-seg { width: 42px; height: 32px; } .sp-seg :global(svg) { width: 17px; height: 17px; } }
</style>
