<script>
  // 图上的一层文字：退场先走，进场晚一步到；和图共用同一个 rAF，不挂 CSS 过渡
  import { untrack } from 'svelte';
  import { Spring, TEXT as IN, GONE as OUT, clamp } from './motion.svelte.js';
  let { on = false, delay = 140, cls = '', style = '', rise = 7, children, h = $bindable(0) } = $props();
  const o = new Spring(untrack(() => (on ? 1 : 0)), IN);
  $effect(() => { const v = on; untrack(() => (v ? o.set(1, { delay, o: IN }) : o.set(0, { o: OUT }))); });
</script>
{#if on || o.v > .004}
  <div class="lk-ly {cls}" {style} style:opacity={clamp(o.v)} style:transform={o.v < .999 ? `translateY(${((1 - o.v) * rise).toFixed(2)}px)` : null} inert={!on} bind:offsetHeight={h}>{@render children?.()}</div>
{/if}
