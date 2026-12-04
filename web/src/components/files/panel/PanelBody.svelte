<script>
  // 工作空间（手机 FilesPanel）的页栈：每一页是一个文件夹的内容（最近 / 文件夹 / 文件 / 空态 / 骨架），
  // 或者是位置主页（这台手机 / 这台电脑上授权过的文件夹）、未授权引导。进出文件夹时页整张推进推出，见 panelPages。
  // 每一项带 data-fk（这一页里稳定的 key：改名、换视图、排序前后是同一个东西，FLIP 靠它认）和 data-rel（相对路径）。
  // 按压、点按、右键都由最外层一处接（panelDrag）；项目自己不挂点按处理。
  // P 是外壳（FilesPanel.svelte）交出来的状态与动作视图；样式在 panel.css（运行时挂的类、克隆出去的节点要用）。
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { nameHtml } from '../../../lib/fileGrid.js';
  import { canAllFiles } from '../../../lib/localfs.js';
  import { drag, dragScrollGuard, dropZone } from '../../../lib/dragdrop.svelte.js';
  import { folderIcon } from '../../../lib/fileIcons.js';
  import { fmtSize, kindOf } from '../../../lib/files/common.js';
  import { CHK, MOON, dirIcon, fileIcon, fmtTime, isHid, ln, locGlyph, locIconOf, pctOf, xferDetail } from './panelLook.js';

  const { P } = $props();
  const SZ = { dir: 56, row: 36, grid: 64, large: 176, card: 64 };
  const OFF = { disabled: true };
  const PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6Z"/></svg>';

  // 文件夹格子是落点：手里的东西悬上来它张开、被吸过去一点
  function dirZone(node, a) {
    const z = dropZone(node, P.folderZone(a.f, node, a.rel));
    return { update(n) { z.update(P.folderZone(n.f, node, n.rel)); }, destroy: z.destroy };
  }
  // 一项在它自己那一页里的相对路径。不用 P.itemRel：那个按栈顶的路径拼，而页栈里下面那一页也挂着（从深处起步、横拖返回时看得见它）
  const relOf = (pg, f) => f.rel || (pg.path ? pg.path + '/' + f.name : f.name);
  // 原地改名的那只输入框：一出来就拿焦点，选中扩展名之前的那一段
  function renameField(node) {
    node.focus({ preventScroll: true });
    const v = node.value, dot = P.renaming?.isDir ? -1 : v.lastIndexOf('.');
    try { node.setSelectionRange(0, dot > 0 ? dot : v.length); } catch {}
  }
  const renameKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); P.endRename('enter'); }
    else if (e.key === 'Escape') { e.preventDefault(); P.endRename('esc'); }
  };
  // 空文件夹那只纸夹：出现时张开一下
  function foldLater(node) {
    const tm = setTimeout(() => node.querySelector('svg.fo')?.classList.add('fo-open'), 260);
    return { destroy() { clearTimeout(tm); } };
  }
  const rowSub = (pg, f) => [f.parent ? f.parent : '', fmtTime(f.mtime), f.isDir ? '' : fmtSize(f.size), P.durOf(f, pg), f.linkType ? (f.linkType === 'external-link' ? t('外部链接（只读）') : t('链接')) : ''].filter(Boolean).join(' · ');
  const emptyHint = () => (P.readonly || P.wsPick || P.isLocal ? '' : t('点右下角的加号新建或上传'));
</script>

{#snippet icon(pg, it, size, grid)}
  {#if it.isDir}
    {@html dirIcon(it, size, pg.meta[it.name])}
  {:else}
    {@const rel = relOf(pg, it)}
    {@const th = P.thumbOf(it, grid, { rel, large: size >= 100 })}
    {#if th}
      <span class="wsthb {th.cls === 'sys' ? '' : th.cls}" class:xs={size <= 22} style:--s="{size}px">
        {@html fileIcon(it.name, { size })}
        <img class={th.cls === 'sys' ? 'sys' : ''} data-orig={rel} src={th.src} alt="" loading="lazy" decoding="async" draggable="false"
          data-cloud={P.isLocal ? undefined : '1'} onload={P.thumbOk} onerror={P.thumbErr} />
        {#if kindOf(it.name) === 'mov' && size >= 40}{#if P.durOf(it, pg) && size >= 60}<i class="wsthb-dur">{P.durOf(it, pg)}</i>{:else}<i class="wsthb-play">{@html PLAY}</i>{/if}{/if}
      </span>
    {:else}
      {@html fileIcon(it.name, { size })}
    {/if}
  {/if}
{/snippet}

{#snippet nameOf(f, rel, multi)}
  {#if P.renaming?.rel === rel}
    <!-- 取值写成函数：改名落定的那一拍 P.renaming 已经清空、这只输入框还没拆，直接读 .value 会抛错打断这一轮刷新 -->
    <input class="rn" data-own bind:value={() => P.renaming?.value ?? '', (v) => { if (P.renaming) P.renaming.value = v; }} use:renameField onkeydown={renameKey} onblur={() => P.endRename('blur')}
      spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" enterkeyhint="done" aria-label={tc('files', '重命名')} />
  {:else if multi}{@html nameHtml(f.name)}{:else}{f.name}{/if}
{/snippet}

{#snippet tile(pg, f, size, grid)}
  {@const rel = relOf(pg, f)}
  <div class="it tile" class:dirt={f.isDir} class:on={P.selecting && P.selected.has(f.name)} class:taken={P.liftRels.has(rel)} class:is-hidden={isHid(f)}
    class:flash={P.flashRel === rel} class:flat={P.wsPick && !f.isDir} class:picking={P.wsPick && P.pkDrag?.abs === P.pkAbs(rel)}
    class:hot={f.isDir && (P.dropOn === f.name || drag.overKey === 'ws-dir:' + rel)}
    data-fk={pg.keyOf(f)} data-rel={rel} role="button" tabindex="0" draggable={P.dragOutOn ? 'true' : undefined} ondragstart={(e) => P.rowDragStart(e, f)}
    onkeydown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) P.tapItem(f, e.currentTarget); }}>
    <div class="ic">{@render icon(pg, f, size, grid)}</div>
    <span class="chk">{@html CHK}</span>
    <div class="nm" class:renaming={P.renaming?.rel === rel}>{@render nameOf(f, rel, true)}</div>
    <div class="mt">{f.isDir ? P.cellSub(f, pg) : grid ? P.cellSub(f, pg) : fmtSize(f.size)}</div>
  </div>
{/snippet}

{#snippet row(pg, f)}
  {@const rel = relOf(pg, f)}
  <div class="it row" class:dirt={f.isDir} class:on={P.selecting && P.selected.has(f.name)} class:taken={P.liftRels.has(rel)} class:is-hidden={isHid(f)}
    class:flash={P.flashRel === rel} class:flat={P.wsPick && !f.isDir} class:menu-hl={P.menuHl === rel}
    data-fk={pg.keyOf(f)} data-rel={rel} role="button" tabindex="0" draggable={P.dragOutOn ? 'true' : undefined} ondragstart={(e) => P.rowDragStart(e, f)}
    onkeydown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) P.tapItem(f, e.currentTarget); }}>
    <div class="rgut"><span class="chk">{@html CHK}</span></div>
    <div class="rin">
      <div class="ic">{@render icon(pg, f, SZ.row, false)}</div>
      <div class="rtx">
        <div class="nm" class:renaming={P.renaming?.rel === rel}>{@render nameOf(f, rel, false)}</div>
        <div class="mt">{rowSub(pg, f)}</div>
      </div>
    </div>
    {#if !P.wsPick}<button type="button" class="more" aria-label={t('更多')}>{@html ln('more', 19)}</button>{/if}
  </div>
{/snippet}

{#snippet skeleton()}
  <div class="skel">
    <div class="sec"><i class="sk" style="width:64px;height:16px"></i></div>
    <div class="grid g4">{#each [0, 1, 2, 3] as i (i)}<div class="tile"><i class="sk" style="width:54px;height:44px;border-radius:12px;margin:6px 0"></i><i class="sk" style="width:46px;height:11px"></i></div>{/each}</div>
    <div class="sec"><i class="sk" style="width:48px;height:16px"></i></div>
    <div class="filecard">{#each [0, 1, 2, 3, 4] as i (i)}<div class="row"><div class="rin"><i class="sk" style="width:30px;height:36px"></i><div class="rtx"><i class="sk" style="width:46%;height:13px"></i><i class="sk" style="width:30%;height:10px;margin-top:8px"></i></div></div></div>{/each}</div>
  </div>
{/snippet}

{#snippet hidToggle(pg)}
  {#if pg.hidSwitch}<button type="button" class="hid" data-own onclick={P.toggleHidden}>{P.showHidden ? t('收起隐藏项') : t('显示隐藏项')}<small>{pg.hidTotal}</small></button>{/if}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="ws-pages" onpointerdown={P.onDown} onclick={P.onPageClick} oncontextmenu={P.onCtxMenu}>
  {#each P.shown as pg (pg.key)}
    {@const isTop = pg === P.top}
    <section class="ws-page" class:leaving={pg.leaving} use:P.pageMount={pg} aria-hidden={isTop ? undefined : 'true'} inert={!isTop}>
      <div class="ws-scroll" class:here={isTop && drag.overKey === 'ws-here'} use:dragScrollGuard use:dropZone={isTop ? P.hereZone : OFF}>
        <div class="ws-ptr">{@html MOON}</div>
        <div class="ws-inner">
          {#if pg.kind === 'pchome'}
            <!-- 这台电脑的位置主页：服务器在别处，这里列的是本机授权过的文件夹，点进去在本机浏览、预览，字节不经过服务器 -->
            <div class="sec"><h2>{tc('files', '位置')}</h2><span class="n">{P.desktopLocations.length || ''}</span></div>
            {#if P.desktopLocations.length}
              <div class="filecard">
                {#each P.desktopLocations as loc (loc.id)}
                  <div class="row loc-row" data-own role="button" tabindex="0" onclick={() => P.goPcLoc(loc.id)} onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && P.goPcLoc(loc.id)}>
                    <div class="rin">
                      <div class="ic">{@html loc.id === 'primary' ? locIconOf('pc', 30) : folderIcon({ size: 36 })}</div>
                      <div class="rtx"><div class="nm">{tr(loc.name)}</div><div class="mt">{P.pcLocAbs[loc.id] || (loc.id === 'primary' ? t('默认文件夹') : t('电脑文件夹'))}</div></div>
                    </div>
                    <button type="button" class="more" data-mm aria-label={t('管理')} onclick={(e) => { e.stopPropagation(); P.openBtnMenu(e.currentTarget, 'pcloc', loc); }}>{@html ln('more', 19)}</button>
                  </div>
                {/each}
              </div>
            {/if}
            <div class="filecard" style="margin-top:10px">
              <div class="row loc-add" data-own role="button" tabindex="0" onclick={P.addDesktopLocation} onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && P.addDesktopLocation()}>
                <div class="rin"><div class="ic">{@html ln('folderAdd', 26, 1.5)}</div><div class="rtx"><div class="nm">{t('添加文件夹')}</div></div></div>
              </div>
            </div>
            <p class="loc-note">{t('这些是这台电脑上你授权 The Bridge 访问的文件夹：在本机直接浏览、预览，文件不经过服务器。可随时增删。')}</p>
          {:else if pg.intro}
            <!-- 本地工作空间未授权：引导用系统选择器选一个手机文件夹 -->
            <div class="intro">
              {@html locIconOf('phone', 56)}
              <h3>{t('本地工作空间')}</h3>
              {#if P.localAvail}
                <p>{t('选择手机里的一个文件夹设为本地工作空间，')}<br />{t('在这里浏览预览它的文件。')}</p>
                <button type="button" class="bigbtn" data-own disabled={P.localPicking} onclick={P.doPickLocal}>{P.localPicking ? t('请在系统选择器中选择…') : t('选择手机文件夹')}</button>
                {#if canAllFiles()}
                  <button type="button" class="bigbtn alt" data-own disabled={P.localPicking} onclick={P.doPickAll}>{t('授权整个手机存储')}</button>
                  <p class="hint">{t('「整个手机」一次授权后可访问全部用户文件（除各 App 私有数据区，那是系统保护的）。需在系统设置里打开「所有文件访问」开关。')}</p>
                {/if}
              {:else}
                <p>{t('本地工作空间用于浏览手机本地文件，')}<br />{t('需要在手机 App 内使用。')}</p>
              {/if}
            </div>
          {:else if pg.safHome}
            <!-- 本地位置主页：每个已授权文件夹一行（可进入 / 管理），底下「添加文件夹」 -->
            <div class="sec"><h2>{t('本地位置')}</h2><span class="n">{P.roots.length || ''}</span></div>
            <div class="filecard">
              {#each P.roots as r (r.id)}
                <div class="row loc-row" data-own role="button" tabindex="0" onclick={() => P.goLocal(r.id)} onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && P.goLocal(r.id)}>
                  <div class="rin">
                    <div class="ic">{@html r.mode === 'all' ? locIconOf('phone', 30) : folderIcon({ size: 36 })}</div>
                    <div class="rtx"><div class="nm">{r.name}</div><div class="mt">{r.mode === 'all' ? t('整机存储') : t('手机文件夹')}</div></div>
                  </div>
                  <button type="button" class="more" data-mm aria-label={t('管理')} onclick={(e) => { e.stopPropagation(); P.openBtnMenu(e.currentTarget, 'root', r); }}>{@html ln('more', 19)}</button>
                </div>
              {/each}
            </div>
            <div class="filecard" style="margin-top:10px">
              <div class="row loc-add" data-own role="button" tabindex="0" aria-disabled={P.localPicking} onclick={(e) => P.openBtnMenu(e.currentTarget.querySelector('.ic'), 'addloc')}
                onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && P.openBtnMenu(e.currentTarget.querySelector('.ic'), 'addloc')}>
                <div class="rin"><div class="ic">{@html ln('folderAdd', 26, 1.5)}</div><div class="rtx"><div class="nm">{t('添加文件夹')}</div></div></div>
              </div>
            </div>
            <p class="loc-note">{t('这些是你授权 The Bridge 访问的手机文件夹，可随时增删。Claude 的手机文件工具也在这些位置内活动。')}</p>
          {:else}
            {#if P.wsPick && P.pickerLocations.length > 1}
              <!-- 选择器的位置：文件管理器本身锁在身份工作空间根，可真实项目一大半在库外；授权边界仍由服务端判 -->
              <div class="sec"><h2>{tc('files', '位置')}</h2></div>
              <div class="chips">
                {#each P.pickerLocations as loc (loc.id)}
                  <button type="button" class="chip" data-own class:on={loc.id === P.pickerLocationId} onclick={() => P.onPickLocation?.(loc)}>{@html locGlyph(loc, 17)}<span>{tr(loc.name)}</span></button>
                {/each}
              </div>
            {/if}
            {#if P.desktopNative && !P.pcLocal && !pg.path && !pg.q && P.desktopLocations.length}
              <div class="sec"><h2>{tc('files', '位置')}</h2></div>
              <div class="chips">
                {#each P.desktopLocations as loc (loc.id)}
                  <div class="chip" data-own class:on={loc.id === P.desktopLocationId} role="button" tabindex="0" onclick={() => P.selectDesktopLocation(loc.id)} onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && P.selectDesktopLocation(loc.id)}>
                    {@html locIconOf(loc.id === 'primary' ? 'ws' : 'drive', 17)}<span>{tr(loc.name)}</span>
                    {#if loc.removable}<button type="button" class="x" aria-label={t('移除位置')} onclick={(e) => { e.stopPropagation(); P.removeDesktopLocation(loc); }}>{@html ln('close', 10, 2.4)}</button>{/if}
                  </div>
                {/each}
                <button type="button" class="chip" data-own onclick={P.addDesktopLocation}>{@html ln('plus', 15, 2)}<span>{t('添加位置')}</span></button>
              </div>
            {/if}
            {#if pg.listMeta.truncated && !pg.q && !P.isLocal && !P.desktopNative && pg.items.length}
              <!-- 上千项的目录服务端一批给 1500 项（文件夹在前、按名字排），滚到底接着要下一批：放在顶上明说，想直接找的引到搜索上 -->
              <div class="note">{t('这里一共 {total} 项，已列出 {shown} 项，往下滑会接着加载；想直接找某一项可以', { total: pg.listMeta.total, shown: pg.items.length })}<button type="button" data-own onclick={P.openSearch}>{t('按名字搜索')}</button>{t('。')}</div>
            {/if}

            {#if pg.skel}
              {@render skeleton()}
            {:else if pg.q}
              {@const all = [...pg.showFolders, ...pg.showFiles]}
              {#if all.length}
                <div class="sec" data-fk="#hs"><h2>{t('搜索结果')}</h2><span class="n">{all.length}</span></div>
                <div class="filecard" data-fk="#card">
                  {#each all as f (pg.keyOf(f))}{@render row(pg, f)}{/each}
                </div>
              {:else if pg.isEmpty}
                <div class="empty" data-fk="#none"><div class="e-ic">{@html ln('search', 44, 1.3)}</div><b>{t('没有找到')}</b><p>{t('在「{name}」里没有名字带「{q}」的东西', { name: pg.title, q: P.query.trim() })}</p></div>
              {/if}
            {:else}
              {#if pg.recents.length}
                <div class="recent" data-fk="#recent">
                  <div class="sec"><h2>{t('最近')}</h2></div>
                  <div class="rc-row">
                    {#each pg.recents as f (pg.keyOf(f))}
                      <button type="button" class="rc" data-rel={relOf(pg, f)}>
                        <div class="ic">{@render icon(pg, f, SZ.card, false)}</div>
                        <div class="nm">{f.name}</div>
                        <div class="mt">{fmtTime(f.mtime)}</div>
                      </button>
                    {/each}
                  </div>
                </div>
              {/if}
              {#if pg.showFolders.length}
                <div class="sec" data-fk="#hd"><h2>{tc('files', '文件夹')}</h2><span class="n">{pg.showFolders.length}</span><span class="sp"></span>{@render hidToggle(pg)}</div>
                <div class="grid g4" data-fk="#grid">
                  {#each pg.showFolders as f (pg.keyOf(f))}
                    {@const rel = relOf(pg, f)}
                    <div class="it tile dirt" class:on={P.selecting && P.selected.has(f.name)} class:taken={P.liftRels.has(rel)} class:is-hidden={isHid(f)}
                      class:picking={P.wsPick && P.pkDrag?.abs === P.pkAbs(rel)} class:hot={P.dropOn === f.name || drag.overKey === 'ws-dir:' + rel}
                      data-fk={pg.keyOf(f)} data-rel={rel} role="button" tabindex="0" draggable={P.dragOutOn ? 'true' : undefined} ondragstart={(e) => P.rowDragStart(e, f)}
                      use:dirZone={{ f, rel }} onkeydown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) P.tapItem(f, e.currentTarget); }}>
                      <div class="ic">{@render icon(pg, f, SZ.dir, false)}</div>
                      <span class="chk">{@html CHK}</span>
                      <div class="nm" class:renaming={P.renaming?.rel === rel}>{@render nameOf(f, rel, true)}</div>
                      <div class="mt">{P.cellSub(f, pg)}</div>
                    </div>
                  {/each}
                </div>
              {/if}
              {#if pg.showFiles.length || (isTop && P.pendingUps.length)}
                <div class="sec" data-fk="#hf"><h2>{tc('files', '文件')}</h2><span class="n">{pg.showFiles.length || ''}</span><span class="sp"></span>{#if !pg.showFolders.length}{@render hidToggle(pg)}{/if}</div>
                {#if pg.viewMode === 'list'}
                  <div class="filecard" data-fk="#card">
                    {#if isTop}
                      {#each P.pendingUps as u (u.id)}
                        <!-- 正在传进这个文件夹的：先在列表里摆一项，图标外套一圈进度；传完换成真文件 -->
                        <div class="row busy" data-fk={'up:' + u.id}>
                          <div class="rin">
                            <div class="ic">{@html u.kind === 'dir' ? folderIcon({ size: SZ.row }) : fileIcon(u.name, { size: SZ.row })}
                              <svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="tr" cx="18" cy="18" r="16" /><circle class="pr" cx="18" cy="18" r="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset={100 - pctOf(u)} /></svg>
                            </div>
                            <div class="rtx"><div class="nm">{u.name}</div><div class="mt">{xferDetail(u) || t('正在上传…')}</div></div>
                          </div>
                        </div>
                      {/each}
                    {/if}
                    {#each pg.showFiles as f (pg.keyOf(f))}{@render row(pg, f)}{/each}
                  </div>
                {:else}
                  <div class="grid" class:g3={pg.viewMode === 'grid'} class:g2={pg.viewMode === 'large'} data-fk="#fgrid">
                    {#each pg.showFiles as f (pg.keyOf(f))}{@render tile(pg, f, pg.viewMode === 'large' ? SZ.large : SZ.grid, true)}{/each}
                  </div>
                {/if}
              {/if}
              {#if pg.listMeta.truncated && !P.isLocal && !P.desktopNative && pg.items.length}
                <!-- 大目录的下一批：滚近底部会自己要（panelPages 的 nearEnd）；这一行是在途提示，没要到时点它重试 -->
                <button type="button" class="more-row" data-own data-fk="#more" disabled={pg.more} onclick={() => P.loadMore(pg)}>
                  {#if pg.more}{t('正在加载后面的项目…')}
                  {:else if pg.moreErr}{t('没加载出来（{reason}），点这里再试', { reason: pg.moreErr })}
                  {:else}{t('还有 {n} 项，加载更多', { n: Math.max(0, pg.listMeta.total - pg.items.length) })}{/if}
                </button>
              {/if}
              {#if pg.isEmpty && !(isTop && P.pendingUps.length)}
                <!-- 打不开（没权限 / 不存在 / 断网）与「真的是空的」分开说：整机浏览时前者很常见 -->
                {#if pg.loadErr}
                  <div class="empty" data-fk="#err"><div class="e-ic">{@html ln(/权限|permission/i.test(pg.loadErr) ? 'lock' : 'warn', 44, 1.3)}</div><b>{pg.loadErr}</b>
                    <button type="button" class="hid" data-own style="margin-top:10px" onclick={() => P.fetchPage(pg)}>{t('再试一次')}</button></div>
                {:else if pg.loaded}
                  <div class="empty" data-fk="#empty" use:foldLater><div class="e-ic">{@html folderIcon({ size: 76, empty: true })}</div><b>{t('这里还没有东西')}</b>{#if emptyHint()}<p>{emptyHint()}</p>{/if}</div>
                {/if}
              {/if}
            {/if}
          {/if}
        </div>
      </div>
    </section>
  {/each}
</div>
