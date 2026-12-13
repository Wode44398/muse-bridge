<script>
  // 每个版本一种已知毛病，见 demo.config.js。
  import { fly } from 'svelte/transition';
  let { variant } = $props();

  let isOpen = $state(false);
  let p = $state(0), v = 0, raf = 0, last = -1;
  let swap = $state(false), swapped = false;
  let card = $state(), clip = $state(0);

  function spring(t) {
    const dt = last < 0 ? 1 / 60 : Math.min(0.1, (t - last) / 1000);
    last = t;
    for (let left = dt; left > 1e-9; left -= 1 / 240) { const h = Math.min(1 / 240, left); v += (-300 * (p - 1) - 2 * 0.8 * Math.sqrt(300) * v) * h; p += v * h; }
    // 换材质闪一帧：进度过半那一帧换一下底色，下一帧换回来
    if (variant === 'blip') { if (swap) swap = false; else if (!swapped && p > 0.5) { swap = true; swapped = true; } }
    if (Math.abs(p - 1) < 1e-4 && Math.abs(v) < 1e-3) { p = 1; raf = 0; return; }
    raf = requestAnimationFrame(spring);
  }
  // 两只表：平移交给 CSS 过渡（合成线程），裁剪在 rAF 里按那段过渡的进度算（主线程）
  function follow() {
    const a = card?.getAnimations().find((x) => x.transitionProperty === 'transform');
    if (a) { const g = a.effect.getComputedTiming(); clip = g.progress ?? 1; raf = requestAnimationFrame(follow); }
    else { clip = isOpen ? 1 : 0; raf = 0; }
  }
  export function open() {
    isOpen = true;
    if (variant === 'split') { requestAnimationFrame(() => { raf = requestAnimationFrame(follow); }); return; }
    if (variant !== 'key') { last = -1; raf = requestAnimationFrame(spring); }
  }
  export function reset() { cancelAnimationFrame(raf); raf = 0; isOpen = false; p = 0; v = 0; last = -1; swap = false; swapped = false; clip = 0; }
</script>

<div class="scene">
  <h1>闪动检测标定 · {variant}</h1>
  {#if variant === 'split'}
    <div class="card split" class:open={isOpen} bind:this={card} style:clip-path="inset(0 0 {Math.round((1 - clip) * 150)}px 0 round 18px)">
      <div class="stripes"></div>
    </div>
  {:else if variant === 'key'}
    {#key isOpen}
      <div class="card" in:fly={{ y: 16, duration: 260 }} out:fly={{ y: -16, duration: 160 }} style:height="{isOpen ? 230 : 80}px">{isOpen ? '展开' : '收起'}</div>
    {/key}
  {:else if variant === 'fight'}
    <div class="card fight" style:transform="translateY({p * 120}px)" style:height="80px"></div>
  {:else}
    <div class="card" class:swap style:height="{80 + p * 150}px"></div>
  {/if}
  <p class="sib">下面这段文字是参照物：上面的卡片撑开时它跟着往下走。</p>
</div>

<style>
  .scene { position: absolute; inset: 0; padding: 40px 24px; background: #101012; color: #e8e8e6; font: 15px/1.5 system-ui, sans-serif; box-sizing: border-box; }
  h1 { margin: 0 0 20px; font-size: 17px; }
  .card { width: 100%; border-radius: 18px; background: #3a6df0; color: #fff; display: grid; place-items: center; font-size: 18px; }
  .card.swap { background: #f5e663; }
  .split { height: 230px; transition: transform .45s cubic-bezier(.2, .8, .2, 1); background: #2a2a2e; overflow: hidden; }
  .split.open { transform: translateY(140px); }
  .stripes { height: 100%; background: repeating-linear-gradient(0deg, #3a6df0 0 14px, #e8e8e6 14px 28px); }
  .fight { transition: transform .2s ease; }
  .sib { margin-top: 18px; color: #aaa; }
</style>
