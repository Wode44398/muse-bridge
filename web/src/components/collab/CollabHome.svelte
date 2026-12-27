<script>
  // 主页上的协作通览：手机 / 网页主页（components/Home）与桌面主页（desktop/home/DesktopHome）各挂一次，其余都在这里面——
  // 通览（Overview：一个项目组一块，同一个工作空间的几块叠成一叠）、一叠展开时的背景（FanBackdrop）、点一块变大的详情卡（GroupDetail）、
  // 动效层（FxLayer）、新建目标表单（GoalSheet）、工作组详情（GroupSheet）、长按 / 右键菜单（menus.js 出项，样子用主页现成的 HomeEntryMenu）。
  // 只画正在协作的协作空间（shape.js 的 homeStacks：有活动工作组的，每个只画工作组，组外的普通会话不画）；没有工作组在活动时不产生
  // 任何节点；服务端没有协作能力（collabV 不够）时数据层的视图是空的，同样不产生。
  //
  // 入参：
  //   dark    主页眼下画的是暗还是明（主页的 renderedSlot：壁纸天色过半才换，不是全局主题）
  //   wide    宽屏排法：一个工作空间一列
  //   bottom  通览底边离屏幕底多远（CSS 长度）= Dock 上沿加间距。主页上有插件卡片那一排时，这里自己量它、改贴在它上面
  //   top     通览最高长到哪（CSS 长度），让开右上的账户胶囊
  //   source  数据来源，默认是数据层（lib/collab 的 hub 与 open，见 wiring.js）；预览页只把其中的 open 换成记账的替身
  //   bg      主页的玻璃从哪取壁纸（Dock、账户胶囊与块共用，经这里交给引擎：{ kind: 'image', url, box() } 或 { kind: 'live', subscribe, request }）；
  //           不给 = 不画玻璃，块退回磨砂（没有 WebGPU 时主页传 null）
  //   veil    主页暗角（.wp-veil）的起点与浓度 { from, a }：画进玻璃的背景里，玻璃里透出来的才和外面一样
  //
  // 挂法：通览、背景、详情卡、动效层、菜单与两张表单都是主页根（.home / .dh，整屏不透明底）的直属子级——外面这一层 display: contents、
  // 不产生盒子：块没有 WebGPU 时是磨砂、菜单是液态玻璃，要直接落在主页根这一层上才采得到底下的壁纸。
  //   点一叠（两块以上）       → 展开这一叠（哪一叠展开着记在这里，不存；点背景、「收起」、Esc、系统返回收起）
  //   点一块                 → 这一块变大成详情卡；点外面、关闭键、Esc、系统返回、按着卡往下拖收回
  //   手指刚按到一块上       → 详情卡先挂上预备着（arm：几乎全透明、不接事件），放手算点的那一下才开演（GroupDetail 的 go）；
  //                            没点成（滑走、长按出了菜单、滚动）就悄悄卸掉。预备着的详情不算「详情开着」（下面的 opened）
  //   点详情里的一行          → source.open（这一行长成那一家的分页，返回时收回到这一行、详情还开着）
  //   点规划者空缺的那一行    → 工作组详情，直接到接任那一页
  //   长按 / 右键一块         → menus.js 的 blockMenu：这个组的（打开会话 / 工作组详情 / 归档…）加它所在协作空间的
  //                            （新建目标 / 协作设置… / 关闭协作）。主页上空着的协作空间不显示，新建目标的入口在这里与设置 › 协作里
  //   长按 / 右键详情里的一行、展开后的工作空间名 → rowMenu / spaceMenu
  //   设置 › 协作里的「新建目标」 → goalRequest.svelte.js 记一笔请求，这里开表单（没有工作组在活动、通览不在时也开得出来）
  //   协作功能还没连上（source.on 为假：冷启动靠首帧缓存先画出来的那一小段）时不接空间那几项——那时新建、设置、关闭都只会在提交时报错
  import { untrack } from 'svelte';
  import { ui } from '../../lib/state.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import HomeEntryMenu from '../apps/HomeEntryMenu.svelte';
  import { openCollabSettings } from '../settings/collab/nav.js';
  import './tokens.css';
  import Overview from './Overview.svelte';
  import FanBackdrop from './FanBackdrop.svelte';
  import GroupDetail from './GroupDetail.svelte';
  import FxLayer from './FxLayer.svelte';
  import GoalSheet from './GoalSheet.svelte';
  import GroupSheet from './GroupSheet.svelte';
  import { rowMenu, spaceMenu, blockMenu } from './menus.js';
  import { homeStacks } from './shape.js';
  import { liveSource } from './wiring.js';
  import { goalReq } from './goalRequest.svelte.js';
  import { prefetchBoard } from './boardCache.js';
  import { setBackground, glassState, nativeShown } from './glass/engine.svelte.js';
  import { materialOf, CARD } from './glass/materials.js';
  import { calm } from './calm.js';
  import { nextFrame } from './glass/frame.js';

  let { dark = false, wide = false, bottom = null, top = null, source = liveSource, bg = null, veil = null } = $props();

  const view = $derived(source.view());
  const stacks = $derived(homeStacks(view));
  const shown = $derived(stacks.length > 0);
  // 主页被分页盖住时整页是 display:none：视图照常更新，过渡不演（回到主页看到的就是当前状态）
  const homeVisible = $derived(ui.screen === 'home' || ui.homeWarm || ui.claudeSliding || ui.studioSliding);
  // 人在主页上、上面也没盖着别的整页（设置、登录、定时触发都是盖在主页上的层，ui.screen 这时还是 home）
  const onHome = $derived(ui.screen === 'home' && !ui.settingsOpen && !ui.loginOpen && !ui.routinesOpen);

  // —— 玻璃：壁纸来源与明暗交给引擎（没有块在画时引擎什么都不占）；没有 WebGPU 时的退路用的几样（墨层、投影、圆角）写成 CSS 变量 ——
  $effect(() => { setBackground(bg || null, { light: !dark, veil: veil || undefined }); });
  $effect(() => () => setBackground(null));
  // 原生画玻璃时主页藏着的那段没往原生发：露面时补一次
  $effect(() => { if (homeVisible) nativeShown(); });
  const mat = $derived(materialOf(dark));
  const pct = (x) => (x * 100).toFixed(1) + '%';

  // —— 摆位：贴着 Dock 往上长；主页上有插件卡片那一排（.phc，和通览同在主页根下）时贴在它上面 ——
  let wrap = $state();
  let lift = $state(0);   // 插件卡片那一排的上沿离屏幕底多远（px）；没有那一排是 0
  $effect(() => {
    const root = wrap?.parentElement;
    if (!root) return;
    let cur = null, ro = null;
    const measure = () => {
      if (!cur || !cur.isConnected || getComputedStyle(cur).display === 'none') { lift = 0; return; }
      const r = cur.getBoundingClientRect();
      if (r.height < 2) return;                        // 主页藏着：量不到，留着上次的
      lift = Math.max(0, Math.round(innerHeight - r.top) + 4);
    };
    const pick = () => {
      const el = root.querySelector(':scope > .phc');
      if (el !== cur) {
        ro?.disconnect(); ro = null; cur = el;
        if (el) { ro = new ResizeObserver(measure); ro.observe(el); }
      }
      measure();
    };
    const mo = new MutationObserver(pick);
    mo.observe(root, { childList: true });
    addEventListener('resize', measure);
    pick();
    return () => { mo.disconnect(); ro?.disconnect(); removeEventListener('resize', measure); };
  });
  const ovBottom = $derived(lift ? lift + 'px' : bottom ?? (wide ? '114px' : 'calc(max(10px, var(--sab, 0px)) + 98px)'));
  const ovTop = $derived(top ?? (wide ? 'calc(var(--sat, 0px) + 70px)' : 'calc(var(--sat, 0px) + 66px)'));

  // —— 一叠展开、详情卡、表单与菜单 ——
  let fans = $state({});      // { 工作空间键: true }：展开着的一叠（只管眼前，不存）
  let detail = $state(null);  // { gid, el, armed }：正变大成详情的那一块（el = 它的按钮）；armed = 还只是预备着
  let detailRef = $state();
  const opened = $derived(detail && !detail.armed ? detail : null);   // 详情真开着（预备着的不算）
  let goal = $state(null);    // { ws }：新建目标表单开着（含它离场的那一小段）
  let grp = $state(null);     // { id, page, to }：工作组详情开着
  let menu = $state(null);    // { x, y, title, items }
  // 转场进行中不接新的动作（同主页入口的门）
  const moving = () => !!(ui.morphing || ui.enterClaude || ui.enterStudio);
  // 菜单、新建在「正在打开某一行」（那一家的数据层分块还在取）期间也不接；点别的行不在此列——由 open.js 顶替上一次
  const busy = () => moving() || !!source.openBusy?.();
  const host = {
    openGoal: (ws) => { if (!ws || busy() || !source.on) return; menu = null; goal = { ws }; },
    openGroup: (id, o = {}) => { if (!id || busy()) return; menu = null; grp = { id, page: o.page || 'main', to: o.to || '' }; },
    ctlOf: (G) => source.ctlOf?.(G) || null,
    get canMove() { return !!source.canMove; },
    openCollabSettings: (path, ws) => { menu = null; openCollabSettings(ws); },
  };
  // 协作功能没连上时空间那几项（新建目标 / 协作设置… / 关闭协作）不出：只给组的
  const menuHost = () => (source.on ? host : { openGroup: host.openGroup, ctlOf: host.ctlOf });

  const anyFan = $derived(stacks.some((x) => fans[x.sp.id] && x.groups.length > 1));
  function setFan(ws, on) {
    disarm();
    if (moving() || detail) return;
    if (on) fans[ws] = true; else delete fans[ws];
  }
  function collapseAll() { disarm(); if (!moving() && !detail) fans = {}; }
  // 展开着的那一叠只剩一块、或整叠不在了：记着的清掉（免得它再有两块时自己又展开）。
  // 刚建成目标的那一叠例外（hold）：新的那一块要过一会儿才进视图，这期间先留着
  let hold = { ws: '', until: 0 };
  $effect(() => {
    const live = new Set(stacks.filter((x) => x.groups.length > 1).map((x) => x.sp.id));
    for (const k of Object.keys(fans)) if (!live.has(k) && !(k === hold.ws && Date.now() < hold.until)) delete fans[k];
  });

  const fannedAt = (G) => { const st = stacks.find((x) => x.sp.id === G.ws); return !!(st && fans[st.sp.id] && st.groups.length > 1); };
  function grow(G, el) {
    if (!G || !el || moving() || goal || grp || menu) return;
    // 预备着的正是这一块：放手了，开演（同一个任务里当场提交第一帧，不等下一帧）
    if (detail?.armed && detail.gid === G.id && detailRef) { clearTimeout(armT); detail.armed = false; detailRef.go(); return; }
    disarm();
    if (detail) return;
    detail = { gid: G.id, el, armed: false };
  }
  // 手指 / 鼠标刚按到一块上：详情卡先挂好、量好终点、玻璃先按动画的尺寸画一遍（都在看不见的地方），放手那一帧就能动。
  // 不演动效时不预备（点了直接到位）
  // 挂载要排版一整张卡，会占掉一两帧：等按下的形变先画出两帧再挂，手指按到的那一刻玻璃立刻有反应。
  // 这两帧里就松手了：不挂了，点的那一下走「没预备的」那条路（挂上就开演）
  let armT = 0, armStop = null;
  const armOff = () => { armStop?.(); armStop = null; };
  function arm(G, el) {
    armOff();
    if (!G || !el || moving() || detail || goal || grp || menu || !onHome || calm()) return;
    const up = () => armOff();
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
    let stop = nextFrame(() => { stop = nextFrame(() => {
      armOff();
      if (el.isConnected && !detail && !goal && !grp && !menu && onHome) detail = { gid: G.id, el, armed: true };
    }); });
    armStop = () => { stop?.(); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true); };
  }
  function disarm() { armOff(); clearTimeout(armT); if (detail?.armed) detail = null; }
  // 预热：详情卡第一次排版要现做一批字形，手机上一百多毫秒，正好落在第一次按下去的时候。
  // 主页闲下来后先在看不见的地方挂一次、马上卸掉，之后再挂就只剩十几毫秒
  let warmUp = false;
  $effect(() => {
    if (warmUp || !onHome || !stacks.length || calm()) return;
    const t = setTimeout(() => {
      const el = wrap?.querySelector('.ov .slot:not(.back) .nc[data-g] > .hit'), gid = el?.parentElement?.dataset?.g;
      if (!gid || !view.groups[gid] || detail || goal || grp || menu || moving() || !onHome) return;
      warmUp = true;
      detail = { gid, el, armed: true };
      armT = setTimeout(disarm, 60);
    }, 1800);
    return () => clearTimeout(t);
  });
  $effect(() => armOff);
  $effect(() => {
    if (!detail?.armed) return;
    // 放手之后「点」要晚一点才到（触屏的点是手势识别出来的，另一个任务）：等一小会儿还没点成就卸掉；被系统拿去滚动了当场卸
    const up = () => { clearTimeout(armT); armT = setTimeout(disarm, 400); };
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', disarm, true);
    return () => { removeEventListener('pointerup', up, true); removeEventListener('pointercancel', disarm, true); clearTimeout(armT); };
  });
  // 那个项目组没了（别处收尾、归档了）：详情直接撤掉
  $effect(() => { if (detail && !view.groups[detail.gid]) detail = null; });
  const detailG = $derived(detail ? view.groups[detail.gid] : null);
  const detailWs = $derived(detailG ? stacks.find((x) => x.sp.id === detailG.ws)?.sp.name || '' : '');

  function openRow(s, el = null) {
    if (!s || moving()) return;
    if (s.need?.kind === 'vacant') { host.openGroup(s.group, { page: 'handover' }); return; }
    if (!s.agent) return;
    source.open({ agent: s.agent, sessionId: s.sessionId || '', from: el, radius: 16 });
  }
  // 菜单里的「打开会话」同样经 source.open（i.el 是那一行 / 那一块：分页从它长出、返回时收回到它）
  const menuDeps = { openAgentSession: (o) => source.open(o) };
  function onRowMenu(sid, i) {
    disarm();
    if (menu || busy()) return;
    const m = rowMenu(view, sid, host, { el: i.el, deps: menuDeps });
    if (m) menu = { x: i.x, y: i.y, ...m };
  }
  function onBlockMenu(gid, i) {
    disarm();
    if (menu || busy()) return;
    const m = blockMenu(view, gid, menuHost(), { el: i.el, deps: menuDeps });
    if (m) menu = { x: i.x, y: i.y, ...m };
  }
  function onSpaceMenu(ws, i) {
    disarm();
    if (menu || busy() || !source.on) return;
    const m = spaceMenu(view, ws, host);
    if (m) menu = { x: i.x, y: i.y, ...m };
  }
  // 系统返回：后开的先收——菜单、详情卡、展开着的一叠（两张表单各自管自己的返回）。
  // 详情卡与一叠只在人在主页上时接：从详情里点进分页之后，返回是那一页的事
  $effect(() => { if (anyFan && onHome && !opened) return pushBackLayer(collapseAll); });
  $effect(() => { if (opened && onHome) return pushBackLayer(() => detailRef?.close()); });
  $effect(() => { if (menu) return pushBackLayer(() => (menu = null)); });
  // 通览整块不在了（工作组都收尾了、协作被关掉、换了人）：开着的详情、工作组详情与菜单跟着一起卸了，这里把记着的也清掉——
  // 免得通览再出现时它们自己又开出来。新建目标的表单不跟通览走（没有工作组时也要开得出来），协作断开时才收
  $effect(() => { if (!shown) { grp = null; menu = null; detail = null; fans = {}; } });
  $effect(() => { if (!source.on) goal = null; });
  // 设置 › 协作里点了「新建目标」（只认挂上之后来的请求）
  let reqSeen = goalReq.n;
  $effect(() => {
    const n = goalReq.n;
    if (n === reqSeen) return;
    reqSeen = n;
    untrack(() => host.openGoal(goalReq.ws));
  });
  // 详情卡、表单开着（含表单离场的那一小段）时记在 ui.collabSheet 上：主页上浮在最上面的东西（左上的品牌标题）读它让位。
  // 菜单不算（小，压不到）。都没开、组件卸下时是 false。
  $effect(() => {
    ui.collabSheet = !!(goal || (shown && (grp || opened)));
    return () => { ui.collabSheet = false; };
  });
  // 建成了：那个空间已经有别的目标的话把这一叠展开，新的那一块才看得见
  function created(r) {
    const st = r && stacks.find((x) => x.sp.id === r.ws);
    if (st && !opened) { hold = { ws: st.sp.id, until: Date.now() + 30000 }; fans[st.sp.id] = true; }
  }
  // 详情卡上面盖着别的（分页、表单、菜单）：这时 Esc 与点外面都不收详情
  const covered = $derived(!onHome || !!goal || !!grp || !!menu);
  // 看板预取：人在主页上、块在画时，按版本把各组的看板先取好（boardCache.js；版本没变不发请求）。
  // 点开详情时卡一次长到含看板的高度，不会先长一截、看板到了再长第二截
  const boardKeys = $derived(onHome && source.board ? stacks.flatMap((x) => x.groups.map((G) => G.id + '\n' + (source.boardRev?.(G.id) || 0))).slice(0, 12).join('\t') : '');
  $effect(() => {
    const k = boardKeys;
    if (!k) return;
    const t = setTimeout(() => { for (const p of k.split('\t')) { const [gid, rev] = p.split('\n'); prefetchBoard(source.board, gid, +rev); } }, 250);
    return () => clearTimeout(t);
  });
  // 再补一道：指针移到一块上（桌面悬停）、按下一块（手机）时当场取它的看板——刚回到主页、上面那一轮还没取到就点开的，
  // 也能赶在卡变大之前拿到（12-11 维护者录屏：看板在卡长到一半时才到，卡先停住、再长第二截）。同一组同一版本 5 秒内只发一次
  const warmed = new Map();
  function warm(e) {
    if (!source.board) return;
    const gid = e.target?.closest?.('.ov [data-g]')?.dataset?.g;
    if (!gid) return;
    const rev = source.boardRev?.(gid) || 0, key = gid + '|' + rev, now = Date.now();
    if (now - (warmed.get(key) || 0) < 5000) return;
    warmed.set(key, now);
    if (warmed.size > 64) warmed.delete(warmed.keys().next().value);
    prefetchBoard(source.board, gid, rev);
  }
  $effect(() => {
    const el = wrap;
    if (!el) return;
    const o = { passive: true };
    el.addEventListener('pointerover', warm, o);
    el.addEventListener('pointerdown', warm, o);
    return () => { el.removeEventListener('pointerover', warm, o); el.removeEventListener('pointerdown', warm, o); };
  });
</script>

{#if shown || goal}
  <!-- nhg：玻璃、墨层、投影、整屏虚化由原生画（glass/engine.svelte.js 的原生分支），网页这边整屏虚化也不画（:global(.nhg …) 规则） -->
  <div class="collab-home collab-ink" class:dark class:nhg={glassState.native} bind:this={wrap}
    style:--nc-r={CARD.radius + 'px'} style:--r0={CARD.radius + 'px'} style:--nc-h={CARD.barH + 'px'}
    style:--ink-top={mat.inkTop} style:--ink-knee={pct(mat.inkKnee)} style:--ink-knee-a={mat.inkKneeA} style:--ink-bot={mat.inkBot}
    style:--ink-knee-l={pct(mat.inkKneeL)} style:--ink-knee-al={mat.inkKneeAL}
    style:--drop-a={mat.dropA} style:--drop-y={mat.dropY + 'px'} style:--drop-b={(mat.dropR * 0.8454).toFixed(1) + 'px'}>
    {#if shown}
    <FanBackdrop on={anyFan} {dark} quiet={!homeVisible} blocked={covered || !!opened} onclose={collapseAll} />
    <Overview {view} {stacks} now={source.now} {dark} {wide} top={ovTop} bottom={ovBottom} quiet={!homeVisible} {fans} hiddenG={opened?.gid || ''}
      onfan={setFan} ongrow={grow} onarm={arm} onblockmenu={onBlockMenu} onspacemenu={onSpaceMenu} />
    {#if detail && detailG}
      {#key detail.gid}
        <GroupDetail bind:this={detailRef} {view} G={detailG} wsName={detailWs} now={source.now} {dark} {wide} top={ovTop} bottom={ovBottom}
          from={detail.el} fanned={fannedAt(detailG)} armed={detail.armed} blocked={covered} quiet={!homeVisible} ctl={detail.armed ? null : source.ctlOf?.(detailG) || null} board={source.board || null} boardRev={source.boardRev?.(detail.gid) || 0}
          pendingSid={source.opening?.sid || ''} onopen={openRow} onmenu={onRowMenu} onblockmenu={onBlockMenu}
          onboard={(gid) => host.openGroup(gid)} onclosed={() => (detail = null)} />
      {/key}
    {/if}
    <!-- 表单开着（含离场途中）时飞滴先攒着：规划者会话可能在表单收下去之前就出现在通览上了，那一滴等表单离场再从 Dock 飞上来 -->
    <FxLayer subscribe={source.onFx} paused={!!goal} {dark} />

    <HomeEntryMenu open={!!menu} point={menu} title={menu?.title || ''} items={menu?.items || []} {dark} onclose={() => (menu = null)} />
    {#if grp}<GroupSheet group={grp.id} page={grp.page} to={grp.to} {dark} onclose={() => (grp = null)} />{/if}
    {/if}
    {#if goal}<GoalSheet ws={goal.ws} {dark} onclose={() => (goal = null)} oncreated={created} />{/if}
  </div>
{/if}

<style>
  .collab-home { display: contents; }
</style>
