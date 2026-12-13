<script>
  // 查看器顶栏的浮起形态（文档里的 md：DocViewer 声明 bar: 'float'）。不画横贯的顶栏，换成两枚浮在纸面上的胶囊：
  //   左：返回（电脑是关闭）+ 文件名 + 保存状态    右：主工具 + 自定义区（阅读 / 编辑 / 源码）+ 更多
  //   · 正文一直铺到顶，从胶囊底下经过，往上淡进纸色（.vb2-veil），没有硬边；正文让出的那一段是 viewer.css 的 --vb-inset。
  //   · 文件名：md 不带扩展名；放不下时右缘渐隐，不出省略号。
  //   · 保存状态只画图形：未保存 = 一个点（点它立即保存）、保存中 = 转圈、已保存 = 勾、只读 = 锁、冲突 = 警示色叹号。
  //     文字仍在节点里（读屏照念），只是不显示。所在文件夹只在电脑上显示。
  //   · 「上一个 / 下一个」不在这里画，在「更多」菜单里（外框 mainMenuItems）。
  //   · 收起（外框 chrome 隐藏，hidden=true）：两枚胶囊滑到屏幕外，系统状态栏那一条的纸色留着。
  // 属性与 ViewerBar.svelte 一一对应。
  import VIcon from './VIcon.svelte';
  import { tip } from './tooltip.js';
  import { dragOut, previewDragSrc } from '../../../lib/dragOut.js';
  import { fadeOverflow } from '../../../lib/fadeOverflow.js';
  import { t } from '../../../lib/i18n.js';

  let {
    item = null, title = '', subtitle = '', subtitleSnippet = null, barEnd = null,
    tools = [], touch = false, hidden = false,
    hasMenu = true, menuOpen = false, onMore = null, moreEl = $bindable(null),
    onClose = null, closeEl = $bindable(null),
    stacked = false, onhold = null,
  } = $props();

  const visTools = $derived((tools || []).filter((x) => x && !x.hidden).slice(0, 3));
  const name = $derived(item?.kind === 'markdown' ? String(title).replace(/\.(md|markdown)$/i, '') : title);
  // 所在文件夹跟在状态后面；状态那一格宽度固定，改字、保存时胶囊不会忽宽忽窄
  const dir = $derived(String(item?.saveTarget?.rel || '').split('/').slice(0, -1).join(' / '));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header class="vw-bar vb2" class:vw-hide={hidden} class:touch
  onpointerenter={(e) => e.pointerType === 'mouse' && onhold?.(true)} onpointerleave={(e) => e.pointerType === 'mouse' && onhold?.(false)}>
  <span class="vb2-veil"></span>
  <span class="vb2-veil sb"></span>

  <div class="vb2-pill vb2-l">
    <button type="button" class="vw-btn vw-close" bind:this={closeEl} onclick={() => onClose?.()}
      use:tip={touch ? t('返回') : { label: stacked ? t('返回') : t('关闭'), kbd: 'Esc' }}>
      <VIcon name={touch || stacked ? 'back' : 'close'} />
    </button>
    <span class="vb2-title" use:fadeOverflow use:dragOut={() => (item ? previewDragSrc(item) : null)}>{name}</span>
    {#if subtitleSnippet}
      <span class="vb2-st">{@render subtitleSnippet()}</span>
    {:else if subtitle}
      <span class="vb2-st vb2-sub">{subtitle}</span>
    {/if}
    {#if !touch && dir && subtitleSnippet}<span class="vb2-dir" use:fadeOverflow>{dir}</span>{/if}
  </div>

  <div class="vb2-pill vb2-r">
    {#each visTools as tl (tl.id || tl.icon)}
      {#if tl.href}
        <a class="vw-btn" class:on={tl.active} href={tl.href} download={tl.download || null} target={tl.download ? null : '_blank'} rel="noopener noreferrer"
          aria-disabled={tl.disabled || null} onclick={(e) => tl.onClick?.(e)} use:tip={{ label: tl.label, kbd: tl.kbd || '' }}><VIcon name={tl.icon} /></a>
      {:else}
        <button type="button" class="vw-btn" class:on={tl.active} disabled={tl.disabled} aria-pressed={tl.active == null ? null : !!tl.active}
          onclick={(e) => tl.onClick?.(e)} use:tip={{ label: tl.label, kbd: tl.kbd || '' }}><VIcon name={tl.icon} /></button>
      {/if}
    {/each}
    {#if barEnd}{@render barEnd()}{/if}
    {#if hasMenu}
      <i class="vb2-div"></i>
      <button type="button" class="vw-btn" class:open={menuOpen} bind:this={moreEl} aria-haspopup="menu" aria-expanded={menuOpen}
        onclick={() => onMore?.()} use:tip={t('更多')}><VIcon name="more" /></button>
    {/if}
  </div>
</header>

<style>
  /* 盖过 viewer.css 里 .vw-bar 的定高、实底与底边线（那几条是 0,2,0，这里前面带上根，升到 0,3,0） */
  :global(.vw-root) .vb2 {
    position: absolute; z-index: 5; left: 0; right: 0; top: 0; height: auto; box-sizing: border-box;
    display: flex; align-items: flex-start; gap: 8px; padding: var(--vb-top) var(--vb-side) 0;
    background: none; box-shadow: none; pointer-events: none;
  }
  /* 收起时不整条淡掉（viewer.css 的 .vw-bar.vw-hide）：胶囊自己滑走，状态栏那一条纸色留着 */
  :global(.vw-root) .vb2.vw-hide { opacity: 1; }
  :global(html[data-wco='1']) .vb2 { padding-right: calc(var(--vb-side) + var(--wco-right, 0px)); }

  /* 纸色的纱：正文在胶囊底下往上淡出。两层——高的那层跟着胶囊一起收，矮的那层只管系统状态栏那一条，常在 */
  .vb2-veil { position: absolute; left: 0; right: 0; top: 0; height: calc(var(--vb-inset) + 16px); pointer-events: none;
    background: linear-gradient(to bottom,
      var(--md-bg) 0, var(--md-bg) var(--vw-top),
      color-mix(in srgb, var(--md-bg) 95%, transparent) calc(var(--vb-top) + var(--vb-h) * .4),
      color-mix(in srgb, var(--md-bg) 82%, transparent) calc(var(--vb-top) + var(--vb-h)),
      color-mix(in srgb, var(--md-bg) 34%, transparent) calc(var(--vb-inset) + 2px),
      transparent 100%);
    transition: opacity 260ms var(--ea-fade, ease);
    /* 各占一层：不单独成层时，高的那层淡到 0 之后，矮的那层最上面几像素不重画，正文从状态栏上露出来（无头 Edge 实测） */
    will-change: opacity; }
  .vb2-veil.sb { height: calc(var(--vw-top) + 14px); will-change: transform;
    background: linear-gradient(to bottom, var(--md-bg) 0, var(--md-bg) calc(var(--vw-top) * .8), transparent 100%); }
  .vw-hide .vb2-veil:not(.sb) { opacity: 0; }

  .vb2-pill { position: relative; pointer-events: auto; display: flex; align-items: center; min-width: 0; height: var(--vb-h); box-sizing: border-box;
    border-radius: var(--vb-r); background: var(--md-panel); box-shadow: var(--vb-shadow);
    animation: vb2-in 380ms var(--ea-decel, cubic-bezier(.05, .7, .1, 1)) backwards;
    transition: transform 360ms cubic-bezier(.2, .9, .25, 1.06), opacity 200ms var(--ea-fade, ease); }
  .vb2-l { flex: 0 1 auto; padding: 0 11px 0 3px; }
  .vb2-r { flex: none; margin-left: auto; padding: 0 3px; gap: 1px; animation-delay: 50ms; transition-delay: 30ms; }
  @keyframes vb2-in { from { opacity: 0; transform: translateY(-9px) scale(.97); } }
  .vw-hide .vb2-pill { transform: translateY(calc(-1 * (var(--vb-top) + var(--vb-h) + 10px))); opacity: 0; pointer-events: none;
    transition: transform 260ms var(--ea-accel, cubic-bezier(.3, 0, .8, .15)), opacity 180ms var(--ea-fade, ease); }

  /* 胶囊里的按钮：电脑 28 方角、触屏 32 圆（命中区上下扩到 44） */
  .vb2 :global(.vw-btn) { width: var(--vb-b); height: var(--vb-b); border-radius: var(--vb-br); }
  .vb2 :global(.vw-btn .vw-ic) { --s: var(--vb-ic); }
  .vb2.touch :global(.vw-btn)::after { inset: -6px -2px; border-radius: 0; }
  /* 「更多」：触屏菜单（MorphMenu）从这枚按钮长出来，逐帧写它的 opacity——这个属性上不能再挂过渡（viewer.css 的 .vw-btn 带着一段 140ms 的） */
  .vb2 :global(.vw-btn[aria-haspopup]) { transition-property: background-color, color; }

  .vb2-title { flex: 0 1 auto; min-width: 0; margin-left: 5px; overflow: hidden; white-space: nowrap; --fo-fade: 22px;
    font-size: 14px; font-weight: 600; line-height: 20px; letter-spacing: -.1px; color: var(--md-fg); }
  .touch .vb2-title { font-size: 15px; margin-left: 3px; }

  .vb2-div { flex: none; width: 1px; height: 14px; margin: 0 4px; background: rgba(var(--md-ink), .14); }
  .vb2-div:first-child { display: none; }

  /* —— 保存状态：DocViewer 交来的那段节点原样渲染，这里只改长相（文字收起、只留图形）。
     这一格宽度固定（12）：点、转圈、勾、锁都画在里面，状态来回换时文件名和胶囊都不动 —— */
  .vb2-st { flex: none; display: flex; align-items: center; justify-content: center; width: 12px; height: 20px; margin-left: 6px; color: var(--md-fg-3); font-size: 12px; }
  .vb2-st.vb2-sub, .vb2-st:has(:global(.doc-sub-enc)) { width: auto; gap: 6px; font-variant-numeric: tabular-nums; }
  .vb2-st :global(.doc-sub) { flex: none; gap: 0; }
  .vb2-st :global(.doc-sub-t) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .vb2-st :global(.doc-sub[data-kind='path']) { display: none; }
  .vb2-st :global(.doc-sub[data-kind='dirty']) { position: relative; width: 12px; height: 20px; justify-content: center; }
  .vb2-st :global(.doc-sub[data-kind='dirty'])::after { content: ''; position: absolute; inset: -10px -8px; }
  .vb2-st :global(.doc-sub-dot) { width: 7px; height: 7px; background: var(--md-fg-2); }
  .vb2-st :global(.doc-sub[data-kind='ok']) { color: var(--md-fg-2); }
  .vb2-st :global(.doc-sub[data-kind='ro'])::before { content: ''; width: 13px; height: 13px; background: currentColor;
    -webkit-mask: var(--vb-lock) center / contain no-repeat; mask: var(--vb-lock) center / contain no-repeat; }
  .vb2-st :global(.doc-sub-enc) { flex: none; font-size: 11px; }
  .vb2-st :global(.doc-sub-enc)::before { display: none; }
  .vb2-dir { flex: 0 100 auto; min-width: 0; margin-left: 6px; overflow: hidden; white-space: nowrap; --fo-fade: 18px;
    font-size: 12px; line-height: 20px; color: var(--md-fg-3); }
</style>
