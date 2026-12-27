<script>
  // 几条尺寸线一组。给了 onpick 的同时是切换器（选中的粗一档），决定图上量哪一项。p 由调用方给；数变得突然时自己用弹簧推
  import { untrack } from 'svelte';
  import Meter from './Meter.svelte';
  import { PUSH, Spring, clamp } from './motion.svelte.js';
  import { radios } from './options.js';
  import { textWidth } from './measure.js';
  /** items：[{ id, label, p, n, unit, hot }]；fade 是整组换数那一下的透明度 */
  let { items, value = '', label = '', fade = 1, onpick = undefined } = $props();
  const sp = {}, bar = (it) => (sp[it.id] ??= new Spring(it.p || 0, { ...PUSH, eps: .002 }));
  $effect.pre(() => { const L = items.map((it) => [it, it.p || 0]); untrack(() => { for (const [it, p] of L) { const s = bar(it); if (s.to !== p) s.set(p); } }); });
</script>
<div class="lk-res" use:radios role={onpick ? 'radiogroup' : 'group'} aria-label={label}>
  {#each items as it (it.id)}{@const on = !onpick || it.id === value}
    <svelte:element this={onpick ? 'button' : 'div'} type={onpick ? 'button' : null} role={onpick ? 'radio' : null} aria-checked={onpick ? on : null} class="lk-rs1" class:on style:--lk-rw={textWidth(it.label, 13, 500) > 98 ? `${Math.ceil(textWidth(it.label, 13, 500))}px` : null} onclick={onpick ? () => onpick(it.id) : null}>
      <span class="lk-rl">{it.label}</span><Meter p={clamp(untrack(() => bar(it)).v)} hot={it.hot} {on} />
      <span class="lk-rn" style:opacity={fade}>{#if it.n !== '' && it.n !== undefined && it.n !== null}<b>{it.n}</b>{/if}{it.unit}</span>
    </svelte:element>
  {/each}
</div>
