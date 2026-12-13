<script>
  // 平滑圆角的外投影（协作通知块、详情卡）：box-shadow 只认普通圆角，所以单画一层——里面一块按 Figma 平滑圆角路径裁好的黑色，
  // 外层整体模糊、下移、降透明度（先裁后糊：clip-path 在里层，filter 在外层）。数值读材质里的投影三项
  //（--drop-y / --drop-b / --drop-a，CollabHome 按 glass/materials.js 设；--drop-b 是 CSS box-shadow 的模糊 = 2σ，filter 的 blur 是 σ，所以除以 2）。
  // boost：详情卡变大时投影跟着加深（0..1）。
  import { squirclePath } from './glass/squircle.js';
  import { CARD } from './glass/materials.js';

  let { w = 0, h = 0, r = CARD.radius, boost = 0 } = $props();
  const d = $derived(w > 0 && h > 0 ? squirclePath(0, 0, w, h, Math.min(r, w / 2, h / 2), CARD.smooth) : '');
</script>

{#if d}
  <i class="dsh" aria-hidden="true" style:--k={1 + 0.6 * boost} style:--ka={1 + 0.5 * boost}>
    <i class="dsh-in" style:clip-path={`path('${d}')`}></i>
  </i>
{/if}

<style>
  .dsh { position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; z-index: 0;
         filter: blur(calc(var(--drop-b, 26px) / 2 * var(--k, 1))); opacity: calc(var(--drop-a, .16) * var(--ka, 1));
         transform: translateY(calc(var(--drop-y, 8px) * var(--k, 1))); }
  .dsh-in { position: absolute; inset: 0; background: #000; }
</style>
