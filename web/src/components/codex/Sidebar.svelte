<script>
  // 侧栏：只放线程（杂项在窄栏）。头部是 Codex 字样、搜索（放大镜原地展开成搜索框，Esc 收起；Ctrl+K 归全站的命令面板）、收起侧栏；
  // 下面一行「新线程」；再往下按项目分组：项目行写名字和当前分支，悬停（触屏上常显）露出「在这个项目里开新线程」，
  // 点这一行本身是展开 / 收起（记在本机）。不属于任何项目的线程单列「对话」一组，排在项目上面（同 Claude 侧栏的临时对话区）：
  // 点组名折叠，折着时在跑、待处理、未查看和当前打开的照样列着。选中的线程只换一块底色，换线程时这块底色滑过去。
  // 线程的项目认不出来（被删了、别的号建的）就按它自带的项目名归一组。手机上整块在抽屉里，打开线程时抽屉收起。
  // 项目行的操作（同 Claude / Antigravity 侧栏的项目行）：
  //   · 菜单（ProjectRowMenu：新线程、重命名、复制路径、设为协作空间、归档全部线程、移除项目）——鼠标右键、键盘菜单键、手指长按原地松手；
  //   · 拖动：在项目列表里上下拖 = 换位置（顺序存服务端）；拖进对话区 / 输入栏 = 引用这个文件夹。鼠标走 HTML5 拖拽，手指长按拎起；
  //     拖着项目时各项目的线程先收起来，列表只剩一行行项目，插入线跟着指针走。搜索时不排序（列表不全）。
  //   · 重命名在行上就地改（回车 / 失焦保存，Esc 放弃；留空 = 恢复成文件夹名）。
  // 协作空间里的项目（分页里的工作组，lib/collab/pages.svelte.js）：项目行在分支之后多一组「和谁共用」的标志（收起时再加计数）；
  // 工作组里的线程收成一个块（components/collab/inpage/SideGroups），落在组里本页最靠前那条线程的位置，块里本页的线程点了照常打开、
  // 长按 / 右键出同一张线程菜单。不是协作空间的项目、没开协作时与原来逐字相同。搜索时块不参加（搜的是线程标题，照原来一条条列）。
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { ui } from '../../lib/state.svelte.js';
  import { layout } from '../../lib/layout.svelte.js';
  import { codex, leadOf, newThread, openThread, refreshSessions, renameProject, reorderProjects, errText } from '../../lib/codex/store.svelte.js';
  import { cxPop, closePop, openPop } from '../../lib/codex/ui.svelte.js';
  import { groupSessions, sideFolders, arrangeSide, sidePage, nextSideLimit, chatsPage, nextChatsLimit, matches, parseFolded, toggleFolded } from '../../lib/codex/chrome/logic.js';
  import { usePages, planPage, arrangeRows, seedSource, groupOf } from '../../lib/collab/pages.svelte.js';
  import SideGroups from '../collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../collab/inpage/SpaceBadge.svelte';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';   // 项目名 + 分支放不下：右缘渐隐，不出省略号
  import { renameInTop } from './TopBar.svelte';
  import { startClock } from '../../lib/codex/chrome/clock.svelte.js';
  import { heroRef } from '../../lib/codex/chrome/hero.js';
  import Icon from './Icon.svelte';
  import LottieIcon from './LottieIcon.svelte';
  import ThreadRow from './ThreadRow.svelte';
  import { tr } from '../../lib/i18n.js';
  import { pointer } from '../../lib/layout.svelte.js';
  import { relayTitle } from '../../lib/collabRelayText.js';
  import { drag, beginDrag, makeHold, dropZone, dropToast, scrollEdges } from '../../lib/dragdrop.svelte.js';
  import { moveId } from '../../lib/claudeSplit.js';
  import { createReorderScroll } from '../../lib/sideReorderScroll.js';   // 拖项目块时保住列表滚动位置
  import { foreignRowDnd, foreignFingerLift, setSessionDT, endSessionDT } from '../../lib/sessionRef.svelte.js';
  import {
    CX_THREAD_REF, CX_SIDE_DT, CHAT_GHOST_IC, cxSideDrag, beginCxMouseDrag, endCxMouseDrag,
    canQuoteRef, quoteRef, refOfPayload, mouseRefOver, mouseRefDrop, endAnyMouseDrag, cxDragGhost,
    CX_PROJ_REF, CX_PROJ_DT, cxProjDrag, rawCxProjDrag, isCxProjRef,
  } from '../../lib/codex/chrome/sideDnd.svelte.js';

  let { onAddProject = null } = $props();

  const FOLD_KEY = 'bridge-codex-folded';
  let folded = $state(parseFolded((() => { try { return localStorage.getItem(FOLD_KEY); } catch { return ''; } })()));
  let qEl = $state(null);
  let scrollEl = $state(null);
  let listEl = $state(null);
  let selEl = $state(null);
  let retrying = $state(false);
  // 首屏的列表不演「长出来」：列表到手、画过一帧以后新出现的行才演
  let grown = $state(false);

  const q = $derived(codex.searching ? codex.search.trim() : '');
  const base = $derived(groupSessions(codex.projects, codex.sessions));
  // 工作组块：一页一次问全（全部项目、各自的全部线程，先套摆法），再按项目排成要画的东西（lib/codex/chrome/logic.js）
  // 会话列表自带的组信息（服务端给在组里的线程挂 collab）登记给数据层：组表没到 / 取失败时照它排块，第一帧就是块。
  // 在组件脚本里直接登记（不等 onMount：那要等第一帧画完），卸载时注销
  const offSeed = seedSource('codex', () => codex.sessions);
  onDestroy(offSeed);
  const plans = $derived(planPage('codex', sideFolders(base), { current: codex.view === 'threads' ? codex.sessionId : '' }));
  const selected = $derived(codex.view === 'threads' ? codex.sessionId : '');
  const selectedGroup = $derived(selected ? groupOf('codex', selected)?.id : '');
  // 展开量只在本页保留，按项目键记，切线程、搜索和拖动排序都不改变它。
  let shown = $state({});
  const arranged = $derived(arrangeSide(base, plans, arrangeRows, { searching: !!q }));
  const groups = $derived(arranged.map((g) => {
    if (q) {
      const items = g.items.filter((it) => matches(it.row, g.projectless ? t('无项目') : g.name, q));
      return { ...g, items, count: items.length, rest: 0 };
    }
    if (g.projectless) {
      const keep = (it) => (it.kind === 'group' && (!it.row || it.gid === selectedGroup)) || (!!it.row && (it.row.id === selected || !!leadOf(it.row.id)));
      return { ...g, count: g.sessions.length, ...chatsPage(g.items, { open: !folded.includes(g.key), shown: shown[g.key], keep }) };
    }
    return { ...g, count: g.sessions.length, ...sidePage(g.items, shown[g.key], selected, selectedGroup) };
  }));
  const dark = $derived(ui.theme !== 'light');
  const anyHit = $derived(!q || groups.some((g) => g.count > 0));
  const chats = $derived(groups.find((g) => g.projectless) || null);
  const projs = $derived(groups.filter((g) => !g.projectless));
  const historyStart = $derived(projs.findIndex((g) => !g.known && (!q || g.count)));

  function saveFolded() {
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); } catch {}
  }
  function toggle(key) {
    folded = toggleFolded(folded, key);
    saveFolded();
    setTimeout(() => moveSel(false), 330);
  }
  // 折叠时翻页量一并复位：再展开从首屏那几条开始，不会一下把项目挤下去
  function toggleChats() {
    delete shown.chats;
    toggle('chats');
  }
  function rowKey(e, key) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(key); }
  }

  /* ---------- 项目行：菜单 ---------- */
  const menuKey = $derived(cxPop.id === 'projrow' ? cxPop.data?.key || '' : '');
  function openProjMenu(g, rowEl) {
    if (!rowEl) return;
    openPop('projrow', rowEl, {
      key: g.key, id: g.id, name: g.name || t('其他'), path: g.path, known: g.known,
      ids: g.sessions.map((x) => x.id), onrename: () => startRename(g),
    });
  }
  // 右键只认鼠标（和键盘菜单键）：手指长按时系统也会发 contextmenu，那一下的菜单由长按那套（原地松手）出，这里不抢
  let lastPtr = 'mouse';
  function projCtx(e, g) {
    if (renaming === g.key || e.target.closest?.('input')) return;
    e.preventDefault();
    if (lastPtr !== 'mouse') return;
    openProjMenu(g, e.currentTarget);
  }

  /* ---------- 项目行：就地改名 ---------- */
  let renaming = $state('');      // 正在改名的那一组的 key
  let renameText = $state('');
  let renameEl = $state(null);
  async function startRename(g) {
    if (!g.known) return;
    closePop();
    renameText = g.name;
    renaming = g.key;
    await tick();
    renameEl?.focus();
    renameEl?.select();
  }
  // 一进来就把 renaming 清掉：回车之后跟着来的失焦、连按两次回车都进不来第二遍；请求在路上时别的行照常能改
  async function endRename(g, save) {
    if (renaming !== g.key) return;
    const next = renameText.trim();
    renaming = '';
    try { if (save && next !== g.name) await renameProject(g.id, next); }
    catch (e) { dropToast(errText(e, t('重命名失败'))); }
  }
  function renameKey(e, g) {
    if (e.isComposing) return;
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); endRename(g, true); }
    else if (e.key === 'Escape') { e.preventDefault(); endRename(g, false); }
  }

  /* ---------- 项目行：拖动（换位置 / 引用文件夹） ---------- */
  // 认得出来的项目才拖得动（认不出来的那几组没有 id 也没有目录）。排序只在不搜索时（搜索时列表不全）
  const canDragProj = (g) => g.known && !!g.id && renaming !== g.key;
  let insAt = $state(-1);          // 鼠标拖着项目时的插入位（0..n，n = 放到最后）；-1 = 没在排
  let touchProj = $state('');      // 手指拎着的项目 id
  const projHold = makeHold();
  $effect(() => { if (!drag.on && touchProj) untrack(() => { touchProj = ''; }); });

  // 插入位按指针纵坐标算：项目块上半截 = 插到它前面，下半截 = 插到它后面；只数认得出来的项目
  function insIndexAt(y) {
    const blocks = listEl ? listEl.querySelectorAll(':scope > .proj[data-proj]') : [];
    for (let i = 0; i < blocks.length; i++) {
      const r = blocks[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return blocks.length;
  }
  async function reorder(id, toIndex) {
    const next = moveId(codex.projects.map((p) => p.id), id, toIndex);
    if (!next) return;
    try { await reorderProjects(next); }
    catch (e) { dropToast(errText(e, t('保存项目顺序失败'))); }
  }

  function onProjDragStart(e, g) {
    if (!mouseDnd || !canDragProj(g)) { e.preventDefault(); return; }
    closePop();
    const name = g.name || '';
    try {
      e.dataTransfer.setData(CX_PROJ_DT, JSON.stringify({ kind: 'project', id: g.id }));
      e.dataTransfer.effectAllowed = 'copyMove';     // 列表里 = 换位置（move），对话区 / 输入栏 = 引用文件夹（copy）
    } catch {}
    cxDragGhost(e, name, 'project');
    keepScroll.begin(e.currentTarget, e);
    beginCxMouseDrag({ kind: 'project', id: g.id, title: name, path: g.path });
  }
  function onProjDragEnd() { endCxMouseDrag(); insAt = -1; stopEdge(); }
  function onListDragOver(e) {
    const rec = rawCxProjDrag();
    if (!rec || q) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch {}
    insAt = insIndexAt(e.clientY);
    edgeKick(e.clientX, e.clientY);
  }
  function onListDragLeave(e) { if (!e.currentTarget.contains(e.relatedTarget)) { insAt = -1; stopEdge(); } }
  function onListDrop(e) {
    const rec = rawCxProjDrag();
    if (!rec || q) return;
    e.preventDefault();
    const at = insIndexAt(e.clientY);
    insAt = -1;
    endCxMouseDrag();
    if (keepScroll.tremble(e)) return;   // 手一抖拖起来又原地松手：不改顺序
    reorder(rec.id, at);
  }
  // 鼠标拖着项目贴近列表上 / 下缘：列表自己滚，越贴边越快（HTML5 拖拽里指针不动就没有 dragover，滚动后用最后一次的坐标重算插入位）。
  // 手指那条全站已有（lib/dragdrop.svelte.js 的自动滚动）
  let edgeRaf = 0, edgePt = null, edgeT = 0;
  function edgeSpeed(x, y) {
    const sc = scrollEl;
    if (!sc) return 0;
    const { left, right, top, bottom } = scrollEdges(sc);
    if (x < left || x > right) return 0;
    const band = Math.min(48, (bottom - top) / 4);
    if (band <= 0) return 0;
    let k = 0;
    if (y < top + band) k = -Math.min(1, (top + band - y) / band);
    else if (y > bottom - band) k = Math.min(1, (y - (bottom - band)) / band);
    return Math.sign(k) * k * k * 14;
  }
  function edgeTick(now) {
    edgeRaf = 0;
    if (!rawCxProjDrag() || !edgePt || !scrollEl) return;
    const v = edgeSpeed(edgePt.x, edgePt.y);
    if (!v) { edgeT = 0; return; }
    const dt = edgeT ? Math.min(48, Math.max(1, now - edgeT)) : 16;
    edgeT = now;
    const before = scrollEl.scrollTop;
    scrollEl.scrollTop += v * dt / 16;
    // 滚到头了就停：下一发 dragover 再接上
    if (scrollEl.scrollTop === before) { edgeT = 0; return; }
    insAt = insIndexAt(edgePt.y);
    edgeRaf = requestAnimationFrame(edgeTick);
  }
  function edgeKick(x, y) { edgePt = { x, y }; if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeTick); }
  function stopEdge() { if (edgeRaf) cancelAnimationFrame(edgeRaf); edgeRaf = 0; edgeT = 0; edgePt = null; }

  // 手指：长按项目行拎起（全站同一套门槛与手感）；原地按住再松手 = 项目菜单
  function onProjPointerDown(e, g) {
    lastPtr = e.pointerType || 'mouse';
    if (e.pointerType === 'mouse' || renaming === g.key) return;
    const el = e.currentTarget;
    const name = g.name || t('其他');
    projHold.arm(e, (f) => {
      // 认不出来的那几组拖不动，长按只出菜单（不经全站拖放那一套，抬手时补来的点击自己吞掉，见 rowClick）
      if (!canDragProj(g)) { holdMenuAt = Date.now(); openProjMenu(g, el); return; }
      const ok = beginDrag({ type: CX_PROJ_REF, id: g.id, name, path: g.path, isDir: true }, {
        x: f.x, y: f.y, pointerId: f.pointerId, pointerType: f.pointerType, sourceEl: f.el,
        ghost: { name, isDir: true },
        onStay: () => openProjMenu(g, el),
      });
      if (ok) { keepScroll.begin(f.el); touchProj = g.id; }
    });
  }
  let holdMenuAt = 0;
  function rowClick(g) {
    if (renaming === g.key) return;
    if (Date.now() - holdMenuAt < 800) { holdMenuAt = 0; return; }
    toggle(g.key);
  }
  const onProjPointerMove = (e) => projHold.track(e);
  const onProjPointerUp = () => projHold.disarm();
  // 整个侧栏是一个落点（挂在 <aside> 上）：插入位跟着手指的纵坐标走，松在列表上方 = 放到最前、下方的空白 = 放到最后。
  // 侧栏盖在整页的落点（lib/codex/page/drop.js 的 codexDrop：项目 = 引用文件夹）上面，所以松在侧栏里任何地方都由这里接——
  // 搜索时不排序，也照样接住（什么都不做），不让它漏下去变成「引用文件夹」。
  // 用松手点（第二个参数）：落地动画开播时 drag.x/y 已被改成落点中心
  const projListZone = {
    key: 'codex-proj-order',
    label: () => (q ? t('搜索时无法调整顺序') : t('拖放到此处')),
    effect: 'move',
    accept: (pl) => isCxProjRef(pl),
    drop: (pl, pt) => { if (!q) reorder(pl.id, insIndexAt(pt.y)); },
  };
  // 自动滚动滚起来时手指可能没动（drag.y 不变）：靠 scrollTick 让插入线跟着列表几何重算
  let scrollTick = $state(0);
  $effect(() => {
    if (!touchProj) return;
    const bump = () => { scrollTick++; };
    document.addEventListener('scroll', bump, true);
    return () => document.removeEventListener('scroll', bump, true);
  });
  const touchIns = $derived(touchProj && !q && drag.overKey === 'codex-proj-order' && scrollTick >= 0 ? insIndexAt(drag.y) : -1);
  const insShown = $derived(touchProj ? touchIns : insAt);
  // 拖着项目（手指要真挪开了才算：原地长按只是要菜单，整列一收一放会闪一下）：各项目的线程先收起来
  const projDragging = $derived(!q && (!!cxProjDrag.id || (!!touchProj && drag.moved)));
  // 拖项目块时各项目的线程全收起、列表变短：按被拖的那一块保住滚动位置，手抖松手不改顺序（lib/sideReorderScroll.js）
  const keepScroll = createReorderScroll(() => codex.projects.map((p) => p.id).join('|'));
  $effect.pre(() => keepScroll.sync(projDragging));
  const liftedProj = $derived(cxProjDrag.id || (drag.moved ? touchProj : ''));
  const knownCount = $derived(groups.filter((g) => g.known && g.id).length);

  function fresh() {
    closePop();
    codex.drawer = false;
    newThread();
  }
  function newIn(e, id) {
    e.stopPropagation();
    closePop();
    const nod = !codex.sessionId && codex.projectId === id;
    codex.drawer = false;
    newThread({ projectId: id });
    // 已经在这个项目的首页：项目没变，Home 不会自己点头，这里补一下
    if (nod) tick().then(() => heroRef.nod?.());
  }

  /* ---------- 搜索 ---------- */
  function openSearch() {
    if (!layout.side && !codex.drawer) codex.drawer = true;
    if (layout.side && !codex.sideOpen) codex.sideOpen = true;
    codex.searching = true;
    setTimeout(() => qEl?.focus({ preventScroll: true }), 80);
  }
  function closeSearch() {
    if (!codex.searching) return;
    codex.searching = false;
    codex.search = '';
    qEl?.blur();
  }
  function onQKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); return; }
    if (e.key === 'Enter' && !e.isComposing) {
      const g = groups.find((x) => x.count);
      const s = q ? g?.items[0]?.row : g?.sessions[0];
      if (s) { e.preventDefault(); codex.drawer = false; openThread(s.id); closeSearch(); }
    }
  }
  function onQBlur() {
    setTimeout(() => { if (!codex.search && document.activeElement !== qEl) closeSearch(); }, 160);
  }

  /* ---------- 工作组块里本页的线程 ---------- */
  // 点了：同线程行。被派活开出来的线程可能还没进列表——照样打开（按 id 取历史），顺手刷新列表让它的行与标题跟上
  function openOwn(id) {
    if (!id) return;
    closePop();
    codex.drawer = false;
    openThread(id);
    if (!codex.sessions.some((s) => s.id === id)) refreshSessions();
  }
  // 长按 / 右键：同线程行那张菜单。块里没有这条线程自己的行可以就地改名，重命名改在顶栏标题上（先打开它）
  function menuOwn(target, at) {
    const id = target && target.sessionId;
    if (!id) return;
    openPop('thread', (at && at.el) || null, { id, title: target.title || '', onrename: () => renameOpen(id) });
  }
  // 块里本页的线程也能拖去引用（同 ThreadRow：鼠标 HTML5 拖拽 / 手指长按拎起，原地松手 = 那张线程菜单），
  // 别的线程（任何一家的会话）拖到它上面松手 = 切过去并引用进它。块里别家的行只当拖源（lib/sessionRef 的 foreignRowDnd）
  const mouseDnd = $derived(pointer.fine);
  let blockLift = $state('');      // 手指拎着的块内线程 id
  let blockOver = $state('');      // 鼠标拖着别的线程、正停在它上面的块内线程 id
  const blockHold = makeHold();
  $effect(() => { if (!drag.on && blockLift) untrack(() => { blockLift = ''; }); });
  // 手机抽屉盖着正文：拎着往右拖出抽屉，抽屉自己收起，露出输入栏接着放（同 ThreadRow）
  $effect(() => {
    if (!(blockLift || touchProj || foreignFingerLift()) || layout.side || !codex.drawer) return;
    const x = drag.x;
    const side = untrack(() => listEl?.closest('.cx-side'));
    if (side && x > side.getBoundingClientRect().right + 6) untrack(() => { codex.drawer = false; });
  });
  async function quoteIntoBlock(id, ref) {
    if (id !== codex.sessionId) { codex.drawer = false; await openThread(id); }
    quoteRef(ref);
  }
  function dndOwn(target) {
    if (target && !target.mine) return foreignRowDnd(target, { mouse: mouseDnd });
    const id = target?.sessionId;
    if (!id) return null;
    const row = codex.sessions.find((s) => s.id === id) || null;
    const title = relayTitle(tr(row?.title || target.title || '')) || t('新线程');
    return {
      draggable: mouseDnd ? 'true' : 'false',
      ondragstart: (e) => {
        if (!mouseDnd) { e.preventDefault(); return; }
        closePop();
        try {
          e.dataTransfer.setData(CX_SIDE_DT, JSON.stringify({ kind: 'thread', id }));
          e.dataTransfer.effectAllowed = 'copy';
        } catch {}
        // 跨家载荷也写一份：拖进别的分页（或别的窗口）的输入栏同样能引用
        setSessionDT(e, { agent: 'codex', id, title });
        cxDragGhost(e, title);
        beginCxMouseDrag({ id, title });
      },
      ondragend: () => { endCxMouseDrag(); endSessionDT(); blockOver = ''; },
      ondragover: (e) => {
        if (!mouseRefOver(e, id)) return;
        e.preventDefault();
        e.stopPropagation();
        try { e.dataTransfer.dropEffect = 'copy'; } catch {}
        blockOver = id;
      },
      ondragleave: (e) => { if (blockOver === id && !e.currentTarget.contains(e.relatedTarget)) blockOver = ''; },
      ondrop: (e) => {
        const rec = mouseRefOver(e, id) ? mouseRefDrop(e) : null;
        if (!rec) return;
        e.preventDefault();
        e.stopPropagation();
        blockOver = '';
        endAnyMouseDrag();
        quoteIntoBlock(id, rec);
      },
      onpointerdown: (e) => {
        if (e.pointerType === 'mouse') return;
        const el = e.currentTarget;
        blockHold.arm(e, (f) => {
          const ok = beginDrag({ type: CX_THREAD_REF, id, name: title }, {
            x: f.x, y: f.y, pointerId: f.pointerId, pointerType: f.pointerType, sourceEl: f.el,
            ghost: { name: title, iconHtml: CHAT_GHOST_IC },
            onStay: () => menuOwn({ ...target, mine: true }, { x: f.x, y: f.y, el }),
          });
          if (ok) blockLift = id;
        });
      },
      onpointermove: (e) => blockHold.track(e),
      onpointerup: () => blockHold.disarm(),
      onpointercancel: () => blockHold.disarm(),
      acts: [[dropZone, {
        key: 'codex-thread:' + id,
        label: t('引用到「{title}」', { title }),
        effect: 'copy',
        accept: (pl) => canQuoteRef(refOfPayload(pl), id),
        drop: (pl) => quoteIntoBlock(id, refOfPayload(pl)),
      }]],
      lifted: cxSideDrag.id === id || (blockLift === id && drag.moved),
      over: blockOver === id || drag.overKey === 'codex-thread:' + id,
    };
  }
  async function renameOpen(id) {
    if (codex.sessionId !== id || codex.view !== 'threads') { codex.drawer = false; await openThread(id); }
    await tick();
    // 等历史载入的这一会儿里切到了别的线程：不改（顶栏上已经是别的线程的标题）
    if (codex.sessionId !== id) return;
    renameInTop();
  }

  async function retry() {
    retrying = true;
    try { await refreshSessions(); } finally { retrying = false; }
  }

  /* ---------- 选中底块 ---------- */
  let selShown = false;
  function moveSel(instant) {
    const bg = selEl, sc = scrollEl;
    if (!bg || !sc) return;
    const id = codex.view === 'threads' ? codex.sessionId : '';
    const row = id ? [...sc.querySelectorAll('.th-row')].find((r) => r.dataset.thread === id) : null;
    if (!row || row.closest('.proj.miss') || row.closest('.proj[data-open="false"]')) {
      bg.style.opacity = '0';
      selShown = false;
      return;
    }
    const top = row.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    // 从藏着到出现：原地出现再淡入，不从上一次的位置滑过来
    const jump = instant || !selShown;
    if (jump) bg.style.transition = 'none';
    bg.style.transform = `translateY(${top}px)`;
    bg.style.height = Math.max(32, row.offsetHeight) + 'px';
    if (jump) { void bg.offsetHeight; bg.style.transition = ''; }
    bg.style.opacity = '1';
    selShown = true;
  }
  $effect(() => {
    void codex.sessionId; void codex.view; void q; void folded; void groups; void codex.sideOpen; void codex.drawer; void projDragging;
    const id = requestAnimationFrame(() => moveSel(false));
    return () => cancelAnimationFrame(id);
  });

  $effect(() => {
    if (!codex.booted || untrack(() => grown)) return;
    const id = requestAnimationFrame(() => { grown = true; });
    return () => cancelAnimationFrame(id);
  });

  onMount(() => usePages());
  onMount(() => {
    startClock();
    // 行增删、长出来、窄宽变化：位置跟着走（不滑，免得追着动画跑）
    let raf = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => moveSel(true)); });
    if (listEl) ro.observe(listEl);
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  });
</script>


<!-- 一组里的线程与分页键：「对话」和各项目共用 -->
{#snippet threadList(g, pager, next)}
  {#each g.items as it (it.key)}
    {#if it.kind === 'group'}
      <div class="th-blk"><SideGroups agent="codex" gids={[it.gid]} {selected} {dark} onopen={openOwn} onmenu={menuOwn} dnd={dndOwn} /></div>
    {:else}
      {@const s = it.row}
      <ThreadRow session={s} {q} active={selected === s.id} grow={grown && !q} />
    {/if}
  {/each}
  {#if pager && (g.rest || g.canCollapse)}
    <button class="th-pager" class:less={!g.rest} onclick={() => {
      if (g.rest) shown[g.key] = next(shown[g.key]);
      else delete shown[g.key];
    }}>
      <Icon name="chev" size={16} />
      {g.rest ? t('显示更多') : t('收起')}
      {#if g.rest}<span>{g.rest}</span>{/if}
    </button>
  {/if}
{/snippet}

<!-- 整个侧栏是项目排序的落点：鼠标走 HTML5 dragover / drop，手指走长按拎起（use:dropZone）；线程的拖拽这几个处理函数都不接 -->
<aside class="cx-side" aria-label={t('线程')} use:dropZone={projListZone} ondragover={onListDragOver} ondragleave={onListDragLeave} ondrop={onListDrop}>
  <div class="sd-head" class:searching={codex.searching}>
    <b class="sd-title">Codex</b>
    <label class="sd-search">
      <Icon name="search" />
      <input bind:this={qEl} bind:value={codex.search} placeholder={t('搜索线程')} autocomplete="off" spellcheck="false"
        tabindex={codex.searching ? 0 : -1} aria-label={t('搜索线程')} onkeydown={onQKey} onblur={onQBlur} />
      <kbd>Esc</kbd>
    </label>
    <span class="grow"></span>
    <button class="ibtn" title={t('搜索线程')} aria-label={t('搜索线程')} onclick={openSearch}><Icon name="search" /></button>
    <button class="ibtn sd-fold" title={t('收起侧栏（Ctrl+B）')} aria-label={t('收起侧栏')} onclick={() => { codex.sideOpen = false; }}><Icon name="side" /></button>
  </div>
  <div class="sd-new">
    <button class="nav-row" onclick={fresh}>
      <LottieIcon name="sidebar-new-chat" icon="compose" />
      <span class="lbl">{t('新线程')}</span><kbd>Ctrl N</kbd>
    </button>
  </div>
  <div class="side-scroll" bind:this={scrollEl}>
    <div class="sel-bg" bind:this={selEl}></div>
    <div class="proj-list" bind:this={listEl}>
      {#if codex.listError}
        <div class="sd-err" role="alert">
          <Icon name="warn" />
          <span>{codex.listError}</span>
          <button class="tbtn" disabled={retrying} onclick={retry}>{t('重试')}</button>
        </div>
      {/if}
      {#if chats}
        {@const open = !!q || !folded.includes(chats.key)}
        <!-- 折叠只减少列出的行，整组不收（留着的行还要看得见）；拖动项目时也不收，免得下面的项目跟着上移、落点跑掉 -->
        <div class="proj chats" class:miss={!!q && !chats.count}>
          <button class="sec-head chat-heading" aria-expanded={open} onclick={toggleChats}>
            <span class="lbl">{t('对话')}</span>
            {#if !open && chats.rest}<span class="chat-rest" aria-label={t('{n} 条线程', { n: chats.rest })}>{chats.rest}</span>{/if}
            <Icon name="chev" size={14} />
          </button>
          <div class="threads"><div>{@render threadList(chats, open, nextChatsLimit)}</div></div>
        </div>
      {/if}
      <div class="sec-head">
        <span class="lbl">{t('项目')}</span>
        <button class="ibtn sm" title={t('添加项目')} aria-label={t('添加项目')} onclick={() => { closePop(); onAddProject?.(); }}><Icon name="plus" /></button>
      </div>
      {#each projs as g, gi (g.key)}
        {@const open = q ? true : !projDragging && !folded.includes(g.key)}
        {@const name = g.name || t('其他')}
        {@const editing = renaming === g.key}
        {@const drags = canDragProj(g)}
        {#if gi === historyStart}
          <div class="sec-head past-title"><span class="lbl">{t('历史线程')}</span></div>
        {/if}
        <!-- gi 是它在认得出来的项目里的序号（认得出来的都排在前面，见 groupSessions）：插入线画在这一块的上沿；放到最后 = 最后一块的下沿 -->
        <div class="proj" class:miss={!!q && g.count === 0} class:lifted={drags && liftedProj === g.id}
          class:ins={drags && insShown === gi} class:ins-end={drags && gi === knownCount - 1 && insShown === knownCount}
          data-open={open ? 'true' : 'false'} data-proj={g.known && g.id ? g.id : undefined}>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="proj-row" class:space={!!g.space} class:menu-open={menuKey === g.key} class:editing role="button" tabindex="0" aria-expanded={open} aria-haspopup="menu"
            title={g.known ? g.path || undefined : t('历史线程') + ' · ' + name}
            onclick={() => rowClick(g)} onkeydown={(e) => rowKey(e, g.key)} oncontextmenu={(e) => projCtx(e, g)}
            draggable={mouseDnd && drags} ondragstart={(e) => onProjDragStart(e, g)} ondragend={onProjDragEnd}
            onpointerdown={(e) => onProjPointerDown(e, g)} onpointermove={onProjPointerMove} onpointerup={onProjPointerUp} onpointercancel={onProjPointerUp}>
            {#if g.known}
              <LottieIcon name="sidebar-projects" icon="folder" trigger=".proj-row" />
            {:else}
              <svg class="past-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2.55 3.8v4h4M2.8 7.4a7.3 7.3 0 1 1 .45 6M10 6v4l2.7 1.65"/>
              </svg>
            {/if}
            {#if editing}
              <!-- 就地改名：回车 / 失焦保存，Esc 放弃；留空 = 恢复成文件夹名 -->
              <input class="proj-edit" bind:this={renameEl} bind:value={renameText} maxlength="80" spellcheck="false" autocomplete="off"
                aria-label={t('项目名称')} placeholder={g.path ? String(g.path).split(/[\\/]/).filter(Boolean).pop() : ''}
                onclick={(e) => e.stopPropagation()} onkeydown={(e) => renameKey(e, g)} onblur={() => endRename(g, true)} />
            {:else}
            <!-- 名字和分支一起渐隐（放不下先截分支、再截名字），不出省略号 -->
            <span class="proj-label" use:fadeOverflow><span class="proj-name">{name}</span><span class="proj-branch">{g.branch}</span></span>
            {/if}
            <!-- 点这些标志 = 展开 / 收起（同点这一行）；桌面上「开新线程」平时不占位、悬停才把标志往左挤（维护者 12-10） -->
            {#if g.space && !editing}<SpaceBadge agent="codex" space={g.space} counts={!open} expanded={open} ontoggle={() => toggle(g.key)} {dark} />{/if}
            {#if g.known && !editing && !projDragging}
              <span class="proj-acts">
                <button class="ibtn sm" title={t('在 {name} 中新建线程', { name })} aria-label={t('在 {name} 中新建线程', { name })} onclick={(e) => newIn(e, g.id)}><Icon name="compose" /></button>
              </span>
            {:else if !g.known}
              <span class="past-count" aria-label={t('{n} 条线程', { n: g.count })}>{g.count}</span>
            {/if}
          </div>
          <div class="threads" inert={!open}><div>{@render threadList(g, true, nextSideLimit)}</div></div>
        </div>
      {/each}
      {#if q && !anyHit}
        <div class="sd-empty">{t('未找到相关线程')}</div>
      {:else if codex.booted && !codex.listError && !groups.length}
        <div class="sd-empty">{t('暂无对话')}</div>
      {/if}
    </div>
  </div>
</aside>

<style>
  .chat-heading { width: 100%; gap: 6px; text-align: left; cursor: pointer; padding-right: 9px; }
  .chat-rest { font-weight: 400; font-variant-numeric: tabular-nums; }
  .chat-heading:hover { color: var(--fg); }
  .chat-heading :global(svg) { transition: transform var(--d-2); }
  .chat-heading[aria-expanded="false"] :global(svg) { transform: rotate(-90deg); }
  .sd-err { display: flex; align-items: center; gap: 8px; margin: 6px 2px 4px; padding: 8px 6px 8px 10px; border-radius: 10px; background: var(--fill2); color: var(--fg2); font-size: 12.5px; line-height: 1.4; }
  .sd-err :global(svg) { width: 15px; height: 15px; color: var(--warn); flex: none; }
  .sd-err span { flex: 1; min-width: 0; }
  .sd-err .tbtn { flex: none; }
  /* 项目行的菜单开着 / 正在改名：行保持悬停时的底色 */
  .proj-row.menu-open, .proj-row.editing { background: var(--fill2); color: var(--fg); }
  .proj-row { -webkit-touch-callout: none; }
  .sec-head.past-title { margin-top: 14px; height: 34px; border-top: 1px solid var(--line2); }
  .past-icon { width: 18px; height: 18px; flex: none; color: var(--fg3); }
  .past-count { margin-right: 7px; font-size: 12px; color: var(--fg3); font-variant-numeric: tabular-nums; }
  .proj-edit {
    flex: 1; min-width: 0; height: 26px; margin: 0 4px 0 -6px; padding: 0 6px; border-radius: 7px;
    border: 0; outline: none; background: var(--fill2); box-shadow: inset 0 0 0 1px var(--line2);
    color: var(--fg); font: inherit; font-weight: 500;
  }
  /* 拖动排序：拎着的那一块变淡；插入线画在块的上沿（放到最后 = 最后一块的下沿），伪元素不占位——占位会把列表挤动、落点来回跳 */
  .proj.lifted { opacity: .35; }
  .proj.ins::before, .proj.ins-end::after {
    content: ''; position: absolute; z-index: 3; left: 8px; right: 8px; height: 2px; border-radius: 2px; background: var(--fg2); pointer-events: none;
  }
  .proj.ins::before { top: -1px; }
  .proj.ins-end::after { bottom: -1px; }
  /* 工作组块：头行的标志对着项目图标那一列（块不另缩进） */
  .th-blk { min-width: 0; }
  .th-pager {
    display: flex; align-items: center; gap: 8px; flex: none; height: 32px; padding: 0 10px;
    border-radius: 10px; color: var(--fg3); font-size: 12px; transition: background var(--d-2), color var(--d-2);
  }
  .th-pager:hover, .th-pager:focus-visible { color: var(--fg); background: var(--fill2); }
  .th-pager.less :global(svg) { transform: rotate(180deg); }
  .th-pager span { background: var(--fill2); padding: 1px 5px; border-radius: 5px; font-variant-numeric: tabular-nums; }
  @media (pointer: coarse), (max-width: 640px) { .th-pager { height: 44px; font-size: 14px; } }
  /* 宽屏的触屏设备（平板）没有悬停：「在这个项目里开新线程」一直露着 */
  @media (hover: none) { :global(.cx) .proj-acts { opacity: 1; transform: none; } }
  /* 项目行的右侧（维护者 12-10 / 12-11）：名字 + 分支放不下时右缘渐隐，框缘停在挡住它的那枚图形的笔画前 4px；行尾图标对齐线程行「⋯」那一列（中心离行尾 16）。
     ·「和谁共用」紧跟名字（行的间距 8 收 4）；
     ·「开新线程」（键 26 宽、离行尾 3，笔画左缘离行尾 21.5）露着时往回收 11.5：名字 / 标志都停在它的笔画前 4px；
     · 桌面上它平时不占位（零宽、只往回收 1.5——没有标志时名字停在离行尾 9.5，同线程标题；有标志时最后一枚的中心落在离行尾 16），
       悬停 / 键盘聚焦时从零宽长出来，把名字和标志往左挤（原来只有协作空间的行这样，别的行平时也空着一格隐形的键）。
     触屏（含手机抽屉）上它照常一直露着 */
  .proj-row > :global(.co-sb) { margin-left: -4px; }
  :global(.cx) .proj-row :global(.proj-acts) { margin-left: -11.5px; }
  @media (hover: hover) {
    :global(.cx) .proj-row :global(.proj-acts) { max-width: 0; margin-left: -1.5px; overflow: hidden;
      transition: max-width var(--d-3) var(--ease-out), margin-left var(--d-3) var(--ease-out), opacity var(--d-2), transform var(--d-3) var(--ease-out); }
    :global(.cx) .proj-row:hover :global(.proj-acts),
    :global(.cx) .proj-row:has(:focus-visible) :global(.proj-acts) { max-width: 40px; margin-left: -11.5px; }
  }
</style>
