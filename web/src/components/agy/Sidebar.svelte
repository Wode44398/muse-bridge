<script>
  // 会话侧栏：收藏的会话在最上面一组；其余按工作空间文件夹分组、组内按时间倒序，每组默认展示最近 8 条，组头悬停可直接在该目录新建对话。
  // 工作空间组头支持拖动排序（鼠标 HTML5 拖拽 / 触屏长按拿起）与拖入输入栏直接引用文件夹；
  // 会话行支持拖入输入栏或另一条会话来引用对话；窄屏抽屉拖出右缘自动收起。
  // 搜索框：本地按标题 / 文件夹过滤立刻出；下面另有「对话内容」一段，防抖后到服务端按 agy 文字记录搜正文。
  // 底部仅在确有已隐藏会话时才显示恢复入口，保持界面克制干净。
  // 插件工作区外观（共用文件夹）：有外观的组整组收进底板，标题右端头像组（悬停 / 长按出共用卡）、标题下状态行、底部 footer、
  // 会话行首「谁开的」；文件夹菜单接插件项。画法在各自组件里，进场 / 退场 / 飞行编排在 lib/agy/decor-flight.svelte.js。
  // 全 agent 协作（第二批）：文件夹是协作空间时，文件夹行右侧出「和谁共用」（SpaceBadge，收起时带计数），工作组在侧栏里成块
  //（SideGroups）——一页问一次数据层怎么摆（planPage），每个文件夹先套摆法、再截前 8 条（块算一行）。内置协作空间的文件夹上
  // 不画旧插件的外观（内置优先）；不是协作空间的文件夹与原来逐字相同。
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
    openAgySession,
    renameAgySession,
  } from '../../lib/agy/store.svelte.js';
  import { groupSessionsByProjectAndTime, moveOrderPath, normCmpDir } from '../../lib/agy/logic.js';
  import { toggleAgyCollabSpace } from '../../lib/agy/workspace-actions.js';
  import { spaceSwitch } from '../../lib/collab/spaceSwitch.svelte.js';   // 文件夹菜单里的「设为 / 取消协作空间」（判断四个分页共用）
  import { collabFolders, collabPlansByKey, peekArranged, blockSessionMenu } from '../../lib/agy/session-groups.js';
  import { setAgyFavorite, purgeAgySession } from '../../lib/agy/session-manage.js';
  import { usePages, planPage, arrangeRows, groupOf, seedSource } from '../../lib/collab/pages.svelte.js';
  import SideGroups from '../collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../collab/inpage/SpaceBadge.svelte';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';   // 文件夹名 / 搜索结果标题放不下：右缘渐隐，不出省略号
  import { createReorderScroll } from '../../lib/sideReorderScroll.js';   // 拖项目块时保住列表滚动位置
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
  // 会话行首「谁开的」的标题：开它的是另一条 Antigravity 会话时从列表里取（改过名也跟着），取不到或是别家时用链接里记的父会话标题
  const originTitleOf = (o) => {
    if (!o) return '';
    const own = o.agent === 'agy' ? agy.sessions.find((s) => s.sessionId === o.sessionId)?.title || '' : '';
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
  // 「对话」区（不属于任何项目 / 文件夹的会话）：默认只露最近 CHAT_PEEK 条，同 Claude 侧栏的临时对话区
  let chatsCollapsed = $state(false);
  let chatsExpanded = $state(false);
  const CHAT_PEEK = 5;
  let wsMenu = $state(null);

  // —— 工作空间拖动排序 + 拖出抽屉引用文件夹 ——
  const mouseDnd = $derived(pointer.fine);
  let insAt = $state(-1);
  let touchProjPath = $state('');
  const projHold = makeHold();

  $effect(() => { if (!drag.on && touchProjPath) touchProjPath = ''; });

  // 窄屏抽屉：手指拎着会话或工作空间往右拖出抽屉边缘时自动收起抽屉，露出后方的输入框以便直接松手引用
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
      // 协作空间那一项此刻是哪一种（跟着协作总览变；这套功能没开、这个文件夹没有目录时为 null，不出这一项）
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

  // —— 插件工作区外观 ——
  $effect(() => {
    const list = decorOf('agy');
    trackDecor(list.flatMap((d) => d.items), workspaceUi.loaded.agy);
  });
  // 内置协作空间的文件夹上不画旧插件的外观（同一个文件夹上两套「和谁共用」只留内置的）；别的文件夹照旧
  const decorOfGroup = (pgrp) => (pgrp?.path && !spaceFor(pgrp) ? shownDecor(decorFor('agy', pgrp.path), pgrp.path) : null);
  const decorCtx = (decor, pgrp) => ({ plugin: decor.plugin, path: pgrp.path, agent: 'agy', projectId: pgrp.projectId || null });
  const wsMenuDecor = $derived(wsMenu ? decorOfGroup(wsMenu.pgrp) : null);
  const wsMenuSub = $derived.by(() => {
    if (!wsMenu) return '';
    const head = wsMenuDecor?.card?.title ? tr(wsMenuDecor.card.title) : '';
    return head ? `${head} · ${wsMenu.pgrp.path || ''}` : wsMenu.pgrp.path;
  });
  const projectIdOfPath = (p) => allRealProjects.find((g) => g.path && sameDirPath(g.path, p))?.projectId || null;
  // 点头像组：按插件给的去向走（openTarget 认 folder / session / action…）
  function openDuo(path) {
    const it = decorFor('agy', path);
    if (it?.open) openTarget(it.open, { plugin: it.plugin, path, agent: 'agy' });
  }
  function onDuoHold(ev, pgrp) {
    if (ev.via === 'contextmenu') { closeCard(); openGroupMenu({ x: ev.x, y: ev.y, el: ev.el }, pgrp); return; }
    cardPin(ev.el, pgrp.path);
  }

  // —— 左上角入口行：搜索展开 / 收回 ——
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
  // 系统返回：侧栏看得见时（常驻列，或手机抽屉拉开着），搜索、行菜单开着就各占一层——先退它们，再轮到收抽屉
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
  // 展开后点在这一整块上任何地方都只是把焦点放回输入框（清空键自己处理）
  function onSearchPointer(e) {
    if (!searchOn || e.target.closest('.search-clr') || e.target === searchEl) return;
    e.preventDefault();
    searchEl?.focus({ preventScroll: true });
  }
  // 空着失焦就收回；有字留着（继续看结果）
  function onSearchBlur() {
    setTimeout(() => { if (!query && document.activeElement !== searchEl) searchOn = false; }, 0);
  }

  // —— 列表滚动边缘：离开顶部出发丝线 + 上沿渐隐；下面还有内容时底栏上沿出线 + 下沿渐隐 ——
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

  // —— 对话内容（正文）搜索 ——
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
      // 服务端索引还在建：先给已有的，过一会儿自动再问一次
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
  // 说完了、后台还在跑的会话：正看着的那个以它自己的子代理树为准（更及时），其余看服务端报的名单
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
  // 拖项目块时组内会话全收起、列表变短：按被拖的那一块保住滚动位置，手抖松手不改顺序（lib/sideReorderScroll.js）
  const keepScroll = createReorderScroll(() => allRealProjects.map((g) => g.path).join('|'));
  $effect.pre(() => keepScroll.sync(projDragging));
  const visibleRealCount = $derived(grouped.primaryProjects.length + (showMoreList ? grouped.moreProjects.length : 0));

  function insIndexAt(listEl, y) {
    if (!listEl) return -1;
    const blocks = listEl.querySelectorAll('.sb-group[data-proj-path]');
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

  function onProjDragEnd() {
    endAgyMouseDrag();
    insAt = -1;
  }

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
    if (keepScroll.tremble(ev)) return;   // 手一抖拖起来又原地松手：不改顺序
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
    if (pgrp.projectId) {
      newAgyChat({ projectId: pgrp.projectId, cwd: pgrp.path || '' });
    } else if (pgrp.path) {
      newAgyChat({ projectId: '', cwd: pgrp.path });
    } else {
      newAgyChat();
    }
    agy.drawerOpen = false;
  }

  // —— 全 agent 协作：工作组在侧栏里成块 ——
  // 页内视图要有人在用才派生（数据层 usePages）；一页问一次摆法，交【全部】文件夹、每个文件夹的【全部】会话（约定 ①）。
  // 搜索时只留文件夹行的标识、不摆块（结果是逐条的会话）。功能没开、不是协作空间的文件夹，摆法是空的——行与原来逐字相同。
  onMount(() => usePages());
  // 会话列表自带的组信息（服务端给在组里的会话挂 collab）登记给数据层：组表没到 / 取失败时照它排块，第一帧就是块。
  // 在组件脚本里直接登记（不等 onMount：那要等第一帧画完），卸载时注销
  const offSeed = seedSource('agy', () => agy.sessions, (s) => s && s.sessionId);
  onDestroy(offSeed);
  const collabPlans = $derived(collabPlansByKey(grouped.byProject, planPage('agy', collabFolders(grouped.byProject), { current: agy.sessionId || '' }), { blocks: !hasQuery }));
  const planFor = (pgrp) => collabPlans.get(pgrp.key) || null;
  // 本页有没有文件夹落在协作空间里：没有就不去问「这条会话在哪个组」——问了要读页内视图，侧栏会随每次总线事件整棵重算
  const collabAny = $derived([...collabPlans.values()].some((p) => p && p.space));
  function spaceFor(pgrp) { return planFor(pgrp)?.space || null; }

  // 先套摆法（锚点那条换成块、其余组员摘掉、活动但本页没有会话的组排最前），再截前 8 条：块算一行；
  // 当前打开的会话落在截掉的那段里时补在末尾（它在某个块里就补那个块）
  function visibleRows(pgrp) {
    const all = arrangeRows(planFor(pgrp), flatItems(pgrp), (s) => s.sessionId);
    if (hasQuery) return { shown: all, rest: 0, total: all.length };
    const cur = agy.sessionId || '';
    const gid = cur && collabAny ? groupOf('agy', cur)?.id || '' : '';
    return { ...peekArranged(all, { limit: GROUP_PEEK, expanded: !!expandedProjects[pgrp.key], currentId: cur, currentGid: gid }), total: all.length };
  }

  // 块里本页这一家的会话：点了走原来的打开函数；长按 / 右键出会话行「…」里除「隐藏对话」之外的几项（块照组的真实成员画、
  // 不受本页隐藏影响，块里不给隐藏；块里没有行可以就地改名，改名弹改名框）
  const openBlockSession = (id) => openAgySession(id);
  let blockMenu = $state(null);
  let blockMenuTok = 0;
  let blockMenuNext = null;   // 删除点了第一次：这张收起之后接着开的那张（「确认删除」）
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
  // 块里本页的会话也能拖去引用（同 SessionRow：鼠标 HTML5 拖拽 / 手指长按拿起，原地松手 = 块里那张菜单），
  // 别的会话（任何一家）拖到它上面松手 = 切过去并引用进它；块里别家的行只当拖源（foreignRowDnd）
  let blockLift = $state('');      // 手指拎着的块内会话 id
  let blockOver = $state('');      // 鼠标拖着别的会话、正停在它上面的块内会话 id
  const blockHold = makeHold();
  $effect(() => { if (!drag.on && blockLift) blockLift = ''; });
  async function quoteIntoBlock(sid, ref) {
    if (sid !== agy.sessionId) await openAgySession(sid);
    quoteRefIntoAgy(ref);
  }
  function blockDnd(target) {
    // 别家（Claude / Codex / dimensio）的成员行：拖进本页输入栏或本页会话行 = 引用；GroupBlock 给的 sessionId 不是 Antigravity 的会话
    if (target && !target.mine) return foreignRowDnd(target, { mouse: mouseDnd });
    const sid = target?.sessionId;
    if (!sid) return null;
    const row = agy.sessions.find((s) => s.sessionId === sid) || null;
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
        // 跨家载荷：别的分页（含别的窗口）的输入栏也认得出这是 Antigravity 的一条会话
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
    const row = agy.sessions.find((s) => s.sessionId === sid) || null;
    return blockSessionMenu({
      favorite: !!row?.favorite,
      confirm: m.confirm,
      onFavorite: (v) => setAgyFavorite(sid, v),
      onRename: () => renameBlockSession(sid, row?.customTitle || relayTitle(row?.title || '') || m.title),
      // 删除点两次：第一次在原处再开一张，那一项变成「确认删除」
      // 菜单先收起再执行这一项；不演动效时收起是同步的（这时 blockMenu 已经空了，直接开）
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
<aside bind:this={asideEl} class="agy-sidebar" onclick={() => { if (menuSid) menuSid = ''; }}>
  <!-- 左上角（设计稿 bridge前端设计/agy-sidebar-head-demo）：图标列一个座位——从主页进来是回 bridge 主页的月桥键，agy 自己是首页时放官方单色拱形标；
       座位上的标整枚站在字标基线上（baselineAlign 量出来写 translate）。右端收起钮，悬停时图标里的侧栏先收窄一下 -->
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
        title="{t('收起侧栏')}{pointer.fine ? ` (${KBD_SIDE})` : ''}"
        aria-label={t('收起侧栏')}
      >
        <svg class="sb-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.31 20.5q-.75 0-1.28-.53T3.5 18.69V5.31q0-.75.53-1.28T5.31 3.5h13.38q.75 0 1.28.53t.53 1.28v13.38q0 .75-.53 1.28t-1.28.53Zm0-1.5h13.38q.12 0 .21-.1t.1-.21V5.31q0-.12-.1-.21T18.69 5H5.31q-.12 0-.21.1T5 5.31v13.38q0 .12.1.21t.21.1Z" /><rect class="pane" x="5" y="5" width="4.4" height="14" rx=".3" opacity=".22" /><rect class="divl" x="9.4" y="5" width="1.5" height="14" /></svg>
      </button>
    {/if}
  </div>

  <!-- 入口行：浮起的「新建对话」+ 右边一枚放大镜。点开搜索时「新建对话」那块底面向右长、吞掉放大镜那一格变成输入框，
       放大镜反向滑到左端落在「+」的位置；全程只有这一块底面。Esc 清空并收回，中途反向从当前位置接着走 -->
  <div class="sb-act" class:on={searchOn}>
    <button
      type="button"
      class="sb-new"
      tabindex={searchOn ? -1 : 0}
      onclick={() => { newAgyChat({ entry: true }); agy.drawerOpen = false; }}
    >
      <svg class="sb-ico" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.add} /></svg>
      <span class="sb-new-lab">{t('新建对话')}</span>
      {#if pointer.fine}<kbd class="sb-kc" aria-hidden="true">{NEW_KBD}</kbd>{/if}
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
        {#if pointer.fine && !query}<kbd class="sb-kc" aria-hidden="true">Esc</kbd>{/if}
        {#if query || !pointer.fine}
          <button type="button" class="search-clr" onpointerdown={(e) => e.preventDefault()} onclick={clearOrClose} aria-label={query ? t('清空') : t('关闭')}>
            <svg class="sb-ico" viewBox="0 -960 960 960" aria-hidden="true"><path d={SIDE_ICON.close} /></svg>
          </button>
        {/if}
      </span>
    </div>
  </div>
  <!-- 列表一离开顶部才出现的发丝线（底部同理，在 .sb-foot 上沿） -->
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
      <div class="sb-empty" class:compact={showContent}>{query ? t('没有匹配的对话') : t('暂无对话')}</div>
    {:else}
      <!-- 对话区：不属于任何项目 / 文件夹的会话（官方客户端的「会话」区），平铺、最近的在上；在文件夹组之外单算 -->
      {#if grouped.standalone.length > 0 && !projDragging}
        <section class="sb-group">
          <div class="sb-group-bar">
            <button
              type="button"
              class="sb-group-head"
              onclick={() => { chatsCollapsed = !chatsClosed; }}
              aria-expanded={!chatsClosed}
            >
              <span class="msr gchev" class:closed={chatsClosed}>expand_more</span>
              <span class="gname">{tc('侧栏分组', '对话')}</span>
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
          {#if !chatsClosed}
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
          {/if}
        </section>
      {/if}

      {#if grouped.favorites.length > 0 && !projDragging}
        <section class="sb-group">
          <div class="sb-group-bar">
            <button
              type="button"
              class="sb-group-head"
              onclick={() => { favCollapsed = !favCollapsed; }}
              aria-expanded={!favClosed}
            >
              <span class="msr gchev" class:closed={favClosed}>expand_more</span>
              <span class="gname">{t('收藏')}</span>
            </button>
          </div>
          {#if !favClosed}
            {#each grouped.favorites as item (item.sessionId)}
              {@render sessionRow(item)}
            {/each}
          {/if}
        </section>
      {/if}

      {#snippet projectGroupBlock(pgrp, orderIdx)}
        {@const closed = isGroupCollapsed(pgrp)}
        {@const space = spaceFor(pgrp)}
        {@const vis = closed ? null : visibleRows(pgrp)}
        {@const restCount = vis ? vis.rest : 0}
        {@const canDragProj = !pgrp.unassigned && !!pgrp.path}
        {@const isLifted = canDragProj && liftedProjPath && sameDirPath(liftedProjPath, pgrp.path)}
        {@const decor = decorOfGroup(pgrp)}
        {@const dkey = decor ? decorKey(pgrp.path) : ''}
        <section
          class="sb-group"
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
          <div class="sb-group-bar">
            <button
              type="button"
              class="sb-group-head"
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
              <span class="msr gchev" class:closed>expand_more</span>
              <span class="gname" use:fadeOverflow>{pgrp.name}</span>
              {#if pgrp.pinned}
                <span class="gpin" title={t('已置顶')} aria-label={t('已置顶')}>
                  <AgyPinIcon filled size={11} />
                </span>
              {/if}
              {#if pgrp.parentHint}<span class="ghint" use:fadeOverflow>{pgrp.parentHint}</span>{/if}
            </button>
            {#if decor}
              {@const dOpen = decorFor('agy', pgrp.path)?.open}
              <!-- 点一下去哪由插件定（外观条目的 open，如 { folder } = 到 Claude 的这个项目）；没给就不跳。悬停出共用卡、长按 / 右键照旧；点文件夹名仍是展开收起 -->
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
              <!-- 协作空间：和谁共用；文件夹收起时再带此刻的计数（不是协作空间时这里什么都没有） -->
              <!-- 点这些标志 = 展开 / 收起；桌面上行尾的「＋」平时不占位、悬停才把标志往左挤，手机上这一行不出箭头（维护者 12-10） -->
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

          {#if !closed}
            {#each vis.shown as it (it.key)}
              {#if it.kind === 'group'}
                <!-- 工作组块：锚点那条会话原位换成块（键不变），本页其余组员收在块里 -->
                <div class="sb-cgroup"><SideGroups agent="agy" gids={[it.gid]} selected={agy.sessionId || ''} dark={agyIsDark()} onopen={openBlockSession} onmenu={openBlockMenu} dnd={blockDnd} /></div>
              {:else}
                {@render sessionRow(it.row, decor)}
              {/if}
            {/each}
            {#if restCount > 0 && !hasQuery}
              <button type="button" class="sb-peek" onclick={() => { expandedProjects[pgrp.key] = true; }}>
                {t('再显示 {n} 条', { n: restCount })}
              </button>
            {:else if expandedProjects[pgrp.key] && vis.total > GROUP_PEEK && !hasQuery}
              <button type="button" class="sb-peek" onclick={() => { expandedProjects[pgrp.key] = false; }}>
                {t('收起')}
              </button>
            {/if}
            {#if decor?.footer}
              <AgyDecorFooter footer={decor.footer} ctx={decorCtx(decor, pgrp)} />
            {/if}
          {/if}
        </section>
      {/snippet}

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
                class="sb-group-head sb-more"
                onclick={() => { moreProjectsOpen = !showMoreList; }}
                aria-expanded={showMoreList}
              >
                <span class="msr gchev" class:closed={!showMoreList}>expand_more</span>
                <span class="gname">{t('其他文件夹')}</span>
                <span class="ghint">{grouped.moreProjects.length}</span>
              </button>
            {/if}
            {#if showMoreList}
              <div class="sb-more-body">
                {#each grouped.moreProjects as pgrp, mi (pgrp.key)}
                  {@render projectGroupBlock(pgrp, grouped.primaryProjects.length + mi)}
                {/each}
              </div>
            {/if}
          {/if}
        </div>

        {#if !projDragging}
          {#each grouped.otherProjects as pgrp (pgrp.key)}
            {@render projectGroupBlock(pgrp, -1)}
          {/each}
        {/if}
      {/if}
    {/if}

    {#if showContent}
      <section class="sb-group sb-content" aria-live="polite">
        <div class="sb-content-head">
          <span class="gname">{t('对话内容')}</span>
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
        title={relayTitle(agy.sessions.find((s) => s.sessionId === blockMenu.sessionId)?.title || '') || blockMenu.title}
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
  }

  /* —— 左上角（设计稿 bridge前端设计/agy-sidebar-head-demo）——
     竖线：座位、「+」、搜索态放大镜三枚图标中心都在 x = 26（触屏 28），收起钮与放大镜在 W − 26；文字起点 x = 46（触屏 48）。
     图标统一 18px，官方 Material Symbols Rounded 300 的 SVG 原件；座位上的月桥 26px（AgyBridgeMark）。 */
  .sb-top {
    height: var(--ag-top-h, 44px);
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
  :global(html[data-wco="1"]) .sb-brand {
    -webkit-app-region: drag;
  }
  .sb-wordmark {
    font-size: 16px;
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
  /* agy 自己是首页时的座位：官方 homeMark——单色拱形标 18px、半透明、自上而下淡出 */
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
  /* 收起钮：悬停时图标里的侧栏先收窄一下，预告点下去会怎样 */
  .sb-toggle .pane { transform-box: fill-box; transform-origin: left center; transition: transform 220ms var(--ag-ease-std); }
  .sb-toggle .divl { transition: transform 220ms var(--ag-ease-std); }
  @media (hover: hover) {
    .sb-toggle:hover .pane { transform: scaleX(0.55); }
    .sb-toggle:hover .divl { transform: translateX(-2.4px); }
  }

  /* 入口行 */
  .sb-act {
    position: relative;
    flex: none;
    display: flex;
    gap: 6px;
    height: 36px;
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
    font-size: 13.5px;
    font-weight: 500;
    text-align: left;
    outline: none;
    container-type: inline-size;
    transition: transform 160ms var(--ag-ease-std);
  }
  /* 底面：搜索时就是它向右长、吞掉放大镜那一格（--ext），全程只有这一块材质 */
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
  /* 官方 keycap：18px 高药丸、正文色 9% 底、11px、等宽数字；新建上的只在悬停 / 键盘聚焦时浮出，按钮太窄不出 */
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
    width: 36px;
    height: 36px;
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

  /* 搜索浮层：只有放大镜、输入框、尾巴，没有自己的底（底面是 .sb-new 那一块） */
  .sb-sf { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
  .sb-sf-ic {
    position: absolute;
    top: 9px;
    left: calc(100% - 27px);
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
    font-size: 13.5px;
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
  .sb-act.on .sb-new { --ext: 42px; pointer-events: none; }
  .sb-act.on .sb-new::before { transition: background var(--ag-dur-micro), box-shadow var(--ag-dur-micro), right 400ms var(--ag-ease-decel) 0s; }
  .sb-act.on:focus-within .sb-new::before { box-shadow: inset 0 0 0 1px var(--ag-raised-ring-hover), var(--ag-raised-sh); }
  /* 字样退场要前段就快（70ms 标准曲线），否则放大镜滑过时会叠字 */
  .sb-act.on .sb-new > * { opacity: 0; translate: -6px 0; transition: opacity 70ms var(--ag-ease-std) 0s, translate 70ms var(--ag-ease-std) 0s; }
  .sb-act.on .sb-sf-ic { left: 9px; opacity: 1; transition: left 400ms var(--ag-ease-decel) 0s, opacity 0s linear 0s, color var(--ag-dur-micro); }
  .sb-act.on:focus-within .sb-sf-ic { color: var(--ag-on-sub); }
  .sb-act.on .sb-sf input { opacity: 1; translate: 0 0; transition: opacity 180ms var(--ag-ease-decel) 150ms, translate 220ms var(--ag-ease-decel) 150ms; }
  .sb-act.on .sb-sf-tail { opacity: 1; transition: opacity 160ms var(--ag-ease-decel) 240ms; }
  .sb-act.on .sb-sq { pointer-events: none; }
  .sb-act.on .sb-sq::before { opacity: 0 !important; }
  .sb-act.on .sb-sq .sb-ico { opacity: 0; transition: transform 160ms var(--ag-ease-std), opacity 0s linear 0s; }

  /* 触屏档：钮 40、竖线挪到 28 / W − 28、文字列 48 */
  @media (pointer: coarse) {
    .sb-top { padding: 0 8px; }
    .sb-icon-btn, .sb-home-mark { width: 40px; height: 40px; border-radius: 10px; }
    .sb-icon-btn .sb-ico { width: 20px; height: 20px; }
    .sb-brand { padding-left: 0; }
    .sb-act { height: 40px; }
    .sb-sq { width: 40px; height: 40px; border-radius: 12px; }
    .sb-new { border-radius: 12px; padding-left: 11px; font-size: 14.5px; }
    .sb-act.on .sb-new { --ext: 46px; }
    .sb-sf-ic { top: 11px; left: calc(100% - 29px); }
    .sb-act.on .sb-sf-ic { left: 11px; }
    .sb-sf input { left: 40px; right: 40px; font-size: 15px; }
  }

  /* 滚动边缘 */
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
    padding: 0 8px 12px;
    --agy-ft: 0px;
    --agy-fb: 0px;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--agy-ft), #000 calc(100% - var(--agy-fb)), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, #000 var(--agy-ft), #000 calc(100% - var(--agy-fb)), transparent 100%);
    transition: --agy-ft 160ms var(--ag-ease-std), --agy-fb 160ms var(--ag-ease-std);
  }
  .sb-list.sc-t { --agy-ft: 20px; }
  .sb-list.sc-b { --agy-fb: 20px; }
  @supports not (selector(::-webkit-scrollbar)) {
    .sb-list {
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
    }
    .sb-list:hover {
      scrollbar-color: var(--ag-sb-thumb) transparent;
    }
  }

  .sb-projs {
    position: relative;
  }
  .sb-projs.reordering .sb-group {
    margin-bottom: 2px;
  }
  .sb-group {
    position: relative;
    margin-bottom: 6px;
    transition: opacity 0.14s;
  }
  .sb-group.lifted {
    opacity: 0.35;
  }
  /* 工作空间拖动排序的插入线 */
  .sb-group.ins::before,
  .sb-group.ins-end::after {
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
  .sb-group.ins::before { top: -1px; }
  .sb-group.ins-end::after { bottom: -1px; }

  /* 共用文件夹：整组收进一块圆角底板（比侧栏底色亮一档 + 发丝边），左右各探出 3px；其余文件夹仍平铺 */
  .sb-group.collab { margin: 10px 0; padding: 3px 0 4px; }
  .sb-group.decor > :global(*:not(.sb-box)) { position: relative; }
  .sb-box {
    position: absolute;
    inset: 0 -3px;
    border-radius: 14px;
    background: var(--ag-box);
    box-shadow: inset 0 0 0 1px var(--ag-box-bd), var(--ag-box-sh);
    pointer-events: none;
  }
  .sb-group.collab > .sb-group-bar { margin-top: 0; }
  .sb-group.decor .sb-group-head { color: var(--ag-on-sub); }
  .sb-group.decor .sb-group-head:hover { color: var(--ag-on); }
  .sb-duo { display: inline-flex; flex: none; margin: 0 3px 0 -6px; padding: 2px; border-radius: 999px; cursor: default; -webkit-touch-callout: none; user-select: none; outline: none; transition: background var(--ag-dur-micro) var(--ag-ease-std); }
  .sb-duo.jumps { cursor: pointer; }
  .sb-duo.jumps:hover { background: var(--ag-hover); }
  .sb-duo:focus-visible { box-shadow: 0 0 0 2px var(--ag-accent-bd); }
  .sb-group.flying .sb-duo { visibility: hidden; }
  .sb-group.decor .sb-peek { padding-left: 26px; }

  .sb-group-bar {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 6px;
  }
  .sb-projs.reordering .sb-group-bar {
    margin-top: 2px;
  }
  .sb-group-head {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 6px;
    border-radius: 7px;
    color: var(--ag-on-dim);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    -webkit-touch-callout: none;
    user-select: none;
    transition: transform 160ms var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std), color var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-group-head:hover { color: var(--ag-on-sub); background: var(--ag-hover); }
  .sb-group-head.menu-target { color: var(--ag-on); background: var(--ag-active); }
  .gpin {
    flex: none;
    display: inline-flex;
    align-items: center;
    color: var(--ag-on-faint);
    opacity: 0.85;
  }
  /* 文件夹名与它的上级提示：放不下时右缘渐隐（lib/fadeOverflow.js），不出省略号 */
  .gname {
    overflow: hidden;
    white-space: nowrap;
    min-width: 0;
  }
  .ghint {
    flex: none;
    color: var(--ag-on-faint);
    font-weight: 400;
    max-width: 45%;
    overflow: hidden;
    white-space: nowrap;
  }
  .gchev {
    font-size: 16px;
    color: var(--ag-on-faint);
    transition: transform var(--ag-dur-quick) var(--ag-ease-std);
    flex: none;
  }
  .gchev.closed { transform: rotate(-90deg); }
  /* 文件夹行的「＋」：露着时中心落在离行尾 17 那一列（同会话行的 ⋯），名字 / 标志停在它的笔画前 4px（「＋」笔画左缘离行尾 21，
     往回收 12 抵掉名字那颗按钮的右内边距 6 与行间距 2）。
     桌面上平时不占位（零宽）、悬停 / 键盘聚焦时长出来把名字和标志往左挤（原来只有协作空间的行这样，别的行平时也空着一格隐形的「＋」，
     名字离行尾 32）；触屏常显（维护者 12-11） */
  .sb-group-add {
    width: 24px;
    height: 24px;
    margin: 0 5px 0 -12px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ag-on-faint);
    opacity: 0;
    flex: none;
    transition: opacity var(--ag-dur-micro) var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std);
  }
  .sb-group-bar:hover .sb-group-add { opacity: 1; }
  @media (pointer: coarse) {
    .sb-group-add { opacity: 0.72; }
  }
  .sb-group-add:hover { background: var(--ag-hover); color: var(--ag-on); }
  .sb-group-add .msr { font-size: 16px; }
  /* 协作空间的文件夹行：「和谁共用」紧跟名字（离名字 4px），后面贴着「＋」（「＋」露着时离它的笔画 4px；
     桌面上「＋」收起时标志最后一枚的中心落在离行尾 16.5） */
  .sb-cbadge { flex: none; display: inline-flex; align-items: center; margin: 0 6px 0 -4px; }
  .sb-group-bar > .sb-cbadge:empty { display: none; }
  @media (hover: hover) {
    .sb-group-add { width: 0; margin: 0; overflow: hidden; pointer-events: none;
      transition: width .2s cubic-bezier(.3, .9, .3, 1), margin .2s cubic-bezier(.3, .9, .3, 1), opacity var(--ag-dur-micro) var(--ag-ease-std), background var(--ag-dur-micro) var(--ag-ease-std); }
    .sb-group-bar:is(:hover, :has(:focus-visible)) > .sb-group-add { width: 24px; margin: 0 5px 0 -12px; pointer-events: auto; }
    .sb-group-bar:has(> .sb-group-add) > .sb-cbadge { margin-right: 8px; transition: margin-right .2s cubic-bezier(.3, .9, .3, 1); }
    .sb-group-bar:has(> .sb-group-add):is(:hover, :has(:focus-visible)) > .sb-cbadge { margin-right: 6px; }
  }
  @media (hover: none) {
    /* 触屏：协作空间的文件夹不出展开箭头（点标志展开），箭头那一格留着，名字和别的文件夹对齐；「＋」照常 */
    .sb-group.space > .sb-group-bar:has(:global(.co-sb)) .gchev { visibility: hidden; }
  }
  @media (prefers-reduced-motion: reduce) { .sb-group-bar > .sb-cbadge, .sb-group-add { transition: none; } }
  /* 工作组块：和会话行同一列（行有 1px 的上下间距） */
  .sb-cgroup { margin: 1px 0; }
  .sb-more { margin-top: 10px; width: 100%; }

  .sb-peek {
    display: block;
    width: 100%;
    height: 28px;
    padding: 0 10px 0 22px;
    border-radius: 8px;
    text-align: left;
    font-size: 12px;
    color: var(--ag-on-faint);
  }
  .sb-peek:hover { background: var(--ag-hover); color: var(--ag-on-sub); }

  .sb-empty {
    padding: 28px 12px;
    text-align: center;
    color: var(--ag-on-faint);
    font-size: 13px;
  }
  .sb-empty.compact { padding: 12px 10px 4px; text-align: left; font-size: 12.5px; }

  /* 对话内容（正文命中）：标题一行 + 片段两行，命中词只加粗不上色 */
  .sb-content { margin-top: 10px; }
  .sb-content-head {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 6px 0 10px;
    color: var(--ag-on-dim);
    font-size: 12px;
    font-weight: 500;
  }
  .sb-hit {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: 6px 10px 7px;
    margin: 1px 0;
    border-radius: 8px;
    text-align: left;
    min-width: 0;
  }
  .sb-hit:hover { background: var(--ag-hover); }
  .sb-hit.active { background: var(--ag-active); }
  .hit-title {
    font-size: 13px;
    color: var(--ag-on-sub);
    overflow: hidden;
    white-space: nowrap;
  }
  .sb-hit.active .hit-title { color: var(--ag-on); }
  .hit-snip {
    font-size: 12px;
    line-height: 1.45;
    color: var(--ag-on-dim);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .hit-role {
    color: var(--ag-on-faint);
    margin-right: 6px;
  }
  .hit-snip mark {
    background: transparent;
    color: var(--ag-on);
    font-weight: 600;
  }
  .sb-hit-empty {
    padding: 6px 10px;
    font-size: 12px;
    color: var(--ag-on-faint);
  }
  .sb-skel {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px 10px;
  }
  .sb-skel i {
    display: block;
    height: 10px;
    border-radius: 5px;
    background: var(--ag-surface-2);
    animation: agy-skel 1.4s ease-in-out infinite;
  }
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
  /* 底栏上沿的线只在「下面还有」时出现 */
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
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    color: var(--ag-on-dim);
    font-size: 12.5px;
  }
  .sb-foot-btn:hover { background: var(--ag-hover); color: var(--ag-on); }
  .sb-foot-btn .msr,
  .sb-foot-btn .msr4 { font-size: 18px; }
  .sb-set-row:not(.full) {
    width: 32px;
    padding: 0;
    justify-content: center;
    margin-left: auto;
  }
  .sb-set-row.full {
    flex: 1;
  }
  .hcount {
    font-family: var(--ag-mono);
    font-size: 11px;
    color: var(--ag-on-faint);
  }
</style>
