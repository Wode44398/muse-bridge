<script>
  // 分页头图下面的用量（5 小时 / 本周 / 今天……）：平铺浅底、不浮起——它是状态，不是能点的卡。
  // items：[{ l 名称, v 数值, u 单位（'%' / '/ 50 轮'）, p 进度 0–100（null＝不画条）, r 重置时间那一行, tone '' | 'amber' | 'red' }]
  // 页面推进来时条从 0 长到位（CSS 动画），之后数值变了条平滑走过去、数字只滚变了的那一位。
  import Num from './Num.svelte';
  let { items = [] } = $props();
</script>
{#if items.length}
  <div class="meters" style:--n={items.length}>
    {#each items as m (m.l)}
      <div class="mt">
        <div class="mt-l">{m.l}</div>
        <div class="mt-v"><Num value={m.v} />{#if m.u}<small>{m.u}</small>{/if}</div>
        {#if m.p != null}<span class="mt-bar {m.tone || ''}"><i style:--v={Math.max(0, Math.min(100, m.p)) / 100}></i></span>{/if}
        {#if m.r}<div class="mt-r">{m.r}</div>{/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .meters { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 18px; margin-bottom: 26px; padding: 14px 16px 13px;
    border-radius: 18px; background: var(--i-fill4); }
  .mt { min-width: 0; }
  .mt-l { font-size: 12px; line-height: 16px; color: var(--i-label2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mt-v { margin-top: 2px; font-size: 22px; line-height: 27px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mt-v small { margin-left: 2px; font-size: 13px; font-weight: 500; color: var(--i-label2); }
  .mt-bar { position: relative; display: block; height: 4px; margin-top: 8px; border-radius: 2px; background: var(--i-fill2); overflow: hidden; }
  .mt-bar i { position: absolute; inset: 0; border-radius: inherit; background: var(--i-label); transform-origin: 0 50%; transform: scaleX(var(--v, 0));
    transition: transform 420ms var(--ea-std); animation: mt-in 560ms var(--ea-decel) 90ms backwards; }
  .mt-bar.amber i { background: var(--i-warn); }
  .mt-bar.red i { background: var(--i-red); }
  @keyframes mt-in { from { transform: scaleX(0); } }
  .mt-r { margin-top: 6px; font-size: 11.5px; line-height: 15px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) { .mt-bar i { animation: none; transition: none; } }
</style>
