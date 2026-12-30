<script>
  // §1 主页面（网页与手机 App）。壁纸 + 右上账户 pill（LoginCard，含工作空间 / 设置入口）+
  // 底部玻璃 Dock 装着各个分页（12-05 起同桌面主页 DesktopHome，原来是屏幕中央的方块网格）。
  // 未登录点任意入口 = 唤起登录。复杂入场动效（玻璃扩散/小人行走/菊花旋转）下一轮做。
  import { onMount, untrack } from 'svelte';
  import { ui, me, quality, fluxParams, fluxProps, bareGlass, noPages, screenOn } from '../lib/state.svelte.js';
  import { wp, wpDef, spatial, wpHasDepth, wpDepthUrl, wpDualActive, spatialActive } from '../lib/wallpaper.svelte.js';
  import { createDusk, dualReady, dualProgress, dualParallax, wpThemeSource } from '../lib/dualWallpaper.js';
  import { sendTune, wpTunable } from '../lib/wallpaperTune.svelte.js';
  import { wpCanvasBox } from '../lib/wpCanvasBox.js';
  import { clockOn, applyClock, skyHeld, heldSky, skyKey } from '../lib/wpClock.js';
  import { arch, archUsable, bindArchSky } from '../lib/archSky.svelte.js';
  import { backLayerOpen } from '../lib/nav.js';
  import { liquidGlass, NO_SVG_BACKDROP } from '../lib/liquidGlass.js';
  import { pressable, stagger, DUR, EASE } from '../lib/motion.js';
  import { openPage, morphDusk } from '../lib/pageMorph.js';
  import { homeView, builtinHomeIcon, builtinIconFit } from '../lib/homeLayout.svelte.js';   // 主页入口 = 内置 + 插件应用，排序 / 隐藏只存本机
  import { openApp, appIconUrl } from '../lib/pluginApps.svelte.js';
  import HomeMoreSheet from './apps/HomeMoreSheet.svelte';
  import HomeEntryMenu, { homeEntryMenuItems } from './apps/HomeEntryMenu.svelte';
  import { drag, dropZone } from '../lib/dragdrop.svelte.js';
  import { WS_FILE, attachToAgent, filesToStudio } from '../lib/fileDrag.js';
  import LoginCard from './LoginCard.svelte';
  import RefractionLayer from './RefractionLayer.svelte';
  import SpatialLayer from './SpatialLayer.svelte';
  import { homeGlass, GLASS_OK } from '../lib/figmaHomeGlass.svelte.js';
  import { NATIVE_BG, glass } from './collab/glass/engine.svelte.js';
  import { calm } from './collab/calm.js';
  import { held } from '../lib/palette/held.svelte.js';
  import { nh, NH_AVAIL, nhActive, nhRun, nhSend, nhMorph, onNhCross, nhHomeShown } from '../lib/nativeHome.svelte.js';
  import { t } from '../lib/i18n.js';
  // Claude 入口的小人（原版资源，web/src/visuals/）由 lib/homeLayout 的 builtinHomeIcon 给；其余入口图标是自有素材
  import PluginHomeCards from './PluginHomeCards.svelte';   // 插件的主页卡片（ctx.ui.homeCard）：贴在底部的一排玻璃卡
  import CollabHome from './collab/CollabHome.svelte';      // 协作通览：各工作空间里的会话在做什么（没有协作空间、也没有会话在跑时不产生任何节点）
  import { uiIcon } from '../lib/pluginUi.svelte.js';
  import { tooltip } from '../desktop/kit/tooltip.js';   // 鼠标悬停 Dock 图标出名字（同桌面 Dock）

  const BASE = import.meta.env.BASE_URL;

  // —— 入口：lib/homeLayout 的 homeView(cap).shown（内置入口按 screenOn 过滤 + 插件应用，用户排的顺序、去掉隐藏的；
  // 超过 Dock 放得下的格数时最后一格换成「更多」）。
  // claude 入口小人是状态指示器：正面站立 = 默认；举旗 = 有任务完成还没看（ui.taskDone，回 claude 页清除）。
  // 主页切到其它分页时由 App.svelte 用 display:none 隐藏而不卸载：分页内切明暗（尤其暗→明）若在隐藏态立刻
  // 切换壁纸与玻璃鼓包，会把纹理重建与 720ms 逐帧 rAF 压进分页的 ViewTransition。锁定已渲染槽位直到主页露面或预热。
  const homeVisible = $derived(ui.screen === 'home' || ui.homeWarm || ui.claudeSliding || ui.studioSliding);
  const wantSlot = $derived(ui.glassMode === 'B' ? 'light' : 'dark');
  let renderedSlot = $state(ui.glassMode === 'B' ? 'light' : 'dark');
  ui.homeSlot = renderedSlot;
  const setSlot = (s) => { renderedSlot = s; ui.homeSlot = s; };
  wpThemeSource(() => renderedSlot);   // 明暗通用的壁纸页挂上时来问：这一刻是明还是暗
  // 明暗通用的壁纸（月桥）占着两个槽时，换明暗不换壁纸：先让它把黄昏 / 黎明演起来，天色过半的那一刻主页的图标、玻璃才换过去
  //（编排见 lib/dualWallpaper.js）。主页不在眼前时换的主题不演，露面时直接落到位。
  const duskApply = (s) => {
    if (renderedSlot === s) return;
    // 图标、标题、玻璃在一次短淡入里换过去；这时有别的转场在跑、或主页已经被盖住，就直接换
    if (ui.morphing || ui.screen !== 'home') setSlot(s); else morphDusk(() => setSlot(s));
  };
  const dusk = createDusk(duskApply);
  dusk.apply = duskApply;
  // 跟着时间变化（lib/wpClock.js）：天色不演，直接摆在这会儿该在的地方，每 20 秒对一次；到点（天色过半）全局明暗跟着换，这里照旧在那一下换图标。
  // 壁纸页没有 setSky 接口时 dusk.sky 返回 false，按平常换主题的路走：到点照常演一遍。
  // 在主页上按住桥拱定住的天色（lib/archSky.svelte.js）走同一条路，只是不用隔一会儿对一次。
  const clocked = $derived(skyHeld());
  let wasVisible = false, wasClocked = false;
  $effect(() => {
    if (!homeVisible) { wasVisible = false; return; }
    const s = wantSlot, ck = clocked, native = nhOn;
    skyKey();   // 都是「停着」，但换了地方或换了谁管，也要重送
    untrack(() => {
      const fresh = !wasVisible; wasVisible = true;
      const left = wasClocked && !ck; wasClocked = ck;   // 刚从「跟着时间」退出来：天色可能停在半路，得走到头
      if (arch.dragging) return;   // 正按着桥拱拖：天色和换图标都由手势那边逐帧送
      // 原生壁纸：黄昏 / 黎明由原生演，天色过半时它回 __nh.cross，那一刻再换图标（见下面 onNhCross）；刚露面 / 开机直接落位
      if (native) {
        if (renderedSlot === s) { clearTimeout(nhCrossT); return; }
        if (fresh || !ui.booted) { setSlot(s); return; }
        clearTimeout(nhCrossT);
        nhCrossT = setTimeout(() => { if (renderedSlot !== wantSlot) dusk.apply(wantSlot); }, 6000);   // 原生没回 cross 的兜底
        return;
      }
      if (wpDualActive() && dualReady(wpEl)) {
        const still = fresh || !ui.booted;
        if (ck && dusk.sky(wpEl, heldSky(), s, { instant: still })) { if (still && renderedSlot !== s) setSlot(s); return; }
        if (still) { dusk.snap(wpEl, s); if (renderedSlot !== s) setSlot(s); return; }
        if (renderedSlot === s && !dusk.pending && !left) return;
        if (dusk.go(wpEl, s)) return;
      } else if (left && renderedSlot === s && dualReady(wpEl)) {
        // 另一个槽换成了别的壁纸：这一张还挂着、停在半路，走到头
        if (fresh) dusk.snap(wpEl, s); else dusk.go(wpEl, s);
        return;
      }
      if (renderedSlot !== s) setSlot(s);
    });
  });
  $effect(() => {
    if (!clockOn() || !homeVisible) return;
    const sync = () => {
      if (document.hidden) return;
      const was = ui.theme;
      applyClock();
      // 到点换了明暗的话，上面那个 effect 会跟着跑一遍，这里就不重复送了
      if (ui.theme === was && wpDualActive() && dualReady(wpEl)) dusk.sky(wpEl, heldSky(), wantSlot);
      // 原生壁纸没有壁纸页：天色跟着场景同步走，这里叫它重发一次（天色没变会被去重掉）
      if (nhOn) nhTick++;
    };
    const id = setInterval(sync, 20000);
    document.addEventListener('visibilitychange', sync);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', sync); };
  });
  $effect(() => () => dusk.stop());
  let nhCrossT = 0;
  // 明亮主页的图标浮现着没有。月桥入夜时全局明暗先换（revealIcons 立刻落回 false），主页要等天色过半才换：这段时间图标得留着
  const iconsShown = $derived(ui.revealIcons || (renderedSlot === 'light' && wantSlot !== 'light'));

  // —— 底部 Dock（同桌面主页 DesktopHome）：入口不再摆在屏幕中央，一块玻璃条贴在屏幕底部装着各个分页。
  // 一格 54px，图标约 42px；手机上格距 6、条两端各留 12，宽屏（≥ 700）格距 10、两端 16，条底离屏幕底 22（同桌面）。
  // 放得下几格按屏宽算（至少 4 格，最多 HOME_CAP），放不下的照样收进「更多」。
  let vw = $state(typeof innerWidth === 'number' ? innerWidth : 390);
  const wide = $derived(vw >= 700);
  const CELL = 54, DOCK_R = 30;
  const GAP = $derived(wide ? 10 : 6), PAD = $derived(wide ? 16 : 12);
  const cap = $derived(Math.max(4, Math.floor((Math.min(vw, 900) - 24 - 2 * PAD + GAP) / (CELL + GAP))));
  const view = $derived(homeView(cap));
  const shown = $derived(view.shown);
  // 鼠标（电脑浏览器）：悬停放大邻域（同桌面 Dock：hovered 1.3 / 邻位 1.12）+ 名字提示；触屏都不要
  const fine = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
  let hov = $state(-1);
  const scaleOf = (i) => (hov < 0 ? 1 : i === hov ? 1.3 : Math.abs(i - hov) === 1 ? 1.12 : 1);
  let moreBtn = $state(null);
  const lightIcons = $derived(renderedSlot === 'light');   // 明亮主页用深色图标（素材按「图标本身的颜色」命名）
  function iconOf(e) {
    if (e.kind === 'app') {
      const url = appIconUrl(e.app, lightIcons);
      return url ? { img: url } : { svg: uiIcon(e.app?.icon?.name) };
    }
    return { img: builtinHomeIcon(e.key, { light: lightIcons, taskDone: ui.taskDone }) };
  }
  // 内置图标逐枚光学校正过（大小与位置，见 lib/homeLayout 的 builtinIconFit）；插件应用的图标用默认大小、居中
  const fitOf = (e) => (e.kind === 'builtin' ? builtinIconFit(e.key, { taskDone: ui.taskDone }) : {});
  const labelOf = (e) => (e.kind === 'more' ? t('更多') : e.label);
  const badgeOf = (e) => (e.kind === 'app' ? String(e.app?.badge || '') : e.kind === 'more' ? e.badge || '' : '');
  // 「更多」里收着的键（空格分隔）：pageMorph 关页时找不到入口方块就收回「更多」那一格
  const moreKeys = $derived(view.overflow.map((e) => e.key).join(' '));

  // 玻璃折射参数全部由全局画质驱动（设置页 4 档 + 3 滑块）；改 quality 即 Dock 玻璃实时变。
  const glassBare = $derived(bareGlass(DOCK_R));   // 与右上登录胶囊共用材质内核（state.bareGlass）
  // 入场「鼓包」进度 0→1（quality.ramp，模块级——组件级 $state 到 action 参数的响应
  // 链路实测不可靠，quality 路径已被滑块预览验证可达）：折射/色散从 0 拉到预设，仅明亮主题(B)。
  const glassReveal = $derived({ ...glassBare, scale: quality.refraction * quality.ramp, aberration: quality.dispersion * quality.ramp });

  // 主页玻璃不分平台，一律按下面顺序挑：
  //   ① 引擎画得了（有 WebGPU；WebKit 上没有 WebGPU 时用 WebGL2 画同一份着色器；或原生壁纸接管）→ 果冻玻璃：
  //      Dock、右上胶囊、协作通览同一个引擎、同一套材质（collab/glass），Dock 与胶囊用清一档的；
  //      静态壁纸取 <img>，空间视差取视差层每帧，流光取 flux iframe 每帧（__fluxFrame）
  //   ② 引擎画不了的退路：iOS（WebKit 不支持 SVG backdrop 折射）静态壁纸走 WebGL 折射层
  //      （RefractionLayer）、空间壁纸走毛玻璃；其余浏览器走 SVG 液态玻璃
  // 调试：?glass=webgl 强制 iOS 退路，?glass=svg 强制 SVG 退路。
  const _ov = new URLSearchParams(location.search).get('glass');
  const isIOS = _ov === 'webgl' ? true : _ov === 'svg' ? false : NO_SVG_BACKDROP;
  const wantGpu = _ov !== 'webgl' && _ov !== 'svg' && GLASS_OK;
  const useGpu = $derived(wantGpu && !homeGlass.failed);
  const useWebGL = $derived(isIOS && !curWp.dyn && !useGpu);
  const frostHigh = { blur: 9, saturate: 1.25, tint: 0.05, radius: DOCK_R };    // 退路：极高透光毛玻璃
  let glassRects = $state([]);
  let dockEl = $state(), rowEl = $state();
  // Dock 的玻璃：和协作卡片同一套，清一档（只托图标不托字）。明亮主页入场时折射从 0 拉起来（quality.ramp）；
  // 开机落位、转场带着变换与淡入，盯着条和它外面那层
  const dockGlass = $derived({ radius: DOCK_R, tone: 'clear', ink: 'block', shadow: true, z: 5, touch: true, flow: 0, calm,
    strength: renderedSlot === 'light' ? quality.ramp : 1, content: () => rowEl, track: () => [dockEl?.parentElement],
    off: held.dock });   // 下拉面板开着时 Dock 变成了它的搜索框，这一块藏着，不画
  $effect(() => { shown; vw; if (useWebGL) requestAnimationFrame(measureRects); });
  function measureRects() {
    if (!dockEl) return;
    const r = dockEl.getBoundingClientRect();
    glassRects = r.width > 1 ? [{ x: r.left, y: r.top, w: r.width, h: r.height, r: DOCK_R }] : [];
  }
  onMount(() => {
    const onR = () => { vw = innerWidth; measureRects(); };
    window.addEventListener('resize', onR);
    return () => window.removeEventListener('resize', onR);
  });
  // 方案 B 激活时测量入口位置喂给 WebGL（切换/挂载/字体稳定后都重测）
  $effect(() => {
    if (!useWebGL) return;
    measureRects();
    requestAnimationFrame(measureRects);
    [120, 360].forEach((ms) => setTimeout(measureRects, ms));
  });
  // 明亮主页露出后（预载/转场覆盖层已撤）才触发框内 logo 原地浮现——玻璃框带折射全程在、不淡入，
  // 折射不被 opacity 破坏(全程可见)，浮现也发生在主页可见处（不再幕后跑完、0 帧出现）。
  $effect(() => {
    if (homeVisible && ui.booted && renderedSlot === 'light' && !ui.themeTransition) {
      requestAnimationFrame(() => { ui.revealIcons = true; });
    }
  });
  // 折射「鼓包」：折射/色散从 0 ease-out 拉到预设(quality.ramp 0→1)；SVG 与 WebGL 共用。
  // 抽成函数供两处触发：① 图标首次浮现（下方 effect）② 设置页返回（弹跳 effect 顺带调用，
  // 与图标 scale 弹性同步——折射不再满值瞬现）。拖滑块实时预览走 settingsPreview（不经
  // 这两条路径），ramp 保持 1、折射跟手直出，预览功能不受影响。
  let rampRaf = null;
  // 预热值：ramp 恒为 0 时浏览器把玻璃的 SVG 滤镜 / backdrop 整个优化掉，等图标浮现那一刻
  // 才首次解码 feImage、取 backdrop 快照——手机上是几十毫秒的同步开销，且正好和「整层淡出 +
  // 图标 opacity + 粒子层还在渲染」撞在同一帧（真机录屏实测：那一刻冻结整整 2 帧后突跳，
  // 观感就是图标「生硬地蹦出来」；电脑 GPU 富余所以看不出）。给一个肉眼不可见的极小值让
  // 滤镜链路全程活着，把这笔开销摊到被白幕遮住的预载期间。
  const RAMP_WARM = 0.015;
  function playGlassRamp() {
    if (renderedSlot !== 'light') return;               // 暗主题(flux)桌面用 glassBare 固定预设，不鼓包
    if (rampRaf) cancelAnimationFrame(rampRaf);
    quality.ramp = RAMP_WARM;
    let t0 = null;
    const DUR = 720, ease = (x) => 1 - Math.pow(1 - x, 3);
    const tick = (now) => {
      if (t0 == null) t0 = now;
      const p = Math.min(1, (now - t0) / DUR);
      quality.ramp = RAMP_WARM + (1 - RAMP_WARM) * ease(p);
      rampRaf = p < 1 ? requestAnimationFrame(tick) : null;
    };
    rampRaf = requestAnimationFrame(tick);
  }
  $effect(() => {
    if (!homeVisible || renderedSlot !== 'light') return;
    if (!iconsShown) { quality.ramp = RAMP_WARM; return; }   // 未浮现：保持预热（不是 0）
    // 主题换场或收回主页预热里不鼓包：720ms 逐帧改玻璃参数会跟转场抢帧
    if (untrack(() => ui.themeTransition || ui.homeWarm)) { quality.ramp = 1; return; }
    playGlassRamp();
    return () => { if (rampRaf) cancelAnimationFrame(rampRaf); rampRaf = null; quality.ramp = 1; };
  });

  // —— 明暗双系统壁纸（设置页·壁纸分区选定，wp.light/wp.dark 槽）——
  // 当前已渲染槽位（renderedSlot）的壁纸定义；动态(flux)走 iframe、静态走 img/WebGL。
  const homeSlot = $derived(renderedSlot);
  const curWpId = $derived(wp[homeSlot]);
  const curWp = $derived(wpDef(curWpId, homeSlot));
  // —— 空间壁纸（景深视差）——当前系统槽启用 + 该壁纸有深度图（内置默认 / 上传时附了深度图）时，
  // 用视差 canvas 替代静态 <img>/折射层；玻璃 UI 的 SVG backdrop 照常折射这块 canvas。动态(flux)不参与。
  const spatialOn = $derived(!curWp.dyn && spatial[homeSlot].on && wpHasDepth(curWpId));
  const spatialDepth = $derived(spatialOn ? wpDepthUrl(curWpId) : null);
  const spatialAmp = $derived(spatial[homeSlot].amp);
  const useRefraction = $derived(useWebGL && !spatialOn);   // 空间壁纸激活时让位给视差层

  // 玻璃的背景：静态壁纸 = 那张 <img>（按它的实际矩形做 cover 映射）；
  // 空间视差 = 视差层每画完一帧同步分发给各块玻璃（回调里拷走，WebGL 缓冲只在那个任务有效）；
  // 流光 = flux iframe 每画完一帧调 __fluxFrame（同样同一任务内拷走，见 hookFluxFrames）。
  let wpImgEl = $state();
  let spatialRef = $state();
  const liveSubs = new Set();
  function onSpatialDraw(cv) { for (const f of liveSubs) f(cv); }
  const fluxSubs = new Set();
  // 原生壁纸（lib/nativeHome）：月尘 + 开关开着时，壁纸、暗角、Dock 与胶囊的玻璃都由垫在底下的原生层画
  const nhOn = $derived(nh.pref && NH_AVAIL && curWpId === 'moondust');
  const glassBg = $derived(nhOn ? NATIVE_BG : !useGpu ? null : curWp.dyn
    ? { kind: 'live', subscribe(fn) { fluxSubs.add(fn); return () => fluxSubs.delete(fn); } }
    : spatialOn
    ? { kind: 'live', subscribe(fn) { liveSubs.add(fn); spatialRef?.redraw(); return () => liveSubs.delete(fn); }, request() { spatialRef?.redraw(); } }
    : { kind: 'image', url: curWp.url, box: () => wpImgEl?.getBoundingClientRect() });
  // 右上胶囊（LoginCard）跟着用同一套
  $effect(() => { homeGlass.on = useGpu || nhOn; homeGlass.native = nhOn; });
  // 静态壁纸切换交叉淡出：旧图盖上层 .55s 淡出（涉及 flux 的切换直接切，flux 自带从黑浮现）
  let fxUrl = $state(null);
  let _prevWpUrl = null;
  $effect(() => {
    const u = curWp.url || null;
    if (_prevWpUrl && u && _prevWpUrl !== u) fxUrl = _prevWpUrl;
    _prevWpUrl = u;
  });

  let wpEl = $state();
  // flux iframe 的挂载闩：开机结束且不在主题换场中才挂；挂上之后换场开始也不许卸（旧快照要拍它），
  // 离开暗主题（curWp 不再是动态壁纸）才放下。
  let fluxOk = $state(false);
  $effect(() => {
    if (!curWp.dyn) { fluxOk = false; return; }
    // 开机入场时一开始就挂：门洞里看到的就是它，推镜也由它自己做（lib/boot/intro.js）；换场的快照动画跑完再挂
    if ((ui.booted || ui.bootStage === 'gate') && !ui.themeTransition && !ui.morphing) fluxOk = true;
  });
  // 维护者的「Orange set」预设（Steam 3670899003，深蓝近黑流体）——colormode Poolside +
  // 流体参数，套在依赖引擎(3562672741)上才是要的那个背景。之前漏套预设、错用了引擎默认
  // 的 Original 彩虹色，故现在直接复刻 project.json 的 preset。
  // 壁纸参数取自 fluxParams（设置页个性化栏可调，默认 = 维护者的 Orange set 预设），格式与钳位见
  // state.fluxProps；改了参数下面的 $effect 会实时重套。
  // gridspacing(线条间距) 现为可调固定值：跟 WE 一样【固定颗粒间距】铺满屏幕——大屏线条多、小屏少，
  // 但密度一致。小=密。（之前按画布宽算「列数恒定」是误解，会让高分屏 gridSpacing 反而变大、更稀疏，已撤。）
  function tuneWallpaper() {
    try {
      const w = wpEl?.contentWindow;
      if (w && w.wallpaperPropertyListener?.applyUserProperties) {
        w.wallpaperPropertyListener.applyUserProperties(fluxProps());
        return true;
      }
    } catch {}
    return false;
  }
  // 流光上的 Figma 玻璃：main.js 每画完一帧（同一任务内，WebGPU/WebGL 缓冲还有效）调 __fluxFrame，
  // 把 iframe 里的画布连同它在本页的位置（wpCanvasBox）分发给各块玻璃（同桌面 Dock，DesktopHome.hookFluxFrames）。
  // 流体流得慢，拷背景封顶约 30 帧/秒：5 块玻璃每帧各拷一次再合成，手机上省一半 GPU 与电。
  let fluxLast = 0;
  function hookFluxFrames() {
    try {
      const w = wpEl?.contentWindow, c = w?.document.getElementById('canvas');
      if (!c) return;
      w.__fluxFrame = () => {
        if (!fluxSubs.size || !wpEl || !wpShown) return;
        const now = performance.now();
        if (now - fluxLast < 30) return;
        fluxLast = now;
        const box = wpCanvasBox(wpEl, c);
        for (const f of fluxSubs) f(c, box);
      };
    } catch {}
  }
  // 主页被别的分页盖住（整页 display:none，不卸载）时流光照样按原生分辨率每帧解算：降到 1fps、
  // 也不再把帧分给玻璃（玻璃引擎自己也会停）；露面当场恢复全速。
  // 走 main.js 自带的 applyGeneralProperties({fps})，同桌面 DesktopHome.throttleWallpaper（setPaused 有叠帧循环的坑）。
  // 月尘 / 月桥收到 1 时整个停下、时钟不走，露面时从同一相位接着画（见各壁纸页 setFps）。
  // 看不看得见三样一起判：IO（布局上在不在视口）、homeVisible（分页盖住 = display:none）、ui.homeCovered
  //（设置页满宽不透明地盖住主页——IO 不管遮挡，以前这时壁纸和玻璃照常全速跑）。
  // 露面不等 IO：它要到第一个可见帧画完才回调，恢复就晚一帧；homeVisible 一翻成 true 先当看得见，当场恢复。
  let wpShown = true;
  let ioShown = $state(true);
  function throttleFlux() {
    try { wpEl?.contentWindow?.wallpaperPropertyListener?.applyGeneralProperties?.({ fps: wpShown ? Infinity : 1 }); } catch {}
  }
  $effect.pre(() => { if (homeVisible) untrack(() => { ioShown = true; }); });
  const wpLive = $derived(ioShown && homeVisible && !ui.homeCovered);
  $effect(() => {
    const v = wpLive;
    if (v === wpShown) return;
    wpShown = v;
    throttleFlux();
  });
  $effect(() => {
    if (!wpEl) return;
    const io = new IntersectionObserver((es) => { ioShown = es[es.length - 1]?.isIntersecting ?? true; });
    io.observe(wpEl);
    return () => { io.disconnect(); ioShown = true; };
  });
  // flux iframe 在预载结束(booted)后才挂载——让流体在主页里「从黑浮现」，开场完整可见，
  // 不在预载/转场覆盖层底下被提前播掉。WASM 初始化较慢，固定延迟可能赶在 listener ready
  // 之前、套不上预设(停在引擎原版彩虹)，故轮询：直到套上 Poolside 预设才停。
  let wpLoads = $state(0);
  function onWpLoad() {
    hookFluxFrames();
    dusk.bind(wpEl);   // 明暗通用的壁纸：接住「天色过半」；别的壁纸页没有这个回调，挂了也无害
    wpLoads++;
    let tries = 0;
    const iv = setInterval(() => {
      if (tuneWallpaper() || ++tries > 80) {
        clearInterval(iv);
        throttleFlux();   // iframe 重载＝全新帧循环、帧间隔归零：挂上时主页已被盖住就当场降下来
        // 命中后再补打几轮：applyUserProperties「调用成功 ≠ 引擎已消化」——WASM 流体
        // 引擎异步初始化，listener 先于引擎就绪时首次设置会被默认 Original 彩虹预设
        // 冲掉（主页小概率彩虹背景的根因）。补打幂等，无副作用。
        [600, 1800, 4500].forEach((ms) => setTimeout(tuneWallpaper, ms));
      }
    }, 180);
  }
  // 回前台补打一次：iframe 在后台可能被系统回收重建，恢复时预设丢失。
  $effect(() => {
    const f = () => { if (!document.hidden) setTimeout(tuneWallpaper, 300); };
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  });
  // 设置页个性化栏调壁纸参数 → 实时套用（读全部字段建依赖；iframe 未就绪时 tuneWallpaper 安全返回 false，
  // 由 onWpLoad 轮询补上）。
  $effect(() => { for (const k in fluxParams) fluxParams[k]; tuneWallpaper(); });
  // 设置 › 外观 › 壁纸里调的「{名字}参数」（lib/wallpaperTune）：拖滑块时实时送进壁纸页；壁纸页刚挂上时它自己会来取，这里重挂后再补一次
  $effect(() => { wpLoads; if (wpTunable(curWpId)) sendTune(wpEl, curWpId); });
  // 月桥的视差（设置里的「空间壁纸」开关与幅度）：指针 / 陀螺仪的偏移送进壁纸页；主页被盖住时停掉监听
  $effect(() => {
    wpLoads;
    const on = !!curWp.native3d && homeVisible && !ui.homeCovered && spatialActive(homeSlot, curWpId);
    return dualParallax(() => wpEl, on, spatial[homeSlot].amp);
  });

  // 所有入口同一种打开方式：被点的方块长成这一页，主页以它为原点往后退（lib/pageMorph.js）。
  // 内置走 openPage，插件应用走 openApp（手机 App 里它交给原生干净页），「更多」弹出收着的那些。
  // 转场进行中不再开第二个（快照层本身也不吃点击，这里只是把门）；关了转场的走引擎里的直切兜底。
  let moreOpen = $state(false);
  // 方块的 click：先吞掉长按出菜单后补发的那下（只认指针点的；键盘 Enter / 空格合成的 click detail 为 0，照常打开）
  function onEntryClick(e, ev) {
    if (ev.detail !== 0 && consumeLongPress()) return;
    openEntry(e, ev);
  }
  // 真正打开：落点丢文件、「更多」里挑一项这类程序化调用直接走这里，不做长按判断——
  // 否则上一次长按留下的吞点击标记会把它们白白吞掉（文件已挂进输入栏、分页却没开）。
  function openEntry(e, ev) {
    if (me.kind === 'none') { ui.loginOpen = true; return; } // 未登录 → 唤起登录
    if (ui.morphing || ui.enterClaude || ui.enterStudio) return;
    const tile = ev?.currentTarget?.querySelector?.('.dico') || ev?.from || null;
    const radius = ev?.radius ?? 12;   // 圆角 12 = Dock 图标（同桌面）
    // 「更多」：触屏 / 窄屏弹 Sheet；电脑浏览器宽屏从 Dock 上「更多」那格正上方弹出（同桌面）
    if (e.kind === 'more') { moreBtn = fine && wide ? ev?.currentTarget || null : null; moreOpen = !moreOpen; return; }
    if (e.kind === 'app') { openApp(e.app || e.key, { from: tile, radius }); return; }
    openPage(e.key, { from: tile, radius });
  }
  function pickMore(e, rect, radius) {
    moreOpen = false;
    openEntry(e, { from: rect, radius });
  }

  // —— 长按（触屏）/ 右键（鼠标）入口弹菜单：从主页隐藏；插件应用再多一项「插件详情」（只有能进扩展设置的人看得到）——
  // 照设置页壁纸卡的长按：450ms、手指挪开 9px 作废、轻震一下；出了菜单就吞掉随后那下 click，长按不会顺带打开。
  let entryMenu = $state(null);   // { x, y, title, items }
  let pressT = 0, pressXY = null, suppressClick = false;
  function pressDown(ev, e) {
    suppressClick = false;                                   // 新的一次按压：上一次长按留下的吞点击作废
    if (e.kind === 'more' || ev.pointerType === 'mouse' || ev.button > 0) return;
    clearTimeout(pressT);
    pressXY = { x: ev.clientX, y: ev.clientY };
    pressT = setTimeout(() => {
      pressT = 0;
      // 只有菜单真弹出来才吞随后那下 click（没登录 / 转场中不弹菜单，那下点击照常走 openEntry 的判断）
      if (!showEntryMenu(e, pressXY.x, pressXY.y)) return;
      suppressClick = true;
      // 第一次触屏就是长按时页面还没有「用户激活」（要等手指抬起），这时调 vibrate 会被浏览器拦下并在控制台记一条错误
      if (navigator.userActivation?.hasBeenActive !== false) { try { navigator.vibrate?.(8); } catch {} }
    }, 450);
  }
  function pressMove(ev) {
    if (!pressT || !pressXY) return;
    if (Math.hypot(ev.clientX - pressXY.x, ev.clientY - pressXY.y) > 9) { clearTimeout(pressT); pressT = 0; }
  }
  function pressUp() { if (pressT) { clearTimeout(pressT); pressT = 0; } }
  function onEntryCtx(ev, e) {
    ev.preventDefault();
    if (e.kind === 'more' || entryMenu) return;              // 手指长按时浏览器自己也补一发 contextmenu：菜单已经开了
    const touch = !!pressT;
    pressUp();
    if (showEntryMenu(e, ev.clientX, ev.clientY) && touch) suppressClick = true;
  }
  function consumeLongPress() { if (suppressClick) { suppressClick = false; return true; } return false; }
  // 菜单关了，吞点击标记就作废：长按抬手补发的 click 多半被 MorphMenu 当场挡上的压暗层接住、落不到方块上
  // （安卓长按后干脆不补 click），标记没人消费；留着会吞掉之后不经 pointerdown 的那次键盘打开。
  function closeEntryMenu() { entryMenu = null; suppressClick = false; }
  function showEntryMenu(e, x, y) {
    if (me.kind === 'none' || ui.morphing) return false;
    // 菜单项（从主页隐藏 / 插件详情）与桌面 Dock 共用 HomeEntryMenu 里的同一份
    const items = homeEntryMenuItems(e);
    if (!items.length) return false;
    entryMenu = { x, y, title: e.label, items };
    return true;
  }

  // 主页入口也是落点：从工作空间拎一份文件、另一根手指退回主页，直接丢在 Claude / Media Studio 的
  // 方块上＝打开那个分页并挂进它的输入栏（省掉「先进分页再找输入栏」那一步）。Studio 按文件类型挑创作页。
  // ChatGPT（iframe 里的克隆页）与 dimensio（附件契约不同，落法在各自分页里）不接。
  // 应用格和「更多」格不接（disabled）。
  const DROP_TARGET = { claude: 'claude', agy: 'agy', studio: 'studio' };
  function entryDrop(node, e) {
    const optsFor = (en) => {
      const target = en.kind === 'builtin' ? DROP_TARGET[en.key] : null;
      return {
        key: 'home:' + en.key, effect: 'send', disabled: !target,
        label: (p) => (p?.count > 1 ? t('将 {n} 项发送给 {name}', { n: p.count, name: en.label }) : t('发送给 {name}', { name: en.label })),
        accept: (p) => !!target && p?.type === WS_FILE && !!p.materials && me.kind !== 'none',
        drop: async (p) => {
          const ok = target === 'studio' ? await filesToStudio(p) : await attachToAgent(p, target);
          if (!ok) return;
          openEntry(en, { currentTarget: node });
        },
      };
    };
    const zone = dropZone(node, optsFor(e));
    // shown 是 $derived，重算就会带着新的 entry 对象来 update——必须重新包成落点参数，
    // 直接透传会把 { key:'claude', label:'Claude' } 当成落点定义（key 撞名、没有 accept/drop）。
    return { update: (next) => zone.update(optsFor(next)), destroy: zone.destroy };
  }

  // 设置页返回主页时（ui.homePop bump）：主页入口图标复用预载「鼓包」弹性 scale（同款 overshoot 缓动），
  // 并同步重播折射/色散 0→预设的渐变（playGlassRamp）——之前折射是满值瞬现，与弹性不搭。
  let _lastPop = 0;
  $effect(() => {
    const p = ui.homePop;
    if (p === _lastPop) return;
    _lastPop = p;
    if (p > 0) untrack(() => {
      playGlassRamp();
      // 错峰用 stagger()（总尾巴封顶）而不是 i*固定值：入口数量变化时整体节奏不跑偏，
      // 且最后一个也在 ~500ms 内落定，不拖出一条长尾。
      const tiles = [...(dockEl?.querySelectorAll('.dw') || [])];
      tiles.forEach((tile, i) => {
        tile.animate(
          [{ transform: 'scale(.84)' }, { transform: 'scale(1.04)', offset: .58 }, { transform: 'scale(1)' }],
          { duration: DUR.page, delay: stagger(i, tiles.length, 120, 34), easing: EASE.settle }
        );
      });
    });
  });
  // 按住月尘的桥拱、顺着拱拖：亲手定天色（lib/archSky.svelte.js）。只在主页露着、没有别的层盖着时接手势
  let homeEl = $state();
  $effect(() => {
    if (!homeEl || ui.screen !== 'home' || curWpId !== 'moondust' || !archUsable()) return;
    return untrack(() => bindArchSky(homeEl, {
      enabled: () => ui.booted && !ui.morphing && !ui.settingsOpen && !ui.loginOpen && !entryMenu && !moreOpen && !backLayerOpen('home') && (nhOn || dualReady(wpEl)),
      now: () => (nhOn ? null : dualProgress(wpEl)) ?? heldSky()?.t ?? (renderedSlot === 'dark' ? 1 : 0),
      paint: () => { if (nhOn) nhSync(); else dusk.sky(wpEl, heldSky(), wantSlot, { instant: true }); },
      side: duskApply,
    }));
  });
  // —— 原生壁纸（lib/nativeHome）——
  // 接管：月尘 + 开关；逐帧：主页露着（含打开 / 收回转场、手势返回露出主页），设置页满屏盖住时停
  const nhVis = $derived(homeVisible || ui.morphing === 'open' || ui.morphing === 'close');
  $effect(() => { nhActive(nhOn); });
  $effect(() => { nhHomeShown(nhOn && nhVis); });
  $effect(() => {
    const on = nhOn && nhVis && !ui.homeCovered;
    // 主页不经转场露出来（手势返回拖出主页、开机、从设置回来）时，壁纸原样（打开分页时被推近压暗过）
    // 返回键收回分页时 closePage 先把主页在分页底下预热（homeWarm）、过一两帧才开转场：这时还不能复原，
    // 否则原生先回到原样、网页快照却从推近处缩回，胶囊的字和玻璃错开；推近由随后的 close 转场带回去
    if (on && !ui.morphing && !ui.homeWarm) untrack(() => nhMorph('reset'));
    // 返回时先预热网页布局，此时原生层仍被不透明的分页挡住。等切页开始才恢复壁纸。
    const warming = ui.homeWarm && !ui.morphing && ui.screen !== 'home' && !ui.claudeSliding && !ui.studioSliding;
    nhRun(on && !warming);
  });
  // 天色过半：这一刻换图标明暗（网页版是壁纸页的 onthemecross）
  $effect(() => onNhCross((dark) => { clearTimeout(nhCrossT); const s = dark ? 'dark' : 'light'; if (s === wantSlot) duskApply(s); }));
  // 场景：明暗（演黄昏时给目标明暗）、跟着时间的天色、视差；变了就重发（定时器防抖，原生盖着时 rAF 不一定跑）。
  // 玻璃（Dock、胶囊、协作卡）由玻璃引擎自己发（NATIVE_BG）
  let nhTick = $state(0), nhTimer = 0;
  $effect(() => {
    if (!nhOn) return;
    wantSlot; renderedSlot; clocked; skyKey(); nhTick; spatial[homeSlot].on; spatial[homeSlot].amp; ui.booted; homeVisible;
    clearTimeout(nhTimer);
    nhTimer = setTimeout(nhSync, 40);
    return () => clearTimeout(nhTimer);
  });
  function nhSync() {
    // 主页被分页盖住时不发：露面时（homeVisible 是依赖）再补一次，期间换了明暗也能跟上，没变就被去重掉
    if (!nhOn || !homeVisible) return;
    // instant：网页这边图标已经是这个明暗了（在分页里换的主题、刚露面）——原生直接落位，不再演一遍黄昏
    // sky 发数字（0 昼 … 1 夜）+ skyUp（入夜还是天亮）：原生按数字读，发成 heldSky() 那个对象它只会当成「没有天色」
    const sk = heldSky();
    nhSend({ dpr: window.devicePixelRatio || 1, theme: ui.booted ? wantSlot : renderedSlot, instant: arch.dragging || renderedSlot === wantSlot, clock: !!sk,
      sky: sk ? +sk.t.toFixed(4) : -1, skyUp: sk ? sk.up : true,
      parallax: !!spatialActive(homeSlot, curWpId), parallaxAmp: spatial[homeSlot].amp });
  }
</script>

<!-- 入场时主页的退后/压暗在转场快照上做（lib/pageMorph.js），主页本身的 DOM 一动不动 -->
<div class="home" bind:this={homeEl} class:nh={nhOn} class:dimbg={ui.settingsOpen && !ui.settingsPreview && !ui.wpStage} style:background={nhOn ? null : curWp.dual ? curWp.css : null}>
  {#if nhOn}
    <!-- 原生壁纸：月尘、暗角、Dock 与胶囊的玻璃都在 WebView 底下由原生画（lib/nativeHome），这里整页透明 -->
  {:else if curWp.dyn}
    {#if fluxOk}
      <!-- 流光(flux)：预载结束(booted)才挂载，让流体在主页里「从黑浮现」开场完整可见，不在预载/转场覆盖层下被提前播掉。
           主题换场（明→暗）期间也先不挂：WASM 初始化压在揭幕动画上会整段掉帧；夜色铺满后再挂，流体照旧从黑浮现 -->
      <iframe class="wp" bind:this={wpEl} src={BASE + (curWp.page || 'wallpaper/drift.html?v=8')} title={t('背景')} scrolling="no" tabindex="-1" onload={onWpLoad}></iframe>
    {/if}
  {:else if spatialOn}
    <!-- 空间壁纸：深度视差 canvas 替代静态图（电脑指针 / 手机重力跟随），玻璃仍折射它 -->
    <SpatialLayer bind:this={spatialRef} imgUrl={curWp.url} depthUrl={spatialDepth} amp={spatialAmp} ondraw={useGpu ? onSpatialDraw : null} />
  {:else if useRefraction}
    <RefractionLayer bgUrl={curWp.url} rects={glassRects} strength={quality.ramp} />
  {:else}
    <!-- 静态壁纸：玻璃用 Figma 玻璃（没 WebGPU 时 SVG 液态玻璃）折射它 -->
    <img class="wp wp-img" bind:this={wpImgEl} src={curWp.url} alt="" draggable="false" />
  {/if}
  {#if fxUrl}
    <!-- 壁纸交叉淡出：旧图盖上层渐隐（设计稿 .55s ease） -->
    <img class="wp wp-img wp-fx" src={fxUrl} alt="" draggable="false" onanimationend={() => (fxUrl = null)} />
  {/if}
  {#if !nhOn}<div class="wp-veil"></div>{/if}

  <LoginCard />

  <!-- 底部 Dock：一块玻璃条装着各个分页（同桌面主页）。data-home-dock：下拉面板的搜索框从它变过来。玻璃在条上（果冻玻璃垫在条里 / SVG 液态玻璃 / iOS 折射层 / 毛玻璃），图标直接画在条上 -->
  {#snippet dockItems()}
    <div class="mrow" bind:this={rowEl}>
    {#if noPages()}<span class="none" class:ink={lightIcons}>{t('管理员尚未向你开放任何分页。')}</span>{/if}
    {#each shown as e, i (e.key)}
      {@const badge = badgeOf(e)}
      {@const fit = fitOf(e)}
      <button class="ditem" class:dnd-on={drag.overKey === 'home:' + e.key} style:--s={scaleOf(i)} style:--i={i} use:entryDrop={e}
        use:tooltip={fine ? labelOf(e) : ''}
        data-entry={e.kind === 'more' ? undefined : e.key} data-more={e.kind === 'more' ? moreKeys : undefined}
        onclick={(ev) => onEntryClick(e, ev)} oncontextmenu={(ev) => onEntryCtx(ev, e)}
        onpointerenter={(ev) => { if (ev.pointerType === 'mouse') hov = i; }}
        onpointerdown={(ev) => pressDown(ev, e)} onpointermove={pressMove} onpointerup={pressUp} onpointercancel={pressUp}
        aria-label={badge ? t('{name}（{badge}）', { name: labelOf(e), badge }) : labelOf(e)}
        aria-haspopup={e.kind === 'more' ? 'dialog' : undefined} aria-expanded={e.kind === 'more' ? moreOpen : undefined}>
        <!-- .dw 包住图标与角标：按下压缩（use:pressable）、设置页返回的弹跳都在这一层，悬停放大在按钮上，两者叠加互不覆盖 -->
        <span class="dw" use:pressable={{ scale: 0.9 }}>
          {#if e.kind === 'more'}
            <!-- 「更多」：3×3 点阵 -->
            <span class="dico dglyph" data-r="12" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="5" r="2"/><circle cx="12" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="12" cy="19" r="2"/><circle cx="19" cy="19" r="2"/></svg></span>
          {:else}
            {@const ic = iconOf(e)}
            {#if ic.img}
              <img class="dico" src={ic.img} alt="" draggable="false"
                   style:--k={fit.k ?? null} style:--dx={fit.x ?? null} style:--dy={fit.y ?? null} />
            {:else}
              <!-- 插件内置图标名：线稿画在一枚浅玻璃小方块里，和 logo 类图标一样有个轮廓 -->
              <span class="dico dglyph" data-r="12" aria-hidden="true">{@html ic.svg}</span>
            {/if}
          {/if}
          {#if badge}<span class="dbadge" aria-hidden="true">{badge}</span>{/if}
        </span>
      </button>
    {/each}
    </div>
  {/snippet}
  <div class="dock-wrap" class:wide>
    {#if useGpu || nhOn}
      <div class="mdock fg" class:fade={renderedSlot === 'light'} class:revealed={iconsShown} class:light={lightIcons}
           style:--gap={GAP + 'px'} style:--pad={PAD + 'px'} data-home-dock bind:this={dockEl} use:glass={dockGlass}
           onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {:else if useRefraction}
      <div class="mdock" class:fade={renderedSlot === 'light'} class:revealed={iconsShown} class:light={lightIcons}
           style:--gap={GAP + 'px'} style:--pad={PAD + 'px'} data-home-dock bind:this={dockEl}
           onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {:else}
      <div class="mdock" class:frost={isIOS} class:fade={renderedSlot === 'light'} class:revealed={iconsShown} class:light={lightIcons}
           style:--gap={GAP + 'px'} style:--pad={PAD + 'px'} data-home-dock bind:this={dockEl}
           use:liquidGlass={isIOS ? frostHigh : (renderedSlot === 'light' ? glassReveal : glassBare)}
           onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {/if}
  </div>

  <!-- 长按 / 右键菜单、「更多」：挂在 .home（整屏不透明底）直属层级，玻璃采得到底下的主页 -->
  <HomeEntryMenu open={!!entryMenu} point={entryMenu} title={entryMenu?.title || ''} items={entryMenu?.items || []}
    dark={ui.theme !== 'light'} onclose={closeEntryMenu} />
  {#if moreOpen}
    <HomeMoreSheet items={view.overflow} anchor={moreBtn} onpick={pickMore} onclose={() => (moreOpen = false)}
      onctx={moreBtn ? (ev, it) => { moreOpen = false; onEntryCtx(ev, it); } : null} />
  {/if}

  <!-- 插件的主页卡片：抬到 Dock 上方（Dock 底 + 高 70 + 间距），别压住 Dock -->
  <PluginHomeCards bottom={wide ? '106px' : 'calc(max(10px, var(--sab, 0px)) + 92px)'} />

  <!-- 协作通览：贴着 Dock 上沿往上长（Dock 底 + 高 70 + 间距 20，宽屏 22：比卡和卡之间的 10 大一倍，读成两组）；有插件卡片那一排时它自己改贴在那一排上面。
       明暗跟主页眼下画的那一槽走（壁纸天色过半才换），不跟全局主题。没有 WebGPU 时不给 bg、块退回磨砂；veil = 上面 .wp-veil 的起点与浓度。
       玻璃的壁纸来源由它交给引擎（没有协作在进行时也交：Dock 与胶囊用的是同一份）-->
  <CollabHome dark={!lightIcons} {wide} bottom={wide ? '114px' : 'calc(max(10px, var(--sab, 0px)) + 98px)'}
    bg={glassBg} veil={{ from: 0.52, a: 0.38 }} />
</div>

<style>
  /* 主页自己不滚动，空白处的竖拉归下拉面板（lib/palette/pulldown.js）；里面能滚的列表各自是滚动容器，不受它管 */
  .home { position: fixed; inset: 0; background: #0a0a0a; overflow: hidden; touch-action: none; }
  .home.nh { background: transparent; }
  /* 原生壁纸下点开协作详情卡：背后那层虚化由原生画在 WebView 底下，盖不住网页这边的字和图标——
     这些跟着虚化的进度淡掉（--nh-under = 1 − 进度，GroupDetail 写在 .home 上；Dock 与胶囊的玻璃在原生那边被虚化盖住） */
  .home.nh .brand, .home.nh .ditem, .home.nh :global(.plabel), .home.nh :global(.phc), .home.nh :global(.ov) { opacity: var(--nh-under, 1); }
  .home.nh:global(.nh-dt) :is(.brand, .ditem, :global(.plabel), :global(.phc), :global(.ov)) { will-change: opacity; }   /* 原生壁纸垫在 WebView 底下 */  /* 纯黑兜底：flux 未出画面时露此黑，与预载黑屏一致，flux「从黑浮现」无缝、不闪蓝板 */
  /* 设置页静止打开时，禁用主页全部 backdrop-filter（液态玻璃折射 + 登录胶囊）。Chromium 下多个
     backdrop-filter 元素共存会互扰：主页这些玻璃绘制在设置页下层，会破坏设置页那层 backdrop-filter
     的合成，令其 computed 是 blur(22px) 却完全不渲染模糊（桌面/移动端皆然，也是 screenshot 卡死之源）。
     设置页盖住主页、这些玻璃本就不可见，禁用无损；拖滑块预览(settingsPreview)时设置页透明露主页，恢复折射。 */
  .home.dimbg :global(.lg),
  .home.dimbg :global(.acct),
  .home.dimbg :global(.card) { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
  /* 壁纸铺满整屏含状态栏区（iOS safe-area）：top:0 + 100dvh，别在刘海/状态栏处留黑边。
     原色（深蓝近黑 Orange set 预设），只叠一层很淡暗角衬托玻璃。 */
  .wp { position: fixed; top: 0; left: 0; width: 100vw; height: 100dvh; border: 0; z-index: 0; pointer-events: none; }
  .wp-img { object-fit: cover; }   /* 静态壁纸 cover 铺满 */
  .wp-fx { z-index: 1; animation: wp-fade .55s ease forwards; }   /* 壁纸切换：旧图盖上层交叉淡出 */
  @keyframes wp-fade { from { opacity: 1; } to { opacity: 0; } }
  .wp-veil { position: fixed; inset: 0; z-index: 1; pointer-events: none;
             background: radial-gradient(125% 95% at 50% 42%, rgba(0,0,0,0) 52%, rgba(0,0,0,.38) 100%); }

  /* 左上品牌字：与预载页末态同位同款，硬接无缝 */
  .brand {
    position: fixed; top: max(16px, var(--sat)); left: 18px; z-index: 10; pointer-events: none;
    display: flex; flex-direction: column; gap: 0;
    color: #fff; font-family: var(--serif-stack); font-weight: 300; font-size: 14px; line-height: 1.16; letter-spacing: .14em;
    text-shadow: 0 1px 8px rgba(0,0,0,.4);
  }

  /* —— 底部 Dock ——
     条底离屏幕底：手机让开系统手势条（安全区）再留 8px；宽屏 22px（同桌面）。条高 70 = 一格 54 + 上下各 8。 */
  .dock-wrap { position: fixed; left: 0; right: 0; bottom: calc(max(10px, var(--sab, 0px)) + 8px); z-index: 6;
               display: flex; justify-content: center; padding: 0 12px; pointer-events: none; }
  .dock-wrap.wide { bottom: 22px; }
  /* 开机入场：门洞透明（流光）时，门开着的那一段藏着，之后由 lib/boot/landing.js 落位。
     门洞里是不透明的风景时不藏：入口在门后面照常画好，玻璃第一次渲染的开销落在开演前，不压在门出画那一帧 */
  :global(html[data-boot='hide']) .dock-wrap { visibility: hidden; }
  .mdock { pointer-events: auto; position: relative; display: flex; align-items: center; gap: var(--gap, 6px);
           height: 70px; padding: 0 var(--pad, 12px); border-radius: 30px; max-width: 100%; box-sizing: border-box; }
  /* 图标自成一层：玻璃的形变由引擎画，这一层只跟着轻轻挪一点（引擎写它的 transform） */
  .mrow { display: flex; align-items: center; gap: var(--gap, 6px); min-width: 0; }
  /* 果冻玻璃：画布垫在条里（z-index:-1），条自身定位、自成层叠上下文。按住能拖着它变形，手势不让给浏览器 */
  .mdock.fg { isolation: isolate; touch-action: none; }
  /* 退路：极高透光毛玻璃（blur 由 liquidGlass 注入）+ 玻璃边与高光 */
  .mdock.frost { border: 1px solid rgba(255,255,255,.22);
    box-shadow: inset 0 1px 1px rgba(255,255,255,.32), inset 0 -2px 3px rgba(0,0,0,.12), 0 6px 18px rgba(0,0,0,.18); }

  .none { padding: 0 10px; font-size: 14px; line-height: 20px; color: rgba(255, 255, 255, .92); }
  .none.ink { color: rgba(29, 27, 24, .86); }
  .ditem { position: relative; flex: none; width: 54px; height: 54px; display: grid; place-items: center;
           -webkit-touch-callout: none; user-select: none; -webkit-user-select: none;
           transform: scale(var(--s, 1)); transform-origin: 50% 100%;
           transition: transform .22s cubic-bezier(.32, 1.36, .4, 1); }
  /* transform 由 use:pressable 经 --press-s 驱动（按下 CSS 过渡、松手 JS 弹簧），这里不写 transition——写了会跟弹簧每帧打架 */
  .dw { position: relative; display: grid; place-items: center; width: 100%; height: 100%; transform: scale(var(--press-s, 1)); }
  /* 拎着文件悬停在入口上：图标微微鼓起 + 一圈光，说明「丢这儿就发给它」 */
  .ditem.dnd-on .dw { transform: scale(1.12); transition: transform .14s ease; }
  .ditem.dnd-on .dico { filter: drop-shadow(0 0 12px rgba(255, 255, 255, .6)); }
  /* 图标框 = 一枚「虚拟方块」（78px）× 逐枚光学校正的 k（见 lib/homeLayout 的 builtinIconFit；没给的 .55），约 42px。
     位移用独立的 translate 属性：transform 留给转场的浮现动画（pageMorph bloom 写 transform: scale），两者叠加、互不覆盖。 */
  .dico { --vt: 78px; width: calc(var(--vt) * var(--k, .55)); height: calc(var(--vt) * var(--k, .55)); flex: none; object-fit: contain;
          translate: calc(var(--vt) * var(--dx, 0)) calc(var(--vt) * var(--dy, 0));
          filter: drop-shadow(0 2px 6px rgba(0,0,0,.35)); }
  /* 线稿图标（插件内置图标名 /「更多」点阵）：浅玻璃小方块 + 线稿，圆角 12 与转场起点一致 */
  .dglyph { width: 42px; height: 42px; display: grid; place-items: center; border-radius: 12px; color: #fff; box-sizing: border-box;
            background: rgba(255, 255, 255, .16); box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .28); filter: none; }
  .dglyph :global(svg) { width: 24px; height: 24px; }
  .mdock.light .dglyph { color: rgba(29, 27, 24, .86); background: rgba(255, 255, 255, .34); box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .5); }
  /* 角标：功能性的小红圆，压在图标右上角（跟着按压与悬停放大，同桌面 Dock） */
  .dbadge { position: absolute; z-index: 2; top: 1px; right: 1px; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box;
            border-radius: 9px; background: #ff3b30; color: #fff; font-size: 11px; line-height: 18px; font-weight: 600; text-align: center;
            font-variant-numeric: tabular-nums; box-shadow: 0 1px 3px rgba(0, 0, 0, .25); pointer-events: none; }
  /* 浮现入场：仅明亮主题。玻璃条带折射全程在、不淡入；只让条上的图标原地纯透明度 0→1 浮现，轻微 stagger。
     触发见 Home $effect：明亮主页露出后才浮现，确保可见。 */
  .mdock.fade .dico, .mdock.fade .dbadge {
    opacity: 0;
    transition: opacity var(--mo-base) var(--ea-fade);
    transition-delay: calc(var(--i, 0) * 34ms);
  }
  .mdock.fade.revealed .dico, .mdock.fade.revealed .dbadge { opacity: 1; }
</style>
