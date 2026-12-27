<script>
  // 桌面主页（批4）：沉浸启动器——壁纸全景 + 底部玻璃 Dock + Ctrl+K 命令面板。
  // 玻璃：Dock 和协作通览同一个引擎、同一套果冻玻璃（components/collab/glass，Dock 用清一档的）；
  //   静态壁纸给地址，动态底材（flux iframe / 空间视差 canvas）每画完一帧同步拷过去。
  //   还没画出第一帧时：静态壁纸先由 GlassScene 画 GL 玻璃，动态底材先是一层 CSS 磨砂；WebGPU 不可用时静态壁纸一直由 GlassScene 画，动态底材走 domGlass。
  // 入口点击行为与手机 Home 同一套契约：登录门、noEnterAnim 直切、claude/studio
  // 转场把 Dock 图标 rect 交给 ui.enterOrigin。壁纸机制（flux 调参轮询/交叉淡出）
  // 与手机端同源复刻，数据仍是 wp/fluxParams 单一真相。
  import { untrack } from 'svelte';
  import { ui, me, noPages, prefs, fluxParams, fluxProps } from '../../lib/state.svelte.js';
  import { wp, wpDef, spatial, wpHasDepth, wpDepthUrl, wpDualActive, spatialActive } from '../../lib/wallpaper.svelte.js';
  import { createDusk, dualReady, dualProgress, dualParallax, wpThemeSource } from '../../lib/dualWallpaper.js';
  import { sendTune, wpTunable } from '../../lib/wallpaperTune.svelte.js';
  import { wpCanvasBox } from '../../lib/wpCanvasBox.js';
  import { clockOn, applyClock, skyHeld, heldSky, skyKey } from '../../lib/wpClock.js';
  import { arch, archUsable, bindArchSky } from '../../lib/archSky.svelte.js';
  import { backLayerOpen } from '../../lib/nav.js';
  import SpatialLayer from '../../components/SpatialLayer.svelte';
  import { settingsNav } from '../settings/settingsNav.svelte.js';
  import GlassScene from '../glass/GlassScene.svelte';
  import { glass, glassRetry } from '../../components/collab/glass/engine.svelte.js';
  import { calm } from '../../components/collab/calm.js';
  import { wallpaperBitmap } from '../../lib/wallpaperBitmap.js';
  import { homeGlass } from '../../lib/figmaHomeGlass.svelte.js';
  import { held } from '../../lib/palette/held.svelte.js';
  import { dskGlass } from '../glass/domGlass.js';
  import { frameLevel, onFrameLevel } from '../glass/attention.js';
  import { GLASS } from '../glass/material.js';
  import { tooltip } from '../kit/tooltip.js';
  import { t } from '../../lib/i18n.js';
  // Claude 入口的小人（原版资源，web/src/visuals/）由 lib/homeLayout 的 builtinHomeIcon 给；其余入口图标是自有素材
  import { homeView, builtinHomeIcon } from '../../lib/homeLayout.svelte.js';   // Dock 入口 = 内置 + 插件应用，同手机主页
  import { openPage, morphDusk } from '../../lib/pageMorph.js';
  import { openApp, appIconUrl } from '../../lib/pluginApps.svelte.js';
  import { uiIcon } from '../../lib/pluginUi.svelte.js';
  import HomeMoreSheet from '../../components/apps/HomeMoreSheet.svelte';
  import HomeEntryMenu, { homeEntryMenuItems } from '../../components/apps/HomeEntryMenu.svelte';
  import PluginHomeCards from '../../components/PluginHomeCards.svelte';
  import CollabHome from '../../components/collab/CollabHome.svelte';   // 协作通览（没有协作空间、也没有会话在跑时不产生任何节点）
  import { initPageWindowsWatch, pageWindowCount } from '../../lib/windowPage.svelte.js';
  import DockSysIcon from './DockSysIcon.svelte';   // Dock 右端「工作空间」「设置」两枚线稿（12-14 重画，样稿 dock-system-icons-demo）

  initPageWindowsWatch();

  const BASE = import.meta.env.BASE_URL;

  // —— 入口（与手机 Home 同一份数据：lib/homeLayout 的 homeView().shown——内置入口按权限过滤 + 插件应用，
  //     用户排的顺序、去掉隐藏的，超过 8 个时第 8 格换成「更多」）。小人 = 任务状态指示器（举旗 = 有任务完成还没看）。
  // 主页切到其它分页时由 App.svelte 用 display:none 隐藏而不卸载：切明暗（尤其暗→明）若在隐藏态立刻换壁纸分支，
  // 会在分页 ViewTransition 期间同步重建 WebGL2/WebGPU 管线并编译着色器，阻塞主线程。锁定已渲染槽位，
  // 直到主页重新可见或 closePage 预热（homeWarm）再同步切换。
  const homeVisible = $derived(ui.screen === 'home' || ui.homeWarm || ui.claudeSliding || ui.studioSliding);
  const wantSlot = $derived(ui.glassMode === 'B' ? 'light' : 'dark');
  let renderedSlot = $state(ui.glassMode === 'B' ? 'light' : 'dark');
  ui.homeSlot = renderedSlot;
  const setSlot = (s) => { renderedSlot = s; ui.homeSlot = s; };
  wpThemeSource(() => renderedSlot);   // 明暗通用的壁纸页挂上时来问：这一刻是明还是暗
  // 明暗通用的壁纸（月桥）占着两个槽时，换明暗不换壁纸：先让它把黄昏 / 黎明演起来，天色过半的那一刻 Dock 的图标、玻璃才换过去
  //（编排见 lib/dualWallpaper.js，和手机主页 Home.svelte 是同一套）。主页不在眼前时换的主题不演，露面时直接落到位。
  const duskApply = (s) => {
    if (renderedSlot === s) return;
    if (ui.morphing || ui.screen !== 'home') setSlot(s); else morphDusk(() => setSlot(s));
  };
  const dusk = createDusk(duskApply);
  // 跟着时间变化（lib/wpClock.js）：天色不演，直接摆在这会儿该在的地方，每 20 秒对一次；到点（天色过半）全局明暗跟着换，这里照旧在那一下换图标。
  // 壁纸页没有 setSky 接口时 dusk.sky 返回 false，按平常换主题的路走：到点照常演一遍。
  // 在主页上按住桥拱定住的天色（lib/archSky.svelte.js）走同一条路，只是不用隔一会儿对一次。
  const clocked = $derived(skyHeld());
  let wasVisible = false, wasClocked = false;
  $effect(() => {
    if (!homeVisible) { wasVisible = false; return; }
    const s = wantSlot, ck = clocked;
    skyKey();   // 都是「停着」，但换了地方或换了谁管，也要重送
    untrack(() => {
      const fresh = !wasVisible; wasVisible = true;
      const left = wasClocked && !ck; wasClocked = ck;   // 刚从「跟着时间」退出来：天色可能停在半路，得走到头
      if (arch.dragging) return;   // 正按着桥拱拖：天色和换图标都由手势那边逐帧送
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
    };
    const id = setInterval(sync, 20000);
    document.addEventListener('visibilitychange', sync);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', sync); };
  });
  $effect(() => () => dusk.stop());

  const view = $derived(homeView());
  const DOCK = $derived(view.shown);
  const lightIcons = $derived(renderedSlot === 'light');
  function iconOf(e) {
    if (e.kind === 'app') {
      const url = appIconUrl(e.app, lightIcons);
      return url ? { img: url } : { svg: uiIcon(e.app?.icon?.name) };
    }
    return { img: builtinHomeIcon(e.key, { light: lightIcons, taskDone: ui.taskDone }) };
  }
  const labelOf = (e) => (e.kind === 'more' ? t('更多') : e.label);
  const badgeOf = (e) => (e.kind === 'app' ? String(e.app?.badge || '') : e.kind === 'more' ? e.badge || '' : '');
  // 「更多」里收着的键：pageMorph 关页时这些应用没有自己的图标，就收回「更多」那一格
  const moreKeys = $derived(view.overflow.map((e) => e.key).join(' '));
  let moreOpen = $state(false), moreBtn = $state(null);

  // —— 壁纸（三形态；数据同手机端）——
  const homeSlot = $derived(renderedSlot);
  const curWpId = $derived(wp[homeSlot]);
  const curWp = $derived(wpDef(curWpId, homeSlot));
  const spatialOn = $derived(!curWp.dyn && spatial[homeSlot].on && wpHasDepth(curWpId));
  const glMode = $derived(!curWp.dyn && !spatialOn);   // 静态图 → GL 玻璃引擎

  // —— GPU 丢失自愈 ——
  // GPU 进程崩溃/重启（睡眠唤醒、驱动重置、客户端常开几天）会让壁纸画布的 WebGL 上下文和 Dock 的
  // WebGPU 设备一起丢掉；丢了的画布不会自己恢复，主页只剩一片白、Dock 玻璃也没了（10-13 实测：
  // 客户端从 10-11 开着，GPU 进程 10-12 夜里重启过）。任一层报丢失 → 等 GPU 进程起来，
  // 整组壁纸层换新画布重挂（gpuEpoch）。一分钟内丢到第 4 次 = GPU 起不来/WebGL 被拉黑，
  // 不再重试，退到 CSS 底图 + DOM 玻璃 Dock。
  let gpuEpoch = $state(0), gpuDead = $state(false);
  let lostTimer = 0, lostLog = [];
  function onGpuLost() {
    if (lostTimer || gpuDead) return;   // 几层同时报丢失只重建一次
    const now = Date.now();
    lostLog = lostLog.filter((ts) => now - ts < 60000);
    lostLog.push(now);
    if (lostLog.length > 3) { gpuDead = true; return; }
    lostTimer = setTimeout(() => { lostTimer = 0; gpuEpoch++; }, 800);
  }
  $effect(() => () => clearTimeout(lostTimer));
  // GPU 全挂时的底图：静态壁纸直接铺原图（与 GlassScene 同为 cover 居中），流光用缩略渐变
  const deadBg = $derived(curWp.url ? `#0a0a0a url("${curWp.url}") center / cover no-repeat` : curWp.css || '#0a0a0a');

  // flux 调参（同源复刻手机 Home：WASM 异步初始化，轮询直到套上预设再补打几轮）
  let wpEl = $state();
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
  // 失焦 / 不可见超过 5 秒（attention.js）：流体壁纸降到 20fps / 1fps，回到焦点当场全速（T8）。
  // 只走 main.js 自带的 Wallpaper Engine 接口 applyGeneralProperties({fps}) 改帧间隔（fps=Infinity → 间隔 0＝原样）。
  // 不用它的 setPaused：暂停只置标志、恢复时无条件再挂一次 RAF，最小化 / 藏托盘期间 RAF 一次不跑，
  // 旧回调还挂在队列里，暂停→恢复一轮就多一条帧循环（每轮叠一条）。不可见时主窗口 backgroundThrottling
  // 本来就停了 RAF，'off' 只把帧间隔拉到 1 秒兜底。Dock 的 Figma 玻璃（live）跟着壁纸的帧走，一并降下来。
  // 壳没有这个接口时档位恒为 full，什么都不动。
  const WP_FPS = { full: Infinity, low: 20, off: 1 };
  let wpFps = Infinity;   // 已套到壁纸上的帧率；iframe 重载（换主题 / GPU 自愈）＝全新的帧循环，从全速起
  function throttleWallpaper(lv = frameLevel()) {
    // 主页被分页盖住（display:none）时同样把流光降到 1fps，避免后台持续占用 GPU 与排满 WebGPU 队列
    const fps = homeVisible ? (WP_FPS[lv] ?? Infinity) : 1;
    if (fps === wpFps) return;
    try {
      const L = wpEl?.contentWindow?.wallpaperPropertyListener;
      if (typeof L?.applyGeneralProperties !== 'function') return;
      L.applyGeneralProperties({ fps });
      wpFps = fps;
    } catch {}
  }
  $effect(() => { homeVisible; throttleWallpaper(); });
  $effect(() => onFrameLevel((lv) => throttleWallpaper(lv)));
  let wpLoads = $state(0);
  function onWpLoad() {
    hookFluxFrames();
    dusk.bind(wpEl);   // 明暗通用的壁纸：接住「天色过半」；别的壁纸页没有这个回调，挂了也无害
    wpLoads++;
    wpFps = Infinity;
    const retune = () => { tuneWallpaper(); throttleWallpaper(); };
    let tries = 0;
    const iv = setInterval(() => {
      if (tuneWallpaper() || ++tries > 80) {
        clearInterval(iv);
        throttleWallpaper();
        // 后面几轮补打预设时顺带把当前档位补上（档位没变就是空操作）
        [600, 1800, 4500].forEach((ms) => setTimeout(retune, ms));
      }
    }, 180);
  }
  $effect(() => { for (const k in fluxParams) fluxParams[k]; tuneWallpaper(); });
  // 设置 › 外观 › 壁纸里调的「{名字}参数」（lib/wallpaperTune）：拖滑块时实时送进壁纸页；壁纸页刚挂上时它自己会来取，这里重挂后再补一次
  $effect(() => { wpLoads; if (wpTunable(curWpId)) sendTune(wpEl, curWpId); });
  // 月桥的视差（设置里的「空间壁纸」开关与幅度）：指针的偏移送进壁纸页；主页被盖住时停掉监听
  $effect(() => {
    wpLoads;
    const on = !!curWp.native3d && homeVisible && spatialActive(homeSlot, curWpId);
    return dualParallax(() => wpEl, on, spatial[homeSlot].amp);
  });
  $effect(() => {
    const f = () => { if (!document.hidden) setTimeout(tuneWallpaper, 300); };
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  });

  // —— Dock 几何 → GL pane（GlassScene 画布铺满视口，rect 即视口 css px）——
  let dockEl = $state();
  let dockRect = $state(null);
  let lastDockKey = '';
  function measureDock() {
    if (!dockEl || !homeVisible) return;
    const r = dockEl.getBoundingClientRect();
    // display:none 下矩形为 0×0：忽略，避免把有效 dockRect 覆写成 0 触发后台 WebGPU 玻璃重画
    if (r.width < 2 || r.height < 2) return;
    const k = `${r.left},${r.top},${r.width},${r.height}`;
    if (k === lastDockKey) return;   // RO 与 resize 双触发，没变就别重画玻璃（非响应式变量，免得 $effect 依赖 dockRect）
    lastDockKey = k;
    dockRect = { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  $effect(() => {
    if (!dockEl || !homeVisible) return;
    measureDock();
    const ro = new ResizeObserver(measureDock);
    ro.observe(dockEl);
    window.addEventListener('resize', measureDock);
    return () => { ro.disconnect(); window.removeEventListener('resize', measureDock); };
  });
  // ?oldglass：强制走没有 WebGPU 时的老玻璃（排查用）
  const jellyWanted = !location.search.includes('oldglass') && typeof navigator !== 'undefined' && !!navigator.gpu;
  const jellyDock = $derived(jellyWanted && !gpuDead && !homeGlass.failed);
  let portOn = $state(false);   // Dock 的玻璃画上了（引擎的 onshown）：GlassScene 那块让位
  let spatialLayer = $state(), rowEl = $state();
  const dockGlass = $derived({ radius: 30, tone: 'clear', ink: 'block', shadow: true, z: 5, touch: true, flow: 0, calm,
    content: () => rowEl, track: () => [dockEl?.parentElement], onshown: (ok) => (portOn = ok),
    off: held.dock });   // 命令面板开着时 Dock 变成了它的搜索框，这一块藏着，不画
  // 流体壁纸：main.js 每画完一帧（同一任务内，WebGPU/WebGL 缓冲还有效）调 __fluxFrame，
  // 把 iframe 里的画布连同它在本页的位置交给玻璃引擎拷走
  function hookFluxFrames() {
    try {
      const w = wpEl?.contentWindow, c = w?.document.getElementById('canvas');
      if (!c) return;
      c.addEventListener('webglcontextlost', onGpuLost);   // flux 走 WebGL 时也接自愈（iframe 随 gpuEpoch 重载）
      // 主页隐藏时不再把流光帧拷进 WebGPU Dock 玻璃，避免后台持续提交纹理复制与 2× 离屏渲染
      w.__fluxFrame = () => {
        if (!homeVisible || !wpEl || !glassSubs.size) return;
        const box = wpCanvasBox(wpEl, c);
        for (const f of glassSubs) f(c, box);
      };
    } catch {}
  }
  // 玻璃引擎从哪取壁纸（经 CollabHome 交过去，Dock 用的是同一份）：流体壁纸每画完一帧分一份（上面的 __fluxFrame），
  // 视差壁纸每画完一帧分一份（SpatialLayer 的 ondraw），静态壁纸给地址与解好的位图（和 GlassScene 共用一份解码；
  // GlassScene 铺的是视口 cover 居中，引擎缺省就按视口算）。没有 WebGPU、GPU 起不来时不给：Dock 走老玻璃，块退回磨砂。
  const glassSubs = new Set();
  function onSpatialDraw(c) { for (const f of glassSubs) f(c); }
  const glassBg = $derived(!jellyDock ? null
    : curWp.dyn ? { kind: 'live', subscribe(fn) { glassSubs.add(fn); return () => glassSubs.delete(fn); } }
    : spatialOn ? { kind: 'live', subscribe(fn) { glassSubs.add(fn); spatialLayer?.redraw(true); return () => glassSubs.delete(fn); }, request() { spatialLayer?.redraw(true); } }
    : curWp.url ? { kind: 'image', url: curWp.url, load: () => wallpaperBitmap(curWp.url) } : null);
  // GPU 丢过、壁纸那几层换新画布重挂之后，玻璃引擎也重新起一次
  $effect(() => { if (gpuEpoch) glassRetry(); });
  function panes() {
    if (!glMode || !dockRect || portOn || held.dock) return [];
    return [{ ...GLASS.dock, radius: 30, x: dockRect.x, y: dockRect.y, w: dockRect.w, h: dockRect.h }];
  }

  // —— Dock 悬停放大（索引邻域法：hovered 1.3 / 邻位 1.12）——
  // 索引 = Dock 里的实际位置：入口 0…n-1、分隔线占 n、工作空间 n+1、设置 n+2（分隔线两侧互不连带放大）
  let hov = $state(-1);
  const scaleOf = (i) => (hov < 0 ? 1 : i === hov ? 1.3 : Math.abs(i - hov) === 1 ? 1.12 : 1);
  function enterItem(i, ev) {
    if (ev?.pointerType !== 'touch') hov = i;
  }
  // 移出按钮时若落进分隔线、Dock 内边距或未放大的格缝（去处不是另一格 .ditem），当场复位，免得悬停态卡在栏内空白区
  function leaveItem(i, ev) {
    const next = ev?.relatedTarget instanceof Element ? ev.relatedTarget.closest('.ditem') : null;
    if (hov === i && (!next || next === ev?.currentTarget)) hov = -1;
  }

  // —— 打开入口（契约与手机 Home 一致；唯一分叉：桌面没有登录胶囊，
  //     未登录一律送进设置→账户分区登录，登录状态也住在那里）——
  function openEntry(key, ev) {
    if (me.kind === 'none') { settingsNav.sec = 'account'; ui.settingsOpen = true; return; }
    if (key === 'settings') { ui.settingsOpen = true; return; }
    // 转场进行中不再开第二个（转场层已不吞点击，防连点的门在入口这边把）
    if (ui.morphing || ui.enterClaude || ui.enterStudio) return;
    if (prefs.noEnterAnim && (key === 'claude' || key === 'studio')) { ui.screen = key; return; }
    const icon = ev?.currentTarget?.querySelector('.dico');
    const r = icon?.getBoundingClientRect();
    if (key === 'claude') {
      ui.enterOrigin = r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      // 桌面开场是「Dock 槽位里换人」：小人蹲身向下躲出栏 → 菊花从栏下弹出补位。
      // 转场层要知道栏下沿这条裁切线；命令面板进来（没有图标 rect）不摆这一出，传 null。
      const br = r ? dockEl?.getBoundingClientRect() : null;
      ui.enterBar = br ? { x: br.left, y: br.top, w: br.width, h: br.height } : null;
      ui.enterClaude = true;
      return;
    }
    if (key === 'studio') {
      ui.enterOrigin = r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      ui.enterBar = r ? (dockEl?.getBoundingClientRect() || null) : null;
      ui.enterStudio = true;
      return;
    }
    openPage(key, { from: icon, radius: 12 });
  }
  // Dock 上的一格：内置走 openEntry；插件应用从 Dock 图标长成全屏分页（openApp，圆角 12 = Dock 图标）；「更多」在 Dock 上方弹出收着的那些
  function openItem(e, ev) {
    if (e.kind === 'builtin') { openEntry(e.key, ev); return; }
    if (me.kind === 'none') { settingsNav.sec = 'account'; ui.settingsOpen = true; return; }
    if (e.kind === 'more') { moreBtn = ev?.currentTarget || null; moreOpen = !moreOpen; return; }
    if (ui.enterClaude || ui.enterStudio || ui.morphing) return;
    openApp(e.app || e.key, { from: ev?.currentTarget?.querySelector?.('.dico') || ev?.from || null, radius: ev?.radius ?? 12 });
  }
  function pickMore(e, rect, radius) {
    moreOpen = false;
    if (e.kind === 'builtin') { openEntry(e.key, null); return; }
    openItem(e, { from: rect, radius });
  }

  // —— 右键 Dock 上的入口：与手机 / 网页主页同一份菜单（从主页隐藏；插件应用再多「插件详情」），从鼠标处弹出 ——
  // 桌面壳是鼠标 + 右键，不做长按计时（Windows 触屏按住不放，系统自己会补发 contextmenu，走的也是这里）。
  // 一律 preventDefault：图标是 <img>，不拦的话 nativeMenu 会弹系统的「复制图片」。
  // 没登录 / 转场中只拦不弹（同 openItem 的门）；「更多」那格没有菜单。
  let entryMenu = $state(null);   // { x, y, title, items }
  function onDockCtx(ev, e, opts = null) {
    ev.preventDefault();
    if (entryMenu || me.kind === 'none' || ui.morphing || ui.enterClaude || ui.enterStudio) return;
    const items = homeEntryMenuItems(e, opts);
    if (!items.length) return;
    entryMenu = { x: ev.clientX, y: ev.clientY, title: e.label, items };
  }

  // 按住月尘的桥拱、顺着拱拖：亲手定天色（lib/archSky.svelte.js）。只在主页露着、没有别的层盖着时接手势
  let homeEl = $state();
  $effect(() => {
    if (!homeEl || ui.screen !== 'home' || curWpId !== 'moondust' || !archUsable()) return;
    return untrack(() => bindArchSky(homeEl, {
      enabled: () => ui.booted && !ui.morphing && !ui.settingsOpen && !ui.loginOpen && !entryMenu && !moreOpen && !backLayerOpen('home') && dualReady(wpEl),
      now: () => dualProgress(wpEl) ?? (renderedSlot === 'dark' ? 1 : 0),
      paint: () => dusk.sky(wpEl, heldSky(), wantSlot, { instant: true }),
      side: duskApply,
    }));
  });
</script>

<!-- entering：claude 入场期间桌面主页轻轻暗下去（面板从 Dock 升起时它还看得见） -->
<div class="dh" bind:this={homeEl} class:dimbg={ui.settingsOpen && !ui.settingsPreview && !ui.wpStage} class:entering={ui.enterClaude} style:background={gpuDead ? deadBg : curWp.dual ? curWp.css : null}>
  {#if gpuDead}
    <!-- GPU 起不来：不挂任何画布（死画布会盖成一片白），底图走 .dh 的 CSS 背景 -->
  {:else}
  {#key gpuEpoch}
  {#if curWp.dyn}
    <!-- 开机入场时一开始就挂：门洞里看到的就是它，推镜也由它自己做（lib/boot/intro.js） -->
    {#if ui.booted || ui.bootStage === 'gate'}
      <iframe class="wp" bind:this={wpEl} src={BASE + (curWp.page || 'wallpaper/drift.html?v=8')} title={t('背景')} scrolling="no" tabindex="-1" onload={onWpLoad}></iframe>
    {/if}
  {:else if spatialOn}
    <SpatialLayer bind:this={spatialLayer} imgUrl={curWp.url} depthUrl={wpDepthUrl(curWpId)} amp={spatial[homeSlot].amp}
                  ondraw={onSpatialDraw} onlost={onGpuLost} />
  {:else}
    <!-- 静态壁纸：GL 画壁纸；没有 WebGPU、或 Dock 的玻璃还没画出第一帧时，Dock 那块也由它画 -->
    <GlassScene src={curWp.url} getPanes={panes} onlost={onGpuLost} />
  {/if}
  {/key}
  {/if}
  <div class="wp-veil"></div>

  <div class="dock-wrap">
    {#snippet dockItems()}
      <div class="drow" bind:this={rowEl}>
      {#if noPages()}<span class="none" class:ink={lightIcons}>{t('管理员尚未向你开放任何分页。')}</span>{/if}
      {#each DOCK as e, i (e.key)}
        {@const badge = badgeOf(e)}
        <button class="ditem" class:hov={hov === i} style:--s={scaleOf(i)} use:tooltip={labelOf(e)}
                data-entry={e.kind === 'more' ? undefined : e.key} data-more={e.kind === 'more' ? moreKeys : undefined}
                aria-haspopup={e.kind === 'more' ? 'dialog' : undefined} aria-expanded={e.kind === 'more' ? moreOpen : undefined}
                onpointerenter={(ev) => enterItem(i, ev)} onpointerleave={(ev) => leaveItem(i, ev)}
                onclick={(ev) => openItem(e, ev)} oncontextmenu={(ev) => onDockCtx(ev, e)}
                aria-label={badge ? t('{name}（{badge}）', { name: labelOf(e), badge }) : labelOf(e)}>
          {#if e.kind === 'more'}
            <!-- 「更多」：3×3 点阵 -->
            <span class="dico dglyph" data-r="12" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="5" r="2"/><circle cx="12" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="12" cy="19" r="2"/><circle cx="19" cy="19" r="2"/></svg></span>
          {:else}
            {@const ic = iconOf(e)}
            {#if ic.img}
              <!-- 转场期间 claude 那只交给转场层的同款副本演（蹲身/下潜），本尊让位免得两只重影 -->
              <img class="dico" class:handoff={e.key === 'claude' && ui.enterClaude && !!ui.enterBar}
                   src={ic.img} alt="" draggable="false" />
            {:else}
              <!-- 插件内置图标名：线稿画在一枚浅玻璃小方块里，和 logo 类图标一样有个轮廓 -->
              <span class="dico dglyph" data-r="12" aria-hidden="true">{@html ic.svg}</span>
            {/if}
          {/if}
          {#if badge}<span class="dbadge" aria-hidden="true">{badge}</span>{/if}
          {#if e.kind !== 'more' && pageWindowCount(e.key) > 0}<span class="drun" class:dark={lightIcons} aria-hidden="true"></span>{/if}
        </button>
      {/each}
      <span class="dsep"></span>
      <button class="ditem" class:hov={hov === DOCK.length + 1} data-entry="files" style:--s={scaleOf(DOCK.length + 1)} use:tooltip={t('工作空间')}
              onpointerenter={(ev) => enterItem(DOCK.length + 1, ev)} onpointerleave={(ev) => leaveItem(DOCK.length + 1, ev)}
              onclick={(ev) => openEntry('files', ev)}
              oncontextmenu={(ev) => onDockCtx(ev, { key: 'files', kind: 'builtin', label: t('工作空间') }, { noHide: true })}
              aria-label={t('工作空间')}>
        <!-- 纸夹线稿：前片实、后片虚、中间露一道纸边；悬停时前片张开（同工作空间页文件夹的拖放落点那一下） -->
        <span class="dico dsys" class:ink={lightIcons} aria-hidden="true"><DockSysIcon kind="files" on={hov === DOCK.length + 1} /></span>
        {#if pageWindowCount('files') > 0}<span class="drun" class:dark={lightIcons} aria-hidden="true"></span>{/if}
      </button>
      <button class="ditem" class:hov={hov === DOCK.length + 2} style:--s={scaleOf(DOCK.length + 2)} use:tooltip={t('设置 · 搜索（Ctrl+K）')}
              onpointerenter={(ev) => enterItem(DOCK.length + 2, ev)} onpointerleave={(ev) => leaveItem(DOCK.length + 2, ev)}
              onclick={() => openEntry('settings')} aria-label={t('设置')}>
        <!-- 两根推子：上面那根实、下面那根虚（像上面那根的倒影错开半拍）；悬停时两颗钮换边 -->
        <span class="dico dsys" class:ink={lightIcons} aria-hidden="true"><DockSysIcon kind="faders" on={hov === DOCK.length + 2} /></span>
      </button>
      </div>
    {/snippet}
    {#if jellyDock}
      <div class="dock jelly" class:frost={!glMode} data-home-dock bind:this={dockEl} use:glass={dockGlass} onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {:else if !gpuDead && glMode}
      <!-- 玻璃体由 GL 场景绘制，DOM 只承载图标 -->
      <div class="dock" data-home-dock bind:this={dockEl} onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {:else}
      <div class="dock domglass" data-home-dock bind:this={dockEl} use:dskGlass={{ ...GLASS.dock, radius: 30 }}
           onpointerleave={() => (hov = -1)} role="toolbar" tabindex="-1">{@render dockItems()}</div>
    {/if}
  </div>

  <!-- 插件的主页卡片：桌面上抬到 Dock 上方（Dock 底 22 + 高 68 + 悬停放大余量），别压住 Dock -->
  <PluginHomeCards bottom="112px" />

  <!-- 协作通览：一个工作空间一列，底边在 Dock 上沿之上（Dock 底 22 + 高 68 + 间距 24：比卡和卡之间的 10 大一倍多，读成两组）；有插件卡片那一排时它自己改贴在那一排上面 -->
  <CollabHome dark={!lightIcons} wide bottom="114px" bg={glassBg} veil={{ from: 0.55, a: 0.34 }} />

  <div class="hint">Ctrl + K</div>

  <!-- 右键菜单：挂在 .dh（整屏不透明底）直属层级，玻璃采得到底下的壁纸与 Dock（MorphMenu 的挂载要求） -->
  <HomeEntryMenu open={!!entryMenu} point={entryMenu} title={entryMenu?.title || ''} items={entryMenu?.items || []}
    dark={ui.theme !== 'light'} onclose={() => (entryMenu = null)} />
</div>

{#if moreOpen}
  <HomeMoreSheet items={view.overflow} anchor={moreBtn} onpick={pickMore} onclose={() => (moreOpen = false)}
    onctx={(ev, it) => { moreOpen = false; onDockCtx(ev, it); }} />
{/if}


<style>
  .dh { position: fixed; inset: 0; background: #0a0a0a; overflow: hidden; touch-action: none;
        transition: opacity var(--mo-quick) var(--ea-fade); }
  /* claude 入场：主页退到后面去。比转场本身快（200ms），否则前半段还亮着、纵深白让 */
  .dh.entering { opacity: .5; }
  /* 设置逻辑板全屏且不透明，盖住期间禁掉主页 backdrop（多 backdrop 互毁课，沿袭手机端） */
  .dh.dimbg :global(.lg), .dh.dimbg :global(.card), .dh.dimbg .dock.domglass {
    backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
  }
  .wp { position: fixed; top: 0; left: 0; width: 100vw; height: 100dvh; border: 0; z-index: 0; pointer-events: none; }
  .wp-veil { position: fixed; inset: 0; z-index: 1; pointer-events: none;
             background: radial-gradient(125% 95% at 50% 42%, rgba(0,0,0,0) 55%, rgba(0,0,0,.34) 100%); }

  .dock-wrap { position: fixed; left: 0; right: 0; bottom: 22px; z-index: 6; display: flex; justify-content: center; pointer-events: none; }
  /* 开机入场：门洞透明（流光）时，门开着的那一段藏着，之后由 lib/boot/landing.js 落位 */
  :global(html[data-boot='hide']) .dock-wrap, :global(html[data-boot='hide']) .hint { visibility: hidden; }
  .dock {
    pointer-events: auto;
    display: flex; align-items: center; gap: 10px;
    height: 68px; padding: 0 16px; border-radius: 30px;
  }
  /* 图标自成一层：玻璃的形变由引擎画，这一层只跟着轻轻挪一点（引擎写它的 transform） */
  .drow { display: flex; align-items: center; gap: 10px; }
  /* 果冻玻璃：画布垫在条里（z-index:-1），条自成层叠上下文。动态底材上第一帧画出来之前先是一层磨砂 */
  .none { padding: 0 10px; font-size: 14px; line-height: 20px; color: rgba(255, 255, 255, .92); }
  .none.ink { color: rgba(29, 27, 24, .86); }
  .dock.jelly { position: relative; isolation: isolate; touch-action: none; }
  .dock.jelly.frost { -webkit-backdrop-filter: blur(18px) saturate(1.3); backdrop-filter: blur(18px) saturate(1.3); }
  :global(.dock.jelly.frost[data-glass]) { -webkit-backdrop-filter: none; backdrop-filter: none; }
  .ditem {
    position: relative; width: 52px; height: 52px; display: grid; place-items: center;
    transform: scale(var(--s, 1)); transform-origin: 50% 100%;
    transition: transform .22s cubic-bezier(.32, 1.36, .4, 1);
  }
  /* 当前悬停格叠在相邻 1.12 倍放大格之上，保证左右两侧放大交界处命中对称 */
  .ditem.hov { z-index: 1; }
  .ditem:active { transform: scale(calc(var(--s, 1) * .9)); }
  .dico { width: 42px; height: 42px; object-fit: contain; filter: drop-shadow(0 3px 8px rgba(0, 0, 0, .38)); }
  .dico.handoff { visibility: hidden; }
  /* 右端两枚系统入口（DockSysIcon）：线稿叠在这个框里，颜色同 dimensio / Studio 的两份素材（暗色主页象牙、亮色主页墨） */
  .dsys { position: relative; display: block; color: #F3EEE4; pointer-events: none; }
  .dsys.ink { color: #171614; }
  /* 线稿图标（插件内置图标名 /「更多」点阵）：浅玻璃小方块 + 白色线稿，圆角 12 与转场起点一致 */
  .dglyph { display: grid; place-items: center; border-radius: 12px; color: #fff; box-sizing: border-box;
            background: rgba(255, 255, 255, .16); box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .28); }
  .dglyph :global(svg) { width: 24px; height: 24px; }
  /* 角标：功能性小红圆，压在图标右上角（跟着悬停放大，同 macOS Dock） */
  .dbadge { position: absolute; top: 0; right: 0; min-width: 17px; height: 17px; padding: 0 5px; box-sizing: border-box;
            border-radius: 9px; background: #ff3b30; color: #fff; font: 600 10.5px/17px var(--dsk-font, var(--sans));
            text-align: center; font-variant-numeric: tabular-nums; box-shadow: 0 1px 3px rgba(0, 0, 0, .25); pointer-events: none; }
  /* 独立窗口运行指示点：图标底缘居中一枚 4px 小圆点（macOS Dock 同款，极克制不抢视觉） */
  .drun { position: absolute; left: 50%; bottom: -4px; width: 4px; height: 4px; border-radius: 50%;
          transform: translateX(-50%); background: rgba(255, 255, 255, .86); box-shadow: 0 0 4px rgba(0, 0, 0, .35); pointer-events: none; }
  .drun.dark { background: rgba(20, 20, 22, .72); box-shadow: 0 0 3px rgba(255, 255, 255, .45); }
  .dsep { width: 1px; height: 36px; background: rgba(255, 255, 255, .22); margin: 0 4px; flex: none; }

  .hint {
    position: fixed; right: 20px; bottom: 30px; z-index: 5; pointer-events: none;
    font-family: var(--dsk-font); font-size: 11.5px; letter-spacing: .05em;
    color: rgba(255, 255, 255, .5); text-shadow: 0 1px 5px rgba(0, 0, 0, .4);
  }
</style>
