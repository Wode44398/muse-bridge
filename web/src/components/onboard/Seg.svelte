<script>
  // 分段选择：一块底在选项之间滑过去（弹簧 move），而不是这边灭、那边亮。
  import { onMount } from 'svelte';
  import { SP } from '../../lib/onboard/motion.js';

  let { options = [], value = $bindable(), label = '', onchange } = $props();
  let box = $state(), x = $state(0), w = $state(0), ready = $state(false);

  function place() {
    const b = box?.querySelector(`[data-id="${CSS.escape(String(value))}"]`);
    if (!b) return;
    x = b.offsetLeft; w = b.offsetWidth;
  }
  $effect(() => { void value; void options.length; place(); });
  onMount(() => {
    place();
    requestAnimationFrame(() => { ready = true; });   // 第一次摆位不演，之后才过渡
    const ro = new ResizeObserver(place); ro.observe(box);
    return () => ro.disconnect();
  });
  function pick(id) { if (id === value) return; value = id; onchange?.(id); }
</script>

<div class="seg" bind:this={box} role="radiogroup" aria-label={label} style:--sp={SP.move.easing} style:--spd="{SP.move.dur}ms">
  <i class="hl" class:ready aria-hidden="true" style:width="{w}px" style:transform="translateX({x}px)"></i>
  {#each options as o (o.id)}
    <button type="button" role="radio" aria-checked={o.id === value} class:on={o.id === value} data-id={o.id} onclick={() => pick(o.id)}>{o.label}</button>
  {/each}
</div>

<style>
  .seg { position: relative; isolation: isolate; display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; width: 100%; padding: 2px; border-radius: 12px; background: var(--ob-fill); }
  .seg > button { position: relative; z-index: 1; height: 34px; padding: 0 12px; border-radius: 10px; font-size: 14px; color: var(--ob-tx2); text-align: center; white-space: nowrap; transition: color 140ms var(--ea-std); }
  .seg > button.on { color: var(--ob-tx); font-weight: 600; }
  .hl { position: absolute; left: 0; top: 2px; bottom: 2px; z-index: 0; border-radius: 10px; background: var(--ob-hl); box-shadow: var(--ob-hl-shadow); pointer-events: none; }
  .hl.ready { transition: transform var(--spd) var(--sp), width var(--spd) var(--sp); }
</style>
