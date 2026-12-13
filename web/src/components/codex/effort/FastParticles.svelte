<script>
  // 速度档：14 粒光点从滑块底下往回流过填充（外层按填充右沿裁掉）。startPercent = 打开那一刻滑块在哪，
  // 光点按这个相位起步，看起来是从滑块那里流出来的，而不是从轨道最右边一齐出发。
  // 流速用 playbackRate 调：Fast ↔ Ultrafast 换档时保持当前进度、不跳帧。
  import { untrack } from 'svelte';
  import { seed } from '../../../lib/codex/picker/power-geometry.js';

  let { startPercent = 0, speed = 1 } = $props();
  const BASE = 1.9;
  const STEP = BASE / 14;
  const h = untrack(() => 1 - Math.min(Math.max(startPercent, 0), 100) / 100);
  const items = Array.from({ length: 14 }, (_, r) => {
    const t = BASE / (1 + (seed(r, 21) - 0.5) * 2 * 0.2);
    return { delay: r * STEP - t * h, dur: t, top: 12 + 76 * seed(r, 23), op: 0.4 + 0.6 * seed(r, 11), sc: 0.5 + 0.45 * seed(r, 12) };
  });

  let host = $state(null);
  $effect(() => {
    const k = speed;
    if (!host) return;
    for (const a of host.getAnimations({ subtree: true })) { try { a.updatePlaybackRate(k); } catch {} }
  });
</script>

<span class="ftp" bind:this={host} aria-hidden="true">
  {#each items as p, i (i)}
    <span class="path" style="animation-delay:{p.delay.toFixed(3)}s;animation-duration:{p.dur.toFixed(3)}s;top:{p.top.toFixed(2)}%">
      <span class="pt" style="opacity:{p.op.toFixed(3)};transform:translate(-50%,-50%) scale({p.sc.toFixed(3)})"></span>
    </span>
  {/each}
</span>

<style>
  .ftp { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
  .path {
    position: absolute; inset-inline: 0; height: 0; opacity: 0; will-change: transform;
    transform: translate(100%); animation-name: cx-ftp-travel; animation-timing-function: linear; animation-iteration-count: infinite;
  }
  .pt { position: absolute; top: 0; left: 0; width: 3px; height: 3px; border-radius: 999px; background: #ffffffb8; box-shadow: 0 0 5px #ffffff57; }
  @keyframes cx-ftp-travel {
    0% { opacity: 0; transform: translate(100%); }
    8% { opacity: 1; transform: translate(92%); }
    92% { opacity: 1; transform: translate(8%); }
    100% { opacity: 0; transform: translate(0, 0); }
  }
</style>
