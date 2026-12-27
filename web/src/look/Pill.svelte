<script>
  // 水里的主动作：水面以下、拱的正中，一页至多一颗。换页时改宽、换字，不换按钮；没有动作时收成一滴落进水里，有了再从一滴张开。
  // 高 48，中心在水面下四成半径处，四周留 9px 静水，水纹从它底下断开
  import { untrack } from 'svelte';
  import { Spring, SHAPE, SNAP as GO, clamp, lerp } from './motion.svelte.js';
  let { on = false, label = '', disabled = false, busy = false, form = null, tight = false, onclick, delay = 90 } = $props();
  // tight：手机上半径 76 的小拱里，字 15、两侧各少 9px
  let cur = $state(untrack(() => label)), prev = $state(''), wide = $state(0), seen = false;
  const o = new Spring(untrack(() => (on ? 1 : 0)), SHAPE), w = new Spring(48, SHAPE), k = new Spring(1, GO);
  $effect(() => { const v = on; untrack(() => (v ? o.set(1, { delay, o: SHAPE }) : o.set(0, { o: GO }))); });
  $effect(() => { const l = label; untrack(() => { if (!l || l === cur) return; if (o.v < .05) { cur = l; prev = ''; k.jump(1); } else { prev = cur; cur = l; k.jump(0); k.set(1); } }); });
  $effect(() => { const full = Math.max(tight ? 112 : 124, wide + (tight ? 36 : 54)), v = on; untrack(() => { if (!wide) return; if (!seen) { seen = true; w.jump(v ? full : 48); } else w.set(v ? full : 48, { delay: v && o.v < .3 ? delay : 0, o: v ? SHAPE : GO }); }); });
  const word = $derived(on ? 1 : clamp(o.v * 2 - 1));
</script>
<span class="lk-gauge" class:tight aria-hidden="true" bind:offsetWidth={wide}>{cur}</span>
{#if on || o.v > .004}
  <button type={form ? 'submit' : 'button'} {form} class="lk-go" aria-busy={busy || null} class:busy class:tight {disabled} inert={!on} onclick={(e) => !busy && onclick?.(e)} style:width="{w.v.toFixed(2)}px" style:opacity={clamp(o.v * 1.4)} style:scale={lerp(.72, 1, clamp(o.v)).toFixed(4)}>
    {#if prev && k.v < .5}<span style:opacity={word * clamp(1 - k.v * 2)}>{prev}</span>{:else}<span style:opacity={word * clamp(k.v * 2 - 1) * clamp(o.v * 2.4 - 1.2)}>{cur}</span>{/if}
  </button>
{/if}
