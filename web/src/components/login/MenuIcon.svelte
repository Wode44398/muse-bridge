<script>
  // 账户菜单里的一枚线稿（几何与动作参数同桌面 Dock，见 desktop/home/dockSysIcons.js）。
  // 动作由菜单的循环逐帧推（set(k)：0 静止，1 到底，可略过冲），不挂 CSS 过渡：玻璃、位移、图标是同一只表。
  import { layers, MOTION, FAINT } from '../../desktop/home/dockSysIcons.js';
  let { kind } = $props();
  const L = $derived(layers(kind));
  const M = $derived(MOTION[kind] || {});
  let host = $state(), last = null;
  // 把「动作到底时」的 transform 按 k 折算成此刻的
  const mix = (on, k) => on.replace(/(\w+)\((-?[\d.]+)([a-z%]*)\)/g, (_, fn, v, unit) => { const b = fn.startsWith('scale') ? 1 : 0; return `${fn}(${(b + (v - b) * k).toFixed(4)}${unit})`; });
  export function set(k) {
    if (!host || (last != null && Math.abs(k - last) < 5e-4)) return;
    last = k;
    for (const el of host.querySelectorAll('[data-ly]')) { const m = M[el.dataset.ly]; if (m) el.style.transform = Math.abs(k) < 5e-4 ? '' : mix(m.on, k); }
  }
</script>

{#snippet layer(ly)}<span class="ly" data-ly={ly.id} style:opacity={ly.faint ? FAINT : null} style:transform-origin={M[ly.id]?.origin || 'center'}>{@html ly.svg}</span>{/snippet}
<span class="ic" bind:this={host} aria-hidden="true">
  {#each L as ly (ly.id)}
    {#if ly.group}<span class="ly" style:opacity={ly.faint ? FAINT : null}>{#each ly.group as g (g.id)}{@render layer(g)}{/each}</span>{:else}{@render layer(ly)}{/if}
  {/each}
</span>

<style>
  .ic { position: relative; display: block; width: 42px; height: 42px; pointer-events: none; }
  .ly { position: absolute; inset: 0; display: block; }
  .ly :global(svg) { display: block; width: 42px; height: 42px; overflow: visible; }
</style>
