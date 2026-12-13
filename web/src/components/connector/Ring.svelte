<script>
  // 批准卡片的剩余时间：一个随 expiresAt 收缩的小圆环（每秒更新一次，弧长用 1 秒线性过渡接上，看着是连续在走）。
  // 最后两成换成琥珀色——这是卡片上唯一会变色的地方。读屏读「N 秒 / 分钟后失效」。
  import { t } from '../../lib/i18n.js';

  let { start = 0, end = 0, now = 0, size = 18 } = $props();
  const R = 7, C = 2 * Math.PI * R;
  const left = $derived(Math.max(0, end - now));
  const frac = $derived(end > start ? Math.min(1, left / (end - start)) : 0);
  const label = $derived(left >= 60000
    ? t('{n} 分钟后失效', { n: Math.ceil(left / 60000) })
    : t('{n} 秒后失效', { n: Math.ceil(left / 1000) }));
</script>

<svg class="ring" class:low={frac < 0.2} viewBox="0 0 18 18" width={size} height={size} role="img" aria-label={label}>
  <title>{label}</title>
  <circle class="trk" cx="9" cy="9" r={R} />
  <circle class="arc" cx="9" cy="9" r={R} stroke-dasharray={C} style:stroke-dashoffset={C * (1 - frac)} />
</svg>

<style>
  .ring { flex: none; display: block; transform: rotate(-90deg); }
  circle { fill: none; stroke-width: 2.2; }
  .trk { stroke: var(--ca-seg, rgba(127, 127, 127, .2)); }
  .arc { stroke: var(--ca-text2, currentColor); stroke-linecap: round; transition: stroke-dashoffset 1s linear, stroke .3s ease; }
  .low .arc { stroke: var(--ca-warn, #d9a441); }
  @media (prefers-reduced-motion: reduce) { .arc { transition: none; } }
</style>
