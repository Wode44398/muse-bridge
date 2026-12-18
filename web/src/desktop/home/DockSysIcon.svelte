<script>
  // Dock 右端系统入口（工作空间 / 设置）的线稿：几层叠在宿主给的 42px 框（.dico）里，颜色走 currentColor（宿主按明暗给象牙或墨）。
  // on：这一格正被悬停（宿主的 hov 指到它）。小动作只给整层加 transform（合成线程），和 .ditem 的邻域放大同一只表。
  // 几何与动作参数见 dockSysIcons.js。
  import { layers, MOTION, FAINT } from './dockSysIcons.js';

  let { kind, on = false } = $props();

  const L = $derived(layers(kind));
  const M = $derived(MOTION[kind] || {});
  const tf = (id) => (on && M[id] ? M[id].on : 'none');
  const og = (id) => M[id]?.origin || 'center';
</script>

<span class="sysi" style:--d="{M.dur || 300}ms" style:--e={M.ease || 'ease'}>
  {#each L as ly (ly.id)}
    {#if ly.group}
      <span class="grp" style:opacity={ly.faint ? FAINT : null}>
        {#each ly.group as g (g.id)}
          <span class="ly" style:transform-origin={og(g.id)} style:transform={tf(g.id)}>{@html g.svg}</span>
        {/each}
      </span>
    {:else}
      <span class="ly" style:opacity={ly.faint ? FAINT : null} style:transform-origin={og(ly.id)} style:transform={tf(ly.id)}>{@html ly.svg}</span>
    {/if}
  {/each}
</span>

<style>
  /* 推子悬停时轨道层按 scaleX 伸缩，42px 的 svg 外框会向两侧大幅伸出并盖住相邻按钮，图层自身不能吃指针 */
  .sysi, .grp { position: absolute; inset: 0; pointer-events: none; }
  /* 不写 will-change：常驻图层会按 1 倍栅格化，Dock 放大到 1.3 倍时线条发虚（邻居的 img 也没有） */
  .ly { position: absolute; inset: 0; display: block; transition: transform var(--d) var(--e); }
  .ly :global(svg) { display: block; width: 42px; height: 42px; overflow: visible; }
</style>
