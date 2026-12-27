<script>
  // 缩小的月门：几道同心的券，标出其中一道；正在用的那道带倒影
  let { radii = [], at = 0, on = false, down = false, s = 30 } = $props();
  const arc = (r) => `M${16 - r} 15A${r} ${r} 0 0 1 ${16 + r} 15`, low = (r) => `M${16 - r} 15A${r} ${r} 0 0 0 ${16 + r} 15`;
</script>
<svg class="lk-gl" width={s} height={s * .94} viewBox="0 0 32 30" fill="none" aria-hidden="true">
  {#each radii as r, i}{#if i !== at}<path d={arc(3.5 + r * 10)} stroke="currentColor" stroke-width=".9" opacity=".26" />{/if}{/each}
  {#if on}<path d={low(3.5 + radii[at] * 10)} stroke="currentColor" stroke-width="1.1" opacity=".42" />{/if}
  <path d={arc(3.5 + radii[at] * 10)} stroke={down ? 'var(--lk-red)' : 'currentColor'} stroke-width={on ? 2.6 : 1.7} stroke-dasharray={down ? '.01 2.6' : null} stroke-linecap={down ? 'round' : null} />
  <path d="M0 15H32" class="lk-wl" stroke-width=".9" opacity=".75" />
</svg>
