<script>
  // 工作空间 · 桌面版（FilesDesktop）的主体：列表 / 图标两种视图（同一批项目元素，换视图时只换里面的排法）、表头、
  // 骨架与空态、键盘焦点框、框选矩形、键入定位的小签、从系统拖文件进来的提示。列表从工具栏和表头底下滚过去。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { t } from '../../../lib/i18n.js';
  import { kindOf as fkKind } from '../../../lib/fileKinds.js';
  import { nameHtml } from '../../../lib/fileGrid.js';
  import { dropZone } from '../../../lib/dragdrop.svelte.js';
  import { fmtSize } from '../../../lib/files/common.js';
  import { fileIconHtml, folderIconHtml, fmtTime, iconShape, ln, renameInput, typeLabel } from './fdLook.js';
  import { fade, swapText } from './fdMotion.js';

  const { P, onScroll } = $props();
  const thumbWatch = P.thumbWatch;
  const grid = $derived(P.view === 'grid');
  const isz = $derived(grid ? P.icGen : 18);
  const stop = (e) => e.stopPropagation();
  const SK_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8], SK_TILES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  // 表头：名称 / 修改时间 / 类型（搜索结果和「最近」里这一列换成所在位置）/ 大小
  const kindLabel = $derived(P.showParentCol ? t('位置') : t('类型'));
  function sortBy(key) { if (!P.colDragged()) P.setSort(key); }
  function renameKey(e) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); P.commitRename(); }
    else if (e.key === 'Escape') { e.preventDefault(); P.renaming = null; }
  }
</script>

{#snippet icon(it)}
  {#if it.isDir}
    {@html folderIconHtml(it.name, isz, { repo: !!P.metaOf(it)?.repo, empty: P.metaOf(it)?.n === 0 })}
  {:else}
    {@const url = P.thumbUrl(it)}
    <span class="fd-thb" class:xs={!grid} data-shape={iconShape(it.name)} style:--s={grid ? null : '18px'}>
      {@html fileIconHtml(it.name, isz)}
      {#if url}
        <img class={P.thumbSeen(url) ? 'ok now' : ''} src={url} alt="" draggable="false" decoding="async" onload={(e) => P.thumbOk(e, it)} onerror={() => P.thumbBad(it.rel)} />
        {#if grid && P.durOf(it)}<b class="fd-dur">{P.durOf(it)}</b>{/if}
        {#if grid && fkKind(it.name) === 'video'}<i class="fd-thb-play">{@html ln('play', 16)}</i>{/if}
      {/if}
    </span>
  {/if}
  {#if it.busy}
    <svg class="fd-ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="tr" cx="18" cy="18" r="16" /><circle class="pr" cx="18" cy="18" r="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset={100 - Math.round(it.busy.p * 100)} /></svg>
  {/if}
{/snippet}

{#snippet name(it)}
  {#if P.renaming?.rel === it.rel}
    <!-- 原地改名：字号、行高、位置和原来的字一样，进出改名时字不跳，只多出一块底 -->
    <span class="fd-nm renaming"><input class="fd-rn" use:renameInput bind:value={P.renaming.value} spellcheck="false" autocomplete="off"
      onkeydown={renameKey} onblur={P.commitRename} onpointerdown={stop} onclick={stop} ondblclick={stop} oncontextmenu={stop} /></span>
  {:else if grid}
    <span class="fd-nm" title={it.name}>{@html nameHtml(it.name)}</span>
  {:else}
    <span class="fd-nm" title={it.name}>{it.name}</span>
  {/if}
{/snippet}

<div class="fd-body" bind:this={P.bodyEl}>
  <!-- 列表整块是一个 Tab 停靠点（同资源管理器：Tab 进来，方向键在各项间移动）；内嵌态的全局快捷键靠「焦点是否在本面板内」判作用域，点一下列表即取得焦点。
       按下、双击、右键都挂在这一层上分发（落在哪一项按 data-rel 认）——上千行时不给每一行各挂一套 -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="fd-sc" bind:this={P.rowsEl} role="listbox" aria-multiselectable="true" aria-label={t('文件列表')} tabindex="0" use:dropZone={P.hereZone}
    onpointerdown={P.paneDown} ondblclick={P.paneDbl} oncontextmenu={P.itemCtx} onscroll={onScroll}
    ondragover={P.dragOverList} ondragleave={P.dragLeaveList} ondrop={P.onDrop}>
    <div class="fd-items" class:list={!grid} class:grid bind:this={P.itemsEl}>
      {#each P.rows as it (it.rel)}
        <!-- 行自己不接焦点：焦点一直留在外面这层列表上（行会被换掉，焦点跟着丢了的话内嵌态的快捷键就失灵） -->
        <!-- svelte-ignore a11y_interactive_supports_focus -->
        <div class="fd-it" data-kind={grid ? 'tile' : 'row'} data-rel={it.rel} role="option" aria-selected={P.selected.has(it.rel)}
          class:sel={P.selected.has(it.rel)} class:cut={P.cutSet.has(it.rel)} class:taken={P.liftRels.has(it.rel)} class:busy={!!it.busy}
          class:hot={it.isDir && (P.dropOn === it.rel || P.zoneHot('fd-dir:' + it.rel))} class:flash={P.flashRel === it.rel}
          draggable={P.dragOutOn ? 'true' : undefined} ondragstart={(e) => P.rowDragStart(e, it)} ondragend={P.rowDragEnd}
          use:dropZone={P.dirZone(it)}>
          {#if grid}
            <span class="fd-ic" use:thumbWatch={{ rel: it.rel, name: it.name, mtime: it.mtime, isDir: it.isDir, locationId: P.locationId }}>{@render icon(it)}</span>
            {@render name(it)}
            <span class="fd-sub">{P.tileSub(it)}</span>
          {:else}
            <span class="fd-cn">
              <span class="fd-ic" use:thumbWatch={{ rel: it.rel, name: it.name, mtime: it.mtime, isDir: it.isDir, locationId: P.locationId }}>{@render icon(it)}</span>
              {@render name(it)}
              {#if it.linkType}<span class="fd-lk">{it.linkType === 'external-link' ? t('外部链接') : t('链接')}</span>{/if}
            </span>
            <span class="fd-ct">{it.busy ? t('正在上传 {p}%', { p: Math.round(it.busy.p * 100) }) : fmtTime(it.mtime)}</span>
            {#if P.showParentCol}
              <span class="fd-ck" title={it.parent || P.rootLabel}>{it.parent || P.rootLabel}</span>
            {:else}
              <span class="fd-ck">{typeLabel(it)}</span>
            {/if}
            <span class="fd-cs" class:pend={it.isDir && P.canDirSize && !it.linkType && !P.dirSizeOf(it)?.done} title={it.isDir ? P.dirSizeTitle(it) : undefined}>{it.isDir ? P.dirSizeLabel(it) : fmtSize(it.size)}</span>
          {/if}
        </div>
      {/each}
    </div>
    {#if !P.rows.length && !P.listBusy && !P.skel}
      <div class="fd-empty" in:fade={{ duration: 300 }}>
        {#if P.searching}
          <span class="big">{@html ln('search', 44, 1.2)}</span>
          <b>{t('未找到相关文件')}</b>
        {:else}
          {@html folderIconHtml('', 72, { empty: true })}
          <b>{P.mode === 'recent' ? t('还没有最近文件') : t('这个文件夹是空的')}</b>
          {#if P.inBrowse && P.canDropImport}<span>{t('把文件拖进窗口即可导入')}</span>{/if}
        {/if}
      </div>
    {/if}
    <i class="fd-focus" bind:this={P.focusEl}></i>
    <i class="fd-marq" bind:this={P.marqEl}><b></b><b></b><b></b><b></b><b></b></i>
  </div>

  <!-- 骨架：和真东西同一个版式，只是还没显影；数据到了原地淡成内容 -->
  {#if P.skel}
    <div class="fd-sk" in:fade={{ duration: 180 }} out:fade={{ duration: 200 }}>
      <div class="fd-items" class:list={!grid} class:grid>
        {#if grid}
          {#each SK_TILES as i (i)}<div class="fd-it" data-kind="tile"><span class="fd-ic"><i class="sk"></i></span><i class="sk" style:width="{44 + ((i * 23) % 36)}%"></i></div>{/each}
        {:else}
          {#each SK_ROWS as i (i)}
            <div class="fd-it" data-kind="row"><span class="fd-cn"><span class="fd-ic"><i class="sk"></i></span><i class="sk" style:width="{24 + ((i * 37) % 30)}%"></i></span>
              <span class="fd-ct"><i class="sk" style:width="58%"></i></span><span class="fd-ck"><i class="sk" style:width="46%"></i></span><span class="fd-cs"><i class="sk" style="width:44%;margin-left:auto"></i></span></div>
          {/each}
        {/if}
      </div>
    </div>
  {/if}
  <div class="fd-ghosts" bind:this={P.ghostsEl}></div>
  <!-- 从系统拖文件进来：整块描一圈、底下一枚签说放到哪儿；悬在某个文件夹上时那个文件夹自己亮 -->
  <div class="fd-dropveil" class:on={P.dropOn === ''}></div>
  <div class="fd-droptag" class:on={P.dropOn != null}>{P.dropTag}</div>
  <div class="fd-type" class:on={!!P.typed} class:miss={P.typeMiss}>{P.typed}</div>
</div>

<div class="fd-edge"></div>

<!-- 表头：点＝排序（箭头转过去，每一行走到新位置）；左缘＝拖列宽 -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="fd-head" onwheel={P.passWheel}>
  <button type="button" class="fd-th c-name" class:cur={P.effSort.key === 'name'} class:desc={P.effSort.key === 'name' && P.effSort.dir < 0} onclick={() => sortBy('name')}>
    <span class="lbl">{t('名称')}</span><i class="ar">{@html ln('up', 12, 2)}</i></button>
  <button type="button" class="fd-th c-time" class:cur={P.effSort.key === 'mtime'} class:desc={P.effSort.key === 'mtime' && P.effSort.dir < 0} onclick={() => sortBy('mtime')}>
    <i class="fd-grip" onpointerdown={(e) => P.colDown(e, 'time')}></i><span class="lbl">{t('修改时间')}</span><i class="ar">{@html ln('up', 12, 2)}</i></button>
  <button type="button" class="fd-th c-kind" class:plain={P.showParentCol} class:cur={!P.showParentCol && P.effSort.key === 'type'} class:desc={P.effSort.key === 'type' && P.effSort.dir < 0}
    onclick={() => { if (!P.showParentCol) sortBy('type'); }}>
    <i class="fd-grip" onpointerdown={(e) => P.colDown(e, 'kind')}></i><span class="lbl" use:swapText={kindLabel}></span><i class="ar">{@html ln('up', 12, 2)}</i></button>
  <button type="button" class="fd-th c-size" class:cur={P.effSort.key === 'size'} class:desc={P.effSort.key === 'size' && P.effSort.dir < 0} onclick={() => sortBy('size')}>
    <i class="fd-grip" onpointerdown={(e) => P.colDown(e, 'size')}></i><span class="lbl">{t('大小')}</span><i class="ar">{@html ln('up', 12, 2)}</i></button>
</div>
