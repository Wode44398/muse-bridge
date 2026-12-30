<!-- Claude 页·侧栏正文（常驻列与手机抽屉共用一份）：入口行、临时对话区、收藏、项目组、已归档视图、账户卡、行菜单（会话行尾 ⋮；项目行只认右键 / 长按）。
     分三段：标题行 / 列表 / 账户卡，只有列表这一段滚——滚动条不穿过标题行和账户卡，上下两头各一条渐隐。 -->
<script>
  import ClaudeCodeWordmark from '../ClaudeCodeWordmark.svelte';
  import SideNavIcon from '../SideNavIcon.svelte';   // 入口行六枚图标（同一张网格、各带一个悬停微动作）
  import SideDock from '../SideDock.svelte';         // 入口行滚到标题行底下时，图标停进标题行
  import { ui, session, pluginOn } from '../../../lib/state.svelte.js';
  import { updateInfo } from '../../../lib/updateStore.svelte.js';
  import { pendingNew } from '../../../lib/chat.svelte.js';
  import { isStarred, titleFor } from '../../../lib/library.svelte.js';
  import { marquee } from '../../../lib/marquee.js';
  import { fadeOverflow } from '../../../lib/fadeOverflow.js';   // 不滚的标题：放不下就右缘渐隐（不用省略号）
  import { hoverGlide } from '../../../lib/hoverGlide.js';
  import { menuPop, menuNav, backdropOut } from '../../../lib/menuMotion.js';   // 行菜单的进退场、键盘与焦点（全站菜单同一套）
  import { pointer } from '../../../lib/layout.svelte.js';
  import { drag, dropZone } from '../../../lib/dragdrop.svelte.js';
  import { t, tc, tr, isEn } from '../../../lib/i18n.js';
  import { runModeInfo } from '../../../lib/permissions.svelte.js';   // 插件运行模式的字形与名字（行首图标）
  import { presetNameOf } from '../../../lib/promptPresets.svelte.js';
  import { arch, loadArchived, openArchivedView, closeArchivedView } from '../../../lib/sessionArchive.svelte.js';
  import { relTime } from '../../../lib/format.js';
  import { pluginUi, uiIcon } from '../../../lib/pluginUi.svelte.js';   // 插件的会话动作（ctx.ui.sessionAction）
  // 插件的工作区外观（ctx.ui.workspaceDecor / workspaceAction）：画法在 ../workspace/，这里只接入
  import { decorFor, sessionMark, workspaceMenuItems, runWorkspaceAction } from '../../../lib/pluginUi.svelte.js';
  import ClaudeSpark from '../workspace/ClaudeSpark.svelte';
  import AgentTile from '../workspace/AgentTile.svelte';
  import DecorTile from '../workspace/DecorTile.svelte';
  import PeerSessions from '../workspace/PeerSessions.svelte';
  import WorkspaceIcon from '../workspace/WorkspaceIcon.svelte';
  import { noteLine, agentName } from '../workspace/decor.js';
  import { appKey as appKeyOf, appIconUrl } from '../../../lib/pluginApps.svelte.js';
  import { appTagOf } from '../../../lib/claudePage/sessionAppTag.js';
  import { usePage } from '../../../lib/claudePage/context.js';
  import { agentName as collabAgentName } from '../../../lib/collab/agents.js';
  import { openAgentSession } from '../../../lib/collab/open.js';
  import { foreignRowDnd } from '../../../lib/sessionRef.svelte.js';   // 别家的行（工作组块里的、挂在父会话下面的）：只当拖源（拖进输入栏＝引用那段对话）
  import { hub } from '../../../lib/collab/hub.svelte.js';
  import { peerFamily } from '../../../lib/sessionFamily.svelte.js';
  // 工作组（全 agent 协作第二批）：协作空间里的项目行右侧「和谁共用」、会话列表里的工作组块。摆法在 lib/claudePage/sessionTree.svelte.js
  import SideGroups from '../../collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../../collab/inpage/SpaceBadge.svelte';
  import AwayTag from '../../collab/inpage/AwayTag.svelte';
  import { groupMenuItems } from '../../../lib/collab/groupActs.svelte.js';   // 会话菜单里的工作组几项（四个分页共用的判断）

  const pc = usePage();
  const dark = $derived(ui.theme !== 'light');
  // 块里本页的会话：点了走侧栏原有的打开（分屏焦点、收抽屉都在 pickSession 里）。归属用那条会话自己的项目——
  // 一个协作空间对上两个文件夹时，块里的成员可能在另一个文件夹；还没进侧栏列表的（翻页没翻到）归属留空，openSession 载入时落定
  function openFromBlock(id) {
    if (!id) return;
    pickSession(pc.sessions.find((s) => s.id === id) || { id, projectId: null });
  }
  // 块里本页的会话：长按 / 右键在那一点打开侧栏现有的会话菜单（收藏、重命名、归档、删除……）
  function menuFromBlock(target, at) {
    if (!target || !target.mine || !target.sessionId || !pc.sessions.some((s) => s.id === target.sessionId)) return;
    const x = at?.x ?? 0, y = at?.y ?? 0;
    openMenu({ type: 'contextmenu', clientX: x, clientY: y, currentTarget: at?.el || null, preventDefault() {}, stopPropagation() {} }, 'session', target.sessionId);
  }
  // 块里本页的会话：同普通会话行一样能拖去引用（鼠标 HTML5 拖拽 / 手指长按拿起），别的会话也能拖到它上面引用进它；
  // 手指原地按住再松手 = 块交来的那张菜单。
  // 别家的行（target.mine 为假，比如块里的一条 Antigravity 会话）：只当拖源——拖进本页输入栏 / 松在本页另一条会话上
  // ＝引用那段对话（落点在 ClaudePage 的 claudeDrop / sessionDrop 与落点层、sideDnd 的 onRowDrop）。别把它的 id 当成 Claude 的会话去配本页的拖法。
  // 挂在 Claude 会话名下的，右键 / 手指原地松手出「移出会话树」（同 peerRow）；规划者那一行、挂在别家会话名下的不出菜单
  function dndFromBlock(target) {
    if (!target?.sessionId) return null;
    if (!target.mine) {
      const linked = peerFamily.links.some((l) => l.child === target.sessionId && l.agent === target.agent);
      const d = foreignRowDnd(target, { mouse: pc.mouseDnd, onMenu: linked ? (f) => openMenu({ clientX: f.x, clientY: f.y }, 'peer', target.sessionId) : null });
      return d && linked ? { ...d, oncontextmenu: (e) => rowCtx(e, 'peer', target.sessionId) } : d;
    }
    const s = pc.sessions.find((x) => x.id === target.sessionId) || { id: target.sessionId, title: target.title || '', projectId: null };
    return {
      draggable: pc.mouseDnd ? 'true' : 'false',
      ondragstart: (e) => onSessDragStart(e, s), ondragend: onSideDragEnd,
      ondragover: (e) => onRowDragOver(e, s), ondragleave: (e) => onRowDragLeave(e, s), ondrop: (e) => onRowDrop(e, s),
      onpointerdown: (e) => { const el = e.currentTarget; sessHoldDown(e, s, (f) => menuFromBlock({ ...target, mine: true }, { x: f.x, y: f.y, el })); },
      onpointermove: sessHoldMove, onpointerup: sessHoldUp, onpointercancel: sessHoldUp,
      acts: [[dropZone, sessionDrop(s)]],
      lifted: pc.liftedId === s.id,
      over: drag.overKey === 'chat:claude:' + s.id || pc.rowHover === s.id,
    };
  }
  // 会话菜单里工作组的几项：全组暂停 / 继续、退出、加入。只在菜单开着时问（它读页内视图，常驻地读会让侧栏跟着每次总线事件重算）
  let groupPick = $state(false);
  $effect(() => { void pc.menuFor; groupPick = false; });
  function groupItemsOf(s) {
    if (!s || isQuickSession(s)) return [];
    const p = pc.projects.find((x) => x.id === s.projectId);
    return groupMenuItems('claude', { id: s.id, folder: { id: s.projectId || undefined, path: p?.path }, parent: !!s.parentId || !!pc.peerOpener(s.id) },
      { picking: groupPick, onpick: () => { groupPick = !groupPick; } });
  }
  async function runGroupItem(it) { if ((await it.run()) && it.moves) pc.refreshSessions(); }
  const runWsAction = (wa, p) => { closeMenu(); if (p?.path) runWorkspaceAction('claude', { plugin: wa.plugin, id: wa.id, path: p.path, projectId: p.id }); };
  const { onSessDragStart, onSideDragEnd, onRowDragOver, onRowDragLeave, onRowDrop, sessHoldDown, sessHoldMove, sessHoldUp, rowCtx, sessionDrop, pickSession, isQuickSession, quickWarnDays, openMenu, closeDrawer, openArchived, projName, onProjDragStart, projHoldDown, projHoldMove, projHoldUp, newInProject, toggleFold, serverRest, pendIn, showMore, showLess, slideOut, newChat, NEW_KBD, openSearch, IS_MAC, openProjectModal, newQuick, openRoutines, openOrphan, showMoreQuick, openBin, projListZone, onProjDragOver, onProjDragLeave, onProjDrop, toggleUserMenu, closeMenu, menuSession, saveQuick, keepQuick, doStar, doRename, doArchive, runSessionAction, doDelete, doRemovePeer, doUnarchive, doRenameProject, menuProject, doArchiveProject, doDeleteProject, openSideApp, projectSwitch, doSpaceSwitch, doLeaveBackground } = pc;
  // 收进标题行的入口（键 = 行上的 data-dock，顺序 = 行的先后）。字标留在原位，所以只收高频的几枚；放得下几枚、谁先让位见 lib/claudePage/sideDock.js
  const dockItems = $derived([
    !pc.single && { k: 'home', label: t('主页'), run: slideOut },
    { k: 'chat', label: tc('claude', '新对话'), kbd: pointer.fine ? NEW_KBD : '', run: newChat },
    pc.who && { k: 'search', label: t('搜索'), kbd: pointer.fine ? (IS_MAC ? '⌘K' : 'Ctrl K') : '', run: openSearch },
    { k: 'temp', label: t('新建临时对话'), run: newQuick, disabled: !pc.quickProj || pc.quickBusy },
  ].filter(Boolean));
</script>
{#snippet convRow(s, indent, deco = false)}
    {@const kn = pc.kidCount.get(s.id) || 0}
    <!-- 「谁开的」：插件给的标记，没有就看协作的父子关系（别家开的 Claude 会话，GET /api/collab/family） -->
    {@const by = sessionMark('claude', s.id)?.by || pc.peerOpener(s.id)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="d-row" class:cur={s.id === pc.curId} class:alt={!!pc.altId && s.id === pc.altId} class:indent class:child={pc.childIds.has(s.id)} class:fam={!!kn} class:folded={!!kn && !!pc.famFolded[s.id]} class:dnd-on={drag.overKey === 'chat:claude:' + s.id || pc.rowHover === s.id}
      class:menu-on={pc.menuFor?.kind === 'session' && pc.menuFor.id === s.id}
      class:lifted={pc.liftedId === s.id} draggable={pc.mouseDnd ? 'true' : 'false'} ondragstart={(e) => onSessDragStart(e, s)} ondragend={onSideDragEnd}
      ondragover={(e) => onRowDragOver(e, s)} ondragleave={(e) => onRowDragLeave(e, s)} ondrop={(e) => onRowDrop(e, s)}
      onpointerdown={(e) => sessHoldDown(e, s)} onpointermove={sessHoldMove} onpointerup={sessHoldUp} onpointercancel={sessHoldUp}
      oncontextmenu={(e) => rowCtx(e, 'session', s.id)}>
      <!-- 落点挂在按钮上而不是外层 div：它本来就是可交互元素，省掉一条 a11y 例外 -->
      <button class="d-recent" data-stage="sidebar.row" data-stage-key={s.id} use:dropZone={sessionDrop(s)} onclick={() => pickSession(s)}>
        <!-- 待回答（提问 / 审批卡）压过「在跑」：等人的那一轮本来就还在跑，不压过去这个点永远亮不出来（官方 Needs your input） -->
        <!-- 共用项目块里状态挪到行尾（行首那一格留给「谁开的」小方块），在跑的画官方星芒 -->
        {#if (s.thinking || s.pending) && !deco}<span class="d-dot {s.pending ? 'ask' : 'work'}"></span>{/if}
        {#if by && by !== 'claude'}<span class="d-by" title={t('由 {agent} 发起的会话', { agent: agentName(by) || collabAgentName(by) })}><AgentTile agent={by} size={15} /></span>{/if}
        <!-- 项目对话：标题前一枚项目字形（协调者带两条讨论串）；讨论串在等你时行尾一个红点 -->
        {#if s.shape === 'project'}<svg class="d-pj" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-label={t('项目对话')}><circle cx="8" cy="3.9" r="1.85"/><circle cx="3.9" cy="12.1" r="1.85"/><circle cx="12.1" cy="12.1" r="1.85"/><path d="M7 5.5 4.9 10.4M9 5.5l2.1 4.9"/></svg>
        {:else if typeof s.shape === 'string' && s.shape.startsWith('mode:')}
          <!-- 插件运行模式开的对话：标题前一枚模式字形（插件给的线稿，没给就是一页空白纸） -->
          {@const rm = runModeInfo(s.shape)}
          <svg class="d-pj" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-label={isEn() && rm.labelEn ? rm.labelEn : rm.label}><path d={rm.icon || 'M4.5 2.5h4.8l2.7 2.7v8.3H4.5zM9.3 2.5v2.7H12'} /></svg>
        {:else if s.promptPreset?.narrow}
          <!-- 预设收窄了工具的对话（内置「空白」等）：一页空白纸，悬停写预设名；没收窄的不加标识 -->
          {@const pn = presetNameOf(s.promptPreset.id)}
          <svg class="d-pj" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label={pn}><title>{pn}</title><path d="M4.5 2.5h4.8l2.7 2.7v8.3H4.5zM9.3 2.5v2.7H12" /></svg>
        {/if}
        <span class="d-title" use:marquee><span class="d-scroll">{tr(titleFor(s.id, s.title)) || t('无标题')}</span></span>
        {#if s.app}
          {@const appTag = appTagOf(s)}
          {#if appTag}<span class="d-apptag" title={t('由插件应用「{app}」发起的对话', { app: appTag })}>{appTag}</span>{/if}
        {/if}
        {#if pc.projectWaiting.has(s.id)}<span class="d-pwait" title={t('有讨论串待处理')} aria-label={t('有讨论串待处理')}></span>{/if}
        <!-- 临时对话快到清理时：行尾一枚「剩 n 天」——话写全，别让人读成「n 天前」（触屏没有悬停提示；悬停时让位给 ⋮） -->
        {#if isQuickSession(s)}
          {@const qd = quickWarnDays(s.projectId)}
          {#if qd != null}<span class="d-exp" title={t('{n} 天后清理', { n: qd })}>{qd ? t('剩余 {n} 天', { n: qd }) : t('今日清理')}</span>{/if}
        {/if}
        {#if deco && s.pending}<span class="d-dot ask d-end"></span>
        {:else if deco && s.thinking}<span class="d-spark" aria-label={t('正在处理')}><ClaudeSpark size={15} think /></span>{/if}
      </button>
      <!-- 属于别处的工作组（别的协作空间派到这里来的成员）：行尾一枚组环 + 组所在的工作空间，点开看整组（维护者 12-10） -->
      <AwayTag agent="claude" sessionId={s.id} {dark} onopen={openFromBlock} />
      <!-- 名下有子会话 / 讨论串：行尾一枚折叠钮（收起时带上条数，常显；展开时同 ⋮ 悬停才浮现） -->
      {#if kn}
        {@const fo = !!pc.famFolded[s.id]}
        <button class="d-kids" class:closed={fo} aria-expanded={!fo} title={fo ? t('展开子会话（{n}）', { n: kn }) : t('收起子会话')}
          aria-label={fo ? t('展开子会话（{n}）', { n: kn }) : t('收起子会话')} onclick={(e) => pc.toggleFamily(e, s.id)}>
          {#if fo}<span class="d-kn">{kn}</span>{/if}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </button>
      {/if}
      <button class="d-more" aria-label={t('更多')} onclick={(e) => openMenu(e, 'session', s.id)}><span class="ic">&#xe062;</span></button>
    </div>
  {/snippet}

  <!-- 别家的子会话（12-06，全 agent 协作）：挂在它的 Claude 父会话那一家子末尾，样子同子会话行、字小一号；
       行首那一家的连接器方块，在跑时缩进带里一个点（主页通览同一份在跑表）；点了进那一家分页的那条会话。
       右键 / 手指长按原地松手出菜单，只有「移出会话树」一项（重命名、归档、删除在它自己那一家的分页里）；拖走＝引用那段对话，同工作组块里别家的行 -->
  {#snippet peerRow(k, indent)}
    {@const name = collabAgentName(k.agent)}
    {@const title = tr(k.title) || k.name || t('无标题')}
    {@const busy = hub.runs.some((r) => r && r.agent === k.agent && r.sessionId === k.id)}
    {@const { acts: _acts, over: _over, lifted, ...grab } = foreignRowDnd({ agent: k.agent, sessionId: k.id, title }, { mouse: pc.mouseDnd, onMenu: (f) => openMenu({ clientX: f.x, clientY: f.y }, 'peer', k.id) }) || {}}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="d-row d-peer child" class:indent class:lifted={!!lifted} class:menu-on={pc.menuFor?.kind === 'peer' && pc.menuFor.id === k.id}
      {...grab} oncontextmenu={(e) => rowCtx(e, 'peer', k.id)}>
      <button class="d-recent" title={name + ' · ' + title} aria-label={name + ' · ' + title} onclick={() => { closeDrawer(); openAgentSession({ agent: k.agent, sessionId: k.id }); }}>
        {#if busy}<span class="d-dot work"></span>{/if}
        <span class="d-pic" aria-hidden="true"><AgentTile agent={k.agent} size={15} /></span>
        <span class="d-title" use:marquee><span class="d-scroll">{title}</span></span>
      </button>
    </div>
  {/snippet}
  {#snippet peerRows(rows, indent)}
    {@const after = pc.peerKidsAfter(rows)}
    {#each rows as s (s.id)}
      {#if s.block}
        <!-- 工作组块（只在协作空间的项目里出现，见 sessionTree 的 plans）：锚点那条会话的位置换成块，块里不挂别家的子会话行；
             不缩进——头行的标志对着项目图标那一列 -->
        <div class="d-grp"><SideGroups agent="claude" gids={[s.block]} selected={pc.curId} {dark} onopen={openFromBlock} onmenu={menuFromBlock} dnd={dndFromBlock} /></div>
      {:else}
        {@render convRow(s, indent, false)}
        {#each after.get(s.id) || [] as k (k.agent + ':' + k.id)}{@render peerRow(k, indent)}{/each}
      {/if}
    {/each}
  {/snippet}

  <!-- 新会话的占位行：发送那一刻就有，id 回来换成真行（见 pendingNew）。还没有 id，点它只收抽屉 -->
  {#snippet pendRow(p, indent)}
    <div class="d-row" class:cur={p.key === pendingNew.mine && !session.id} class:indent>
      <button class="d-recent" onclick={closeDrawer}>
        <span class="d-dot work"></span>
        <span class="d-title" use:fadeOverflow><span class="d-scroll">{p.title || t('无标题')}</span></span>
      </button>
    </div>
  {/snippet}

  {#snippet archRow(s)}
    <!-- 已归档视图的一行：标题 + 所在项目 · 归档时间（跨项目平铺，得看得出是哪个项目的） -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="d-row arch" class:cur={s.id === pc.curId} class:menu-on={pc.menuFor?.kind === 'archived' && pc.menuFor.id === s.id} oncontextmenu={(e) => rowCtx(e, 'archived', s.id)}>
      <button class="d-recent" data-stage="sidebar.row" data-stage-key={s.id} onclick={() => openArchived(s)}>
        <span class="d-two">
          <span class="d-title" use:fadeOverflow>{tr(titleFor(s.id, s.title)) || t('无标题')}</span>
          <span class="d-sub">{#if projName(s.projectId)}{projName(s.projectId)}{' · '}{/if}{relTime(s.archivedAt || s.mtime)}</span>
        </span>
      </button>
      <button class="d-more" aria-label={t('更多')} onclick={(e) => openMenu(e, 'archived', s.id)}><span class="ic">&#xe062;</span></button>
    </div>
  {/snippet}

  <!-- 组内「显示更多 / 收起」：行首一枚 ⌄ / ⌃ 占在会话标题起点那一列，条数装进小方块——一眼看得出是「展开这一组」的开关，
       不是一条会话，也不会和分组标题（大写距、带细线）混成一样的灰字。n=0 即「收起」 -->
  {#snippet pager(busy, n, run, flat)}
    <button class="d-pager" class:flat class:up={!n} disabled={busy} onclick={run}>
      <svg class="d-pg-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.25L8 9.75l3.5-3.5"/></svg>
      <span>{busy ? t('加载中…') : n ? t('显示更多') : t('收起')}</span>
      {#if n && !busy}<span class="d-pg-n">{n}</span>{/if}
    </button>
  {/snippet}

  {#snippet projRow(p, i)}
    <!-- 协作空间（不是协作空间、协作没开时为 null，这一行与原来逐字相同）：内置的优先，插件的工作区外观整槽让位（待定点 8） -->
    {@const sp = pc.spaceOfProject.get(p.id) || null}
    {@const dc = sp ? null : decorFor('claude', p.path)}
    {@const nl = dc ? noteLine(dc) : ''}
    <!-- 插件给了外观：项目自成一块（极淡底 + 1px 细描边），名字下一行插件给的 note（不给就不写），右端对方的连接器方块（点了去哪由插件的 open 定），块内多一组对方的会话 -->
    <div class="d-pblock" class:ins={pc.insShown === i} class:deco={!!dc?.panel}>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="d-row proj" class:co={!!dc} class:two={!!nl} class:space={!!sp} title={p.path || ''} class:lifted={pc.liftedId === p.id}
      class:menu-on={pc.menuFor?.kind === 'project' && pc.menuFor.id === p.id}
      draggable={pc.mouseDnd ? 'true' : 'false'} ondragstart={(e) => onProjDragStart(e, p)} ondragend={onSideDragEnd}
      onpointerdown={(e) => projHoldDown(e, p)} onpointermove={projHoldMove} onpointerup={projHoldUp} onpointercancel={projHoldUp}
      oncontextmenu={(e) => rowCtx(e, 'project', p.id)}>
      <button class="d-recent" data-stage="sidebar.project" data-stage-key={p.id} onclick={() => newInProject(p)}>
        <span class="d-bub"><span class="ic pj">&#xe0c9;</span></span>
        {#if nl}
          <span class="d-two"><span class="d-title" use:fadeOverflow>{tr(p.name)}</span>{#key nl}<span class="d-sub d-note">{nl}</span>{/key}</span>
        {:else}
          <span class="d-title" use:fadeOverflow>{tr(p.name)}</span>
        {/if}
      </button>
      <!-- 和谁共用（另外几家的标志）；项目收起时再带上此刻的计数 -->
      <!-- 点这些标志 = 展开 / 收起（手机上协作空间的项目行不出箭头）；桌面上箭头平时不占位，悬停才把标志往左挤（维护者 12-10） -->
      {#if sp}<span class="d-space"><SpaceBadge agent="claude" space={sp} counts={!!pc.collapsed[p.id]} expanded={!pc.collapsed[p.id]} ontoggle={() => toggleFold({ stopPropagation() {} }, p.id)} {dark} /></span>{/if}
      {#if (pc.grouped.get(p.id) || []).length || (dc?.peerSessions || []).some((g) => g.items.length)}
        <button class="d-more d-fold" class:closed={!!pc.collapsed[p.id]} aria-label={pc.collapsed[p.id] ? t('展开会话') : t('收起会话')} onclick={(e) => toggleFold(e, p.id)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </button>
      {/if}
      <!-- 项目行不放 ⋮（11-24 维护者：插件的连接器方块进来后尾巴挤不下、压住名字）：菜单只从右键 / 触屏长按原地松手出（见 rowCtx、projHoldDown） -->
      {#if dc}<DecorTile item={dc} />{/if}
    </div>
    {#if !pc.collapsed[p.id] && !pc.projDragging}
      {@const pg = pc.paged.get(p.id)}
      {@const more = (pg?.rest || 0) + serverRest(p.id)}
      {#each pendIn(p.id) as pn (pn.key)}{@render pendRow(pn, true)}{/each}
      {#if dc}{#each pg?.rows || [] as s (s.id)}{@render convRow(s, true, true)}{/each}{:else}{@render peerRows(pg?.rows || [], true)}{/if}
      {#if more}
        <!-- 剩余数 = 本地还没放出来的 + 服务端还没拿到的（老会话翻页，见 loadOlder） -->
        {@render pager(!!pc.olderBusy[p.id], more, () => showMore(p.id), false)}
      {:else if pc.shown[p.id]}
        {@render pager(false, 0, () => showLess(p.id), false)}
      {/if}
      {#if dc}<PeerSessions item={dc} path={p.path} onopen={closeDrawer} />{/if}
    {/if}
    </div>
  {/snippet}


  <!-- 左上角标题 = claude.ai /code 原件「Claude Code」SVG 字标（14px 高、text-primary），不是文字 -->
  <div class="brand"><ClaudeCodeWordmark /></div>
  <!-- 列表段：只有它滚。首尾两条渐隐带是正文区同一套（app.css .scroll-fade-strip-*）：哪一头还有内容哪一头才出现，
       带子在滚动容器里面，所以不盖滚动条那一列 -->
  <div class="d-mid">
  <div class="d-body">
  <div class="scroll-fade-strip-top" aria-hidden="true"></div>
  <!-- 架子的底板（SideDock）：标题行坐不下入口图标时，它们停在字标下面这一排，这块垫在下面盖住滚过去的行 -->
  <div class="dk-shelf" aria-hidden="true"></div>
  <div class="d-in">
  <!-- 整列共用的悬停底色：跟着指针在行与行之间滑（lib/hoverGlide.js）；选中 / 分屏另一格的行有自己的底，滑到上面就淡掉 -->
  <div class="d-glide" aria-hidden="true" use:hoverGlide={{ items: '.d-row, .d-item', quiet: '.cur, .alt, .dnd-on, .lifted, .menu-on', paused: () => drag.on || !!pc.sideDrag || pc.projDragging }}></div>
  <!-- 入口行（主页 / 新对话 / 搜索 / 新建项目 / 新建临时对话 / 定时触发）：图标是 SideNavIcon 那一套（20 网格、线宽 1.15、18px，
       和项目行字形同粗同大），行带 cni-host 才会在悬停 / 聚焦 / 按下时演各自的微动作。设计稿 bridge前端设计/claude-nav-icons-demo。
       带 data-dock 的行滚到标题行底下时图标会停进标题行（SideDock）：名字要包在 .d-lab 里，图标从它上面滑过去时把它擦掉 -->
  {#if !pc.single}<button class="d-item cni-host" data-dock="home" onclick={slideOut}><span class="d-lead svg"><SideNavIcon name="home" /></span><span class="d-lab">{t('主页')}</span></button>{/if}
  <!-- 新对话（官方侧栏第一行 New session；S1-6）：落在当前项目，在临时对话里就落到最近用过的真实项目 -->
  <button class="d-item cni-host" data-dock="chat" data-stage="sidebar.new" onclick={newChat}><span class="d-lead svg"><SideNavIcon name="chat" /></span><span class="d-lab">{tc('claude', '新对话')}</span>{#if pointer.fine}<span class="d-kbd" aria-hidden="true">{NEW_KBD}</span>{/if}</button>
  <!-- 搜索会话（官方侧栏顶部的 Search，Ctrl+K）：标题 / 曾用名 / 全文，覆盖所有项目、临时对话与已归档会话 -->
  {#if pc.who}
    <button class="d-item cni-host" data-dock="search" onclick={openSearch}><span class="d-lead svg"><SideNavIcon name="search" /></span><span class="d-lab">{t('搜索')}</span>{#if pointer.fine}<span class="d-kbd" aria-hidden="true">{IS_MAC ? '⌘K' : 'Ctrl K'}</span>{/if}</button>
  {/if}
  <button class="d-item cni-host" onclick={openProjectModal}><span class="d-lead svg"><SideNavIcon name="project" /></span>{t('新建项目')}</button>
  <!-- 新建临时对话（原「新建快照」）：不进任何项目、放久了会清理——气泡尾角是三颗会散掉的点 -->
  <button class="d-item cni-host" disabled={!pc.quickProj || pc.quickBusy} data-dock="temp" onclick={newQuick}><span class="d-lead svg"><SideNavIcon name="temp" /></span><span class="d-lab">{t('新建临时对话')}</span></button>
  {#if pluginOn('routines')}<button class="d-item cni-host" onclick={openRoutines}><span class="d-lead svg"><SideNavIcon name="clock" /></span>{t('定时触发')}</button>{/if}
  {#if pc.sideApps.length}
    <!-- 应用：插件固定到 Claude 侧栏的应用，图标 + 名字；一个都没有整组不出 -->
    <div class="d-sec">{tc('插件', '应用')}</div>
    {#each pc.sideApps as a (a.key || appKeyOf(a))}
      {@const k = a.key || appKeyOf(a)}
      {@const src = appIconUrl(a, ui.theme === 'light')}
      <button class="d-item" class:cur={pc.sideApp === k} onclick={() => openSideApp(a)}>
        <span class="d-lead d-app" aria-hidden="true">{#if src && !pc.sideIconBad[k]}<img src={src} alt="" draggable="false" onerror={() => (pc.sideIconBad = { ...pc.sideIconBad, [k]: true })} />{:else}{@html uiIcon(a.icon?.name)}{/if}</span>
        <span class="d-app-t" use:fadeOverflow>{a.title || a.id}</span></button>
    {/each}
  {/if}
  {#if arch.view}
    <!-- 已归档视图（官方 Sessions 页的 Archived 标签 / 侧栏 Status=Archived）：抽屉内整页切换，平铺、按归档时间倒序，
         每行能打开看、取消归档、删除；底部「显示更多」走服务端分页。宽屏常驻侧栏与手机抽屉同一份。 -->
    <div class="d-arch-head">
      <button class="d-back" aria-label={t('返回')} onclick={closeArchivedView}><span class="ic">&#xe00c;</span></button>
      <span class="d-arch-t">{t('已归档')}</span>
      {#if arch.total}<span class="d-count">{arch.total}</span>{/if}
    </div>
    <div class="d-list">
      {#each arch.rows as s (s.id)}{@render archRow(s)}{/each}
      {#if !arch.rows.length}<div class="d-empty">{arch.loading ? t('加载中…') : t('暂无已归档的会话')}</div>{/if}
      {#if arch.more}
        <button class="d-pager flat" disabled={arch.loading} onclick={() => loadArchived(true)}>{arch.loading ? t('加载中…') : t('显示更多')}</button>
      {/if}
    </div>
  {:else}
  <!-- 临时对话区（原「快照」，S1-6）：全部还留着的临时对话，最近的在上；30 天没动才清理，先进回收站 -->
  {#if pc.quickProj && (pc.quickSessions.length || pc.quickBlank || pc.quickBin || pc.quickOrphRows.length || pc.pendQuick.length)}
    <!-- 回收站挂在分组标题行尾（12-10 维护者：原来它和「显示更多」都是列表末尾一行灰字，跟分组标题分不清）：
         它只装到期的临时对话，属于这一组；放在标题线的尽头，读作「这一组的附属入口」，不再像一条会话或一个标题 -->
    <div class="d-sec">
      <span class="d-sec-t">{tc('临时对话区', '临时对话')}</span>
      {#if pc.quickBin}
        <button class="d-bin" onclick={openBin} aria-label={t('回收站（{n}）', { n: pc.quickBin })} title={t('回收站（{n}）', { n: pc.quickBin })}>
          <span class="ic" aria-hidden="true">&#xe101;</span><span class="d-bin-n">{pc.quickBin}</span>
        </button>
      {/if}
    </div>
    <div class="d-list">
      {#each pc.pendQuick as pn (pn.key)}{@render pendRow(pn, false)}{/each}
      {#if pc.quickBlank && !pendingNew.mine && !pc.quickOrphRows.some((o) => o.id === session.projectId)}
        <div class="d-row cur"><button class="d-recent" onclick={closeDrawer}><span class="d-title" use:fadeOverflow>{t('新的临时对话')}</span></button></div>
      {/if}
      {#each pc.quickRows.rows as s (s.id)}{@render convRow(s, false)}{/each}
      <!-- 只有文件、没有对话的临时对话（删光了对话 / 老版本留下的）：点开在那只桶里开空白对话，工作台里看得见文件 -->
      {#each pc.quickRows.orph as o (o.id)}
        {@const od = quickWarnDays(o.id)}
        <div class="d-row" class:cur={pc.quickBlank && session.projectId === o.id}>
          <button class="d-recent" onclick={() => openOrphan(o.id)}>
            <span class="d-title" use:fadeOverflow>{t('{n} 个文件，暂无对话', { n: o.items || 0 })}</span>
            {#if od != null}<span class="d-exp" title={t('{n} 天后清理', { n: od })}>{od ? t('剩余 {n} 天', { n: od }) : t('今日清理')}</span>{/if}
          </button>
        </div>
      {/each}
      {#if pc.quickRows.rest}
        {@render pager(pc.quickOlderBusy, pc.quickRows.rest, showMoreQuick, true)}
      {:else if pc.shownQuick}
        {@render pager(false, 0, () => (pc.shownQuick = 0), true)}
      {/if}
    </div>
  {/if}
  {#if pc.starred.length}
    <div class="d-sec">{tc('名词', '收藏')}</div>
    <div class="d-list">{@render peerRows(pc.starred, false)}</div>
  {/if}
  <div class="d-sec">{tc('claude', '项目')}</div>
  <!-- 项目列表整张是排序落点：鼠标走 HTML5 dragover/drop，手指走长按拿起（use:dropZone） -->
  <div class="d-list d-projs" class:reordering={pc.projDragging} class:ins-end={pc.insShown >= 0 && pc.insShown === pc.realProjects.length}
    role="list" use:dropZone={projListZone} ondragover={onProjDragOver} ondragleave={onProjDragLeave} ondrop={onProjDrop}>
    {#each pc.realProjects as p, i (p.id)}{@render projRow(p, i)}{/each}
    {#if !pc.realProjects.length}<div class="d-empty">{pc.who ? t('加载中…') : t('登录后显示')}</div>{/if}
  </div>
  {#if pc.background.count}
    <!-- 后台：agent 或插件开的后台会话，做完不通知、不进上面的列表。默认收起，标题整行是开关；样子与 Antigravity 侧栏同一组 -->
    <div class="d-sec d-bg">
      <button class="d-sec-btn" aria-expanded={pc.background.open} onclick={pc.background.toggle}>
        <span>{t('后台')}</span><span class="d-sec-n">{pc.background.count}</span>
        <svg class="d-sec-chev" class:closed={!pc.background.open} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
      </button>
    </div>
    {#if pc.background.open}
      <div class="d-list">
        {#each pc.background.rows as s (s.id)}{@render convRow(s, false)}{/each}
        {#if !pc.background.rows.length && pc.background.busy}<div class="d-empty">{t('加载中…')}</div>
        {:else if pc.background.more}{@render pager(pc.background.busy, pc.background.count - pc.background.rows.length, pc.background.showMore, true)}{/if}
      </div>
    {/if}
  {/if}
  <!-- 「已归档（n）」入口：项目列表最底下一行，点进去是已归档视图（没有归档过的会话就不出现） -->
  {#if arch.count}
    <button class="d-item d-arch-ent" onclick={openArchivedView}><span class="ic d-lead">&#xe008;</span>{t('已归档')}<span class="d-count">{arch.count}</span></button>
  {/if}
  {/if}
  </div>
  <div class="scroll-fade-strip-bottom" aria-hidden="true"></div>
  </div>
  </div>
  <!-- 账户卡：列表段外面的最后一段，不随列表滚。单 agent 模式下设置 / 账户 / 关于与更新都从这里进；
       常规模式菜单里多一项「主页」 -->
  <div class="d-foot">
    <button class="d-me" class:open={!!pc.umAnchor} onclick={toggleUserMenu} aria-haspopup="menu" aria-expanded={!!pc.umAnchor}
      title={t('设置与账户')}>
      <span class="av" class:img={!!pc.meAvatar}>{#if pc.meAvatar}<img src={pc.meAvatar} alt="" draggable="false" />{:else}{pc.meInitial}{/if}</span>
      <span class="d-me-n">{pc.meName}{#if pc.meRole}<span class="d-me-r">{` · ${pc.meRole}`}</span>{/if}</span>
      {#if pc.single && updateInfo.available}<span class="d-me-dot" title={t('有新版本')}></span>{/if}
      <span class="d-me-chev" aria-hidden="true">&#xe027;</span>
    </button>
  </div>
  <!-- 收进标题行的入口图标：盖在整个侧栏上的一层，不吃指针，坐稳的那几枚才能点 -->
  <SideDock items={dockItems} />

  <!-- 行菜单：从 ⋮（或右键 / 长按的那一点）那一角长出来，走得比来得快；Esc、方向键、关后还焦点在 use:menuNav。
       遮罩和面板必须是这个 {#if} 的直接内容，退场才播；退场那一小段遮罩不再拦点击（backdropOut）。 -->
  {#if pc.menuFor}
    <button class="rowmenu-bd" data-mm-bd tabindex="-1" aria-label={t('关闭')} onclick={closeMenu} out:backdropOut></button>
    <div class="rowmenu mm-stagger" role="menu" style={pc.menuStyle}
      use:menuNav={{ onClose: closeMenu, trigger: () => pc.menuTrigger }} transition:menuPop={{ at: () => pc.menuAt }}>
      {#if pc.menuFor.kind === 'session'}
        {@const mq = menuSession()}
        {#if isQuickSession(mq)}
          <!-- 临时对话：收藏 / 归档对它没意义（不进收藏区、不归档），换成「存为工作空间」；快到清理时多一项「继续保留」 -->
          <button role="menuitem" disabled={pc.quickBusy} onclick={() => saveQuick(mq.projectId, mq)}><span class="ic mi">&#xe0c9;</span>{t('保存为工作空间')}</button>
          {#if quickWarnDays(mq.projectId) != null}
            <button role="menuitem" disabled={pc.quickBusy} onclick={() => keepQuick(mq.projectId)}><span class="ic mi">&#xe03b;</span>{t('继续保留')}</button>
          {/if}
        {:else if !mq?.background || isStarred(mq.id)}
          <!-- 后台会话不进收藏区：先取消后台才有意义 -->
          <button role="menuitem" onclick={() => doStar(pc.menuFor.id)}><span class="ic mi">&#xe0bd;</span>{isStarred(pc.menuFor.id) ? t('取消收藏') : t('收藏')}</button>
        {/if}
        <button role="menuitem" onclick={() => doRename(menuSession())}><span class="ic mi">&#xe064;</span>{t('重命名')}</button>
        {#if mq?.background}
          <button role="menuitem" onclick={() => doLeaveBackground(mq.id)}><span class="ic plg-ic" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.75 7.25 8 3l4.25 4.25"/></svg></span>{t('取消后台')}</button>
        {/if}
        {#if !isQuickSession(mq)}
          <!-- 归档（官方 remove 组）：在工作 / 在等回答的会话不能归档（官方同款） -->
          {@const ms = menuSession()}
          <button role="menuitem" disabled={!!(ms && (ms.thinking || ms.pending))} title={ms && (ms.thinking || ms.pending) ? t('无法归档运行中的会话') : undefined}
            onclick={() => doArchive(ms)}><span class="ic mi">&#xe008;</span>{t('归档')}</button>
        {/if}
        {@const gi = groupItemsOf(mq)}
        {#if gi.length}
          <div class="rowmenu-sep" role="presentation"></div>
          {#each gi as it (it.key)}
            <button role="menuitem" class:sub={it.sub} disabled={it.busy} data-mm-stay={it.stay ? '' : undefined} aria-expanded={it.stay ? it.open : undefined}
              onclick={() => { if (!it.stay) closeMenu(); runGroupItem(it); }}><span class="ic plg-ic" aria-hidden="true">{@html it.svg}</span><span class="plg-lab">{it.label}</span></button>
          {/each}
          {#if !pluginUi.sessionActions.length}<div class="rowmenu-sep" role="presentation"></div>{/if}
        {/if}
        {#if pluginUi.sessionActions.length}
          <!-- 插件的会话动作（ctx.ui.sessionAction）：交给插件的 handler，带上会话 id 与标题 -->
          <div class="rowmenu-sep" role="presentation"></div>
          {#each pluginUi.sessionActions as pa (pa.plugin + '/' + pa.id)}
            <button role="menuitem" title={pa.pluginName} onclick={() => runSessionAction(pa, mq)}><span class="ic plg-ic" aria-hidden="true">{@html uiIcon(pa.icon)}</span><span class="plg-lab">{pa.label}</span></button>
          {/each}
          <div class="rowmenu-sep" role="presentation"></div>
        {/if}
        <button class="danger" role="menuitem" data-mm-stay={pc.delConfirm ? undefined : ''} onclick={() => (pc.delConfirm ? doDelete(pc.menuFor.id) : (pc.delConfirm = true))}><span class="ic mi">&#xe101;</span>{pc.delConfirm ? tc('claude', '确认删除') : t('删除')}</button>
      {:else if pc.menuFor.kind === 'archived'}
        <button role="menuitem" onclick={() => doUnarchive(pc.menuFor.id)}><span class="ic mi">&#xe008;</span>{t('取消归档')}</button>
        <button class="danger" role="menuitem" data-mm-stay={pc.delConfirm ? undefined : ''} onclick={() => (pc.delConfirm ? doDelete(pc.menuFor.id) : (pc.delConfirm = true))}><span class="ic mi">&#xe101;</span>{pc.delConfirm ? tc('claude', '确认删除') : t('删除')}</button>
      {:else if pc.menuFor.kind === 'peer'}
        <button role="menuitem" onclick={() => doRemovePeer(pc.menuFor.id)}><span class="ic plg-ic" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M13 12.5H8a2.8 2.8 0 0 1-2.8-2.8V3.5M2.7 6l2.5-2.5L7.7 6"/></svg></span><span class="plg-lab">{t('移出会话树')}</span></button>
      {:else}
        <button role="menuitem" onclick={() => doRenameProject(menuProject())}><span class="ic mi">&#xe064;</span>{t('重命名')}</button>
        <!-- 归档全部会话（官方分组菜单的 Archive all）：组里有会话才出（工作组块：锚在本页会话上的才算，只有别家会话的活动组不算） -->
        {#if (pc.grouped.get(pc.menuFor.id) || []).some((s) => !s.block || s.members?.length) || pc.projCounts[pc.menuFor.id]}
          <button role="menuitem" onclick={() => doArchiveProject(menuProject())}><span class="ic mi">&#xe008;</span>{t('归档全部会话')}</button>
        {/if}
        {@const mp = menuProject()}
        <!-- 协作空间（全 agent 协作）：这个项目的文件夹设为 / 取消协作空间；这一家没在参与名单里时是「加入」。判断四个分页共用
             （lib/collab/spaceSwitch.svelte.js），这一行是这一页自己的：同菜单里别的项一样的行，图形是两枚相叠的圆（线宽同项目字形）。
             取消的是上级目录那个协作空间时，把它的名字写在后面 -->
        {@const sw = projectSwitch(mp)}
        {#if sw}
          <button role="menuitem" disabled={sw.busy} onclick={() => doSpaceSwitch(mp)}>
            <span class="ic plg-ic" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="5.9" cy="8" r="3.9"/><circle cx="10.1" cy="8" r="3.9"/></svg></span>
            <span class="plg-lab">{sw.state === 'on' ? t('取消协作空间') : sw.state === 'out' ? t('加入协作空间') : t('设为协作空间')}</span>
            {#if sw.state !== 'off' && !sw.own}<span class="sw-of">{sw.name}</span>{/if}
          </button>
        {/if}
        {@const wsItems = mp?.path ? workspaceMenuItems('claude', { path: mp.path }) : []}
        {#if wsItems.length}
          <!-- 插件的文件夹菜单项（ctx.ui.workspaceAction）：确认框由 ClaudeWorkspaceDialog 画 -->
          <div class="rowmenu-sep" role="presentation"></div>
          {#each wsItems as wa (wa.plugin + '/' + wa.id)}
            <button role="menuitem" class:danger={wa.danger} title={wa.pluginName} onclick={() => runWsAction(wa, mp)}><span class="ic plg-ic" aria-hidden="true"><WorkspaceIcon name={wa.icon} /></span><span class="plg-lab">{tr(wa.label)}</span></button>
          {/each}
          <div class="rowmenu-sep" role="presentation"></div>
        {/if}
        <!-- 默认工作空间只能改名，不能删（服务端也拦） -->
        {#if !menuProject()?.def}
          <button class="danger" role="menuitem" data-mm-stay={pc.delConfirm ? undefined : ''} onclick={() => (pc.delConfirm ? doDeleteProject(pc.menuFor.id) : (pc.delConfirm = true))}><span class="ic mi">&#xe101;</span>{pc.delConfirm ? tc('claude', '确认删除') : t('删除项目')}</button>
        {/if}
      {/if}
    </div>
  {/if}

<style>
  /* 字标行：官方标题栏里字标垂直居中、高 14px；这里给 44px 行高（与原 21px 衬线文字的占位持平），
     下留 2px 让字标视觉上略高于几何中线。颜色 = 官方 text-primary。 */
  /* 侧栏三段里的第一段（不滚）。侧栏展开时开关（SidebarToggle）坐在这一行右端，字标和开关之间是入口图标的座位（SideDock）。
     position: relative：SideDock 沿 offsetParent 链量字标的位置。 */
  .brand { position: relative; z-index: 3; display: flex; align-items: center; flex: none; height: calc(44px + max(10px, var(--sat)));
    padding: max(10px, var(--sat)) 18px 2px; background: var(--bg); transition: background-color .25s ease; color: var(--text); }
  /* 第二段：列表。.d-mid 占住剩下的高度，.d-body 铺满它来滚（别叫 .d-scroll：那是会话标题跑马灯里层的名字）——滚动条因此只在这一段，不穿过标题行和账户卡。
     两条渐隐带的尺寸：上 30（列表从标题行底下化掉）、下 40（账户卡上方多留一点，最后一行不显得被压着）；
     --scroll-fade-size 是注册过的不继承属性，必须写在带子自己身上。
     行都放在 .d-in 里：它是悬停底色（.d-glide）的定位框，也是「列表有多高」的那个盒子。 */
  .d-mid { position: relative; flex: 1; min-height: 0; }
  .d-body { position: absolute; inset: 0; overflow-y: auto; overflow-x: hidden; --scroll-fade-color: var(--bg); }
  .d-body > .scroll-fade-strip-top { --scroll-fade-size: 30px; top: var(--dk-shelf-h, 0px); }
  /* 架子的底板：和渐隐带一样吸顶、用负外边距不占位。高度（--dk-shelf-h，写在 .d-body 上）、不透明度、吃不吃指针都由
     SideDock 给；没用架子时高度是 0。上面那条渐隐带跟着挪到它下面，列表从架子底下化掉。
     它在滚动容器里面，所以手指按在架子的空处照样能拖动列表。z 压过行里的拖拽插入线（2），在图标那一层（4）下面。 */
  .dk-shelf { position: sticky; top: 0; z-index: 3; height: var(--dk-shelf-h, 0px); margin-bottom: calc(-1 * var(--dk-shelf-h, 0px));
    background: var(--bg); opacity: 0; pointer-events: none; transition: background-color .25s ease; }
  .d-body > .scroll-fade-strip-bottom { --scroll-fade-size: 40px; }
  .d-in { position: relative; display: flex; flex-direction: column; padding: 0 8px 10px; }
  /* 桌面壳 WCO：字标行整行划进窗口拖拽区（维护者 09-23：顶部可拖范围太窄、不明显）。DesktopChrome 那条
     全局 `html[data-wco] .brand{no-drag}` 是给主页可点的 BrandTitle 打的洞，这里的字标只是一枚 img，
     不可点——作用域类多一级优先级压过它。字标行（drawer 顶 10 + 44 = 54px）比 40px 标题栏带更深，
     左上角那一块从窗口顶到「主页」上沿都能拖。 */
  :global(html[data-wco="1"]) .brand { -webkit-app-region: drag; user-select: none; }
  /* —— claude.ai 同款侧栏（实测规格：行高 32/圆角 8/字号 14/悬停 rgba .06；⋮ 16px/530、气泡 e037）——
     入口行（11-28 重画）：左内边距 8、图标格 20 宽 → 图标中心 26、文字起点 44，和项目行（8 + 20 格 + 8）落在同一根竖线上；
     原来是 padding 10 + 22 格，整列比项目行偏右 3–4px。图标见 SideNavIcon。 */
  .d-item { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 8px; font-size: 14px; color: var(--serif); text-align: left; transition: background-color .12s ease, color .12s ease; }
  .d-item:active { background: var(--hover); color: var(--text); }
  .d-item:disabled { color: var(--muted); }
  /* 图标放手后行里这枚隐身（SideDock 那一层的同一枚接着走），名字随图标经过被擦掉；--dk-icon / --dk-lab 由 SideDock 逐帧写，
     悬停才露的快捷键也读 --dk-lab */
  .d-lead { width: 20px; text-align: center; font-size: 20px; font-weight: 430; color: var(--serif); flex: none; opacity: var(--dk-icon, 1); }
  .d-lab { opacity: var(--dk-lab, 1); }
  /* 入口图标格：高 17 = 行内文字行高，18px 的 svg 上下各溢出半像素，行高不变（33.3，同项目行） */
  /* 「已归档」入口还是 Anthropicons 字形：和项目行同号（18px / 433），不再比整列大一圈 */
  .d-arch-ent .d-lead { font-size: 18px; font-weight: 433; }
  .d-lead.svg { height: 17px; display: flex; align-items: center; justify-content: center; }
  /* 侧栏应用：图片图标按 16px 圆角小方块放（同字形图标的视觉大小），内置字形是 svg */
  .d-lead.d-app { display: flex; align-items: center; justify-content: center; }
  .d-lead.d-app img { width: 18px; height: 18px; object-fit: contain; border-radius: 4px; }
  .d-lead.d-app :global(svg) { width: 16px; height: 16px; }
  .d-app-t { --mq-fade: 24px; flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .d-item.cur { background: var(--hover); color: var(--text); }
  /* 临时对话快到清理：行尾一枚「n 天」，悬停时让位给 ⋮ */
  .d-exp { flex: none; margin-left: auto; padding: 0 4px 0 0; font-size: 12px; color: var(--warn); font-variant-numeric: tabular-nums; transition: opacity .12s ease; }
  @media (hover: hover) { .d-row:hover .d-exp, .d-row:has(:focus-visible) .d-exp, .d-row.menu-on .d-exp { opacity: 0; } }
  /* 项目对话：标题前的项目字形（跟标题同色、略淡）；讨论串在等你：行尾琥珀点（同侧栏「等人」那枚的颜色），悬停时让位给 ⋮ */
  .d-pj { flex: none; width: 15px; height: 15px; margin-right: -2px; color: var(--muted); }
  .d-row.cur .d-pj { color: var(--text); }
  .d-pwait { flex: none; width: 7px; height: 7px; margin: 0 6px 0 auto; border-radius: 50%; background: var(--warn); transition: opacity .12s ease; }
  @media (hover: hover) { .d-row:hover .d-pwait, .d-row:has(:focus-visible) .d-pwait, .d-row.menu-on .d-pwait { opacity: 0; } }
  /* 插件应用开的对话：行尾一枚应用名小标签（淡底、不抢标题），悬停时让位给 ⋮；后面还有等你点 / 剩 n 天时紧挨着排。
     类名别和「应用」组的图标框 .d-lead.d-app 共用，否则这里的淡底、内边距和 margin auto 会落到图标框上 */
  .d-apptag { flex: none; max-width: 42%; margin: 0 4px 0 auto; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 5px;
    font-size: 11px; color: var(--muted); background: color-mix(in srgb, var(--text) 8%, transparent); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: opacity .12s ease; }
  .d-apptag ~ .d-pwait, .d-apptag ~ .d-exp { margin-left: 2px; }
  @media (hover: hover) { .d-row:hover .d-apptag, .d-row:has(:focus-visible) .d-apptag, .d-row.menu-on .d-apptag { opacity: 0; } }

  /* 分组标题（12-10 改）：原来是 12px 灰字，和组末尾「显示更多」「回收站」同色同号、同一根左线，四行灰字叠在一起要停下来分辨。
     现在标题读作「分隔」：小一号、加粗一档、拉开字距，后面一根细线一直拉到右缘；上方多留一点气口，组与组分得开。
     组的附属入口（回收站）坐在细线尽头。可点的东西一律不长这样 */
  .d-sec { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 11.5px; font-weight: 560; letter-spacing: .06em;
    padding: 18px 4px 6px 10px; }
  .d-sec::after { content: ''; order: 1; flex: 1; min-width: 12px; height: 1px; background: var(--divider); }
  .d-sec > .d-bin { order: 2; }
  /* 能收起的分组：标题本身是开关，箭头紧跟数量 */
  .d-sec-btn { display: inline-flex; align-items: center; gap: 6px; margin: -4px -6px; padding: 4px 6px; border-radius: 6px;
    color: inherit; font: inherit; letter-spacing: inherit; transition: background-color .12s ease, color .12s ease; }
  .d-sec-n { letter-spacing: 0; font-weight: 400; font-variant-numeric: tabular-nums; }
  .d-sec-chev { width: 12px; height: 12px; transition: transform .18s ease; }
  .d-sec-chev.closed { transform: rotate(-90deg); }
  .d-sec-btn:active { background: var(--hover-strong); color: var(--text); }
  @media (hover: hover) { .d-sec-btn:hover { background: var(--hover); color: var(--text); } }
  @media (pointer: coarse) { .d-sec-btn { margin: -9px -8px; padding: 9px 8px; } }
  /* 回收站：细线尽头一枚垃圾桶 + 条数，平时淡，悬停 / 按下才有底；触屏放大到 28 好按（负外边距不撑高标题行） */
  .d-bin { flex: none; display: inline-flex; align-items: center; gap: 3px; height: 22px; margin: -4px 0; padding: 0 6px 0 5px; border-radius: 6px;
    color: var(--muted); font-size: 12px; font-weight: 400; letter-spacing: 0; font-variant-numeric: tabular-nums;
    transition: background-color .12s ease, color .12s ease; }
  .d-bin .ic { font-size: 15px; font-weight: 450; line-height: 1; }
  .d-bin-n { line-height: 1; }
  .d-bin:active { background: var(--hover-strong); color: var(--text); }
  @media (hover: hover) { .d-bin:hover { background: var(--hover); color: var(--text); } }
  @media (pointer: coarse) { .d-bin { height: 28px; margin: -7px -2px; padding: 0 8px 0 7px; } }
  .d-list { display: flex; flex-direction: column; }
  .d-row { position: relative; display: flex; align-items: center; border-radius: 8px; margin-bottom: .5px; transition: background-color .12s ease; }
  /* 拎着文件悬在某条会话上：这条亮起来，松手＝切过去并挂进它的输入栏 */
  .d-row.dnd-on { background: color-mix(in srgb, var(--coral) 22%, transparent); box-shadow: inset 0 0 0 1.5px var(--coral); }
  .d-row.cur { background: var(--hover-strong); }
  /* 菜单开着的那一行：垫上悬停底、⋮ 留在原位并保持按下的样子——焦点进了菜单、鼠标也挪到菜单上，
     这一行已经不是悬停 / 焦点在行内了，不留着的话 ⋮ 会在菜单开着时自己消失，也看不出菜单是哪一行的。
     下面凡是「键盘焦点在这一行里」的行内规则都带一份 .menu-on（标题让位、行尾标记隐去）。
     这些规则只认键盘焦点（:has(:focus-visible)）：鼠标点过的按钮会一直留着焦点，认「焦点在行内」的话
     那一行的 ⋮ 和收窄的标题就一直挂着，像悬停态卡住了。 */
  .d-row.menu-on { background: var(--hover); }
  .d-row.cur.menu-on { background: var(--hover-strong); }
  .d-row.menu-on .d-title { color: var(--text); }
  .d-row.menu-on > .d-more { background: var(--hover-strong); color: var(--text); }
  .d-row.cur .d-title { color: var(--text); }
  /* 分屏里另一格正开着的会话：浅一档的底 + 左侧一道细线，看得出「它也在屏上」 */
  .d-row.alt { background: var(--hover); box-shadow: inset 2px 0 0 color-mix(in srgb, var(--coral) 55%, transparent); }
  .d-row.alt .d-title { color: var(--text); }
  /* 被拎起来的那一行留在原处淡着（拖拽图/幽灵才是「手里那份」） */
  .d-row.lifted { opacity: .38; }
  .d-row[draggable="true"] { -webkit-user-drag: element; }
  /* 项目排序：拖项目时会话行整体收起（只剩一行行项目），插入线画在目标块上沿 / 列表末尾 */
  .d-pblock { position: relative; }
  .d-projs { position: relative; }
  .d-projs.reordering { padding-bottom: 18px; }
  .d-pblock.ins::before, .d-projs.ins-end::after { content: ''; position: absolute; left: 6px; right: 6px; height: 2px; border-radius: 2px;
    background: var(--coral); pointer-events: none; z-index: 2; }
  .d-pblock.ins::before { top: -1px; }
  /* 插件外观（工作区插槽）：项目自成一块。外扩 2px 再内衬 2px，块里每一行的几何和没外观时一样；
     底和描边 200ms 淡进（ease-out），没有彩边、不发光 */
  .d-pblock { border-radius: 10px; box-shadow: inset 0 0 0 1px transparent;
    transition: background-color 200ms cubic-bezier(.165, .84, .44, 1), box-shadow 200ms cubic-bezier(.165, .84, .44, 1); }
  .d-pblock.deco { background: var(--cc-box); box-shadow: inset 0 0 0 1px var(--cc-box-bd); margin: 2px -2px 6px; padding: 3px 2px 4px; }
  .d-pblock.deco + .d-pblock.deco { margin-top: 0; }
  /* 两行的项目行：图标、折叠钮、方块都对齐第一行（名字）；小字那一行从名字下面一直铺到块的右缘（压在尾按钮下面，
     不跟它们抢宽度——手机上折叠钮常显，小字挤在它左边会只剩半句）。
     折叠钮和普通项目行一样待在排版流里（桌面悬停才浮现，位置常留）：名字照常在它前面截断，不会再被压住。
     原来它和 ⋮ 悬浮在名字上、只靠两行时的渐隐让位，单行名字（插件不给小字）就被盖住了——11-24 去掉 ⋮ 时一起改回来 */
  .d-row.proj.co { align-items: flex-start; }
  .d-row.proj.co .d-recent { align-items: flex-start; }
  .d-row.proj.co.two .d-recent { padding-top: 7px; padding-bottom: 25px; }
  .d-row.proj.co .d-title { font-weight: 500; color: var(--text); }
  .d-row.proj.co .d-note { position: absolute; left: 36px; right: 10px; top: 28px; pointer-events: none; }
  .d-row.proj.co > .d-more, .d-row.proj.co > :global(.dtile) { margin-top: 3px; }
  .d-note { animation: dNoteIn 200ms cubic-bezier(.165, .84, .44, 1) both; }
  @keyframes dNoteIn { from { opacity: 0; transform: translateY(3px); } }
  /* 「谁开的」小方块：缩进带里正对项目图标那一列（同 .d-dot 的位置），收藏区没有缩进带就内联在标题前 */
  .d-by { flex: none; display: inline-flex; line-height: 0; margin-right: -2px; }
  .d-row.indent .d-by { position: absolute; left: -21.5px; top: 50%; transform: translateY(-50%); margin: 0; }
  .d-row.indent.child .d-by { left: -39.5px; }
  /* 共用块里的状态在行尾：在跑 = 官方星芒，等你 = 琥珀点；悬停时让位给 ⋮ */
  .d-spark { flex: none; display: inline-flex; margin: 0 6px 0 auto; color: var(--coral); transition: opacity .12s ease; }
  .d-row.indent .d-dot.d-end { position: static; transform: none; margin: 0 10px 0 auto; transition: opacity .12s ease; }
  .d-apptag ~ .d-spark, .d-pwait ~ .d-spark, .d-exp ~ .d-spark, .d-apptag ~ .d-dot.d-end { margin-left: 2px; }
  @media (hover: hover) { .d-row:hover .d-spark, .d-row:has(:focus-visible) .d-spark, .d-row.menu-on .d-spark, .d-row:hover .d-end, .d-row:has(:focus-visible) .d-end, .d-row.menu-on .d-end { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .d-note { animation: none; } .d-pblock { transition: none; } }
  .d-projs.ins-end::after { bottom: 16px; }
  /* 会话缩进到项目标题文字正下方（项目行 8 padding + 20 图标 + 8 gap = 36 − 本行 8 padding） */
  .d-row.indent { margin-left: 28px; }
  /* 子会话（官方 Desktop 子会话树）：再缩 18px，左侧一根细竖线对齐父行标题起点（28+8=36px）；
     相邻子行的竖线首尾相接成一条（行间 .5px 缝用 -1px 盖住）。 */
  .d-row.indent.child { margin-left: 46px; }
  /* 收藏区的子行（根被收藏、一家子跟过来）：那里没有 28px 缩进带，只缩 18px，竖线同样对齐父行标题起点（8px） */
  .d-row.child:not(.indent) { margin-left: 18px; }
  .d-row.child::before { content: ''; position: absolute; left: -10px; top: -1px; bottom: -1px; width: 1px; background: var(--divider); pointer-events: none; }
  .d-recent { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 8px 2px 8px 8px; border-radius: 8px; text-align: left; color: var(--serif); font-size: 14px; }
  .d-recent:active { background: var(--hover); }
  .d-bub { position: relative; width: 20px; height: 20px; flex: none; display: flex; align-items: center; justify-content: center; }
  /* 项目图标 = claude.ai 同款动态字形：Anthropicons 的 ANIM 变体轴（0→100 盒盖展开），
     悬停/按下经已注册的 --ca-anim（app.css @property）过渡驱动，回弹曲线与官网一致。 */
  .d-bub .pj { font-size: 18px; color: var(--serif);
    font-variation-settings: "ANIM" var(--ca-anim, 0), "ANM2" 0, "opsz" 20, "wght" 433;
    transition: --ca-anim .3s cubic-bezier(.34, 1.3, .64, 1); }
  .d-row.proj:active .pj { --ca-anim: 100; }
  /* 标题：放不下时右缘渐隐（data-ov 由 lib/marquee.js 或 lib/fadeOverflow.js 挂），渐隐区宽 --mq-fade（跑马灯也按它算滚动终点）。
     省略号只是没挂上动作时的退路。
     行尾的东西挡住标题时，标题框的右缘停在「挡住它的那枚图形的墨迹」左边 4px（维护者 12-11：原来各行离得参差不齐、也偏远）——
     渐隐走到框缘正好消失在图形跟前。按钮内紧跟标题的小标记（应用名、剩 n 天、等你点）：flex 间距 8 减掉这 4 */
  .d-title { --mq-fade: 24px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .d-recent > .d-title:not(:last-child) { margin-right: -4px; }
  /* 别家的子会话：字小一号（同共用项目块里「对方的会话」那一组），行首那一家的连接器方块 */
  .d-peer .d-recent { font-size: 13px; }
  .d-pic { flex: none; display: inline-flex; line-height: 0; }
  /* —— 会话标题跑马灯（官方实测规格，配 lib/marquee.js；data-* 运行时属性须 :global 保住
     scoped 规则不被编译器剪掉）——
     溢出（data-ov）：右缘渐隐 24px 替代省略号（12-11 起定长，原来按宽度 85%→99%，宽窄不一的行渐隐长短不一）；
     悬停行：标题框收窄给 ⋮ 让位，渐隐跟着新的框缘走；左侧 12px 只在开滚（data-run）后出现；
     开滚：内层 translateX(-溢出-44) 匀速 50px/s（--mq-x/--mq-dur 由 action 算好），
     离开行 data-run 摘除 → transition 失效瞬时弹回（官方无回程动画）。 */
  .d-scroll { display: inline-block; white-space: nowrap; vertical-align: top; }
  .d-title:global([data-ov]), .d-app-t:global([data-ov]) { text-overflow: clip;
    mask-image: linear-gradient(to right, transparent, #000 var(--mq-lf, 0px), #000 calc(100% - var(--mq-fade)), transparent);
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--mq-lf, 0px), #000 calc(100% - var(--mq-fade)), transparent); }
  .d-title:global([data-run]) .d-scroll { transform: translateX(calc(-1 * var(--mq-x, 0px)));
    transition: transform var(--mq-dur, 0s) linear; }
  /* 协作空间的项目行：名字与折叠钮之间「和谁共用」（收起时带计数）；工作组块不进缩进带，行间距同会话行 */
  .d-space { flex: none; display: inline-flex; align-items: center; padding: 0 6px 0 2px; }
  .d-space:empty { display: none; }
  /* 协作空间的项目行（有「和谁共用」那一枚时）：标志平时就站在行尾，折叠钮不占位；
     桌面上悬停 / 键盘聚焦时折叠钮从零宽长出来，把标志往左挤；触屏上不出折叠钮，点标志就是展开 / 收起（维护者 12-10） */
  /* 「属于别处的工作组」那枚标记：站在行尾；悬停时 ⋮ 浮在行尾，标记往左让出它的位置 */
  .d-row > :global(.co-aw) { margin-left: -3px; margin-right: 4px; transition: margin-right .18s cubic-bezier(.3, .9, .3, 1), background-color .15s, color .15s; }
  @media (hover: hover) {
    .d-row:hover > :global(.co-aw), .d-row:has(:focus-visible) > :global(.co-aw), .d-row.menu-on > :global(.co-aw) { margin-right: 32px; }
    /* 名下有子会话、展开着的行：悬停时折叠钮浮在 ⋮ 左边，标记再往左让一格。
       收起着的行：折叠钮在排版流里、排在标记后面，⋮ 的位子由它让（.d-kids.closed 的 margin-right），标记照常贴着它 */
    .d-row.fam:not(.folded):hover > :global(.co-aw), .d-row.fam:not(.folded):has(:focus-visible) > :global(.co-aw), .d-row.fam:not(.folded).menu-on > :global(.co-aw) { margin-right: 64px; }
    .d-row.folded:hover > :global(.co-aw), .d-row.folded:has(:focus-visible) > :global(.co-aw), .d-row.folded.menu-on > :global(.co-aw) { margin-right: 4px; }
  }
  .d-row.proj.space:has(:global(.co-sb)) .d-space { padding-right: 10px; transition: padding-right .2s cubic-bezier(.3, .9, .3, 1); }
  .d-row.proj.space:has(:global(.co-sb)) > .d-fold { width: 0; margin-right: 0; overflow: hidden; opacity: 0; pointer-events: none;
    transition: width .2s cubic-bezier(.3, .9, .3, 1), margin-right .2s cubic-bezier(.3, .9, .3, 1), opacity .12s ease; }
  @media (hover: hover) {
    .d-row.proj.space:has(:global(.co-sb)):hover .d-space, .d-row.proj.space:has(:global(.co-sb)):has(:focus-visible) .d-space,
    .d-row.proj.space:has(:global(.co-sb)).menu-on .d-space { padding-right: 2px; }
    .d-row.proj.space:has(:global(.co-sb)):hover > .d-fold, .d-row.proj.space:has(:global(.co-sb)):has(:focus-visible) > .d-fold,
    .d-row.proj.space:has(:global(.co-sb)).menu-on > .d-fold { width: 28px; margin-right: 2px; opacity: 1; pointer-events: auto; }
  }
  @media (prefers-reduced-motion: reduce) { .d-row.proj.space .d-space, .d-row.proj.space > .d-fold { transition: none; } }
  .d-grp { margin: 1px 0; }
  .d-more { width: 28px; height: 28px; margin-right: 2px; border-radius: 6px; display: flex; align-items: center; justify-content: center; color: var(--muted); flex: none; transition: color .12s ease, opacity .12s ease; }
  .d-more:active { background: var(--hover-strong); }
  .d-more .ic { font-size: 16px; font-weight: 530; }
  /* 触屏（维护者 12-10）：会话行不出 ⋮，菜单只靠长按原地松手（sideDnd 的 sessHoldDown）——标题吃满整行。
     按钮不删：退到行尾、透明、不接点按，长按出的菜单仍锚在它这一点上（openMenu 量它的位置）。
     已归档的行没有长按，照旧露着 ⋮ */
  @media (hover: none) {
    .d-row:not(.proj):not(.arch) > .d-more { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); margin-right: 0; opacity: 0; pointer-events: none; }
  }
  /* 项目折叠 chevron：展开=▾ 收起=▸（旋转过渡）；桌面沿用「悬停才浮现」，但收起态常显（不然看不出折了） */
  .d-fold svg { width: 15px; height: 15px; transition: transform .16s ease; }
  /* 标题后面直接是折叠钮的项目行：按钮 28 宽、箭头墨迹离按钮左缘约 10px，往左收 8 → 标题框停在墨迹前 4px。
     按钮在 DOM 里排在后面，重叠的那一条点到的是它 */
  .d-row.proj:not(:has(:global(.co-sb))) > .d-fold { margin-left: -8px; }
  .d-fold.closed svg { transform: rotate(-90deg); }
  /* 子会话折叠钮：比 ⋮ 窄一档的胶囊，收起时 chevron 转成 ▸、前面带名下条数 */
  .d-kids { flex: none; height: 24px; min-width: 24px; padding: 0 4px; margin-right: 2px; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; gap: 1px;
    color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; transition: color .12s ease, opacity .12s ease, right .12s ease; }
  .d-kids:active { background: var(--hover-strong); }
  .d-kids svg { width: 14px; height: 14px; transition: transform .16s ease; }
  .d-kids.closed svg { transform: rotate(-90deg); }
  .d-kn { line-height: 1; }
  @media (hover: none) {
    .d-kids { margin: 0 4px 0 -2px; }
    .d-kids:not(.closed) { margin-left: -6px; }
  }
  /* 指针环境（桌面）：行悬停浮出底色，⋮ 平时隐身、行悬停/键盘聚焦才浮现，悬停 ⋮ 文字提亮，
     项目图标盒盖展开（ANIM 轴 0→100）——与 claude.ai 同款 */
  @media (hover: hover) {
    .d-item:hover { color: var(--text); }
    /* 底色只认键盘聚焦（:focus-visible）：鼠标点过的按钮会一直留着焦点，用 :focus-within 时
       上一次点的那行一直浅浅亮着，和选中行同时亮两条，像高亮错了位（11-19 录屏） */
    /* 鼠标悬停的底色是整列共用的 .d-glide（滑着过去），行自己只管键盘聚焦 */
    .d-row:has(:focus-visible) { background: var(--hover); }
    .d-row.cur:has(:focus-visible) { background: var(--hover-strong); }
    .d-row:hover .d-title, .d-row:has(:focus-visible) .d-title { color: var(--text); }
    .d-row.proj:hover .pj { --ca-anim: 100; }
    .d-more { opacity: 0; pointer-events: none; }
    .d-row:hover .d-more, .d-row:has(:focus-visible) .d-more, .d-row.menu-on .d-more { opacity: 1; pointer-events: auto; }
    .d-more:hover { color: var(--text); }
    .d-fold.closed { opacity: 1; pointer-events: auto; }   /* 折叠着的组：chevron 常显，不然看不出折了 */
    /* 官方同款：会话行 ⋮ 改绝对定位悬浮在行尾（不占排版位）——标题非悬停时吃满整行，
       悬停时标题框收窄给按钮让位（见下面「悬停收窄」）。项目行只有折叠钮，留在排版流里。 */
    .d-row:not(.proj) .d-more { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); margin-right: 0; }
    .d-title:global([data-run]) { --mq-lf: 12px; }   /* 左缘渐隐只在开滚后出现（官方行为） */
    /* 子会话折叠钮。展开着：同 ⋮ 一样绝对定位悬浮、不占排版位，悬停才浮现，贴在 ⋮ 左边（标题框的让位见下面「悬停收窄」）。
       收起着：常显（不然看不出折了）、带条数，宽度随条数变——所以留在排版流里，标题自然停在条数前 4px（左外边距 -2 抵掉按钮的
       右内边距 2，条数离按钮左缘 4）；右边距 4 让箭头中心落在 ⋮ 那一列（离行尾 15～16）。悬停时右边距长到 30 给 ⋮ 让位，标题跟着往左让 */
    .d-kids { position: absolute; top: 50%; transform: translateY(-50%); right: 30px; margin-right: 0; opacity: 0; pointer-events: none; }
    .d-row:hover .d-kids, .d-row:has(:focus-visible) .d-kids, .d-row.menu-on .d-kids, .d-kids.closed { opacity: 1; pointer-events: auto; }
    .d-kids.closed { position: relative; top: auto; transform: none; right: auto; margin: 0 4px 0 -2px;
      transition: color .12s ease, opacity .12s ease, margin-right .18s cubic-bezier(.165, .84, .44, 1); }
    .d-row:hover .d-kids.closed, .d-row:has(:focus-visible) .d-kids.closed, .d-row.menu-on .d-kids.closed { margin-right: 30px; }
    .d-kids:hover { color: var(--text); }
    /* 带 ⋮ 的会话行：悬停时标题区从右往左「挤」出按钮的位子——.d-recent 右内边距平滑加宽到按钮左缘再空几 px，
       标题框跟着收窄；收窄后溢出了就（ResizeObserver 实时重量出 data-ov）在新的右缘渐隐 24px，渐隐区跟着框缘一路推过来。
       原来普通行只在原宽度上用 mask 一帧换出挖位、有子会话的行才收窄（11-27），两种行悬停手感不一样（11-28 统一）。
       框缘停在挡住它的那枚图形的墨迹前 4px（12-11）：⋮ 的墨迹离行尾 16.5 → 20；
       有子会话、展开着（折叠钮悬停才浮现在 ⋮ 左边，right 30、宽 24，箭头墨迹离行尾 45.5）→ 50。
       不收的两种：收起着的折叠钮在排版流里、自己往左让（见上面 .d-kids.closed）；
       带「属于别处的工作组」标记的行由标记往左让（.co-aw 的 margin-right），标记本身就是挡住标题的那枚 */
    .d-row:not(.proj):has(> .d-more) .d-recent { transition: padding-right .18s cubic-bezier(.165, .84, .44, 1); }
    /* :where 压低优先级，下面有子会话那条（更宽）才盖得过它 */
    .d-row:where(:not(.proj):not(.folded):has(> .d-more):not(:has(> :global(.co-aw)))):hover .d-recent, .d-row:where(:not(.proj):not(.folded):has(> .d-more):not(:has(> :global(.co-aw)))):has(:focus-visible) .d-recent, .d-row:where(:not(.proj):not(.folded):has(> .d-more):not(:has(> :global(.co-aw)))).menu-on .d-recent { padding-right: 20px; }
    .d-row.fam:not(.folded):not(:has(> :global(.co-aw))):hover .d-recent, .d-row.fam:not(.folded):not(:has(> :global(.co-aw))):has(:focus-visible) .d-recent, .d-row.fam:not(.folded):not(:has(> :global(.co-aw))).menu-on .d-recent { padding-right: 50px; }
  }
  /* 整列共用的悬停底色（配 lib/hoverGlide.js，定位框是 .d-in、跟着列表一起滚）：行与行之间位置、宽高 150ms 衔接（前段快、尾段收干净，扫得快也不拖尾）；
     从外面进来 data-snap 先瞬移到位再 90ms 淡进；滑到选中 / 分屏行上（data-quiet）同步淡掉、并进那一行自己的底 */
  .d-glide { position: absolute; top: 0; left: 0; width: 0; height: 0; border-radius: 8px; pointer-events: none;
    background: var(--hover); opacity: 0; will-change: transform;
    transition: transform .15s cubic-bezier(.25, .9, .3, 1), width .15s cubic-bezier(.25, .9, .3, 1),
      height .15s cubic-bezier(.25, .9, .3, 1), border-radius .15s ease, opacity .12s ease; }
  .d-glide:global([data-on]) { opacity: 1; transition-duration: .15s, .15s, .15s, .15s, .09s; }
  .d-glide:global([data-on][data-quiet]) { opacity: 0; }
  .d-glide:global([data-snap]) { transition: none; }
  @media (hover: none) { .d-glide { display: none; } }
  @media (prefers-reduced-motion: reduce) { .d-glide { transition: opacity .1s ease; } }
  /* 行菜单：尺寸是全站菜单那一套（app.css 的 --mm-*），进退场在 lib/menuMotion.js；max-height 由脚本按上下余量给 */
  .rowmenu-bd { position: fixed; inset: 0; z-index: 55; cursor: default; }
  .rowmenu { position: fixed; z-index: 56; min-width: 176px; max-width: 260px; overflow-y: auto; padding: var(--mm-pad); background: var(--q-card); border-radius: var(--mm-radius); box-shadow: var(--q-shadow);
    display: flex; flex-direction: column; outline: none; }
  .rowmenu button { flex: none; width: 100%; display: flex; align-items: center; gap: var(--mm-gap); min-height: var(--mm-row-h); padding: 0 var(--mm-row-px); border-radius: var(--mm-row-r); font-size: var(--mm-fs); color: var(--text); text-align: left; transition: background-color 60ms ease; }
  .rowmenu button:active { background: var(--hover); }
  @media (hover: hover) { .rowmenu button:hover { background: var(--hover); } }
  /* 键盘走到的那一行用底色表示（全站那圈描边在菜单里太重） */
  .rowmenu button:focus-visible { outline: none; background: var(--hover); }
  /* 点中的那一行先亮一下，菜单退场那段时间里一直亮着（menuNav 运行时挂的类） */
  .rowmenu button:global(.mm-picked) { background: var(--hover-strong); }
  .rowmenu button.danger { color: var(--crit); }
  /* 插件的会话动作：图标是插件给的名字（lib/pluginIcons），与字形图标同占 20px 宽 */
  .rowmenu .plg-ic { width: 20px; height: 18px; flex: none; display: flex; align-items: center; justify-content: center; }
  .rowmenu .plg-ic :global(svg) { width: 17px; height: 17px; }
  .rowmenu .plg-lab { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  /* 协作空间那一项：取消的是上级目录那个协作空间时，行尾写它的名字（淡一档、放不下截断） */
  .rowmenu .sw-of { flex: none; max-width: 7.5em; margin-left: auto; padding-left: 10px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); font-size: 12px; }
  .rowmenu-sep { flex: none; height: 1px; margin: var(--mm-sep-my) var(--mm-sep-mx); background: var(--divider); }
  .rowmenu button:disabled { opacity: .45; pointer-events: none; }
  .mi { width: 20px; text-align: center; font-size: 18px; font-weight: 450; flex: none; }
  /* 会话行不再有图标 → 状态点占「左侧空位」：项目行有 20px 图标、会话行那一列是空的。
     缩进的会话行把点绝对定位进 28px 缩进带里（正对项目图标列中心），既不吃标题宽度、
     也不会在开跑/跑完时把标题推来推去；收藏区的会话行没有缩进带，就内联在标题前。 */
  .d-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; }
  .d-row.indent .d-dot { position: absolute; left: -14px; top: 50%; transform: translateY(-50%); }
  .d-row.indent.child .d-dot { left: -32px; }   /* 子行多缩了 18px，点仍落在项目图标那一列 */
  .d-dot.work { background: var(--coral); animation: pulse 1.2s ease-in-out infinite; }
  .d-dot.ask { background: var(--warn); animation: blink 1s steps(2) infinite; }
  @keyframes pulse { 50% { opacity: .4; } }
  @keyframes blink { 50% { opacity: 0; } }

  .d-empty { color: var(--muted); font-size: 13px; padding: 10px 11px; }
  /* 组内「显示更多 / 收起」：与会话行同缩进、同行高，次级色小一号，看得出不是一条会话 */
  .d-pager { display: flex; align-items: center; gap: 6px; width: calc(100% - 28px); margin-left: 28px; padding: 7px 8px; border-radius: 8px; text-align: left;
    color: var(--muted); font-size: 13px; transition: background-color .12s ease, color .12s ease; }
  /* 行首 ⌄（收起时转成 ⌃）：占在会话标题起点那一列；条数是一枚淡底小方块（同插件应用标签的底），不再夹在括号里 */
  .d-pg-ic { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round;
    transition: transform .16s cubic-bezier(.165, .84, .44, 1); }
  .d-pager.up .d-pg-ic { transform: rotate(180deg); }
  .d-pg-n { padding: 0 5px; height: 17px; line-height: 17px; border-radius: 5px; font-size: 11px; font-variant-numeric: tabular-nums;
    background: color-mix(in srgb, var(--text) 8%, transparent); }
  .d-pager:active { background: var(--hover); }
  @media (hover: hover) { .d-pager:hover { background: var(--hover); color: var(--text); } }
  .d-pager:disabled { opacity: .6; pointer-events: none; }
  /* 搜索行右侧的快捷键提示（官方 df-search-field-keys：平时隐身、悬停才出） */
  .d-kbd { margin-left: auto; padding-left: 8px; font-size: 11.5px; color: var(--muted); font-family: Consolas, 'Cascadia Mono', Menlo, monospace; opacity: 0; transition: opacity .12s ease; }
  @media (hover: hover) { .d-item:hover .d-kbd, .d-item:focus-visible .d-kbd { opacity: var(--dk-lab, 1); } }
  /* 已归档：入口行（项目列表最底下）与视图头（← 已归档 n） */
  .d-count { margin-left: auto; padding-left: 8px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .d-arch-ent { margin-top: 6px; }
  .d-arch-head { display: flex; align-items: center; gap: 4px; padding: 12px 4px 6px 2px; color: var(--text); font-size: 14px; font-weight: 560; }
  .d-arch-head .d-count { font-weight: 400; padding-right: 8px; }
  .d-back { width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; color: var(--serif); flex: none; }
  .d-back .ic { font-size: 18px; }
  .d-back:active { background: var(--hover-strong); }
  @media (hover: hover) { .d-back:hover { background: var(--hover); color: var(--text); } }
  .d-two { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .d-sub { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; color: var(--muted); }
  .d-pager.flat { width: 100%; margin-left: 0; }

  /* —— 底部账户卡（claude.ai 左下角用户行实测：按钮 32px 圆角 8、头像 24px 圆、
     名字 14px 次级色、名字后一枚 ⌄；手机上加高到 44px 好按）。侧栏三段里的最后一段，不随列表滚 —— */
  .d-foot { position: relative; z-index: 2; flex: none; padding: 8px 8px max(10px, var(--sab));
    background: var(--bg); transition: background-color .25s ease; }
  .d-me { width: 100%; height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 4px; border: 0; border-radius: 8px;
    background: none; color: var(--serif); font: inherit; font-size: 14px; text-align: left; cursor: pointer; transition: background-color .12s ease, color .12s ease; }
  .d-me.open { background: var(--hover-strong); color: var(--text); }
  .d-me:active { background: var(--hover); }
  @media (hover: hover) { .d-me:hover { background: var(--hover); color: var(--text); } }
  .d-me .av { width: 26px; height: 26px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
    background: var(--avatar-bg); color: var(--text); font-size: 12px; font-weight: 560; }
  .d-me .av.img { overflow: hidden; background: var(--avatar-bg); }
  .d-me .av img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .d-me-n { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .d-me-r { color: var(--muted); }
  .d-me-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--st-accent); }
  .d-me-chev { flex: none; font-family: var(--icons); font-size: 16px; line-height: 1; color: var(--muted); transition: transform .15s ease; }
  .d-me.open .d-me-chev { transform: rotate(180deg); }
  @media (pointer: coarse) { .d-me { height: 44px; } .d-me .av { width: 30px; height: 30px; font-size: 13px; } }
</style>
