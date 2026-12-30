<script>
  // 侧栏单条会话行：点击切换、悬停或移动端 ⋯ 菜单（靠近底边自动向上展开防裁切）、左滑操作、就地重命名，
  // 以及拖放引用对话（鼠标 HTML5 拖拽 / 触屏长按拿起，拖进输入栏或另一条会话松手即可引用）。
  // inWs=true 时为工作空间下属聊天记录：胶囊左缩进对齐工作空间文字（桌面 x=46 / 触屏 x=48），
  // 运行中 / 待审批 / 后台环状态点落在左侧树形引导线上，不推歪标题。
  import {
    agy,
    openAgySession,
    renameAgySession,
    hideAgySession,
    refreshAgySessions,
  } from '../../lib/agy/store.svelte.js';
  import { setAgyFavorite, clearAgyBackground, purgeAgySession } from '../../lib/agy/session-manage.js';
  import {
    AGY_CHAT_REF,
    AGY_SIDE_DT,
    CHAT_GHOST_IC,
    agySideDrag,
    beginAgyMouseDrag,
    endAgyMouseDrag,
    agyRefOfPayload,
    peekAgyMouseRef,
    readAgyMouseRef,
    mayDropOnAgyRow,
    quoteRefIntoAgy,
    makeAgyDragGhost,
  } from '../../lib/agy/chat-quote.svelte.js';
  import { setSessionDT, endSessionDT } from '../../lib/sessionRef.svelte.js';
  import { drag, beginDrag, makeHold, dropZone } from '../../lib/dragdrop.svelte.js';
  import { pointer } from '../../lib/layout.svelte.js';
  import { t } from '../../lib/i18n.js';
  import AgyPeerDuo from './AgyPeerDuo.svelte';
  import CollabAgentMark from '../CollabAgentMark.svelte';
  import AwayTag from '../collab/inpage/AwayTag.svelte';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { originText, relayTitle } from '../../lib/collabRelayText.js';
  import { groupMenuItems } from '../../lib/collab/groupActs.svelte.js';
  import { agyIsDark } from '../../lib/agy/theme-toggle.js';

  const {
    item,
    isCurrent = false,
    isLive = false,
    pending = '',
    bgWait = false,
    menuOpen = false,
    onToggleMenu,
    onCloseMenu,
    gutter = false,
    by = '',
    origin = null,
    originTitle = '',
  } = $props();

  const originLabel = $derived(origin ? originText(origin, originTitle) : '');
  const hasStatus = $derived(Boolean(pending || isLive || bgWait));

  let editing = $state(false);
  let delConfirm = $state(false);
  let groupPick = $state(false);
  async function runGroupItem(it) { if ((await it.run()) && it.moves) refreshAgySessions(); }
  $effect(() => { if (!menuOpen) { delConfirm = false; groupPick = false; } });
  const groupItems = $derived(menuOpen
    ? groupMenuItems('agy', { id: item.sessionId, folder: { id: item.projectId || undefined, path: item.cwd || '' }, parent: !!origin }, { picking: groupPick, onpick: () => { groupPick = !groupPick; } })
    : []);
  let editingTitle = $state('');
  let swiped = $state(false);
  let openUpward = $state(false);
  let touchStartX = 0;
  let touchStartY = 0;
  let rowHover = $state(false);
  let touchLifted = $state(false);

  const rowTitle = $derived(relayTitle(item.title) || t('未命名对话'));
  const mouseDnd = $derived(pointer.fine && !editing);
  const lifted = $derived((agySideDrag.kind === 'session' && agySideDrag.id === item.sessionId) || (touchLifted && drag.moved));
  const dropKey = $derived('agy-sess:' + item.sessionId);

  $effect(() => { if (!drag.on && touchLifted) touchLifted = false; });

  const hold = makeHold();
  function onRowPointerDown(ev) {
    if (ev.pointerType === 'mouse' || editing) return;
    if (ev.target?.closest?.('.sb-more-btn, .sb-menu, .sb-swipe-acts, .co-aw')) return;
    hold.arm(ev, (f) => {
      const ok = beginDrag(
        { type: AGY_CHAT_REF, id: item.sessionId, name: rowTitle, cwd: item.cwd || '' },
        {
          x: f.x,
          y: f.y,
          pointerId: f.pointerId,
          pointerType: f.pointerType,
          sourceEl: f.el,
          ghost: { name: rowTitle, iconHtml: CHAT_GHOST_IC },
          onStay: () => { openUpward = upFrom(f.el); onToggleMenu?.(); },
        },
      );
      if (ok) touchLifted = true;
    });
  }
  const onRowPointerMove = (ev) => hold.track(ev);
  const onRowPointerUp = () => hold.disarm();

  function onDragStart(ev) {
    if (!mouseDnd) { ev.preventDefault(); return; }
    ev.stopPropagation();
    const rec = { kind: 'session', id: item.sessionId, title: rowTitle, cwd: item.cwd || '', path: '' };
    try {
      ev.dataTransfer.setData(AGY_SIDE_DT, JSON.stringify({ kind: 'session', id: item.sessionId }));
      ev.dataTransfer.effectAllowed = 'copy';
    } catch {}
    setSessionDT(ev, { agent: 'agy', id: item.sessionId, title: rowTitle, cwd: item.cwd || '' });
    makeAgyDragGhost(ev, rowTitle, 'session');
    beginAgyMouseDrag(rec);
  }

  function onDragEnd() {
    endAgyMouseDrag();
    endSessionDT();
    rowHover = false;
  }

  function onRowDragOver(ev) {
    const ref = peekAgyMouseRef(ev);
    if (!mayDropOnAgyRow(ref, item.sessionId)) return;
    ev.preventDefault();
    ev.stopPropagation();
    try { ev.dataTransfer.dropEffect = 'copy'; } catch {}
    rowHover = true;
  }

  function onRowDragLeave(ev) {
    if (rowHover && !ev.currentTarget.contains(ev.relatedTarget)) rowHover = false;
  }

  async function onRowDrop(ev) {
    const ref = peekAgyMouseRef(ev) && readAgyMouseRef(ev);
    if (!ref) return;
    ev.preventDefault();
    ev.stopPropagation();
    rowHover = false;
    if (!mayDropOnAgyRow(ref, item.sessionId)) return;
    if (item.sessionId !== agy.sessionId) await openAgySession(item.sessionId);
    quoteRefIntoAgy(ref);
  }

  const rowDropZone = $derived({
    key: dropKey,
    label: t('引用到「{title}」', { title: rowTitle }),
    effect: 'copy',
    accept: (pl) => mayDropOnAgyRow(agyRefOfPayload(pl), item.sessionId),
    drop: async (pl) => {
      const ref = agyRefOfPayload(pl);
      if (!ref) return;
      if (item.sessionId !== agy.sessionId) await openAgySession(item.sessionId);
      quoteRefIntoAgy(ref);
    },
  });

  function startRename(ev) {
    ev?.stopPropagation?.();
    onCloseMenu?.();
    swiped = false;
    editing = true;
    editingTitle = item.title || '';
  }

  async function commitRename() {
    const next = editingTitle.trim();
    editing = false;
    if (next) await renameAgySession(item.sessionId, next);
  }

  function upFrom(el) {
    const scroller = el?.closest?.('.sb-list');
    if (!el || !scroller) return false;
    return scroller.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom < (item.background ? 262 : 230);   // 菜单最多约六项（含工作组的两项）
  }
  function handleMoreClick(ev) {
    ev.stopPropagation();
    openUpward = upFrom(ev.currentTarget);
    onToggleMenu?.();
  }

  function onTouchStart(ev) {
    const pt = ev.touches?.[0];
    if (!pt) return;
    touchStartX = pt.clientX;
    touchStartY = pt.clientY;
  }

  function onTouchEnd(ev) {
    const pt = ev.changedTouches?.[0];
    if (!pt) return;
    const dx = pt.clientX - touchStartX;
    const dy = Math.abs(pt.clientY - touchStartY);
    if (dy > 36) return;
    if (dx < -48) swiped = true;
    else if (dx > 32 && swiped) swiped = false;
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="sb-item-wrap"
  class:swiped
  ontouchstart={onTouchStart}
  ontouchend={onTouchEnd}
>
  {#if editing}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sb-rename-row" onclick={(e) => e.stopPropagation()}>
      <input
        type="text"
        class="sb-rename-in"
        bind:value={editingTitle}
        onkeydown={(e) => {
          if (e.key === 'Enter') commitRename();
          else if (e.key === 'Escape') editing = false;
        }}
        onblur={commitRename}
      />
    </div>
  {:else}
    <div
      class="sb-item"
      class:active={isCurrent}
      class:menu-on={menuOpen}
      class:lifted
      class:drop-quote={rowHover || drag.overKey === dropKey}
      draggable={mouseDnd}
      ondragstart={onDragStart}
      ondragend={onDragEnd}
      ondragover={onRowDragOver}
      ondragleave={onRowDragLeave}
      ondrop={onRowDrop}
      onpointerdown={onRowPointerDown}
      onpointermove={onRowPointerMove}
      onpointerup={onRowPointerUp}
      onpointercancel={onRowPointerUp}
      use:dropZone={rowDropZone}
    >
      <button
        type="button"
        class="sb-item-main"
        class:gutter
        onclick={() => openAgySession(item.sessionId)}
      >
        {#if origin}
          <span class={gutter ? 'og' : 'og-i'} title={originLabel} role="img" aria-label={originLabel}>
            <CollabAgentMark agent={origin.agent} size={13} dark={agyIsDark()} />
          </span>
        {:else if gutter && by === 'claude'}
          <span class="og" title={t('由 Claude 创建的对话')}>
            <AgyPeerDuo peers={['claude']} size={13} cut="var(--ag-box)" />
          </span>
        {/if}

        {#if hasStatus}
          <span class="st-slot">
            {#if pending}
              <span class="wait-dot" title={pending === 'question' ? t('待回复') : t('待批准')} aria-label={pending === 'question' ? t('待回复') : t('待批准')}></span>
            {:else if isLive}
              <span class="live-dot" aria-label={t('运行中')}></span>
            {:else if bgWait}
              <span class="bg-ring" title={t('后台运行中')} aria-label={t('后台运行中')}></span>
            {/if}
          </span>
        {/if}

        <span class="stitle" use:fadeOverflow>{rowTitle}</span>
      </button>

      <AwayTag agent="agy" sessionId={item.sessionId} dark={agyIsDark()} onopen={(id) => openAgySession(id)} />

      <button
        type="button"
        class="sb-more-btn"
        aria-label={t('会话操作')}
        onclick={handleMoreClick}
      >
        <span class="msr">more_horiz</span>
      </button>

      {#if menuOpen}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="sb-menu" class:up={openUpward} onclick={(e) => e.stopPropagation()}>
          {#if !item.background || item.favorite}
            <!-- 后台会话不进收藏区：先取消后台才有意义 -->
            <button
              type="button"
              onclick={() => { onCloseMenu?.(); setAgyFavorite(item.sessionId, !item.favorite); }}
            >
              <span class="msr" class:filled={item.favorite}>star</span>
              <span>{item.favorite ? t('取消收藏') : t('收藏')}</span>
            </button>
          {/if}
          <button type="button" onclick={startRename}>
            <span class="msr">edit</span>
            <span>{t('重命名')}</span>
          </button>
          {#if item.background}
            <button type="button" onclick={() => { onCloseMenu?.(); clearAgyBackground(item.sessionId); }}>
              <span class="msr">arrow_upward</span>
              <span>{t('取消后台')}</span>
            </button>
          {/if}
          {#each groupItems as it (it.key)}
            <button type="button" disabled={it.busy} aria-expanded={it.stay ? it.open : undefined} onclick={() => { if (!it.stay) onCloseMenu?.(); runGroupItem(it); }}>
              <span class="gi" aria-hidden="true">{@html it.svg}</span>
              <span class="gl">{it.label}</span>
            </button>
          {/each}
          <button
            type="button"
            class="danger"
            onclick={() => { onCloseMenu?.(); hideAgySession(item.sessionId); }}
          >
            <span class="msr">visibility_off</span>
            <span>{t('隐藏对话')}</span>
          </button>
          <button
            type="button"
            class="danger"
            onclick={() => {
              if (!delConfirm) { delConfirm = true; return; }
              onCloseMenu?.();
              purgeAgySession(item.sessionId);
            }}
          >
            <span class="msr">delete</span>
            <span>{delConfirm ? t('确认删除') : t('删除')}</span>
          </button>
        </div>
      {/if}
    </div>
  {/if}

  {#if swiped}
    <div class="sb-swipe-acts">
      <button type="button" onclick={startRename} aria-label={t('重命名')}>
        <span class="msr">edit</span>
      </button>
      <button
        type="button"
        class="hide"
        onclick={() => { swiped = false; hideAgySession(item.sessionId); }}
        aria-label={t('隐藏对话')}
      >
        <span class="msr">visibility_off</span>
      </button>
    </div>
  {/if}
</div>

<style>
  .sb-item-wrap {
    position: relative;
    display: flex;
    align-items: center;
    margin: 1px 0;
  }

  /* 工作空间下属会话（落在 .sb-ws-body 内）：胶囊右移 28px（触屏 30px）对齐工作空间名，
     状态指示 .st-slot 绝对定位至相对胶囊左缘 -10px（正好压在左侧 1px 引导线上），保证标题左缘笔直对齐 */
  .st-slot {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  :global(.sb-ws-body) .sb-item {
    margin-left: 28px;
  }
  :global(.sb-ws-body) .sb-item-main {
    padding-left: 10px;
  }
  :global(.sb-ws-body) .sb-item-main.gutter {
    padding-left: 10px;
  }
  :global(.sb-ws-body) .sb-item-main.gutter .og {
    position: static;
    width: auto;
  }
  :global(.sb-ws-body) .sb-rename-row {
    margin-left: 28px;
  }
  :global(.sb-ws-body) .st-slot {
    position: absolute;
    left: -10px;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 14px;
    height: 14px;
    pointer-events: none;
    z-index: 2;
  }
  :global(.sb-ws-body) .st-slot::before {
    content: '';
    position: absolute;
    inset: 1px;
    border-radius: 50%;
    background: var(--ag-rail-cut, var(--ag-side-bg));
  }
  :global(.sb-ws-body) .st-slot > :global(*) {
    position: relative;
    z-index: 1;
  }

  .sb-item {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    border-radius: 8px;
    -webkit-touch-callout: none;
    user-select: none;
    transition: opacity 0.14s, background 0.12s, box-shadow 0.12s;
  }
  .sb-item:hover { background: var(--ag-hover); }
  .sb-item.active { background: var(--ag-active); }
  .sb-item.lifted { opacity: 0.35; }
  .sb-item.drop-quote {
    background: var(--ag-accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--ag-accent);
  }
  .sb-item-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 33px;
    padding: 0 6px 0 10px;
    text-align: left;
    font-size: 13.5px;
    font-weight: 400;
    color: var(--ag-on-sub);
    transition: padding-right .18s cubic-bezier(.165, .84, .44, 1), color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-item-main.gutter { position: relative; padding-left: 26px; }
  .og {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 26px;
    display: grid;
    place-items: center;
  }
  .og-i { flex: none; display: inline-flex; align-items: center; }
  .sb-item:hover .sb-item-main { color: var(--ag-on); }
  .sb-item.active .sb-item-main {
    color: var(--ag-on);
    font-weight: 500;
  }

  .live-dot {
    width: 6.5px;
    height: 6.5px;
    border-radius: 50%;
    background: var(--ag-accent);
    flex: none;
    animation: agy-live-breathe 1.6s ease-in-out infinite;
  }
  @keyframes agy-live-breathe { 50% { opacity: 0.35; } }
  .bg-ring {
    position: relative;
    width: 8.5px;
    height: 8.5px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1.4px var(--ag-accent);
    flex: none;
  }
  .bg-ring::after {
    content: '';
    position: absolute;
    inset: 2.5px;
    border-radius: 50%;
    background: var(--ag-accent);
    animation: agy-bg-core 2.8s ease-in-out infinite;
  }
  @keyframes agy-bg-core { 0%, 100% { transform: scale(0.4); opacity: 0.35; } 50% { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .bg-ring::after, .live-dot { animation: none; } }
  .wait-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ag-warn);
    flex: none;
  }

  .stitle {
    overflow: hidden;
    white-space: nowrap;
    flex: 1;
  }

  /* 行尾让位：⋯ 平时隐藏不占位，悬停 / 选中 / 菜单开时右内边距让到 28px，中心与文件夹行的「＋」对齐一列 */
  .sb-item:not(:has(> :global(.co-aw))):is(:hover, .active, .menu-on, :has(:focus-visible)) .sb-item-main { padding-right: 28px; }
  .sb-item > :global(.co-aw) { margin: 0 4px 0 -5px; transition: margin-right .18s cubic-bezier(.165, .84, .44, 1), background-color .15s, color .15s; }
  .sb-item:is(:hover, .active, .menu-on, :has(:focus-visible)) > :global(.co-aw) { margin-right: 32px; }

  .sb-more-btn {
    position: absolute;
    right: 4px;
    top: 50%;
    width: 26px;
    height: 26px;
    margin-top: -13px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ag-on-faint);
    opacity: 0;
    pointer-events: none;
    transition: opacity .12s ease;
  }
  .sb-item:hover .sb-more-btn,
  .sb-item.active .sb-more-btn,
  .sb-item.menu-on .sb-more-btn,
  .sb-item:has(:focus-visible) .sb-more-btn {
    opacity: 1;
    pointer-events: auto;
  }
  .sb-more-btn:hover { background: var(--ag-hover); color: var(--ag-on); }
  .sb-more-btn .msr { font-size: 18px; }

  /* 触屏档（手机与折叠屏展开）：行高 42 / 字号 15、不出 ⋯（菜单走长按）、轨道对齐 x=28 / 文字 x=48 */
  @media (pointer: coarse) {
    :global(.sb-ws-body) .sb-item { margin-left: 30px; }
    :global(.sb-ws-body) .sb-rename-row { margin-left: 30px; }
    .sb-item { border-radius: 10px; }
    .sb-item-main { height: 42px; font-size: 15px; }
    .sb-more-btn { display: none; }
    .sb-item:is(:hover, .active, .menu-on, :has(:focus-visible)) .sb-item-main { padding-right: 6px; }
    .sb-item:is(:hover, .active, .menu-on, :has(:focus-visible)) > :global(.co-aw) { margin-right: 4px; }
  }
  :global(.agy-root.ag-touch) :global(.sb-ws-body) .sb-item { margin-left: 30px; }
  :global(.agy-root.ag-touch) :global(.sb-ws-body) .sb-rename-row { margin-left: 30px; }
  :global(.agy-root.ag-touch) .sb-item { border-radius: 10px; }
  :global(.agy-root.ag-touch) .sb-item-main { height: 42px; font-size: 15px; }
  :global(.agy-root.ag-touch) .sb-more-btn { display: none; }
  :global(.agy-root.ag-touch) .sb-item:is(:hover, .active, .menu-on, :has(:focus-visible)) .sb-item-main { padding-right: 6px; }
  :global(.agy-root.ag-touch) .sb-item:is(:hover, .active, .menu-on, :has(:focus-visible)) > :global(.co-aw) { margin-right: 4px; }

  @media (prefers-reduced-motion: reduce) { .sb-item-main, .sb-item > :global(.co-aw) { transition: none; } }

  .sb-menu {
    position: absolute;
    right: 6px;
    top: calc(100% + 2px);
    min-width: 136px;
    padding: 4px;
    border-radius: 10px;
    background: var(--ag-pop-bg);
    box-shadow: var(--ag-elev-shadow);
    z-index: 25;
    display: flex;
    flex-direction: column;
  }
  .sb-menu.up { top: auto; bottom: calc(100% + 2px); }
  .sb-menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 11px;
    border-radius: 7px;
    font-size: 13.5px;
    color: var(--ag-on);
    text-align: left;
  }
  .sb-menu button:hover { background: var(--ag-hover); }
  .sb-menu button.danger { color: var(--ag-err); }
  .sb-menu .msr { font-size: 17px; }
  .sb-menu button:disabled { opacity: .45; }
  .sb-menu .gi { flex: none; display: inline-flex; width: 17px; height: 17px; }
  .sb-menu .gi :global(svg) { width: 100%; height: 100%; }
  .sb-menu .gl { max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .sb-rename-row { flex: 1; padding: 2px 0; }
  .sb-rename-in {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 9px;
    border-radius: 8px;
    border: 1px solid var(--ag-accent);
    background: var(--ag-cbox-bg);
    color: var(--ag-on);
    font-family: inherit;
    font-size: 13.5px;
    outline: none;
  }

  .sb-swipe-acts { display: flex; gap: 4px; padding-left: 4px; flex: none; }
  .sb-swipe-acts button {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--ag-surface-2);
    color: var(--ag-on);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .sb-swipe-acts button.hide { background: var(--ag-err-bg); color: var(--ag-err); }
  .sb-swipe-acts .msr { font-size: 17px; }
</style>
