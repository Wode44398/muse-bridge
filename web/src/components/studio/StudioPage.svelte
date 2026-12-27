<script>
  // Media Studio 外壳（方案 §12.1、§13.2）：
  //   左 素材架（宽屏侧列：收 64 / 展开 300 的纸卡；手机是左缘抽屉，同一棵子树）｜
  //   中 四个创作页（keep-alive），顶上没有横贯的顶栏——三枚浮在内容上的胶囊：
  //      左 返回 · 手机上的素材架键 · 错拍标 + 标题（工作台开着时是作品名 + 版本）；中 四个种类；右 设置（工作台开着时换成工作台的控件）｜
  //   右 参数坞（宽屏且当前模型有参数才有；各创作页把参数面板挂进 .sd-dock-body，见 CreateFrame 的 toDock）。
  //   作品墙、素材架、参数坞都通到顶，内容滚到胶囊底下化开。
  // 行为照旧：左缘右滑在手机归抽屉、平板 / 桌面是预测式返回；系统返回逐层关（浮层 → 焦点 / 工作台 → 挑选态 → 抽屉 → 回主页）；studioInbox。
  import { untrack, setContext, flushSync, onDestroy } from 'svelte';
  import { ui, prefs, studioInbox } from '../../lib/state.svelte.js';
  import { isPageWindow } from '../../lib/windowPage.svelte.js';
  import { layout } from '../../lib/layout.svelte.js';
  import { closePage, backPeek } from '../../lib/pageMorph.js';
  import { swipeDismiss, reduced } from '../../lib/motion.js';
  import { pushBackLayer, registerPageExit } from '../../lib/nav.js';
  import { openSettings } from '../../lib/settingsNav.svelte.js';
  import { drag } from '../../lib/dragdrop.svelte.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { t } from '../../lib/i18n.js';
  import { studio, startStudio, onJobDone, isActive, saveSide, takeInbox, currentModel, closeFocus, endPick, ensureWall, retryUnread } from '../../modules/studio/media.svelte.js';
  import { bench } from '../../modules/studio/bench/store.svelte.js';
  import { usingFixture } from '../../modules/studio/api.js';
  import { PAGES, pageOf } from '../../modules/studio/kinds.js';
  import { closeTopLayer, layerCount } from '../../modules/studio/layers.js';
  import { icon } from '../../modules/studio/icons.js';
  import { motionStyle, SPRING, springEasing } from '../../modules/studio/motion.js';
  // 浮起来的层（菜单 / 浮层 / Sheet / 弹窗）用 bridge 的苹果材质（ios27 Liquid Glass 烘焙切图），见 studio.css「浮层」
  import alertLight from '../../visuals/ios27/alert-light.png';
  import alertDark from '../../visuals/ios27/alert-dark.png';
  import sheetLight from '../../visuals/ios27/sheet-light.png';
  import sheetDark from '../../visuals/ios27/sheet-dark.png';
  import Shelf from './Shelf.svelte';
  import StudioTabs from './StudioTabs.svelte';
  import Mark from './ui/Mark.svelte';
  import ImagePage from './pages/ImagePage.svelte';
  import VideoPage from './pages/VideoPage.svelte';
  import VoicePage from './pages/VoicePage.svelte';
  import MusicPage from './pages/MusicPage.svelte';
  import './studio.css';
  import './create.css';

  startStudio();

  const LABEL = { image: t('图像'), video: t('视频'), voice: t('配音'), music: t('音乐') };
  const PAGE_COMP = { image: ImagePage, video: VideoPage, voice: VoicePage, music: MusicPage };
  // motionStyle() 结尾不带分号：后面紧跟的变量会被吞（玻璃切图贴不上），这里补上
  const MOTION = motionStyle() + ';';

  const dark = $derived(ui.theme === 'dark');
  const glassVars = $derived(`--sd-glass-pop:url("${dark ? alertDark : alertLight}");`
    + `--sd-glass-sheet:url("${dark ? sheetDark : sheetLight}");`);
  const compact = $derived(layout.compact);
  const expanded = $derived(layout.expanded);
  const pageWin = isPageWindow();

  // —— 工作台：图像页打开一件（B 线的 bench/*）。开着时中间的种类收起、素材架收掉、参数坞关掉，左右胶囊换成工作台的 ——
  const benchOn = $derived(studio.focus?.page === 'image');

  // —— 素材架：桌面展开记在本机（side.pinned）；平板 / 手机的开合是临时的（drawer，占返回层）；挑选态总是打开 ——
  const shelfOpen = $derived((expanded ? studio.side.pinned : studio.drawer) || !!studio.pick);
  function toggleShelf() {
    if (studio.pick) { endPick(); return; }
    if (expanded) { studio.side.pinned = !studio.side.pinned; saveSide(); }
    else studio.drawer = !studio.drawer;
  }
  function closeShelf() {
    studio.drawer = false;
    if (studio.pick) endPick();
  }
  // 换档（转屏、折叠屏开合）时临时开合作废，免得平板上推开的侧列变成手机上自己弹出来的抽屉
  $effect(() => { compact; expanded; untrack(() => { studio.drawer = false; }); });
  // 进工作台时手机抽屉收起（工作台里没有素材架）
  $effect(() => { if (benchOn) untrack(() => { studio.drawer = false; }); });

  // —— 素材架开合的驱动（一根弹簧）：架子宽度、架子里每个格子、作品墙每一格在同一帧里写；输入栏、胶囊跟着中栏的版面走。
  //    中途再点从当前位置和速度掉头。弹簧按固定小步积分（帧间隔忽长忽短时轨迹不变）。手机是抽屉（CSS 位移 + 跟手），不走这里 ——
  const W0 = 64, W1 = 300, SHELF_PAD = 12;
  const STIFF = 260, DAMP = 2 * 0.86 * Math.sqrt(STIFF), STEP = 1 / 240;
  let shelfEl = $state();
  let sp = 0, sv = 0, sTarget = 0, sRaf = 0, sLast = -1;
  let shelfMoving = $state(false);
  const shelfSubs = new Set();
  let rootW = $state(0);
  // 子组件（素材架、作品墙）从这里登记每帧回调、读窗口宽（作品墙的列数只看它）
  setContext('sd-shell', {
    get rootW() { return rootW; },
    get p() { return sp; },
    onShelf(fn) { shelfSubs.add(fn); return () => shelfSubs.delete(fn); },
  });
  function shelfFrame(p, sync = false) {
    if (!shelfEl) return;
    // --sd-shelf-now：架子此刻占的宽。工作台开着时架子整个收掉、中栏左缘挪到最左，墙靠它留在原地（见 wall.css）
    const host = shelfEl.parentElement;
    if (compact) { shelfEl.style.width = ''; shelfEl.style.setProperty('--sd-shelf-p', '1'); host?.style.setProperty('--sd-shelf-now', '0px'); }
    else {
      const w = (SHELF_PAD + W0 + (W1 - W0) * p).toFixed(2) + 'px';
      shelfEl.style.width = w;
      host?.style.setProperty('--sd-shelf-now', w);
      shelfEl.style.setProperty('--sd-shelf-p', Math.min(1, Math.max(0, p)).toFixed(4));
    }
    for (const fn of shelfSubs) fn(compact ? 1 : p);
    // 订阅者改的是 Svelte 状态（作品墙的宽）：在帧回调里当场冲刷，墙格子和架子落在同一帧
    // （从 $effect 里调时本来就在冲刷中，不嵌套冲刷）
    if (sync) flushSync();
  }
  function shelfTick(now) {
    const dt = sLast < 0 ? 1 / 60 : Math.min(0.1, (now - sLast) / 1000);
    sLast = now;
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      sv += (-STIFF * (sp - sTarget) - DAMP * sv) * h;
      sp += sv * h;
    }
    if (Math.abs(sp - sTarget) < 5e-4 && Math.abs(sv) < 5e-3) {
      sp = sTarget; sv = 0; sRaf = 0; sLast = -1;
      shelfMoving = false;
      shelfFrame(sp, true);
      return;
    }
    shelfFrame(sp, true);
    sRaf = requestAnimationFrame(shelfTick);
  }
  function shelfTo(on, animate) {
    sTarget = on ? 1 : 0;
    const quiet = !animate || compact || reduced() || prefs.noEnterAnim;
    if (quiet) {
      if (sRaf) cancelAnimationFrame(sRaf);
      sRaf = 0; sLast = -1; sp = sTarget; sv = 0;
      shelfMoving = false;
      shelfFrame(sp);
      return;
    }
    if (sp === sTarget && !sRaf) return;
    shelfMoving = true;
    if (!sRaf) { sLast = -1; sRaf = requestAnimationFrame(shelfTick); }
  }
  // 首次摆放、换档、进出工作台（工作台里架子整个收掉，出来时原样回到原来的开合）都直接到位，只有开合本身演
  let shelfReady = false, lastBench = false, lastCompact = false;
  $effect(() => {
    const on = shelfOpen, c = compact, el = shelfEl, b = benchOn;
    if (!el) return;
    untrack(() => {
      const jump = !shelfReady || b || b !== lastBench || c !== lastCompact;
      shelfReady = true; lastBench = b; lastCompact = c;
      shelfTo(on, !jump);
    });
  });
  onDestroy(() => { if (sRaf) cancelAnimationFrame(sRaf); });

  // —— 任务：错拍标追拍；完成时合一拍；分段上的墨描到哪一页 ——
  const activeJobs = $derived(studio.jobs.filter(isActive));
  const busyBy = $derived(Object.fromEntries(PAGES.map((p) => [p, activeJobs.some((j) => pageOf(j.kind) === p)])));
  let beat = $state(0);
  let doneBy = $state({ image: 0, video: 0, voice: 0, music: 0 });
  $effect(() => onJobDone((job) => {
    beat++;
    const p = pageOf(job.kind);
    if (p) doneBy[p]++;
  }));

  // —— 参数坞：宽屏 + 记住的开关 + 当前页的模型有参数；工作台开着时关掉 ——
  const curModel = $derived(currentModel(studio.page));
  const hasParams = $derived(!!(curModel?.params?.length || curModel?.inputs?.negative));
  const dockOn = $derived(expanded && studio.side.dock && hasParams && !benchOn);
  function closeDock() { studio.side.dock = false; saveSide(); }

  // —— 三枚胶囊的摆放 ——
  // 种类：放得下时在中栏正中；左边胶囊宽了就夹在左右两枚之间（CSS clamp，中栏宽在素材架开合时逐帧变，交给排版算）；
  // 夹缝里也放不下（room）时没选中的只留字形
  const EDGE = 12, CAP_GAP = 8;
  let centerEl = $state(), centerW = $state(0), lW = $state(0), rW = $state(0), tabW = $state(0), tabNat = $state(0);
  const wcoR = $derived.by(() => { centerW; dockOn; return centerEl ? parseFloat(getComputedStyle(centerEl).getPropertyValue('--sd-wco-r')) || 0 : 0; });
  const capL = $derived(benchOn ? Math.max(0, bench.railW || 0) : 0);
  const capR = $derived(benchOn ? Math.max(0, bench.sideW || 0) : 0);
  const tabsRoom = $derived(Math.max(0, centerW - (EDGE + lW + CAP_GAP) - (EDGE + rW + CAP_GAP + wcoR)));
  // 中栏窄到连「只留字形」的种类都夹不下（折叠屏展开素材架）：左胶囊的字标先收起，只留错拍标。
  // 按「字标在时」的宽来判断，收起之后不会因为腾出了地方又放回来（来回跳）
  const TABS_TIGHT_MIN = 236;
  let brandW = $state(0), brandHid = $state(false);
  $effect(() => {
    const room = tabsRoom, bw = brandW, off = benchOn || compact;
    untrack(() => {
      // 收着时量到的 room 比「字标在时」多出 bw
      const shownRoom = brandHid ? room - bw : room;
      const hid = !off && shownRoom < TABS_TIGHT_MIN;
      if (hid !== brandHid) brandHid = hid;
    });
  });
  const brandMeasure = (node) => {
    const ro = new ResizeObserver(() => { if (node.scrollWidth) brandW = node.scrollWidth + 9; });
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  };
  const tabsLeft = $derived.by(() => {
    const half = (tabW || tabNat) / 2;
    return `clamp(${EDGE + lW + CAP_GAP + half}px, 50%, calc(100% - ${EDGE + rW + CAP_GAP + half}px - var(--sd-wco-r, 0px)))`;
  });
  // 左胶囊最多占到右胶囊前面（工作台的标题长了右缘渐隐）
  const leftMax = $derived(Math.max(120, centerW - EDGE * 2 - CAP_GAP - capL - Math.max(capR, wcoR) - rW));

  // 胶囊内容变了（标题换成作品名、工作台的控件挂进来）：宽度从旧宽弹到新宽，不硬切。
  // 只量里层（max-content）：外层的宽度动画不会反过来改它；前后都顶着可用宽度（窗口缩放、长标题被挤）的变化直接到位、不演
  function capFit(node) {
    const inner = node.firstElementChild;
    let last = 0, run = null, lastMax = Infinity;
    const ro = new ResizeObserver(() => {
      const w = inner.offsetWidth, mx = parseFloat(inner.style.maxWidth) || Infinity;
      const was = last, squeezed = w >= mx - 1 && was >= lastMax - 1;
      last = w; lastMax = mx;
      if (!was || Math.abs(w - was) < 1) return;
      const from = run?.playState === 'running' ? parseFloat(getComputedStyle(node).width) : was;
      run?.cancel(); run = null;
      node.classList.remove('sizing');
      if (squeezed || reduced() || prefs.noEnterAnim) return;
      node.classList.add('sizing');
      run = node.animate([{ width: from + 'px' }, { width: w + 'px' }], { duration: SPRING.ms, easing: springEasing(SPRING) });
      const me = run;
      run.onfinish = run.oncancel = () => { if (run === me) { run = null; node.classList.remove('sizing'); } };
    });
    ro.observe(inner);
    return { destroy() { ro.disconnect(); run?.cancel(); } };
  }

  // 左胶囊的标题：作品墙是「Media Studio」，工作台是作品名摘要 + v{n}（换的时候逐个升起）
  const crumbTitle = $derived(benchOn ? (bench.crumb?.title || '') : '');
  const crumbVer = $derived(benchOn ? (bench.crumb?.ver || 0) : 0);
  const showCrumb = $derived(benchOn || !compact);
  const crumbKey = $derived(benchOn ? 'b' : 'w');
  // 第一次挂上（进 Studio）不演升起，之后换标题才演
  let crumbArmed = false;
  $effect(() => { crumbArmed = true; });
  const riseIn = (node) => { if (crumbArmed) node.classList.add('in'); };

  // —— 创作页 keep-alive：首次进入才挂载，之后休眠保留（草稿、滚动、播放器都在）——
  let mounted = $state({ [studio.page]: true });
  let leaving = $state('');
  let entering = $state('');
  let dir = $state(1);
  let prevPage = untrack(() => studio.page);
  let leaveT = 0, enterT = 0;
  $effect(() => {
    const p = studio.page;
    untrack(() => {
      mounted[p] = true;
      if (p === prevPage) return;
      dir = PAGES.indexOf(p) >= PAGES.indexOf(prevPage) ? 1 : -1;
      const anim = !prefs.noEnterAnim && !reduced();
      leaving = anim ? prevPage : '';
      prevPage = p;
      entering = '';
      clearTimeout(leaveT); clearTimeout(enterT);
      if (!anim) return;
      // 先摘掉再挂上：keep-alive 页的入场动画靠重新挂类重播（同一帧摘挂浏览器不会重启动画）
      requestAnimationFrame(() => { entering = p; });
      leaveT = setTimeout(() => { leaving = ''; }, 150);
      enterT = setTimeout(() => { if (entering === p) entering = ''; }, 520);
    });
  });
  function go(p) { if (p !== studio.page) studio.page = p; }
  // 墙没拉过才拉（进 Studio 时其余三页由数据层空闲时预拉）
  $effect(() => { const p = studio.page; untrack(() => ensureWall(p)); });
  $effect(() => { if (ui.screen === 'studio') untrack(retryUnread); });

  // 桌面 Ctrl/⌘ + 1…4 切页；Esc：浮层 → 挑选态（焦点 / 工作台的 Esc 归它们自己）
  function onKey(e) {
    if (ui.screen !== 'studio') return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[1-4]$/.test(e.key)) { e.preventDefault(); go(PAGES[Number(e.key) - 1]); return; }
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (layerCount()) { e.preventDefault(); closeTopLayer(); }
    else if (!studio.focus && studio.pick) { e.preventDefault(); endPick(); }
  }

  // 手机：左缘右滑跟手拉出抽屉；抽屉上左滑收起（工作台里没有素材架）
  let drawerX = $state(0);
  let drawerDragging = $state(false);
  const drawerW = () => Math.min(innerWidth * 0.86, 340);
  const edgeOpen = (node) => swipeDismiss(node, {
    axis: 'x', dir: 1, edge: 24, threshold: 0.35, size: drawerW,
    guard: () => compact && !benchOn && !shelfOpen && !ui.morphing && !drag.on,
    onStart: () => { drawerDragging = true; },
    onMove: (x) => { drawerX = x; },
    onSettle: (goOpen) => { drawerDragging = false; drawerX = 0; if (goOpen) studio.drawer = true; },
  });
  const drawerClose = (node) => swipeDismiss(node, {
    axis: 'x', dir: -1, threshold: 0.3, size: drawerW,
    guard: () => compact && shelfOpen && !drag.on,
    onStart: () => { drawerDragging = true; },
    onMove: (x) => { drawerX = -x; },
    onSettle: (goClose) => { drawerDragging = false; drawerX = 0; if (goClose) closeShelf(); },
  });
  // 拎着东西真的挪动了，手机抽屉才让开（东西是从抽屉里拎出来要放进创作页的）；原地按住松手是要菜单，抽屉留着
  $effect(() => { if (drag.on && drag.moved && compact && shelfOpen) untrack(closeShelf); });

  // —— 平板 / 桌面：左缘右滑＝预测式返回（同 Claude 页）——
  let peekX = $state(0), peeking = $state(false);
  let slideEl = $state();
  const peek = $derived(backPeek(peekX));
  function resetSlide() { peekX = 0; peeking = false; ui.studioSliding = false; }
  const edgeBack = (node) => swipeDismiss(node, {
    axis: 'x', dir: 1, edge: 40, threshold: 0.32,
    guard: () => !pageWin && !compact && !ui.morphing && !drag.on,
    base: () => peekX, cur: () => peekX,
    onStart: () => { peeking = true; ui.studioSliding = true; },
    onMove: (x) => { peekX = x; },
    onSettle: (g) => { if (!g) { peeking = false; ui.studioSliding = false; } },
    onCommit: () => {
      const rect = () => { const r = slideEl?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
      closePage('studio', { fromRect: rect, fromRadius: peek.r, onSwitch: resetSlide });
    },
  });
  function back() { if (!pageWin && ui.screen === 'studio') closePage('studio', { onSwitch: resetSlide }); }
  // 左上的返回：工作台开着时先关工作台（和系统返回同一个顺序），否则回主页
  function capBack() { if (benchOn) closeFocus(); else back(); }

  // 系统返回：浮层各自占层（modules/studio/layers.js）；这里是这一页自己的三样——详情 / 工作台、挑选态、素材架抽屉 / 平板侧列，
  // 开着才占一层，后开先关；都收完了才回主页
  $effect(() => registerPageExit('studio', back));
  const focusOn = $derived(!!studio.focus);
  $effect(() => { if (focusOn) return pushBackLayer(closeFocus, { name: 'studio-focus' }); });
  const pickOn = $derived(!!studio.pick);
  $effect(() => { if (pickOn) return pushBackLayer(endPick, { name: 'studio-pick' }); });
  const drawerOn = $derived(studio.drawer && !expanded);
  $effect(() => { if (drawerOn) return pushBackLayer(() => { studio.drawer = false; }, { name: 'studio-drawer' }); });

  // —— 核心入口发来的素材（工作空间「发到 Media Studio」、agent 的 ui.cmd）——
  $effect(() => { if (studioInbox.items.length) untrack(() => takeInbox(studioInbox)); });

  const fixture = $derived(import.meta.env.DEV && usingFixture() && !!studio.catalog);
</script>

<svelte:window onkeydown={onKey} />

<div class="studio-slide" class:peeking bind:this={slideEl} style:transform={peek.transform} style:clip-path={peek.clip} use:edgeBack>
<div class="studio-root" class:dark class:compact class:medium={layout.medium} class:expanded class:shelf-open={shelfOpen} class:dock-on={dockOn}
  class:bench-on={benchOn} class:picking={!!studio.pick} class:sd-noanim={prefs.noEnterAnim} bind:clientWidth={rootW}
  style="--sd-dir:{dir};{MOTION}{glassVars}" use:edgeOpen>

  <div class="sd-body">
    {#if compact}
      <button class="sd-scrim" class:open={shelfOpen || drawerDragging} aria-label={t('关闭')} tabindex="-1"
        style:opacity={drawerDragging ? (shelfOpen ? 1 + drawerX / drawerW() : drawerX / drawerW()) : null}
        onclick={closeShelf}></button>
    {/if}
    <!-- 素材架：同一棵子树在三档之间只换外形（侧列 / 抽屉），从不随创作页重挂；宽度由上面的弹簧逐帧写 -->
    <aside class="sd-shelf" class:open={shelfOpen} class:dragging={drawerDragging} bind:this={shelfEl} use:drawerClose
      style:transform={compact && drawerDragging ? `translateX(${(shelfOpen ? 0 : -drawerW()) + drawerX}px)` : null}
      aria-hidden={(compact && !shelfOpen) || benchOn} inert={(compact && !shelfOpen) || benchOn} aria-label={t('素材架')}>
      <Shelf open={shelfOpen} drawer={compact} moving={shelfMoving} ontoggle={toggleShelf} onclose={closeShelf} />
    </aside>

    <div class="sd-work">
      <section class="sd-center" bind:this={centerEl} bind:clientWidth={centerW} style:--sd-cap-l="{capL}px" style:--sd-cap-r="{capR}px">
        <main class="sd-stage">
          {#each PAGES as p (p)}
            {#if mounted[p]}
              {@const Comp = PAGE_COMP[p]}
              <section class="sd-page" class:on={studio.page === p} class:leaving={leaving === p} class:st-in={entering === p}
                class:dormant={studio.page !== p && leaving !== p} inert={studio.page !== p} aria-label={LABEL[p]}>
                <Comp active={studio.page === p && ui.screen === 'studio'} sideOpen={shelfOpen && !compact} wide={dockOn} />
              </section>
            {/if}
          {/each}
          {#if !studio.catalog && studio.catalogErr}
            <div class="sd-cat-err"><span class="ic">{@html icon('warn')}</span><p>{studio.catalogErr}</p></div>
          {/if}
        </main>

        <!-- 左胶囊：返回 · 手机上的素材架键 · 错拍标 + 标题 -->
        <div class="sd-cap sd-cap-l" use:capFit>
          <div class="sd-cap-in" bind:offsetWidth={lW} style:max-width="{leftMax}px">
            {#if !pageWin || benchOn}
              <button class="sd-ib" aria-label={t('返回')} onclick={capBack}>{@html icon('back')}</button>
            {/if}
            {#if compact && !benchOn}
              <button class="sd-ib" aria-label={t('素材架')} aria-expanded={shelfOpen} onclick={toggleShelf}>{@html icon('side')}</button>
            {/if}
            {#if showCrumb}
              {#key crumbKey}
                <span class="sd-crumb" use:riseIn>
                  <Mark state={activeJobs.length ? 'work' : 'idle'} {beat} size={24} small={false} />
                  {#if benchOn && crumbTitle}
                    <b class="sd-crumb-t" use:fadeOverflow={{ ramp: true }}>{crumbTitle}</b>
                    {#if crumbVer > 0}<span class="sd-crumb-v mono">v{crumbVer}</span>{/if}
                  {:else}
                    <b class="sd-crumb-t brand" class:hid={brandHid} use:brandMeasure>Media Studio</b>
                    {#if fixture && !benchOn && !brandHid}<span class="sd-fx" title={t('服务器尚未提供 Media Studio 接口，当前显示本地样例数据')}>{t('样例数据')}</span>{/if}
                  {/if}
                </span>
              {/key}
            {/if}
          </div>
        </div>

        <!-- 中胶囊：四个种类（工作台开着时收起） -->
        <div class="sd-cap sd-cap-c" class:off={benchOn} inert={benchOn} aria-hidden={benchOn || null}
          style:left={tabsLeft} bind:offsetWidth={tabW}>
          <StudioTabs value={studio.page} onchange={go} labels={LABEL} busy={busyBy} done={doneBy} room={tabsRoom} bind:natW={tabNat} />
        </div>

        <!-- 右胶囊：设置；工作台开着时换成工作台挂进来的控件（bench.capEl） -->
        <div class="sd-cap sd-cap-r sd-cbar-r" use:capFit>
          <div class="sd-cap-in" bind:offsetWidth={rW}>
            {#if !benchOn}
              <button class="sd-ib" aria-label={t('Media Studio 设置')} onclick={() => openSettings('studio')}>{@html icon('gear')}</button>
            {/if}
            <span class="sd-cap-slot" bind:this={bench.capEl}></span>
          </div>
        </div>
      </section>

      <!-- 参数坞：常驻节点（各创作页把自己的参数面板挂进 .sd-dock-body，只显示当前页那一份；挂面板时它必须已经在）；
           开合是推开（宽度过渡，里层贴右不重排）；不到宽屏不显示 -->
      <aside class="sd-dock" class:on={dockOn} aria-label={t('参数')} aria-hidden={!dockOn} inert={!dockOn}>
        <div class="sd-dock-in">
          <header class="sd-dock-hd">
            <span class="sd-dock-t">{t('参数')}</span>
            <button class="sd-ib" aria-label={t('收起参数')} onclick={closeDock}>{@html icon('close')}</button>
          </header>
          <div class="sd-dock-body"></div>
        </div>
      </aside>
    </div>
  </div>
</div>
</div>
