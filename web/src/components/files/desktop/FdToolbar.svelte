<script>
  // 工作空间 · 桌面版（FilesDesktop）的工具栏：浮在列表上面的几枚玻璃胶囊（贴图，32 高），列表从它们底下滚过去。
  // 返回 / 位置栏开关 · 后退 前进 上一级 · 路径 · 搜索（一枚圆钮展开成胶囊）· 列表 / 图标 · 排序 新建 · 预览窗格开关。
  // 按宽度分档收（P.tbTier）：分档引起的重排走 FLIP（lib/flipLayout.js：同一枚钮从旧位平移到新位，消失的淡出、新出的淡入）。
  // 容器不建层叠上下文：分段按下时的透镜、从按钮长出来的菜单是实时玻璃，要采得到底下的列表。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { untrack } from 'svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import { createFlip } from '../../../lib/flipLayout.js';
  import { triggers } from '../../../lib/liquid/core.js';
  import { liquidPress, pressOf } from '../../../lib/liquid/press.js';
  import { dropZone } from '../../../lib/dragdrop.svelte.js';
  import { isPageWindow } from '../../../lib/windowPage.svelte.js';
  import { t, tc } from '../../../lib/i18n.js';
  import { tip } from '../../preview/kit/tooltip.js';
  import { addrFocus, ln, locIconHtml } from './fdLook.js';

  const { P } = $props();
  const tier = $derived(P.tbTier);
  const showHome = $derived(!P.hostChrome && (P.embedded || !isPageWindow()));
  const dropOn = (key) => !!P.drop?.open && P.drop.key === key;
  const VIEWS = $derived([{ value: 'list', icon: ln('list', 16), aria: tc('explorer', '列表视图') }, { value: 'grid', icon: ln('grid', 16), aria: tc('explorer', '图标视图') }]);

  // 液滴菜单从按钮长出来 / 收回去时的「渐隐、撞一下」：和 ios27/GlassButton 一样登记到 triggers（撞的那一下叠在按压的变换上）
  function glassTrigger(node) {
    triggers.set(node, {
      fade(a, hit = a >= .5) { node.style.opacity = a >= .999 ? '' : a.toFixed(4); node.style.pointerEvents = hit ? '' : 'none'; },
      impact(tf) { pressOf(node)?.setExtra(tf); },
    });
    return { destroy() { triggers.delete(node); } };
  }

  const flip = createFlip(() => P.barEl);
  $effect.pre(() => { tier; showHome; P.sideAuto; P.showSide; P.peekFits; untrack(() => flip.snapshot()); });
  $effect(() => { tier; showHome; P.sideAuto; P.showSide; P.peekFits; untrack(() => flip.play()); });
  $effect(() => () => flip.destroy());

  function searchKey(e) {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); P.closeSearch(); }
    else if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); P.rowsEl?.focus({ preventScroll: true }); P.moveFocus(0, P.focusAt ? 0 : 1); }
  }
</script>

{#snippet crumbs()}
  <!-- 路径：点段跳转；点空白处 / Ctrl+L 换成可编辑的完整路径（Enter 跳转、Esc 放弃），右键复制路径 -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <nav class="fd-crumbs" class:addr={P.canAddr} class:editing={P.addrOn} bind:this={P.crumbsEl} data-flip="crumbs" data-flip-anchor="left" aria-label={t('地址')}
    title={P.canAddr && !P.addrOn ? P.curAbs : undefined} onclick={P.addrClick} oncontextmenu={P.addrMenu}>
    <div class="fd-crumbs-in">
      {#if P.addrOn}
        <input class="fd-addr" bind:value={P.addrEdit} use:addrFocus onkeydown={P.addrKey} onblur={() => (P.addrEdit = null)} spellcheck="false" autocomplete="off" aria-label={t('地址')} />
      {:else}
        {#each P.crumbView as c (c.key)}
          {#if c.sep}
            <span class="fd-csep" data-fk={c.key}>{@html ln('chev', 11, 1.8)}</span>
          {:else if c.more}
            <button type="button" class="fd-crumb more" class:on={dropOn('more')} data-fk={c.key} use:glassTrigger use:tip={t('展开上级目录')}
              data-mm onclick={(e) => P.openDrop('more', e.currentTarget, P.moreEntries())}>{@html ln('more', 16)}</button>
          {:else}
            <button type="button" class="fd-crumb" class:cur={c.cur} class:rootmini={c.root && !c.cur && P.rootMini} class:hot={P.dropOn === 'crumb:' + c.rel || (!c.cur && c.rel != null && P.zoneHot('fd-crumb:' + c.rel))}
              data-fk={c.key} title={c.root && P.rootMini ? c.label : undefined} use:dropZone={P.crumbZone(c)}
              ondragover={(e) => P.dragOverCrumb(e, P.crumbRel(c))} ondrop={P.onDrop} onclick={() => P.gotoCrumb(c)}>
              {#if c.root}<span class="lic">{@html locIconHtml(P.curLoc || { id: P.locationId }, 16)}</span>{:else if c.recent}<span class="lic">{@html ln('clock', 16)}</span>{/if}
              <span class="t">{c.label}</span>
            </button>
          {/if}
        {/each}
      {/if}
    </div>
  </nav>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header class="fd-bar" bind:this={P.barEl} onwheel={P.passWheel}>
  <div class="fd-bar-row">
    {#if showHome}
      <button type="button" class="fd-btn wg wg-32 wg-o" data-flip="home" use:liquidPress use:tip={P.embedded ? t('返回工作台') : t('返回主页')} onclick={P.goHome}>{@html ln(P.embedded ? 'back' : 'home', 18)}</button>
    {/if}
    {#if P.showSide && !P.sideAuto}
      <button type="button" class="fd-btn wg wg-32 wg-o" class:on={P.sideShown} data-flip="side" aria-pressed={P.sideShown} use:liquidPress use:tip={t('位置栏')} onclick={P.toggleSide}>{@html ln('sidebar', 18)}</button>
    {/if}
    <div class="fd-cap wg wg-32 wg-cap" data-flip="nav">
      {#if tier < 2}
        <button type="button" class="fd-btn" disabled={!P.histN.back} use:liquidPress use:tip={{ label: t('后退'), kbd: 'Alt+←' }} onclick={P.goBack}>{@html ln('back', 18)}</button>
      {/if}
      {#if tier < 1}
        <button type="button" class="fd-btn" disabled={!P.histN.fwd} use:liquidPress use:tip={{ label: t('前进'), kbd: 'Alt+→' }} onclick={P.goFwd}>{@html ln('fwd', 18)}</button>
      {/if}
      <button type="button" class="fd-btn" disabled={!P.canUp} use:liquidPress use:tip={{ label: t('上一级'), kbd: 'Backspace' }} onclick={P.goUp}>{@html ln('arrowUp', 18)}</button>
    </div>
    <!-- 位置下拉：只在位置栏收起时露出（宽度从零长出来），窄列里一样能换盘 -->
    {#if P.showSide}
      <button type="button" class="fd-btn fd-locbtn wg wg-32 wg-o" class:on={dropOn('locs')} tabindex={P.sideShown ? -1 : 0} use:liquidPress use:glassTrigger use:tip={tc('explorer', '位置')}
        data-mm onclick={(e) => P.openDrop('locs', e.currentTarget, P.locEntries())}>{@html ln('upDown', 16)}</button>
    {/if}

    {#if tier < 4}{@render crumbs()}{:else}<span class="fd-fill"></span>{/if}

    <!-- 搜索：一枚圆钮，点开展开成胶囊（Ctrl+F） -->
    <div class="fd-search wg wg-32" class:wg-o={!P.searchWide} class:wg-cap={P.searchWide} class:open={P.searchOpen} data-flip="search" use:liquidPress={{ disabled: P.searchWide }}>
      <button type="button" class="fd-btn" tabindex={P.searchOpen ? -1 : 0} use:tip={{ label: t('搜索 {name}', { name: P.rootLabel }), kbd: 'Ctrl+F' }} onclick={P.openSearch}>{@html ln('search', 18)}</button>
      <input bind:this={P.searchEl} bind:value={P.query} placeholder={t('搜索 {name}', { name: P.rootLabel })} autocomplete="off" spellcheck="false" tabindex={P.searchOpen ? 0 : -1}
        aria-label={t('搜索 {name}', { name: P.rootLabel })} onkeydown={searchKey} onblur={() => { if (!P.query.trim()) P.closeSearch(); }} />
      <button type="button" class="x" tabindex="-1" aria-label={t('清除搜索')} onclick={P.closeSearch}>{@html ln('close', 12, 2)}</button>
    </div>

    {#if tier < 2}
      <!-- 轨道是一枚玻璃胶囊（单独一层，不包住透镜）；选中块静止是白胶囊，点另一项鼓成透镜滑过去，按住可以拖 -->
      <div class="fd-view" data-flip="seg" use:tip={t('视图')}>
        <i class="fd-segbg wg wg-32 wg-cap"></i>
        <Segmented options={VIEWS} value={P.view} size="small" label={t('视图')} onchange={(v) => P.setView(v)} />
      </div>
    {:else}
      <button type="button" class="fd-btn wg wg-32 wg-o" data-flip="seg" use:liquidPress
        use:tip={P.view === 'list' ? tc('explorer', '切换为图标视图') : tc('explorer', '切换为列表视图')} onclick={() => P.setView(P.view === 'list' ? 'grid' : 'list')}>{@html ln(P.view === 'list' ? 'list' : 'grid', 16)}</button>
    {/if}

    <div class="fd-cap wg wg-32 wg-cap" data-flip="tools">
      {#if tier < 3}
        <button type="button" class="fd-btn" use:liquidPress use:glassTrigger use:tip={t('排序')} data-mm onclick={(e) => P.openDrop('sort', e.currentTarget, P.sortEntries())}>{@html ln('sort', 18)}</button>
      {/if}
      <button type="button" class="fd-btn" use:liquidPress use:glassTrigger use:tip={t('新建 / 导入')} data-mm onclick={(e) => P.openDrop('add', e.currentTarget, P.addEntries(tier >= 3))}>{@html ln('plus', 18)}</button>
    </div>
    {#if P.peekFits}
      <button type="button" class="fd-btn wg wg-32 wg-o" class:on={P.peekShown} data-flip="peek" aria-pressed={P.peekShown} use:liquidPress use:tip={{ label: t('预览窗格'), kbd: 'Alt+P' }} onclick={P.togglePeek}>{@html ln('panelRight', 18)}</button>
    {/if}
  </div>
  {#if tier >= 4}
    <div class="fd-bar-row">{@render crumbs()}</div>
  {/if}
</header>
