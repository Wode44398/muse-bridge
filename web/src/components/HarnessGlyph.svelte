<script>
  // 运行组件的状态图形（设置 › 各分页 › 运行组件，两套设置外壳共用）：状态画出来，不靠字。
  //   latest 已是最新：环内一个勾 · newer 有新版：环内向上的箭头 · busy 安装中 / 检查中：转动的弧
  //   wait 待空闲：虚线环 · bad 失败 / 查不到：红环 + 竖杠 · none 没查过：空环
  // 颜色取所在外壳的变量（手机 --i-*、桌面 --dsk-*）。
  let { kind = 'none', size = 16 } = $props();
</script>

<svg class="hg {kind}" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
  {#if kind === 'newer'}
    <circle class="ring" cx="8" cy="8" r="6" />
    <path class="up" d="M8 10.9 V5.3 M5.6 7.6 L8 5.2 L10.4 7.6" />
  {:else if kind === 'busy'}
    <circle class="track" cx="8" cy="8" r="6" />
    <path class="arc" d="M8 2 a6 6 0 0 1 6 6" />
  {:else if kind === 'wait'}
    <circle class="dash" cx="8" cy="8" r="6" />
  {:else if kind === 'latest'}
    <circle class="ring" cx="8" cy="8" r="6" />
    <path class="tick" d="M5.4 8.2 l1.8 1.8 3.4-3.6" />
  {:else if kind === 'bad'}
    <circle class="ring" cx="8" cy="8" r="6" />
    <path class="bar" d="M8 4.9 v3.6 M8 10.9 v.2" />
  {:else}
    <circle class="ring" cx="8" cy="8" r="6" />
  {/if}
</svg>

<style>
  .hg { flex: none; display: block; overflow: visible; }
  circle, path { fill: none; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .ring { stroke: var(--i-label3, var(--dsk-ink-3, rgba(127, 127, 127, .6))); }
  .latest .ring, .latest .tick { stroke: var(--i-ok, var(--dsk-ok, #2e9d5b)); }
  .newer .ring, .newer .up { stroke: var(--i-accent, var(--dsk-accent, #d97757)); }
  .newer .up { stroke-width: 1.6; }
  .track { stroke: color-mix(in srgb, var(--i-accent, var(--dsk-accent, #d97757)) 22%, transparent); }
  .arc { stroke: var(--i-accent, var(--dsk-accent, #d97757)); transform-origin: 8px 8px; animation: hg-rot .9s linear infinite; }
  .dash { stroke: var(--i-accent, var(--dsk-accent, #d97757)); stroke-dasharray: 2.2 2.6; transform-origin: 8px 8px; animation: hg-rot 6s linear infinite; }
  .bad .ring, .bad .bar { stroke: var(--i-red, var(--dsk-crit, #c0392b)); }
  .bad .bar { stroke-width: 1.7; }
  @keyframes hg-rot { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .arc, .dash { animation: none; } }
</style>
