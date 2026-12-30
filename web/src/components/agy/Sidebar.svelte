<script>
  // Antigravity 会话侧栏：
  // 列表采用三层视觉结构：
  //   1. 系统大区（「对话」「收藏」「工作空间」「其他文件夹」）：轻小节标 + 段前发丝隔线，与真实文件夹拉开身份；
  //   2. 工作空间行（真实文件夹父级）：folder / folder_open 图标居中落 x=26（触屏 28，与头部品牌标及新建对话加号同轴），
  //      名称落 x=46（触屏 48）、加粗主色，收起态轻显会话数，展开后底部留 12px 组间气口；
  //   3. 工作空间下属聊天记录：缩进对齐工作空间名，x=26（触屏 28）处落 1px 淡引导线并收纳状态点，避免标题左缘参差。
  // 其余交互沿用既有机制：搜索形变、项目拖动排序与引用、右键/长按菜单、共用文件夹底板与全 agent 协作空间/工作组块。
  import { onMount, onDestroy, untrack } from 'svelte';
  import { closePage } from '../../lib/pageMorph.js';
  import { openSettings } from '../../lib/settingsNav.svelte.js';
  import { rootScreen } from '../../lib/state.svelte.js';
  import { isPageWindow } from '../../lib/windowPage.svelte.js';
  import { pointer, layout } from '../../lib/layout.svelte.js';
  import {
    agy,
    newAgyChat,
    pinAgyProject,
    renameAgyProject,
    deleteAgyProject,
    hideAgyWorkspaceSessions,
    reorderAgyProjects,
    refreshHiddenSessions,
    refreshBackgroundSessions,
    setBackgroundOpen,
    openAgySession,
    renameAgySession,
    refreshAgySessions,
  } from '../../lib/agy/store.svelte.js';
  import { groupSessionsByProjectAndTime, moveOrderPath, normCmpDir } from '../../lib/agy/logic.js';
  import { toggleAgyCollabSpace } from '../../lib/agy/workspace-actions.js';
  import { spaceSwitch } from '../../lib/collab/spaceSwitch.svelte.js';
  import { collabFolders, collabPlansByKey, peekArranged, blockSessionMenu } from '../../lib/agy/session-groups.js';
  import { setAgyFavorite, purgeAgySession } from '../../lib/agy/session-manage.js';
  import { findSessionRow, filterBackgroundRows } from '../../lib/agy/background-list.js';
  import { groupMenuItems } from '../../lib/collab/groupActs.svelte.js';
  import { usePages, planPage, arrangeRows, groupOf, seedSource } from '../../lib/collab/pages.svelte.js';
  import SideGroups from '../collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../collab/inpage/SpaceBadge.svelte';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { createReorderScroll } from '../../lib/sideReorderScroll.js';
  import { askRename } from '../../lib/renamePrompt.js';
  import { agyIsDark } from '../../lib/agy/theme-toggle.js';
  import { agyApi } from '../../lib/agy/api.js';
  import { highlightParts, contentHitsOf, contentQueryOf } from '../../lib/agy/content-search.js';
  import { bindAgySessionManageBus } from '../../lib/agy/session-manage.js';
  import { buildSidebarWorkspaceMenu } from '../../lib/agy/workspace-menu.js';
  import {
    AGY_PROJ_REF,
    AGY_SIDE_DT,
    agySideDrag,
    getRawAgySideDrag,
    beginAgyMouseDrag,
    endAgyMouseDrag,
    isAgyProjRef,
    makeAgyDragGhost,
    AGY_CHAT_REF,
    CHAT_GHOST_IC,
    agyRefOfPayload,
    peekAgyMouseRef,
    readAgyMouseRef,
    mayDropOnAgyRow,
    quoteRefIntoAgy,
  } from '../../lib/agy/chat-quote.svelte.js';
  import { foreignRowDnd, setSessionDT, endSessionDT } from '../../lib/sessionRef.svelte.js';
  import { drag, dragPayload, beginDrag, makeHold, dropZone, dragScrollGuard } from '../../lib/dragdrop.svelte.js';
  import { t, tc } from '../../lib/i18n.js';
  import { agySubagents } from '../../lib/agy/subagents.svelte.js';
  import { computeBgWait } from '../../lib/agy/run-status.js';
  import SessionRow from './SessionRow.svelte';
  import AgyContextMenu from './AgyContextMenu.svelte';
  import AgyPinIcon from './AgyPinIcon.svelte';
  import AgyPeerDuo from './AgyPeerDuo.svelte';
  import AgyDecorStatus from './AgyDecorStatus.svelte';
  import AgyDecorFooter from './AgyDecorFooter.svelte';
  import AgyDecorCard from './AgyDecorCard.svelte';
  import AgyBridgeMark from './AgyBridgeMark.svelte';
  import { SIDE_ICON, AGY_ARCH, KBD_SIDE, IS_MAC, baselineAlign } from '../../lib/agy/side-head.svelte.js';
  import { newChatKbd } from '../../lib/quickChat.js';
  import { workspaceUi, decorOf, decorFor, sessionMark, workspaceMenuItems, runWorkspaceAction, openTarget } from '../../lib/pluginUi.svelte.js';
  import { pluginIcon } from '../../lib/pluginIcons.js';
  import { tr } from '../../lib/i18n.js';
  import { longPress } from '../../lib/agy/long-press.js';
  import { decorFx, trackDecor, shownDecor } from '../../lib/agy/decor-flight.svelte.js';
  import { cardHoverIn, cardHoverOut, cardPin, closeCard } from '../../lib/agy/decor-card.svelte.js';
  import { decorKey, duoPeers, pluginMenuEntries } from '../../lib/agy/decor-view.js';
  import { originOf } from '../../lib/collabFamily.svelte.js';
  import { relayTitle } from '../../lib/collabRelayText.js';
  import { pushBackLayer } from '../../lib/nav.js';

  bindAgySessionManageBus();

  const { wide = false, onCollapse = null } = $props();

  const GROUP_PEEK = 8;
  const originTitleOf = (o) => {
    if (!o) return '';
    const own = o.agent === 'agy' ? findSessionRow(agy, o.sessionId)?.title || '' : '';
    return relayTitle(own || o.title || '');
  };
  const canExitToHome = $derived(rootScreen() !== 'agy' && !isPageWindow());

  let asideEl = $state(null);
  let query = $state('');
  let collapsedProjects = $state({});
  let expandedProjects = $state({});
  let moreProjectsOpen = $state(false);
  let menuSid = $state('');
  let favCollapsed = $state(false);
  let chatsCollapsed = $state(false);
  let chatsExpanded = $state(false);
  const CHAT_PEEK = 5;
  let wsMenu = $state(null);

  const mouseDnd = $derived(pointer.fine);
  let insAt = $state(-1);
  let touchProjPath = $state('');
  const projHold = makeHold();

  $effect(() => { if (!drag.on && touchProjPath) touchProjPath = ''; });

  $effect(() => {
    if (wide || !agy.drawerOpen || !asideEl || !drag.on) return;
    const pl = untrack(() => dragPayload());
    if (!agyRefOfPayload(pl) && !isAgyProjRef(pl)) return;
    const x = drag.x;
    const r = untrack(() => asideEl.getBoundingClientRect());
    if (x > r.right + 6) untrack(() => { agy.drawerOpen = false; });
  });

  function sameDirPath(a = '', b = '') {
    const ka = normCmpDir(a);
    const kb = normCmpDir(b);
    return Boolean(ka && kb && ka === kb);
  }
  function openGroupMenu(ev, pgrp) {
    if (!pgrp || pgrp.unassigned || (!pgrp.path && !pgrp.projectId)) return;
    menuSid = '';
    wsMenu = {
      key: pgrp.key,
      pgrp,
      point: ev?.x != null && ev?.y != null ? { x: ev.x, y: ev.y } : null,
      anchorEl: ev?.el || null,
      pointerId: ev?.via === 'hold' ? ev.pointerId : null,
    };
  }

  const wsMenuItems = $derived.by(() => {
    if (!wsMenu) return [];
    const pgrp = wsMenu.pgrp;
    const pluginItems = pgrp.path ? pluginMenuEntries(workspaceMenuItems('agy', { path: pgrp.path }), {
      label: (s) => tr(s),
      iconSvg: (n) => pluginIcon(n),
      onRun: (it) => runWorkspaceAction('agy', { plugin: it.plugin, id: it.id, path: pgrp.path, projectId: pgrp.projectId || null }),
    }) : [];
    return buildSidebarWorkspaceMenu({
      pgrp,
      collab: pgrp.path ? spaceSwitch('agy', { ...(pgrp.projectId ? { id: String(pgrp.projectId) } : {}), path: pgrp.path, name: pgrp.name }) : null,
      onCollab: (arg) => toggleAgyCollabSpace(arg),
      projects: agy.projects,
      recentDirs: agy.recentDirs,
      defaultCwd: agy.defaultCwd,
      sessionIds: flatItems(pgrp).map((s) => s.sessionId),
      pluginItems,
      onPin: (arg) => pinAgyProject(arg),
      onRename: (arg) => renameAgyProject(arg),
      onHideAll: (ids, name) => hideAgyWorkspaceSessions(ids, name),
      onRemove: (arg) => deleteAgyProject(arg),
    });
  });

  $effect(() => {
    const list = decorOf('agy');
    trackDecor(list.flatMap((d) => d.items), workspaceUi.loaded.agy);
  });
  const decorOfGroup = (pgrp) => (pgrp?.path && !spaceFor(pgrp) ? shownDecor(decorFor('agy', pgrp.path), pgrp.path) : null);
  const decorCtx = (decor, pgrp) => ({ plugin: decor.plugin, path: pgrp.path, agent: 'agy', projectId: pgrp.projectId || null });
  const wsMenuDecor = $derived(wsMenu ? decorOfGroup(wsMenu.pgrp) : null);
  const wsMenuSub = $derived.by(() => {
    if (!wsMenu) return '';
    const head = wsMenuDecor?.card?.title ? tr(wsMenuDecor.card.title) : '';
    return head ? `${head} · ${wsMenu.pgrp.path || ''}` : wsMenu.pgrp.path;
  });
  const projectIdOfPath = (p) => allRealProjects.find((g) => g.path && sameDirPath(g.path, p))?.projectId || null;
  function openDuo(path) {
    const it = decorFor('agy', path);
    if (it?.open) openTarget(it.open, { plugin: it.plugin, path, agent: 'agy' });
  }
  function onDuoHold(ev, pgrp) {
    if (ev.via === 'contextmenu') { closeCard(); openGroupMenu({ x: ev.x, y: ev.y, el: ev.el }, pgrp); return; }
    cardPin(ev.el, pgrp.path);
  }

  const NEW_KBD = newChatKbd({ desktop: typeof window !== 'undefined' && !!window.BridgeDesktop, mac: IS_MAC });
  let searchOn = $state(false);
  let searchEl = $state(null);
  function openSearch() {
    searchOn = true;
    searchEl?.focus({ preventScroll: true });
  }
  function closeSearch() {
    query = '';
    searchOn = false;
    searchEl?.blur();
  }
  const sideSeen = $derived(layout.side || agy.drawerOpen);
  const searchLayer = $derived(searchOn && sideSeen);
  $effect(() => { if (searchLayer) return pushBackLayer(closeSearch, { name: 'agy-search' }); });
  const rowMenuLayer = $derived(!!menuSid && sideSeen);
  $effect(() => { if (rowMenuLayer) return pushBackLayer(() => { menuSid = ''; }, { name: 'agy-row-menu' }); });
  function clearOrClose() {
    if (!query) { closeSearch(); return; }
    query = '';
    searchEl?.focus({ preventScroll: true });
  }
  function onSearchPointer(e) {
    if (!searchOn || e.target.closest('.search-clr') || e.target === searchEl) return;
    e.preventDefault();
    searchEl?.focus({ preventScroll: true });
  }
  function onSearchBlur() {
    setTimeout(() => { if (!query && document.activeElement !== searchEl) searchOn = false; }, 0);
  }

  let scTop = $state(false);
  let scBot = $state(false);
  function scrollEdges(node) {
    const sync = () => {
      scTop = node.scrollTop > 1;
      scBot = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
    };
    node.addEventListener('scroll', sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(node);
    const mo = new MutationObserver(sync);
    mo.observe(node, { childList: true, subtree: true });
    sync();
    return { destroy() { node.removeEventListener('scroll', sync); ro.disconnect(); mo.disconnect(); } };
  }

  const CONTENT_DEBOUNCE_MS = 300;
  const CONTENT_RETRY_MS = 1500;
  const CONTENT_RETRY_MAX = 6;
  let contentHits = $state([]);
  let contentFor = $state('');
  let contentLoading = $state(false);
  let contentIndexing = $state(false);
  let contentSeq = 0;
  let contentTimer = null;

  async function runContentSearch(q, seq, attempt) {
    try {
      const res = await agyApi.searchContent(q, { limit: 20 });
      if (seq !== contentSeq) return;
      contentHits = contentHitsOf(res);
      contentFor = q;
      contentIndexing = !!res?.indexing && attempt < CONTENT_RETRY_MAX;
      if (contentIndexing) contentTimer = setTimeout(() => runContentSearch(q, seq, attempt + 1), CONTENT_RETRY_MS);
    } catch {
      if (seq === contentSeq) { contentHits = []; contentIndexing = false; }
    } finally {
      if (seq === contentSeq) contentLoading = false;
    }
  }

  $effect(() => {
    const q = contentQueryOf(query);
    const seq = ++contentSeq;
    clearTimeout(contentTimer);
    if (!q) {
      contentHits = [];
      contentFor = '';
      contentLoading = false;
      contentIndexing = false;
      return;
    }
    contentLoading = true;
    contentTimer = setTimeout(() => runContentSearch(q, seq, 0), CONTENT_DEBOUNCE_MS);
    return () => clearTimeout(contentTimer);
  });

  function openContentHit(hit) {
    agy.drawerOpen = false;
    openAgySession(hit.sessionId);
  }

  const grouped = $derived(groupSessionsByProjectAndTime(agy.sessions, agy.projects, query, undefined, { order: agy.projectOrder }));
  const activeSet = $derived(new Set(agy.activeSessionIds));
  const bgSet = $derived.by(() => {
    const set = new Set(agy.bgSessionIds);
    const cur = agy.sessionId;
    if (cur && agySubagents.sessionId === cur && agySubagents.tree) {
      if (computeBgWait(agySubagents.tree)) set.add(cur); else set.delete(cur);
    }
    return set;
  });
  const hasQuery = $derived(Boolean(query.trim()));
  const showContent = $derived(Boolean(contentQueryOf(query)));
  const favClosed = $derived(!hasQuery && favCollapsed);
  const currentIsChat = $derived(Boolean(agy.sessionId && grouped.standalone.some((s) => s.sessionId === agy.sessionId)));
  const chatsClosed = $derived(!hasQuery && chatsCollapsed && !currentIsChat);
  const chatItems = $derived.by(() => {
    const all = grouped.standalone;
    if (hasQuery || chatsExpanded || all.length <= CHAT_PEEK) return all;
    const head = all.slice(0, CHAT_PEEK);
    const cur = agy.sessionId && all.slice(CHAT_PEEK).find((s) => s.sessionId === agy.sessionId);
    return cur ? [...head, cur] : head;
  });

  // 「后台」分组：agent 或插件开的后台会话。平时默认收起；搜索时只列对得上的，一条都没有就不出现
  const BACKGROUND_PEEK = 20;
  let backgroundExpanded = $state(false);
  const backgroundClosed = $derived(!hasQuery && !agy.backgroundOpen);
  const backgroundRows = $derived(filterBackgroundRows(agy.backgroundSessions, query));
  const backgroundItems = $derived(hasQuery || backgroundExpanded ? backgroundRows : backgroundRows.slice(0, BACKGROUND_PEEK));
  const showBackground = $derived(agy.backgroundCount > 0 && (!hasQuery || backgroundRows.length > 0));
  $effect(() => {
    if (hasQuery && agy.backgroundCount > 0 && !untrack(() => agy.backgroundSessions.length)) refreshBackgroundSessions();
  });

  function startNewChatStandalone(ev) {
    ev?.stopPropagation?.();
    newAgyChat({ standalone: true });
    agy.drawerOpen = false;
  }
  const currentInMore = $derived(Boolean(
    agy.sessionId && grouped.moreProjects.some((g) => groupHasCurrent(g))
  ));
  const projDragging = $derived((agySideDrag.kind === 'project' || (!!touchProjPath && drag.moved)) && !hasQuery);
  const showMoreList = $derived(moreProjectsOpen || currentInMore || projDragging);
  const allRealProjects = $derived([...grouped.primaryProjects, ...grouped.moreProjects]);
  const hasTopSections = $derived(!projDragging && (grouped.standalone.length > 0 || grouped.favorites.length > 0));
  const hasWorkspaces = $derived(allRealProjects.length > 0 || grouped.otherProjects.length > 0);
  const keepScroll = createReorderScroll(() => allRealProjects.map((g) => g.path).join('|'));
  $effect.pre(() => keepScroll.sync(projDragging));
  const visibleRealCount = $derived(grouped.primaryProjects.length + (showMoreList ? grouped.moreProjects.length : 0));

  function insIndexAt(listEl, y) {
    if (!listEl) return -1;
    const blocks = listEl.querySelectorAll('.sb-ws-group[data-proj-path]');
    for (let i = 0; i < blocks.length; i++) {
      const r = blocks[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return blocks.length;
  }

  function applyProjReorder(targetPath, toIndex) {
    const paths = allRealProjects.map((g) => g.path).filter(Boolean);
    const next = moveOrderPath(paths, targetPath, toIndex);
    if (next) reorderAgyProjects(next);
  }

  function onProjDragStart(ev, pgrp) {
    if (!mouseDnd || pgrp.unassigned || !pgrp.path) { ev.preventDefault(); return; }
    ev.stopPropagation();
    const rec = { kind: 'project', id: pgrp.key, path: pgrp.path, title: pgrp.name, cwd: pgrp.path };
    try {
      ev.dataTransfer.setData(AGY_SIDE_DT, JSON.stringify({ kind: 'project', path: pgrp.path, name: pgrp.name }));
      ev.dataTransfer.effectAllowed = 'copyMove';
    } catch {}
    makeAgyDragGhost(ev, pgrp.name, 'project');
    keepScroll.begin(ev.currentTarget, ev);
    beginAgyMouseDrag(rec);
  }
  function onProjDragEnd() { endAgyMouseDrag(); insAt = -1; }
  function onProjListDragOver(ev) {
    const rec = getRawAgySideDrag();
    if (!rec || rec.kind !== 'project' || hasQuery) return;
    ev.preventDefault();
    try { ev.dataTransfer.dropEffect = 'move'; } catch {}
    insAt = insIndexAt(ev.currentTarget, ev.clientY);
  }
  function onProjListDragLeave(ev) {
    if (!ev.currentTarget.contains(ev.relatedTarget)) insAt = -1;
  }
  function onProjListDrop(ev) {
    const rec = getRawAgySideDrag();
    if (!rec || rec.kind !== 'project' || hasQuery) return;
    ev.preventDefault();
    const at = insIndexAt(ev.currentTarget, ev.clientY);
    insAt = -1;
    if (keepScroll.tremble(ev)) return;
    applyProjReorder(rec.path, at);
  }

  function onProjPointerDown(ev, pgrp) {
    if (ev.pointerType === 'mouse' || pgrp.unassigned || !pgrp.path) return;
    projHold.arm(ev, (f) => {
      const ok = beginDrag(
        { type: AGY_PROJ_REF, id: pgrp.key, path: pgrp.path, name: pgrp.name, isDir: true },
        {
          x: f.x,
          y: f.y,
          pointerId: f.pointerId,
          pointerType: f.pointerType,
          sourceEl: f.el,
          ghost: { name: pgrp.name, isDir: true },
          onStay: (pt) => openGroupMenu({ x: pt.clientX, y: pt.clientY, el: f.el, via: 'hold', pointerId: f.pointerId }, pgrp),
        },
      );
      if (ok) { keepScroll.begin(f.el); touchProjPath = pgrp.path; }
    });
  }
  const onProjPointerMove = (ev) => projHold.track(ev);
  const onProjPointerUp = () => projHold.disarm();

  function onProjContextMenu(ev, pgrp) {
    if (pgrp.unassigned || (!pgrp.path && !pgrp.projectId)) return;
    ev.preventDefault();
    openGroupMenu({ x: ev.clientX, y: ev.clientY, el: ev.currentTarget }, pgrp);
  }

  const listAt = (x, y) => { try { return document.elementFromPoint(x, y)?.closest('.sb-projs') || null; } catch { return null; } };
  const projListZone = {
    key: 'agy-proj-order',
    label: t('拖放到此处'),
    effect: 'move',
    accept: (pl) => isAgyProjRef(pl) && !hasQuery,
    drop: (pl, pt) => applyProjReorder(pl.path, insIndexAt(listAt(pt.x, pt.y), pt.y)),
  };
  const touchIns = $derived(touchProjPath && drag.overKey === 'agy-proj-order' ? insIndexAt(listAt(drag.x, drag.y), drag.y) : -1);
  const insShown = $derived(touchProjPath ? touchIns : insAt);
  const liftedProjPath = $derived(agySideDrag.kind === 'project' ? agySideDrag.path : drag.moved ? touchProjPath : '');

  function flatItems(pgrp) {
    return (pgrp.timeGroups || []).flatMap((tg) => tg.items);
  }
  function groupHasCurrent(pgrp) {
    return Boolean(agy.sessionId && flatItems(pgrp).some((s) => s.sessionId === agy.sessionId));
  }
  function isGroupCollapsed(pgrp) {
    if (projDragging) return true;
    if (hasQuery) return false;
    if (collapsedProjects[pgrp.key] !== undefined) return Boolean(collapsedProjects[pgrp.key]);
    if (groupHasCurrent(pgrp)) return false;
    return Boolean(pgrp.defaultCollapsed);
  }
  function toggleProjectGroup(pgrp) {
    collapsedProjects[pgrp.key] = !isGroupCollapsed(pgrp);
  }
  function startNewInGroup(pgrp, ev) {
    ev?.stopPropagation?.();
    if (pgrp.projectId) newAgyChat({ projectId: pgrp.projectId, cwd: pgrp.path || '' });
    else if (pgrp.path) newAgyChat({ projectId: '', cwd: pgrp.path });
    else newAgyChat();
    agy.drawerOpen = false;
  }

  onMount(() => usePages());
  const offSeed = seedSource('agy', () => agy.sessions, (s) => s && s.sessionId);
  onDestroy(offSeed);
  const collabPlans = $derived(collabPlansByKey(grouped.byProject, planPage('agy', collabFolders(grouped.byProject), { current: agy.sessionId || '' }), { blocks: !hasQuery }));
  const planFor = (pgrp) => collabPlans.get(pgrp.key) || null;
  const collabAny = $derived([...collabPlans.values()].some((p) => p && p.space));
  function spaceFor(pgrp) { return planFor(pgrp)?.space || null; }

  function visibleRows(pgrp) {
    const all = arrangeRows(planFor(pgrp), flatItems(pgrp), (s) => s.sessionId);
    if (hasQuery) return { shown: all, rest: 0, total: all.length };
    const cur = agy.sessionId || '';
    const gid = cur && collabAny ? groupOf('agy', cur)?.id || '' : '';
    return { ...peekArranged(all, { limit: GROUP_PEEK, expanded: !!expandedProjects[pgrp.key], currentId: cur, currentGid: gid }), total: all.length };
  }

  const openBlockSession = (id) => openAgySession(id);
  let blockMenu = $state(null);
  let blockMenuTok = 0;
  let blockMenuNext = null;
  function openBlockMenu(info, at = {}) {
    if (!info || !info.mine || !info.sessionId) return;
    menuSid = '';
    wsMenu = null;
    blockMenu = {
      tok: ++blockMenuTok,
      sessionId: info.sessionId,
      title: info.title || '',
      point: at.x != null && at.y != null ? { x: at.x, y: at.y } : null,
      anchorEl: at.el || null,
      confirm: false,
    };
  }
  let blockLift = $state('');
  let blockOver = $state('');
  const blockHold = makeHold();
  $effect(() => { if (!drag.on && blockLift) blockLift = ''; });
  async function quoteIntoBlock(sid, ref) {
    if (sid !== agy.sessionId) await openAgySession(sid);
    quoteRefIntoAgy(ref);
  }
  function blockDnd(target) {
    if (target && !target.mine) return foreignRowDnd(target, { mouse: mouseDnd });
    const sid = target?.sessionId;
    if (!sid) return null;
    const row = findSessionRow(agy, sid);
    const title = relayTitle(row?.title || '') || target.title || t('未命名对话');
    const cwd = row?.cwd || '';
    return {
      draggable: mouseDnd ? 'true' : 'false',
      ondragstart: (ev) => {
        if (!mouseDnd) { ev.preventDefault(); return; }
        ev.stopPropagation();
        try {
          ev.dataTransfer.setData(AGY_SIDE_DT, JSON.stringify({ kind: 'session', id: sid }));
          ev.dataTransfer.effectAllowed = 'copy';
        } catch {}
        setSessionDT(ev, { agent: 'agy', id: sid, title, cwd });
        makeAgyDragGhost(ev, title, 'session');
        beginAgyMouseDrag({ kind: 'session', id: sid, title, cwd, path: '' });
      },
      ondragend: () => { endAgyMouseDrag(); endSessionDT(); blockOver = ''; },
      ondragover: (ev) => {
        if (!mayDropOnAgyRow(peekAgyMouseRef(ev), sid)) return;
        ev.preventDefault();
        ev.stopPropagation();
        try { ev.dataTransfer.dropEffect = 'copy'; } catch {}
        blockOver = sid;
      },
      ondragleave: (ev) => { if (blockOver === sid && !ev.currentTarget.contains(ev.relatedTarget)) blockOver = ''; },
      ondrop: (ev) => {
        const ref = peekAgyMouseRef(ev) && readAgyMouseRef(ev);
        if (!ref) return;
        ev.preventDefault();
        ev.stopPropagation();
        blockOver = '';
        if (mayDropOnAgyRow(ref, sid)) quoteIntoBlock(sid, ref);
      },
      onpointerdown: (ev) => {
        if (ev.pointerType === 'mouse') return;
        const el = ev.currentTarget;
        blockHold.arm(ev, (f) => {
          const ok = beginDrag({ type: AGY_CHAT_REF, id: sid, name: title, cwd }, {
            x: f.x, y: f.y, pointerId: f.pointerId, pointerType: f.pointerType, sourceEl: f.el,
            ghost: { name: title, iconHtml: CHAT_GHOST_IC },
            onStay: () => openBlockMenu({ ...target, mine: true }, { x: f.x, y: f.y, el }),
          });
          if (ok) blockLift = sid;
        });
      },
      onpointermove: (ev) => blockHold.track(ev),
      onpointerup: () => blockHold.disarm(),
      onpointercancel: () => blockHold.disarm(),
      acts: [[dropZone, {
        key: 'agy-sess:' + sid,
        label: t('引用到「{title}」', { title }),
        effect: 'copy',
        accept: (pl) => mayDropOnAgyRow(agyRefOfPayload(pl), sid),
        drop: (pl) => { const ref = agyRefOfPayload(pl); if (ref) quoteIntoBlock(sid, ref); },
      }]],
      lifted: (agySideDrag.kind === 'session' && agySideDrag.id === sid) || (blockLift === sid && drag.moved),
      over: blockOver === sid || drag.overKey === 'agy-sess:' + sid,
    };
  }
  async function renameBlockSession(sid, cur) {
    const next = await askRename(cur, { title: t('重命名'), dark: agyIsDark() });
    if (next != null && next.trim()) await renameAgySession(sid, next.trim());
  }
  const blockMenuItems = $derived.by(() => {
    const m = blockMenu;
    if (!m) return [];
    const sid = m.sessionId;
    const row = findSessionRow(agy, sid);
    return blockSessionMenu({
      favorite: !!row?.favorite,
      confirm: m.confirm,
      group: groupMenuItems('agy', { id: sid }).map((it) => ({ ...it, run: async () => { if ((await it.run()) && it.moves) refreshAgySessions(); } })),
      onFavorite: (v) => setAgyFavorite(sid, v),
      onRename: () => renameBlockSession(sid, row?.customTitle || relayTitle(row?.title || '') || m.title),
      onDelete: (sure) => {
        if (sure) { purgeAgySession(sid); return; }
        const next = { ...m, tok: ++blockMenuTok, confirm: true };
        if (blockMenu) blockMenuNext = next; else blockMenu = next;
      },
    });
  });

  async function openHiddenSheet() {
    await refreshHiddenSessions();
    agy.hiddenOpen = true;
  }

  function openAgySettings() {
    agy.drawerOpen = false;
    openSettings('ag-agy');
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside
  bind:this={asideEl}
  class="agy-sidebar"
  onclick={() => { if (menuSid) menuSid = ''; }}
>
  <div
    class="sb-top"
    use:baselineAlign={{ mark: (n) => n.querySelector('.sb-seat svg'), word: (n) => n.querySelector('.sb-wordmark'), foot: canExitToHome ? undefined : 152 / 180, over: canExitToHome ? 0.4 : 0, key: canExitToHome }}
  >
    {#if canExitToHome}
      <button
        type="button"
        class="sb-icon-btn sb-seat"
        onclick={() => { agy.drawerOpen = false; closePage('agy'); }}
        title={t('返回 Bridge 主页')}
        aria-label={t('返回 Bridge 主页')}
      >
        <AgyBridgeMark />
      </button>
    {:else}
      <span class="sb-seat sb-home-mark" aria-hidden="true">
        <svg viewBox="0 0 180 180" fill="currentColor"><path d={AGY_ARCH} /></svg>
      </span>
    {/if}
    <div class="sb-brand">
      <span class="sb-wordmark">Antigravity</span>
    </div>
    {#if wide && onCollapse}
      <button
        type="button"
        class="sb-icon-btn sb-toggle"
        onclick={onCollapse}
        title="{t('收起侧栏')}{mouseDnd ? ` (${KBD_SIDE})` : ''}"
        aria-label={t('收起侧栏')}
      >
        <svg class="sb-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.31 20.5q-.75 0-1.28-.53T3.5 18.69V5.31q0-.75.53-1.28T5.31 3.5h13.38q.75 0 1.28.53t.53 1.28v13.38q0 .75-.53 1.28t-1.28.53Zm0-1.5h13.38q.12 0 .21-.1t.1-.21V5.31q0-.12-.1-.21T18.69 5H5.31q-.12 0-.21.1T5 5.31v13.38q0 .12.1.21t.21.1Z" /><rect class="pane" x="5" y="5" width="4.4" height="14" rx=".3" opacity=".22" /><rect class="divl" x="9.4" y="5" width="1.5" height="14" /></svg>
      </button>
    {/if}
  </div>

  <div class="sb-act" class:on={searchOn}>
    <button
      type="button"
      class="sb-new"
      tabindex={searchOn ? -1 : 0}
      onclick={() => { newAgyChat({ entry: true }); agy.drawerOpen = false; }}
    >
      <svg class="sb-ico" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.add} /></svg>
      <span class="sb-new-lab">{t('新建对话')}</span>
      {#if mouseDnd}<kbd class="sb-kc" aria-hidden="true">{NEW_KBD}</kbd>{/if}
    </button>
    <button
      type="button"
      class="sb-sq"
      tabindex={searchOn ? -1 : 0}
      onclick={openSearch}
      title={t('搜索对话')}
      aria-label={t('搜索对话')}
    >
      <svg class="sb-ico" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.search} /></svg>
    </button>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sb-sf" class:has={!!query} onpointerdown={onSearchPointer}>
      <svg class="sb-ico sb-sf-ic" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.search} /></svg>
      <input
        bind:this={searchEl}
        type="text"
        value={query}
        tabindex={searchOn ? 0 : -1}
        oninput={(e) => { query = e.currentTarget.value; }}
        onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); } }}
        onblur={onSearchBlur}
        placeholder={t('搜索对话')}
        aria-label={t('搜索对话')}
      />
      <span class="sb-sf-tail">
        {#if mouseDnd && !query}<kbd class="sb-kc" aria-hidden="true">Esc</kbd>{/if}
        {#if query || !mouseDnd}
          <button type="button" class="search-clr" onpointerdown={(e) => e.preventDefault()} onclick={clearOrClose} aria-label={query ? t('清空') : t('关闭')}>
            <svg class="sb-ico" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.close} /></svg>
          </button>
        {/if}
      </span>
    </div>
  </div>

  <div class="sb-hl" class:on={scTop} aria-hidden="true"></div>

  <div class="sb-list" class:sc-t={scTop} class:sc-b={scBot} use:dragScrollGuard use:scrollEdges>
    {#snippet sessionRow(item, decor = null)}
      <SessionRow
        {item}
        gutter={!!decor}
        by={decor ? sessionMark('agy', item.sessionId)?.by || '' : ''}
        origin={originOf('agy', item.sessionId)}
        originTitle={originTitleOf(originOf('agy', item.sessionId))}
        isCurrent={agy.sessionId === item.sessionId}
        isLive={activeSet.has(item.sessionId) || (agy.sessionId === item.sessionId && agy.busy)}
        pending={agy.pendingSessions[item.sessionId] || ''}
        bgWait={bgSet.has(item.sessionId)}
        menuOpen={menuSid === item.sessionId}
        onToggleMenu={() => { menuSid = menuSid === item.sessionId ? '' : item.sessionId; }}
        onCloseMenu={() => { menuSid = ''; }}
      />
    {/snippet}

    {#if agy.loadingList && grouped.total === 0 && !hasQuery}
      <div class="sb-skel" aria-hidden="true">
        <i style="width:62%"></i><i style="width:80%"></i><i style="width:54%"></i><i style="width:72%"></i>
      </div>
    {:else if grouped.total === 0}
      {#if !(hasQuery && showBackground)}
        <div class="sb-empty" class:compact={showContent || showBackground}>{query ? t('没有匹配的对话') : t('暂无对话')}</div>
      {/if}
    {:else}
      <!-- 独立对话区（无工作空间归属）：顶层平铺 -->
      {#if grouped.standalone.length > 0 && !projDragging}
        <section class="sb-sec">
          <div class="sb-sec-bar">
            <button
              type="button"
              class="sb-sec-head"
              onclick={() => { chatsCollapsed = !chatsClosed; }}
              aria-expanded={!chatsClosed}
            >
              <span class="sec-title">{tc('侧栏分组', '对话')}</span>
              <span class="msr sec-chev" class:closed={chatsClosed}>expand_more</span>
            </button>
            <button
              type="button"
              class="sb-group-add"
              onclick={startNewChatStandalone}
              title={t('新建对话（无文件夹）')}
              aria-label={t('新建对话（无文件夹）')}
            >
              <span class="msr">add</span>
            </button>
          </div>
          <div class="sb-fold" class:expanded={!chatsClosed}>
            <div class="sb-fold-clip">
              <div class="sb-sec-body">
                {#each chatItems as item (item.sessionId)}
                  {@render sessionRow(item)}
                {/each}
                {#if grouped.standalone.length > chatItems.length && !hasQuery}
                  <button type="button" class="sb-peek" onclick={() => { chatsExpanded = true; }}>
                    {t('再显示 {n} 条', { n: grouped.standalone.length - chatItems.length })}
                  </button>
                {:else if chatsExpanded && grouped.standalone.length > CHAT_PEEK && !hasQuery}
                  <button type="button" class="sb-peek" onclick={() => { chatsExpanded = false; }}>
                    {t('收起')}
                  </button>
                {/if}
              </div>
            </div>
          </div>
        </section>
      {/if}

      <!-- 收藏区：顶层平铺 -->
      {#if grouped.favorites.length > 0 && !projDragging}
        <section class="sb-sec" class:divided={grouped.standalone.length > 0}>
          <div class="sb-sec-bar">
            <button
              type="button"
              class="sb-sec-head"
              onclick={() => { favCollapsed = !favClosed; }}
              aria-expanded={!favClosed}
            >
              <span class="sec-title">{t('收藏')}</span>
              <span class="msr sec-chev" class:closed={favClosed}>expand_more</span>
            </button>
          </div>
          <div class="sb-fold" class:expanded={!favClosed}>
            <div class="sb-fold-clip">
              <div class="sb-sec-body">
                {#each grouped.favorites as item (item.sessionId)}
                  {@render sessionRow(item)}
                {/each}
              </div>
            </div>
          </div>
        </section>
      {/if}

      {#snippet projectGroupBlock(pgrp, orderIdx)}
        {@const closed = isGroupCollapsed(pgrp)}
        {@const space = spaceFor(pgrp)}
        {@const vis = visibleRows(pgrp)}
        {@const restCount = vis ? vis.rest : 0}
        {@const totalCount = vis ? vis.total : flatItems(pgrp).length}
        {@const hasCurrent = groupHasCurrent(pgrp)}
        {@const canDragProj = !pgrp.unassigned && !!pgrp.path}
        {@const isLifted = canDragProj && liftedProjPath && sameDirPath(liftedProjPath, pgrp.path)}
        {@const decor = decorOfGroup(pgrp)}
        {@const dkey = decor ? decorKey(pgrp.path) : ''}
        <section
          class="sb-ws-group"
          class:open={!closed}
          class:has-cur={hasCurrent}
          class:decor={!!decor}
          class:collab={!!decor?.panel}
          class:space={!!space}
          class:entering={!!dkey && !!decorFx.entering[dkey]}
          class:leaving={!!dkey && !!decorFx.leaving[dkey]}
          class:flying={!!dkey && !!decorFx.flying[dkey]}
          data-decor-key={dkey || undefined}
          data-proj-path={canDragProj && orderIdx >= 0 ? pgrp.path : undefined}
          class:lifted={isLifted}
          class:ins={orderIdx >= 0 && insShown === orderIdx}
          class:ins-end={orderIdx >= 0 && orderIdx === visibleRealCount - 1 && insShown === visibleRealCount}
        >
          {#if decor?.panel}<span class="sb-box" aria-hidden="true"></span>{/if}
          <div class="sb-group-bar sb-ws-bar">
            <button
              type="button"
              class="sb-ws-head"
              class:draggable-proj={canDragProj}
              class:menu-target={wsMenu?.key === pgrp.key}
              draggable={mouseDnd && canDragProj}
              ondragstart={(ev) => onProjDragStart(ev, pgrp)}
              ondragend={onProjDragEnd}
              onpointerdown={(ev) => onProjPointerDown(ev, pgrp)}
              onpointermove={onProjPointerMove}
              onpointerup={onProjPointerUp}
              onpointercancel={onProjPointerUp}
              oncontextmenu={(ev) => onProjContextMenu(ev, pgrp)}
              onclick={() => toggleProjectGroup(pgrp)}
              title={pgrp.path || pgrp.name}
              aria-expanded={!closed}
            >
              <span class="ws-ico-slot" aria-hidden="true">
                <span class="msr ws-folder" class:open={!closed}>{closed ? 'folder' : 'folder_open'}</span>
              </span>
              <span class="ws-name" use:fadeOverflow>{pgrp.name}</span>
              {#if pgrp.pinned}
                <span class="gpin" title={t('已置顶')} aria-label={t('已置顶')}>
                  <AgyPinIcon filled size={12} />
                </span>
              {/if}
              {#if pgrp.parentHint}<span class="ghint" use:fadeOverflow>{pgrp.parentHint}</span>{/if}
              {#if closed && totalCount > 0 && !space}
                <span class="ws-count" aria-label={t('{n} 条对话', { n: totalCount })}>{totalCount}</span>
              {/if}
            </button>

            {#if decor}
              {@const dOpen = decorFor('agy', pgrp.path)?.open}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <span
                class="sb-duo"
                class:jumps={!!dOpen}
                role={dOpen ? 'button' : undefined}
                tabindex={dOpen ? 0 : undefined}
                aria-label={dOpen ? t('前往 Claude Code 中的此项目') : undefined}
                onclick={(e) => { if (!dOpen) return; e.stopPropagation(); closeCard(); openDuo(pgrp.path); }}
                onkeydown={(e) => { if (dOpen && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDuo(pgrp.path); } }}
                onpointerenter={(e) => { if (e.pointerType === 'mouse') cardHoverIn(e.currentTarget, pgrp.path); }}
                onpointerleave={(e) => { if (e.pointerType === 'mouse') cardHoverOut(); }}
                use:longPress={{ onTrigger: (ev) => onDuoHold(ev, pgrp) }}
              >
                <AgyPeerDuo peers={duoPeers(decor)} busy={decor.busy} size={20} cut={decor.panel ? 'var(--ag-box)' : 'var(--ag-side-bg)'} />
              </span>
            {/if}

            {#if space}
              <!-- 协作空间标识：收起时附带当前计数，点击展开 / 收起 -->
              <span class="sb-cbadge"><SpaceBadge agent="agy" {space} counts={closed} expanded={!closed} ontoggle={() => toggleProjectGroup(pgrp)} dark={agyIsDark()} /></span>
            {/if}

            {#if !pgrp.unassigned && (pgrp.path || pgrp.projectId) && !projDragging}
              <button
                type="button"
                class="sb-group-add"
                onclick={(ev) => startNewInGroup(pgrp, ev)}
                title={t('在此文件夹新建对话')}
                aria-label={t('在此文件夹新建对话')}
              >
                <span class="msr">add</span>
              </button>
            {/if}
          </div>

          {#if decor}
            <AgyDecorStatus status={decor.status || null} ctx={decorCtx(decor, pgrp)} />
          {/if}

          <div class="sb-fold" class:expanded={!closed}>
            <div class="sb-fold-clip">
              <div class="sb-ws-body">
                {#each vis.shown as it (it.key)}
                  {#if it.kind === 'group'}
                    <!-- 工作组块：锚点会话原位成块，其余本页成员收在块内 -->
                    <div class="sb-cgroup"><SideGroups agent="agy" gids={[it.gid]} selected={agy.sessionId || ''} dark={agyIsDark()} onopen={openBlockSession} onmenu={openBlockMenu} dnd={blockDnd} /></div>
                  {:else}
                    {@render sessionRow(it.row, decor)}
                  {/if}
                {/each}
                {#if restCount > 0 && !hasQuery}
                  <button type="button" class="sb-peek in-ws" onclick={() => { expandedProjects[pgrp.key] = true; }}>
                    {t('再显示 {n} 条', { n: restCount })}
                  </button>
                {:else if expandedProjects[pgrp.key] && vis.total > GROUP_PEEK && !hasQuery}
                  <button type="button" class="sb-peek in-ws" onclick={() => { expandedProjects[pgrp.key] = false; }}>
                    {t('收起')}
                  </button>
                {/if}
                {#if decor?.footer}
                  <AgyDecorFooter footer={decor.footer} ctx={decorCtx(decor, pgrp)} />
                {/if}
              </div>
            </div>
          </div>
        </section>
      {/snippet}

      {#if hasWorkspaces}
        <div class="sb-ws-section" class:divided={hasTopSections}>
          {#if !hasQuery}
            <div class="sb-sec-bar sb-ws-sec-bar">
              <span class="sb-sec-static">{t('工作空间')}</span>
            </div>
          {/if}

          {#if hasQuery}
            {#each grouped.byProject as pgrp (pgrp.key)}
              {@render projectGroupBlock(pgrp, -1)}
            {/each}
          {:else}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="sb-projs"
              class:reordering={projDragging}
              ondragover={onProjListDragOver}
              ondragleave={onProjListDragLeave}
              ondrop={onProjListDrop}
              use:dropZone={projListZone}
            >
              {#each grouped.primaryProjects as pgrp, pi (pgrp.key)}
                {@render projectGroupBlock(pgrp, pi)}
              {/each}

              {#if grouped.moreProjects.length > 0}
                {#if !projDragging}
                  <button
                    type="button"
                    class="sb-sec-head sb-more"
                    onclick={() => { moreProjectsOpen = !showMoreList; }}
                    aria-expanded={showMoreList}
                  >
                    <span class="sec-title">{t('其他文件夹')}</span>
                    <span class="ws-count">{grouped.moreProjects.length}</span>
                    <span class="msr sec-chev" class:closed={!showMoreList}>expand_more</span>
                  </button>
                {/if}
                <div class="sb-fold" class:expanded={showMoreList}>
                  <div class="sb-fold-clip">
                    <div class="sb-more-body">
                      {#each grouped.moreProjects as pgrp, mi (pgrp.key)}
                        {@render projectGroupBlock(pgrp, grouped.primaryProjects.length + mi)}
                      {/each}
                    </div>
                  </div>
                </div>
              {/if}
            </div>

            {#if !projDragging}
              {#each grouped.otherProjects as pgrp (pgrp.key)}
                {@render projectGroupBlock(pgrp, -1)}
              {/each}
            {/if}
          {/if}
        </div>
      {/if}
    {/if}

    {#if showBackground && !projDragging}
      <section class="sb-sec" class:divided={grouped.total > 0}>
        <div class="sb-sec-bar">
          <button
            type="button"
            class="sb-sec-head"
            onclick={() => { setBackgroundOpen(backgroundClosed); }}
            aria-expanded={!backgroundClosed}
          >
            <span class="sec-title">{t('后台')}</span>
            <span class="ws-count">{hasQuery ? backgroundRows.length : agy.backgroundCount}</span>
            <span class="msr sec-chev" class:closed={backgroundClosed}>expand_more</span>
          </button>
        </div>
        <div class="sb-fold" class:expanded={!backgroundClosed}>
          <div class="sb-fold-clip">
            <div class="sb-sec-body">
              {#each backgroundItems as item (item.sessionId)}
                {@render sessionRow(item)}
              {/each}
              {#if backgroundRows.length > backgroundItems.length}
                <button type="button" class="sb-peek" onclick={() => { backgroundExpanded = true; }}>
                  {t('再显示 {n} 条', { n: backgroundRows.length - backgroundItems.length })}
                </button>
              {:else if backgroundExpanded && backgroundRows.length > BACKGROUND_PEEK && !hasQuery}
                <button type="button" class="sb-peek" onclick={() => { backgroundExpanded = false; }}>
                  {t('收起')}
                </button>
              {/if}
            </div>
          </div>
        </div>
      </section>
    {/if}

    {#if showContent}
      <section class="sb-sec divided sb-content" aria-live="polite">
        <div class="sb-content-head">
          <span class="sec-title">{t('对话内容')}</span>
          {#if contentIndexing}
            <span class="ghint">{t('正在建立索引…')}</span>
          {:else if contentLoading}
            <span class="ghint">{t('搜索中…')}</span>
          {/if}
        </div>
        {#each contentHits as hit (hit.sessionId)}
          <button
            type="button"
            class="sb-hit"
            class:active={agy.sessionId === hit.sessionId}
            onclick={() => openContentHit(hit)}
            title={hit.cwd || hit.title}
          >
            <span class="hit-title" use:fadeOverflow>{hit.title || t('未命名对话')}</span>
            <span class="hit-snip">
              <span class="hit-role">{hit.role === 'user' ? t('你') : 'Antigravity'}</span>
              {#each highlightParts(hit.snippet, contentFor) as part, i (i)}
                {#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}
              {/each}
            </span>
          </button>
        {:else}
          {#if !contentLoading && !contentIndexing}
            <div class="sb-hit-empty">{t('对话内容中无匹配结果')}</div>
          {/if}
        {/each}
      </section>
    {/if}
  </div>

  <div class="sb-foot" class:edge={scBot}>
    {#if agy.hiddenCount > 0}
      <button type="button" class="sb-foot-btn" onclick={openHiddenSheet}>
        <span class="msr">visibility_off</span>
        <span>{t('已隐藏')}</span>
        <span class="hcount">{agy.hiddenCount}</span>
      </button>
    {/if}
    <button
      type="button"
      class="sb-foot-btn sb-set-row"
      class:full={agy.hiddenCount === 0}
      onclick={openAgySettings}
      title={t('Antigravity 设置')}
      aria-label={t('Antigravity 设置')}
    >
      <span class="msr4">tune</span>
      {#if agy.hiddenCount === 0}
        <span>{t('设置')}</span>
      {/if}
    </button>
  </div>

  {#if wsMenu}
    <AgyContextMenu
      point={wsMenu.point}
      anchorEl={wsMenu.anchorEl}
      pointerId={wsMenu.pointerId}
      title={wsMenu.pgrp.name}
      subtitle={wsMenuSub}
      headPeers={wsMenuDecor ? duoPeers(wsMenuDecor) : null}
      headBusy={wsMenuDecor?.busy || []}
      items={wsMenuItems}
      onClose={() => { wsMenu = null; }}
    />
  {/if}

  {#if blockMenu}
    {#key blockMenu.tok}
      <AgyContextMenu
        point={blockMenu.point}
        anchorEl={blockMenu.anchorEl}
        title={relayTitle(findSessionRow(agy, blockMenu.sessionId)?.title || '') || blockMenu.title}
        items={blockMenuItems}
        onClose={() => { blockMenu = blockMenuNext; blockMenuNext = null; }}
      />
    {/key}
  {/if}

  <AgyDecorCard projectIdOf={projectIdOfPath} />
</aside>

<style>
  .agy-sidebar {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--ag-side-bg);
    border-right: 1px solid var(--ag-divider);
    padding-top: var(--sat, 0px);
    padding-bottom: var(--sab, 0px);
    box-sizing: border-box;
    font-size: 13.5px;
    --ag-rail: rgba(255, 255, 255, 0.085);
    --ag-rail-cur: rgba(255, 255, 255, 0.16);
  }
  :global(.agy-root.light) .agy-sidebar {
    --ag-rail: rgba(32, 33, 36, 0.095);
    --ag-rail-cur: rgba(32, 33, 36, 0.18);
  }

  /* 顶部品牌与入口行：图标中心 x=26（触屏 28），文字起线 x=46（触屏 48） */
  .sb-top {
    height: var(--ag-top-h, 48px);
    flex: none;
    display: flex;
    align-items: center;
    padding: 0 10px;
  }
  .sb-brand {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    padding-left: 4px;
    user-select: none;
  }
  :global(html[data-wco="1"]) .sb-brand { -webkit-app-region: drag; }
  .sb-wordmark {
    font-size: 16.5px;
    font-weight: 500;
    letter-spacing: -0.012em;
    color: var(--ag-on);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-ico { display: block; width: 18px; height: 18px; flex: none; fill: currentColor; }

  .sb-icon-btn {
    position: relative;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--ag-on-dim);
    flex: none;
    outline: none;
    transition: color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-icon-btn::before,
  .sb-sq::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: var(--ag-on);
    opacity: 0;
    transition: opacity var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-icon-btn > :global(svg) { position: relative; }
  .sb-icon-btn:active::before { opacity: 0.1; }
  .sb-icon-btn:focus-visible,
  .sb-sq:focus-visible,
  .sb-new:focus-visible { box-shadow: 0 0 0 2px var(--ag-accent-bd); }
  @media (hover: hover) {
    .sb-icon-btn:hover { color: var(--ag-on); }
    .sb-icon-btn:hover::before { opacity: 0.06; }
    .sb-icon-btn:active::before { opacity: 0.1; }
  }
  .sb-home-mark {
    width: 32px;
    height: 32px;
    flex: none;
    display: grid;
    place-items: center;
    color: var(--ag-on);
  }
  .sb-home-mark svg {
    width: 18px;
    height: 18px;
    opacity: var(--ag-mark-o);
    -webkit-mask-image: linear-gradient(#000 40%, rgba(0, 0, 0, 0.22) 100%);
    mask-image: linear-gradient(#000 40%, rgba(0, 0, 0, 0.22) 100%);
  }
  .sb-toggle .pane { transform-box: fill-box; transform-origin: left center; transition: transform 220ms var(--ag-ease-std); }
  .sb-toggle .divl { transition: transform 220ms var(--ag-ease-std); }
  @media (hover: hover) {
    .sb-toggle:hover .pane { transform: scaleX(0.55); }
    .sb-toggle:hover .divl { transform: translateX(-2.4px); }
  }

  .sb-act {
    position: relative;
    flex: none;
    display: flex;
    gap: 6px;
    height: 38px;
    margin: 2px 8px 10px;
  }
  .sb-new {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 0 8px 0 9px;
    border-radius: 10px;
    color: var(--ag-on);
    font-size: 14px;
    font-weight: 500;
    text-align: left;
    outline: none;
    container-type: inline-size;
    transition: transform 160ms var(--ag-ease-std);
  }
  .sb-new::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    right: calc(-1 * var(--ext, 0px));
    border-radius: inherit;
    background: var(--ag-raised);
    box-shadow: inset 0 0 0 1px var(--ag-raised-ring), var(--ag-raised-sh);
    transition: background var(--ag-dur-micro) var(--ag-ease-std), box-shadow var(--ag-dur-micro) var(--ag-ease-std), right 300ms var(--ag-ease-std) 40ms;
  }
  .sb-new > * {
    position: relative;
    transition: opacity 180ms var(--ag-ease-decel) 200ms, translate 180ms var(--ag-ease-decel) 200ms;
  }
  .sb-new .sb-ico { color: var(--ag-on-sub); }
  .sb-new-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sb-new:active { transform: scale(0.985); }
  .sb-new:active::before { background: var(--ag-raised-press); }
  @media (hover: hover) {
    .sb-new:hover::before { background: var(--ag-raised-hover); box-shadow: inset 0 0 0 1px var(--ag-raised-ring-hover), var(--ag-raised-sh); }
    .sb-new:active::before { background: var(--ag-raised-press); }
  }
  .sb-kc {
    flex: none;
    box-sizing: border-box;
    height: 18px;
    display: inline-flex;
    align-items: center;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--ag-kc-bg);
    color: var(--ag-kc-on);
    font-family: inherit;
    font-size: 11px;
    font-weight: 500;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
  .sb-new .sb-kc { opacity: 0; translate: 3px 0; transition: opacity var(--ag-dur-micro) var(--ag-ease-std), translate var(--ag-dur-micro) var(--ag-ease-std); }
  .sb-new:hover .sb-kc,
  .sb-new:focus-visible .sb-kc { opacity: 1; translate: 0 0; }
  @container (width < 176px) { .sb-new .sb-kc { display: none; } }

  .sb-sq {
    position: relative;
    width: 38px;
    height: 38px;
    flex: none;
    border-radius: 10px;
    display: grid;
    place-items: center;
    color: var(--ag-on-dim);
    outline: none;
    transition: color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-sq .sb-ico { position: relative; transition: transform 160ms var(--ag-ease-std), opacity 0s linear 340ms; }
  .sb-sq:active::before { opacity: 0.1; }
  .sb-sq:active .sb-ico { transform: scale(0.88); }
  @media (hover: hover) {
    .sb-sq:hover { color: var(--ag-on); }
    .sb-sq:hover::before { opacity: 0.06; }
    .sb-sq:active::before { opacity: 0.1; }
  }

  .sb-sf { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
  .sb-sf-ic {
    position: absolute;
    top: 10px;
    left: calc(100% - 28px);
    color: var(--ag-on-dim);
    opacity: 0;
    transition: left 300ms var(--ag-ease-std) 40ms, opacity 0s linear 340ms, color var(--ag-dur-micro);
  }
  .sb-sf input {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 38px;
    right: 42px;
    width: auto;
    min-width: 0;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ag-on);
    font: inherit;
    font-size: 14px;
    opacity: 0;
    translate: 8px 0;
    transition: opacity 80ms var(--ag-ease-accel, cubic-bezier(0.3, 0, 1, 1)), translate 80ms var(--ag-ease-accel, cubic-bezier(0.3, 0, 1, 1));
  }
  .sb-sf input::placeholder { color: var(--ag-on-faint); }
  .sb-sf-tail {
    position: absolute;
    right: 8px;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    opacity: 0;
    transition: opacity 80ms var(--ag-ease-std);
  }
  .search-clr {
    width: 24px;
    height: 24px;
    margin-right: -3px;
    border-radius: 7px;
    display: grid;
    place-items: center;
    color: var(--ag-on-faint);
  }
  .search-clr:hover { background: var(--ag-hover); color: var(--ag-on); }
  .search-clr .sb-ico { width: 16px; height: 16px; }

  .sb-act.on .sb-sf { pointer-events: auto; cursor: text; }
  .sb-act.on .sb-new { --ext: 44px; pointer-events: none; }
  .sb-act.on .sb-new::before { transition: background var(--ag-dur-micro), box-shadow var(--ag-dur-micro), right 400ms var(--ag-ease-decel) 0s; }
  .sb-act.on:focus-within .sb-new::before { box-shadow: inset 0 0 0 1px var(--ag-raised-ring-hover), var(--ag-raised-sh); }
  .sb-act.on .sb-new > * { opacity: 0; translate: -6px 0; transition: opacity 70ms var(--ag-ease-std) 0s, translate 70ms var(--ag-ease-std) 0s; }
  .sb-act.on .sb-sf-ic { left: 9px; opacity: 1; transition: left 400ms var(--ag-ease-decel) 0s, opacity 0s linear 0s, color var(--ag-dur-micro); }
  .sb-act.on:focus-within .sb-sf-ic { color: var(--ag-on-sub); }
  .sb-act.on .sb-sf input { opacity: 1; translate: 0 0; transition: opacity 180ms var(--ag-ease-decel) 150ms, translate 220ms var(--ag-ease-decel) 150ms; }
  .sb-act.on .sb-sf-tail { opacity: 1; transition: opacity 160ms var(--ag-ease-decel) 240ms; }
  .sb-act.on .sb-sq { pointer-events: none; }
  .sb-act.on .sb-sq::before { opacity: 0 !important; }
  .sb-act.on .sb-sq .sb-ico { opacity: 0; transition: transform 160ms var(--ag-ease-std), opacity 0s linear 0s; }

  .sb-hl {
    flex: none;
    height: 1px;
    margin: -1px 8px 0;
    background: var(--ag-hairline);
    opacity: 0;
    position: relative;
    z-index: 1;
    transition: opacity 160ms var(--ag-ease-std);
  }
  .sb-hl.on { opacity: 1; }

  .sb-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: 2px 8px 14px;
    --agy-ft: 0px;
    --agy-fb: 0px;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--agy-ft), #000 calc(100% - var(--agy-fb)), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, #000 var(--agy-ft), #000 calc(100% - var(--agy-fb)), transparent 100%);
    transition: --agy-ft 160ms var(--ag-ease-std), --agy-fb 160ms var(--ag-ease-std);
  }
  .sb-list.sc-t { --agy-ft: 20px; }
  .sb-list.sc-b { --agy-fb: 20px; }
  @supports not (selector(::-webkit-scrollbar)) {
    .sb-list { scrollbar-width: thin; scrollbar-color: transparent transparent; }
    .sb-list:hover { scrollbar-color: var(--ag-sb-thumb) transparent; }
  }

  /* L1 系统大区标题：轻量索引标 + 段前发丝隔线，避免与真实文件夹同构 */
  .sb-sec { position: relative; margin-bottom: 4px; }
  .sb-sec.divided,
  .sb-ws-section.divided {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--ag-hairline);
  }
  .sb-sec-bar { display: flex; align-items: center; gap: 2px; margin-bottom: 2px; }
  .sb-ws-sec-bar { margin-bottom: 4px; }
  .sb-sec-head,
  .sb-sec-static {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 6px 0 10px;
    border-radius: 6px;
    color: var(--ag-on-faint);
    font-size: 11.5px;
    font-weight: 520;
    letter-spacing: 0.025em;
    text-align: left;
    user-select: none;
    transition: color var(--ag-dur-micro) var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-sec-head:hover { color: var(--ag-on-dim); background: var(--ag-hover); }
  .sec-title { overflow: hidden; white-space: nowrap; }
  .sec-chev {
    font-size: 15px;
    color: var(--ag-on-faint);
    opacity: 0.72;
    transition: transform var(--ag-dur-quick) var(--ag-ease-std);
    flex: none;
  }
  .sec-chev.closed { transform: rotate(-90deg); }
  .sb-sec-body { padding-bottom: 2px; }

  /* 单驱动 grid 折叠展开，收起后关闭 visibility 避免焦点落入隐藏条目 */
  .sb-fold {
    display: grid;
    grid-template-rows: 0fr;
    visibility: hidden;
    transition: grid-template-rows 220ms var(--ag-ease-std), visibility 0s linear 220ms;
  }
  .sb-fold.expanded {
    grid-template-rows: 1fr;
    visibility: visible;
    transition: grid-template-rows 240ms var(--ag-ease-decel), visibility 0s;
  }
  .sb-fold-clip { min-width: 0; min-height: 0; overflow: hidden; }
  /* 行菜单挂在行里：靠近这一组末尾的行，菜单会伸出组外，开着时不裁 */
  .sb-fold-clip:has(:global(.sb-menu)) { overflow: visible; }
  @media (prefers-reduced-motion: reduce) {
    .sb-fold, .sb-fold.expanded { transition: none; }
  }

  /* L2 工作空间块 */
  .sb-projs { position: relative; }
  .sb-projs.reordering .sb-ws-group { margin-bottom: 2px; }

  .sb-ws-group {
    position: relative;
    margin-bottom: 2px;
    transition: margin-bottom 220ms var(--ag-ease-std), opacity 0.14s;
  }
  /* 展开时拉出 12px 组间气口，收起时收紧为紧凑目录单 */
  .sb-ws-group.open { margin-bottom: 12px; }
  .sb-ws-group.open:last-child { margin-bottom: 4px; }
  .sb-ws-group.lifted { opacity: 0.35; }
  .sb-ws-group.ins::before,
  .sb-ws-group.ins-end::after {
    content: '';
    position: absolute;
    left: 6px;
    right: 6px;
    height: 2px;
    border-radius: 2px;
    background: var(--ag-accent);
    pointer-events: none;
    z-index: 4;
  }
  .sb-ws-group.ins::before { top: -1px; }
  .sb-ws-group.ins-end::after { bottom: -1px; }

  /* 共用文件夹底板 */
  .sb-ws-group.collab { margin: 10px 0; padding: 3px 0 4px; --ag-rail-cut: var(--ag-box); }
  .sb-ws-group.decor > :global(*:not(.sb-box)) { position: relative; }
  .sb-box {
    position: absolute;
    inset: 0 -3px;
    border-radius: 14px;
    background: var(--ag-box);
    box-shadow: inset 0 0 0 1px var(--ag-box-bd), var(--ag-box-sh);
    pointer-events: none;
  }
  .sb-duo { display: inline-flex; flex: none; margin: 0 3px 0 -6px; padding: 2px; border-radius: 999px; cursor: default; -webkit-touch-callout: none; user-select: none; outline: none; transition: background var(--ag-dur-micro) var(--ag-ease-std); }
  .sb-duo.jumps { cursor: pointer; }
  .sb-duo.jumps:hover { background: var(--ag-hover); }
  .sb-duo:focus-visible { box-shadow: 0 0 0 2px var(--ag-accent-bd); }
  .sb-ws-group.flying .sb-duo { visibility: hidden; }

  .sb-group-bar { display: flex; align-items: center; gap: 2px; }
  .sb-ws-head {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 11px;
    height: 34px;
    padding: 0 6px 0 9px;
    border-radius: 9px;
    color: color-mix(in srgb, var(--ag-on) 88%, transparent);
    font-size: 14px;
    font-weight: 560;
    letter-spacing: -0.008em;
    text-align: left;
    -webkit-touch-callout: none;
    user-select: none;
    transition: background var(--ag-dur-micro) var(--ag-ease-std), color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-ws-group.open > .sb-ws-bar .sb-ws-head,
  .sb-ws-group.has-cur > .sb-ws-bar .sb-ws-head { color: var(--ag-on); }
  .sb-ws-head:hover { color: var(--ag-on); background: var(--ag-hover); }
  .sb-ws-head.menu-target { color: var(--ag-on); background: var(--ag-active); }

  /* 文件夹图标槽居中于 x_in=18（总 x=26），与顶部标志和加号同轴 */
  .ws-ico-slot { width: 18px; height: 18px; flex: none; display: grid; place-items: center; }
  .ws-folder {
    font-size: 18px;
    color: var(--ag-on-dim);
    --ag-ico-fill: 0;
    transition: color var(--ag-dur-micro) var(--ag-ease-std), font-variation-settings 200ms var(--ag-ease-std);
  }
  .ws-folder.open { color: var(--ag-on-sub); }
  .sb-ws-group.has-cur > .sb-ws-bar .ws-folder,
  .sb-ws-head:hover .ws-folder { color: var(--ag-on); }

  .ws-name { overflow: hidden; white-space: nowrap; min-width: 0; }
  .gpin { flex: none; display: inline-flex; align-items: center; margin-left: -5px; color: var(--ag-on-faint); opacity: 0.85; }
  .ghint { flex: none; margin-left: -4px; color: var(--ag-on-faint); font-size: 12px; font-weight: 400; max-width: 40%; overflow: hidden; white-space: nowrap; }
  .ws-count { flex: none; margin-left: -4px; font-size: 11.5px; font-weight: 450; font-variant-numeric: tabular-nums; color: var(--ag-on-faint); }
  /* 分组标题的间距比工作空间行小，不能再往回收，否则数字贴着标题 */
  .sb-sec-head > .ws-count { margin-left: 2px; }

  /* L3 工作空间下属列表 + 1px 淡引导线 */
  .sb-ws-body { position: relative; padding: 2px 0 0; }
  .sb-ws-body::before {
    content: '';
    position: absolute;
    left: 18px;
    top: 4px;
    bottom: 6px;
    width: 1px;
    border-radius: 1px;
    background: var(--ag-rail);
    pointer-events: none;
    transition: background var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-ws-group.has-cur .sb-ws-body::before { background: var(--ag-rail-cur); }

  /* 行尾「＋」对齐列（中心离行尾 17）：桌面平时零宽不占位、悬停或聚焦滑出，触屏常显 */
  .sb-group-add {
    width: 24px;
    height: 24px;
    margin: 0 5px 0 -10px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ag-on-faint);
    opacity: 0;
    flex: none;
    transition: opacity var(--ag-dur-micro) var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-group-bar:hover .sb-group-add,
  .sb-sec-bar:hover .sb-group-add { opacity: 1; }
  .sb-group-add:hover { background: var(--ag-hover); color: var(--ag-on); }
  .sb-group-add .msr { font-size: 16px; }

  .sb-cbadge { flex: none; display: inline-flex; align-items: center; margin: 0 6px 0 -4px; }
  .sb-group-bar > .sb-cbadge:empty { display: none; }
  @media (hover: hover) {
    .sb-group-add {
      width: 0;
      margin: 0;
      overflow: hidden;
      pointer-events: none;
      transition: width .2s cubic-bezier(.3, .9, .3, 1), margin .2s cubic-bezier(.3, .9, .3, 1), opacity var(--ag-dur-micro) var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std);
    }
    .sb-group-bar:is(:hover, :has(:focus-visible)) > .sb-group-add,
    .sb-sec-bar:is(:hover, :has(:focus-visible)) > .sb-group-add {
      width: 24px;
      margin: 0 5px 0 -10px;
      pointer-events: auto;
    }
    .sb-group-bar:has(> .sb-group-add) > .sb-cbadge { margin-right: 8px; transition: margin-right .2s cubic-bezier(.3, .9, .3, 1); }
    .sb-group-bar:has(> .sb-group-add):is(:hover, :has(:focus-visible)) > .sb-cbadge { margin-right: 6px; }
  }
  @media (prefers-reduced-motion: reduce) { .sb-group-bar > .sb-cbadge, .sb-group-add { transition: none; } }

  .sb-cgroup { margin: 2px 0 2px 28px; }
  .sb-more { margin-top: 8px; width: 100%; }
  .sb-more-body { padding-top: 2px; }

  .sb-peek {
    display: block;
    width: 100%;
    height: 30px;
    padding: 0 10px;
    border-radius: 8px;
    text-align: left;
    font-size: 12.5px;
    color: var(--ag-on-faint);
  }
  .sb-peek.in-ws { width: calc(100% - 28px); margin-left: 28px; }
  .sb-peek:hover { background: var(--ag-hover); color: var(--ag-on-sub); }

  .sb-empty { padding: 28px 12px; text-align: center; color: var(--ag-on-faint); font-size: 13.5px; }
  .sb-empty.compact { padding: 12px 10px 4px; text-align: left; font-size: 13px; }

  .sb-content-head {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 6px 0 10px;
    color: var(--ag-on-faint);
    font-size: 11.5px;
    font-weight: 520;
  }
  .sb-hit {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: 7px 10px 8px;
    margin: 1px 0;
    border-radius: 8px;
    text-align: left;
    min-width: 0;
  }
  .sb-hit:hover { background: var(--ag-hover); }
  .sb-hit.active { background: var(--ag-active); }
  .hit-title { font-size: 13.5px; color: var(--ag-on-sub); overflow: hidden; white-space: nowrap; }
  .sb-hit.active .hit-title { color: var(--ag-on); }
  .hit-snip {
    font-size: 12.5px;
    line-height: 1.48;
    color: var(--ag-on-dim);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .hit-role { color: var(--ag-on-faint); margin-right: 6px; }
  .hit-snip mark { background: transparent; color: var(--ag-on); font-weight: 600; }
  .sb-hit-empty { padding: 6px 10px; font-size: 12.5px; color: var(--ag-on-faint); }

  .sb-skel { display: flex; flex-direction: column; gap: 14px; padding: 16px 10px; }
  .sb-skel i { display: block; height: 10px; border-radius: 5px; background: var(--ag-surface-2); animation: agy-skel 1.4s ease-in-out infinite; }
  @keyframes agy-skel { 50% { opacity: 0.45; } }

  .sb-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px 8px;
    position: relative;
  }
  .sb-foot::before {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    top: -1px;
    height: 1px;
    background: var(--ag-hairline);
    opacity: 0;
    transition: opacity 160ms var(--ag-ease-std);
  }
  .sb-foot.edge::before { opacity: 1; }
  .sb-foot-btn {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    height: 36px;
    padding: 0 10px;
    border-radius: 9px;
    color: var(--ag-on-dim);
    font-size: 13.5px;
  }
  .sb-foot-btn:hover { background: var(--ag-hover); color: var(--ag-on); }
  .sb-foot-btn .msr,
  .sb-foot-btn .msr4 { font-size: 19px; }
  .sb-set-row:not(.full) { width: 36px; padding: 0; justify-content: center; margin-left: auto; }
  .sb-set-row.full { flex: 1; }
  .hcount { font-family: var(--ag-mono); font-size: 11.5px; color: var(--ag-on-faint); }

  /* 触屏档（真实 pointer: coarse 与 .ag-touch 同步）：图标中心 x=28，文字 x=48，行高 42，底栏 44 */
  @media (pointer: coarse) {
    .sb-top { padding: 0 8px; }
    .sb-icon-btn, .sb-home-mark { width: 40px; height: 40px; border-radius: 10px; }
    .sb-icon-btn .sb-ico { width: 20px; height: 20px; }
    .sb-brand { padding-left: 0; }
    .sb-wordmark { font-size: 17.5px; }
    .sb-act { height: 42px; }
    .sb-sq { width: 42px; height: 42px; border-radius: 12px; }
    .sb-new { border-radius: 12px; padding-left: 11px; font-size: 15px; }
    .sb-act.on .sb-new { --ext: 48px; }
    .sb-sf-ic { top: 12px; left: calc(100% - 30px); }
    .sb-act.on .sb-sf-ic { left: 11px; }
    .sb-sf input { left: 40px; right: 40px; font-size: 15.5px; }

    .sb-sec-head, .sb-sec-static { height: 28px; font-size: 12.5px; }
    .sb-ws-head { height: 42px; padding: 0 6px 0 10px; gap: 10px; border-radius: 10px; font-size: 15.5px; }
    .ws-ico-slot { width: 20px; height: 20px; }
    .ws-folder { font-size: 20px; }
    .ws-count { font-size: 12.5px; }
    .sb-ws-body::before { left: 20px; }
    .sb-cgroup { margin-left: 30px; }
    .sb-peek { height: 38px; font-size: 13.5px; }
    .sb-peek.in-ws { width: calc(100% - 30px); margin-left: 30px; }
    .sb-group-add { width: 32px !important; height: 32px; margin: 0 2px 0 -4px !important; opacity: 0.78; pointer-events: auto !important; border-radius: 8px; }
    .sb-group-add .msr { font-size: 19px; }
    .sb-foot-btn { height: 44px; font-size: 14.5px; border-radius: 10px; }
    .sb-foot-btn .msr, .sb-foot-btn .msr4 { font-size: 21px; }
    .sb-set-row:not(.full) { width: 44px; }
  }

  :global(.agy-root.ag-touch) .sb-top { padding: 0 8px; }
  :global(.agy-root.ag-touch) .sb-icon-btn,
  :global(.agy-root.ag-touch) .sb-home-mark { width: 40px; height: 40px; border-radius: 10px; }
  :global(.agy-root.ag-touch) .sb-icon-btn .sb-ico { width: 20px; height: 20px; }
  :global(.agy-root.ag-touch) .sb-brand { padding-left: 0; }
  :global(.agy-root.ag-touch) .sb-wordmark { font-size: 17.5px; }
  :global(.agy-root.ag-touch) .sb-act { height: 42px; }
  :global(.agy-root.ag-touch) .sb-sq { width: 42px; height: 42px; border-radius: 12px; }
  :global(.agy-root.ag-touch) .sb-new { border-radius: 12px; padding-left: 11px; font-size: 15px; }
  :global(.agy-root.ag-touch) .sb-act.on .sb-new { --ext: 48px; }
  :global(.agy-root.ag-touch) .sb-sf-ic { top: 12px; left: calc(100% - 30px); }
  :global(.agy-root.ag-touch) .sb-act.on .sb-sf-ic { left: 11px; }
  :global(.agy-root.ag-touch) .sb-sf input { left: 40px; right: 40px; font-size: 15.5px; }

  :global(.agy-root.ag-touch) .sb-sec-head,
  :global(.agy-root.ag-touch) .sb-sec-static { height: 28px; font-size: 12.5px; }
  :global(.agy-root.ag-touch) .sb-ws-head { height: 42px; padding: 0 6px 0 10px; gap: 10px; border-radius: 10px; font-size: 15.5px; }
  :global(.agy-root.ag-touch) .ws-ico-slot { width: 20px; height: 20px; }
  :global(.agy-root.ag-touch) .ws-folder { font-size: 20px; }
  :global(.agy-root.ag-touch) .ws-count { font-size: 12.5px; }
  :global(.agy-root.ag-touch) .sb-ws-body::before { left: 20px; }
  :global(.agy-root.ag-touch) .sb-cgroup { margin-left: 30px; }
  :global(.agy-root.ag-touch) .sb-peek { height: 38px; font-size: 13.5px; }
  :global(.agy-root.ag-touch) .sb-peek.in-ws { width: calc(100% - 30px); margin-left: 30px; }
  :global(.agy-root.ag-touch) .sb-group-add { width: 32px !important; height: 32px; margin: 0 2px 0 -4px !important; opacity: 0.78; pointer-events: auto !important; border-radius: 8px; }
  :global(.agy-root.ag-touch) .sb-group-add .msr { font-size: 19px; }
  :global(.agy-root.ag-touch) .sb-foot-btn { height: 44px; font-size: 14.5px; border-radius: 10px; }
  :global(.agy-root.ag-touch) .sb-foot-btn .msr,
  :global(.agy-root.ag-touch) .sb-foot-btn .msr4 { font-size: 21px; }
  :global(.agy-root.ag-touch) .sb-set-row:not(.full) { width: 44px; }
</style>
