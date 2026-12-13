<script>
  // Ultra 填充里游动的 14 粒光点：位置先按种子摆好（每次打开都一样），然后各自隔 1.3–3.2 秒换个随机落点慢慢滑过去。
  import { onMount } from 'svelte';
  import { seed } from '../../../lib/codex/picker/power-geometry.js';

  const N = 14;
  // 取随机数的顺序照官方：先横向偏移、再纵向位置、最后时长
  const pick = (rnd) => {
    const a = rnd(), b = rnd();
    return { dur: 0.8 + 1.2 * rnd(), dx: Math.round((a - 0.5) * 8), y: Math.round(12 + (b - 0.5) * 14) };
  };
  let ps = $state(Array.from({ length: N }, (_, d) => {
    let k = 1;
    return { ...pick(() => seed(d, k++)), left: Math.round(4 + 92 * seed(d, 14)), op: 0.4 + 0.6 * seed(d, 11), sc: 0.5 + 0.45 * seed(d, 12) };
  }));

  onMount(() => {
    const timers = [];
    const move = (i) => {
      const next = pick(Math.random);
      ps[i] = { ...ps[i], ...next };
      timers[i] = setTimeout(() => move(i), 1.6 * next.dur * 1000);
    };
    const raf = requestAnimationFrame(() => { for (let i = 0; i < N; i++) move(i); });
    return () => { cancelAnimationFrame(raf); timers.forEach(clearTimeout); };
  });
</script>

<span class="tps" aria-hidden="true">
  {#each ps as p, i (i)}
    <span class="pt" style="left:{p.left}%;opacity:{p.op};translate:{p.dx}px {p.y}px;transform:translate(-50%,-50%) scale({p.sc});transition-duration:{(1.6 * p.dur).toFixed(3)}s"></span>
  {/each}
</span>

<style>
  .tps { position: absolute; inset-inline: 0; top: 50%; height: 24px; transform: translateY(-50%); overflow: hidden; pointer-events: none; }
  .pt {
    position: absolute; top: 0; width: 3px; height: 3px; border-radius: 999px;
    background: #ffffffb8; box-shadow: 0 0 5px #ffffff57; will-change: opacity;
    transition-property: translate; transition-timing-function: cubic-bezier(.45, 0, .55, 1);
  }
</style>
