<script>
  // 新设置外壳：手机、网页、桌面客户端同一套。宽屏左边是根页（一棵树）、右边是当前页；窄屏一层层推入。
  // 根页和页面容器都只有一处，宽窄只换画法：跨过 700（折叠屏、转屏、拉窗口）不重挂，草稿、焦点自然保住；滚到哪由各自记着。
  // 位置全由弹簧推，随时能掉头：手机推入与左缘返回拨的是同一根；宽屏换页时旧的先淡出、新的晚一步淡入，水面同时升降。
  // 收尾全写在销毁里：换分页、从插件页面返回都会直接把 ui.settingsOpen 置假，不经过这里的返回函数。
  import { setContext, untrack } from 'svelte';
  import { me, ui } from '../lib/state.svelte.js';
  import { layout } from '../lib/layout.svelte.js';
  import { pushBackLayer, stack } from '../lib/nav/layers.js';
  import { busOn } from '../lib/bus.js';
  import { hubUi } from '../lib/modelHub.svelte.js';
  import { settingsNav } from '../lib/settingsNav.svelte.js';
  import { wcoActive, wcoHeight } from '../desktop/chrome/wco.svelte.js';
  import { t } from '../lib/i18n.js';
  import { cx, env, isWet, recoverContext, refreshContext } from './context.svelte.js';
  import { dropForeign, guardDrafts } from './draft.svelte.js';
  import { formatLoc } from './core/loc.js';
  import { hasUnsaved, leave } from './guard.js';
  import { warmPanels } from './panels/index.js';
  import { closeDialog, loadPending } from './restart.svelte.js';
  import { TEXT as FIELD } from './place.js';
  import { archClock, loadArches } from './state/arches.svelte.js';
  import { whoKey } from './who.js';
  import { forgetFailures } from './write.svelte.js';
  import { provideShell } from './shell/ctx.js';
  import { createFlight } from './shell/flight.svelte.js';
  import { followFocus } from './shell/focus.svelte.js';
  import { createNav } from './shell/nav.svelte.js';
  import { onReconnect } from './shell/reconnect.svelte.js';
  import { warmExts } from './shell/warm.svelte.js';
  import AskHost from './shell/AskHost.svelte';
  import { bays } from './shell/bays.svelte.js';
  import HomeView from './shell/HomeView.svelte';
  import LeaveDialog from './shell/LeaveDialog.svelte';
  import PageView from './shell/PageView.svelte';
  import PickPage from './shell/PickPage.svelte';
  import Root from './shell/Root.svelte';
  import SearchResults from './shell/SearchResults.svelte';
  import SheetHost from './shell/SheetHost.svelte';
  import { GONE, Look, PULL, PUSH, Page, Shore, Spring, TEXT, clamp, edgeBack, reduced } from './ui.js';

  /**
   * mode：overlay 盖在主界面上；window 独立窗口（不要进出场，关闭等于关窗口）。
   * openOld：点了还没搬的页，换成旧外壳；onready：把「请求关闭」（Ctrl+, 要先问未保存）和「此刻停在哪」交给外面。
   */
  let { mode = 'overlay', openOld, onready } = $props();

  const dark = $derived(ui.theme !== 'light');
  setContext('ios27', { get dark() { return dark; }, ink: true });
  const wide = $derived(layout.side);

  let panelW = $state(400), panelH = $state(800), stageW = $state(0), winW = $state(typeof window === 'undefined' ? 0 : window.innerWidth);
  let closing = $state(false), pulling = $state(false);
  let search = $state({ q: '' });
  /** 整个设置在不在：1 盖满，0 走了 */
  const open = new Spring(untrack(() => (mode === 'window' || reduced() ? 1 : 0)), PUSH);
  open.set(1);
  const settled = $derived(!closing && !pulling && open.v > .999);

  const nav = createNav({ width: () => panelW, wide: () => layout.side, quit: () => close(), openOld: (old) => openOld?.(old), flyBack: (loc) => canBack(loc) });
  let tops = $state({});   // 每一层滚了多远
  const flight = createFlight({ nav, tall: () => panelH, wet: (l) => wetOf(l), y: () => (wide ? 318 : 292), scrolled: (l) => tops[l.key] || 0 }), fl = $derived(flight.layer);
  // 宽屏的首页退回去时才重新挂上，那一刻扇子还没有，看它会不会画出来
  const canBack = (loc) => (wide ? me.kind !== 'none' && !reduced() && !search.q.trim() && bays().some((x) => x.loc.page === loc.page) : flight.back(loc));
  provideShell({ nav, flight });
  const layers = $derived(nav.layers), live = $derived(nav.live);
  const depth = $derived(live.length);

  /* —— 打开 —— */

  nav.arrive(settingsNav.sec, true);
  settingsNav.sec = null;   // 读完即清
  $effect(() => {
    const s = settingsNav.sec;
    if (!s) return;
    untrack(() => {
      settingsNav.sec = null;
      if (closing) { closing = false; open.set(1, { o: PUSH }); }   // 正收着又要它打开
      search.q = '';
      nav.arrive(s);
    });
  });
  // 换了人、每次打开都复核一遍身份、名单、入口；待生效的更改只在这时和收到重启消息时取
  const who = $derived(whoKey());
  $effect(() => { who; untrack(() => { dropForeign(); refreshContext(); loadPending(false); loadArches(); }); });
  $effect(archClock);
  onReconnect(() => { recoverContext(); loadPending(); loadArches(true); });
  $effect(() => busOn((ev) => { if (ev?.type === 'server.restart' || ev?.type === 'plugins.changed') loadPending(); }));
  $effect(() => guardDrafts());
  $effect(() => { hubUi.look = true; return () => { hubUi.look = false; }; });   // 模型中心的浮层挂在应用根上，靠这一位跟着换样子
  $effect(() => { warmPanels(); });
  warmExts();

  /* —— 关闭 —— */

  /** 只做收场动画，问过了才调 @param {boolean} [thrown] 左缘手势甩出去的，弹簧已经带着手指的速度了 */
  function shut(thrown = false) {
    if (closing) return;
    if (mode === 'window') { window.close(); return; }
    ui.homePop++;
    closing = true;
    if (!thrown) open.set(0, { o: wide ? GONE : PULL });
  }
  $effect(() => { if (closing && open.v < .004) untrack(() => { ui.settingsOpen = false; }); });
  async function close() {
    if (closing || !(await leave('close'))) return;
    shut();
  }
  // 条件还没定、正要换页时说不准，回 null
  const spot = () => (nav.waiting || settingsNav.sec ? null : nav.here ? formatLoc({ page: nav.here.page, arg: nav.here.arg, tab: nav.here.tab }) : '');
  $effect(() => onready?.(close, spot));

  /* —— 返回：只有这一个，谁调都走它。菜单、弹层开着时各自登记的返回层先接 —— */

  // 系统返回和左缘手势可能被同一次划动各触发一次，一下退两页：手势进行中、刚结束 600 毫秒内的系统返回不理
  let swiping = false, swipedAt = 0;
  // 只有宽屏的结果盖在右栏上；手机的在根页里，不影响上面的页。从结果里点开的选择页在结果上面，退掉它结果还在
  const searching = $derived(wide && !!search.q.trim() && !nav.picking);
  function back() {
    if (swiping || performance.now() - swipedAt < 600) return;
    // 宽屏的结果盖在右栏上；手机的在根页里，进到某一页以后先退页
    if (search.q && !nav.picking && (wide || !depth)) { search.q = ''; return; }
    if (!closing) nav.pop();
  }
  // 宽屏从结果里跳到某一页：结果收起来，露出那一页
  const where = $derived(nav.trail.map((l) => formatLoc(l)).join(' '));
  $effect(() => { where; untrack(() => { if (wide) search.q = ''; }); });
  // 名字和容器层都不能改：lib/nav.js 按「settings」认它；同一拍里登记的弹层要留在它上面
  $effect(() => pushBackLayer(back, { name: 'settings', container: true }));
  const layerOf = (shutOne) => pushBackLayer(shutOne, { name: 'settings:dialog' });

  function onkeydown(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || closing) return;
    // 盖在设置上面的整页和浮层自己接 Esc，它们的监听比这里晚注册
    if (hubUi.sheet || ui.serverAdminOpen || ui.wpStage) return;
    const top = stack.top(ui.screen);
    if (top && top.name !== 'settings' && !top.name.startsWith('settings:')) return;
    const a = document.activeElement;   // 写着字的先只离开输入框，写了一半的东西不能一下没了
    if (a?.matches?.(FIELD) && !a.closest('.lk-srch') && String(a.value ?? a.textContent ?? '').trim()) { e.preventDefault(); a.blur(); return; }
    e.preventDefault();
    if (top) stack.back(ui.screen); else back();
  }

  /* —— 左缘右滑（窄屏）：里层退一页，根页回主页。手指直接拨那一层的弹簧 —— */

  const free = (layer) => !(closing || mode === 'window' && !layer || nav.busy || ui.settingsPreview || ui.wpStage || hubUi.sheet || ui.serverAdminOpen
    || (layer ? hasUnsaved('page', [layer.key]) : hasUnsaved('close')) || stack.top(ui.screen)?.name !== 'settings');
  const edges = new WeakMap();
  /** 一根弹簧一套手势。存起来：拨的时候画面每帧重算，换掉处理函数就忘了从哪开始拨的 */
  function edgeOf(s, layer) {
    let g = edges.get(s);
    if (!g) edges.set(s, (g = edgeBack({
      spring: () => s, width: () => panelW, guard: () => free(layer),
      onstart: () => { swiping = true; if (layer) nav.lift(layer); else pulling = true; },
      onend: () => { swiping = false; swipedAt = performance.now(); nav.held = false; pulling = false; },
      onback: () => { if (layer) nav.leaveTop(false); else shut(true); },
    })));
    return g;
  }
  // 宽窄切换：掐掉跑到一半的推入和手势，不然窄屏的动画会在宽屏里落地、多退一层
  $effect(() => { wide; untrack(() => { nav.settle(); pulling = false; swiping = false; if (!closing && open.to === 1) open.jump(1); }); });

  /* —— 盖住主页时停帧 —— */

  // 满窗、不透明、静止时主页的壁纸和玻璃都停画。凡是会露出主页的那一下，都在同一个任务里先翻回假，壁纸当场补一帧
  const covers = $derived(mode === 'overlay' && settled && !ui.settingsPreview && !ui.wpStage && panelW > 0 && panelW >= winW - 1);
  $effect(() => { ui.homeCovered = covers; });

  $effect(() => () => {
    nav.settle();
    ui.homeCovered = false; ui.settingsPreview = false;
    forgetFailures();
    closeDialog();   // 正在重启的照样在后台等
  });

  let rootEl = $state();
  const focus = followFocus({ root: () => rootEl, top: () => live.at(-1)?.key ?? (wide ? 'home' : 'root'), still: () => !nav.moving && !closing });

  /* —— 画 —— */

  // 桌面客户端没有系统标题栏：窗口按钮浮在右上角，右栏浮起的一排要让到它下面
  const band = $derived(wcoActive() ? wcoHeight() : 0);
  /** 盖在第 i 层上面的，推进来了几成。从扇子变过来的那一层是透明的，不算盖住 */
  const over = (i) => { let v = 0; for (let j = i + 1; j < layers.length; j++) if (!layers[j].late && !layers[j].fly) v = Math.max(v, layers[j].s.v); return clamp(v); };
  /** 根页被盖住几成 */
  const sunk = $derived(wide ? 0 : over(-1));
  /** 首页是宽屏上最底的一层：没有别的页时在 */
  const home = new Spring(untrack(() => (nav.live.length ? 0 : 1)), TEXT);
  $effect(() => { const on = !depth && !searching; untrack(() => { if (fl && !fl.hush) home.jump(on ? 1 : 0); else if (home.to !== (on ? 1 : 0)) home.set(on ? 1 : 0, on ? { o: TEXT, delay: 140 } : { o: GONE }); }); });
  const rise = (v) => (v > .999 ? null : `translateY(${((1 - clamp(v)) * 7).toFixed(2)}px)`);
  /** 从扇子变过来、变回去时首页一直在，淡入淡出归里面的各部分自己管 */
  const shown = $derived(fl && !searching ? clamp(fl.hush ? fl.hush.v : 1) : clamp(home.v));
  let calm = $state(false);
  const now = $derived(live.at(-1));
  /** 首页的分页扇。没登录时哪一家都用不了，不画 */
  const spans = $derived(wide && me.kind !== 'none' ? bays() : []);
  // 水面：宽屏右栏只有一条，换页时升降；没有图的页退到窗口底以下。归最上面那一页；刚离开的那页有图时，等它淡完水才走，不然桥还看得见、水已经从脚下退开
  const wetOf = (l) => !l.pick && isWet(env.page(l.loc.page), l.loc.arg ? { arg: l.loc.arg } : undefined);
  const sea = $derived.by(() => {
    if (!searching && (now ? wetOf(now) : spans.length)) return now ? String(now.key) : 'home';
    if (spans.length && (depth || searching) && home.v > .02) return 'home';
    const was = searching ? null : layers.findLast((l) => l !== now && wetOf(l) && (l.hush || l.s).v > .02);
    return was ? String(was.key) : '';
  });
  // 宽屏的搜索结果：换一个词从头看起
  let found = $state(null);
  $effect(() => { search.q.trim(); untrack(() => { if (found) found.scrollTop = 0; }); });
</script>

<svelte:window {onkeydown} bind:innerWidth={winW} />

<div class="ss" class:split={wide} class:closing class:settled class:win={mode === 'window'} class:previewing={ui.settingsPreview} class:staged={ui.wpStage} bind:this={rootEl} onfocusin={focus.onfocusin}
  style:--ss-wco="{band}px" style:background={mode === 'window' || ui.settingsPreview || ui.wpStage ? null : `rgba(0, 0, 0, ${(clamp(open.v) * .24).toFixed(3)})`}>
  <Look phone={!wide} touch={cx.touch} {dark} layer={layerOf} bind:width={panelW} bind:tall={panelH}>
    <div class="panel" role="dialog" aria-label={t('设置')} style:transform={wide ? (open.v > .999 ? null : `scale(${(.992 + .008 * open.v).toFixed(4)})`) : open.v > .999 ? null : `translateX(${((1 - open.v) * 100).toFixed(3)}%)`} style:opacity={wide ? clamp(open.v) : null}>
      <!-- 拖窗口的带子要排在最前：拖拽区按先后合成，排在按钮后面会把它们挖出来的洞盖回去，顶上 40 像素里的按钮就点不动 -->
      {#if cx.on === 'desktop'}<i class="drag"></i>{/if}
      <!-- 根页：宽屏是左栏，窄屏是最底一层。窄屏里被盖住时收起可操作性，但不卸载：滚到哪、搜了什么都在 -->
      <div class="side" class:lk-lay={!wide} data-layer="root" class:gone={sunk > .998} inert={!wide && depth > 0} style:transform={sunk > .001 ? `translateX(${(-24 * sunk).toFixed(3)}%)` : null} {...wide || depth ? {} : edgeOf(open, null)}>
        <Root bind:search onhome={() => { search.q = ''; nav.home(); }} onclose={close} />
        {#if sunk > .001}<i class="lk-dimm" style:opacity={sunk * .16}></i>{/if}
      </div>
      <main class="stage" class:empty={!depth && !layers.length} bind:clientWidth={stageW}>
        {#if wide}
          <Shore y={sea ? 318 : null} tall={panelH} top={tops[sea] || 0} of={sea} drive={fl && !fl.hush ? flight.level : null} line bind:calm />
          {#if home.v > .004 || home.to || (fl && !searching)}<section class="pg" class:top={!depth && !searching} data-layer="home" inert={!!depth || searching} style:opacity={shown} style:transform={home.to && !fl ? rise(home.v) : null}>
            <HomeView items={spans} calm={calm && sea === 'home'} room={stageW} active={!depth && !searching} onscroll={(v) => { tops.home = v; }} /></section>{/if}
        {/if}
        {#each layers as l, i (`${l.key} ${who}`)}
          {@const last = l === now}
          {@const up = wide ? 0 : over(i)}
          {@const o = l.fly ? (l.hush ? l.hush.v : 1) : l.s.v}
          {@const seen = wide ? o > .004 && !searching : !l.late && up <= .998}
          <section class="pg" class:lk-lay={!wide} class:sub={!wide} class:top={last && !searching} class:fly={l.fly} class:ghost={l.fly && l === fl && flight.p < .5} class:gone={!seen} data-layer={l.key} inert={!last || searching}
            style:opacity={wide ? clamp(o) : null} style:transform={wide ? (l.s.to && !l.fly ? rise(l.s.v) : null) : up > .001 || (l.s.v < .9995 && !l.fly) ? `translateX(${((l.fly ? 0 : (1 - l.s.v) * 100) - 24 * up).toFixed(3)}%)` : null} {...wide || l.out ? {} : edgeOf(l.s, l)}>
            {#if l.pick}<PickPage row={l.pick.row} at={l.pick.at} active={last && !searching} room={stageW} />{:else}<PageView loc={l.loc} layer={l.key} active={last && !searching} room={stageW} calm={calm && sea === String(l.key)} onscroll={(v) => { if ((tops[l.key] || 0) !== v) tops[l.key] = v; }} />{/if}
            {#if up > .001}<i class="lk-dimm" style:opacity={up * .16}></i>{/if}
          </section>
        {/each}
        {#if searching}
          <section class="pg top" data-layer="search"><Page title={t('搜索')} class="scroll" bind:scroller={found} shore={false} pad={Math.max(40, (stageW - 800) / 2)}><div class="lk-flow nosub"><SearchResults q={search.q} /></div></Page></section>
        {/if}
      </main>
    </div>
    <SheetHost />
    <AskHost />
    <LeaveDialog />
  </Look>
</div>

<style>
  /* 背后压暗直接写在 style 里。写成自定义属性会往下继承，开关那一下每帧都要把整棵重算一遍样式，手机上关设置就是因为它一卡一卡 */
  .ss { position: fixed; inset: 0; z-index: 60; }
  /* 底在 panel 上：整个设置是推进来的，外面这层要透得出主页 */
  .ss > :global(.look) { background: none; }
  .ss :global(.look) { --lk-top: max(var(--sat, 0px), var(--offline-h, 0px)); --lk-bottom: max(var(--sab, 0px), var(--kb, 0px)); }
  .panel { position: absolute; inset: 0; overflow: hidden; overflow: clip; background: var(--lk-water); }
  .closing { pointer-events: none; }
  .stage { position: absolute; inset: 0; pointer-events: none; }
  .pg { position: absolute; inset: 0; pointer-events: auto; }
  /* 正从扇子变过来：底下的首页要透得出来，水面也由首页那一层画 */
  .ss .pg.fly { background: none; box-shadow: none; }
  /* 正文还没显出来时点不到它；返回钮和左缘手势照常 */
  .ss .pg.ghost :global(.lk-scroll *) { pointer-events: none !important; }
  .gone { visibility: hidden; }
  /* 横着划归左缘返回手势。不写明，浏览器会把它当成横向滚动接过去，划到一半就断 */
  .ss:not(.split) :global(.scroll) { touch-action: pan-y; }
  /* 推着走的几层各自合成一张，页里再多行也不用逐帧重画 */
  .ss:not(.split) .pg { will-change: transform; }

  .split .stage { left: 264px; pointer-events: auto; overflow: hidden; overflow: clip; }

  /* 拖壁纸滑块：设置页退开，只留正在拖的那一行；实景舞台：整个收起 */
  .previewing .panel { visibility: hidden; }
  .previewing .panel :global(*) { mask-image: none !important; }
  .previewing :global([data-live]) { visibility: visible; background: var(--lk-raise); border-radius: 16px; box-shadow: var(--lk-shadow); }
  .staged .panel { opacity: 0; }
  /* 里面几层各自写着 pointer-events: auto，只关外面这层挡不住：看不见的开关会被点到 */
  .staged .panel, .staged .panel :global(*) { pointer-events: none !important; }
  /* 预览的是壁纸与入口，账户胶囊收起来，也不和顶上的几样挤在一起 */
  :global(body:has(.ss.staged) .lc-fade) { opacity: 0 !important; transition: opacity 200ms linear; }

  /* 桌面客户端的标题栏拖动带：顶上一条能拖窗口，里面的按钮挖出来（所以它在 DOM 里要排在按钮前面） */
  .drag { position: absolute; left: 0; right: 0; top: 0; height: var(--ss-wco); z-index: 1; pointer-events: none; }
  :global(html[data-wco='1']) .drag { -webkit-app-region: drag; }
  :global(html[data-wco='1']) .ss :global(:is(button, input, label)) { -webkit-app-region: no-drag; }
  :global(html[data-wco='1']) .ss :global(.lk-float.tr) { top: calc(var(--ss-wco) + 6px); }
</style>
