<script>
  // 号池「冻结」的雪花线稿（三个号池、桌面与手机共用）。play = 画出来：六根枝从中心往外长，枝杈随后，
  // 整朵带一点回弹转正——冻上的那一下有个「结起来」的过程，而不是图标凭空出现。
  import { SNOWFLAKE } from '../lib/poolFreeze.svelte.js';
  let { size = 14, stroke = 1.6, play = false } = $props();
</script>

<svg class="sf" class:play width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  {#each SNOWFLAKE.arms as d, i (i)}<path class="arm" {d} pathLength="1" />{/each}
  {#each SNOWFLAKE.twigs as d, i (i)}<path class="twig" {d} pathLength="1" />{/each}
</svg>

<style>
  .sf { flex: none; display: block; overflow: visible; }
  /* 转正用回弹曲线（过冲一点再落定）；画线用收尾曲线，枝先、杈后，杈接在枝长到六成时 */
  .play { animation: sf-set 620ms cubic-bezier(.34, 1.56, .64, 1) both; }
  .play .arm { stroke-dasharray: 1 1; animation: sf-draw 300ms cubic-bezier(.165, .84, .44, 1) both; }
  .play .twig { stroke-dasharray: 1 1; animation: sf-draw 260ms cubic-bezier(.165, .84, .44, 1) 180ms both; }
  @keyframes sf-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
  @keyframes sf-set { from { transform: rotate(-50deg) scale(.7); } to { transform: none; } }
  @media (prefers-reduced-motion: reduce) {
    .play, .play .arm, .play .twig { animation: none; }
  }
</style>
