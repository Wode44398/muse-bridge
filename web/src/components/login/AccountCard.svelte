<script>
  // 主页右上的账户胶囊 + 从它长出来的账户卡（已登录时）。
  //   胶囊：折射玻璃（与四个入口同一套）+ 名字；按下有液态按钮的按压手感（lib/liquid/press.js，蓄力）。
  //   卡：液滴菜单 ios27/MorphMenu——胶囊的玻璃和卡是同一滴，从胶囊里往左下长出来，形状、玻璃、内容同一个弹簧同一帧算；
  //       里面是 login/AccountMenu（我是谁、连着哪台服务器、工作空间 / 扫码 / 切换服务器 / 设置）。
  // 没登录时胶囊写「登录」，点了不展开成卡，而是盖上整屏的登录页（LoginPage，由 LoginCard 编排）。
  //
  // 12-04 重做（样稿 bridge前端设计/account-card-expand-demo）。旧版外形＝合成线程的平移 + 主线程的 clip-path 裁剪拼出来的，
  // 上边和右边是两股反向位移相减剩下的小差值，安卓 WebView 主线程慢一两帧就来回抽；现在一个外形只由一个时钟驱动。
  // 展开节奏比一般菜单软（维护者：「稍微慢一点，尤其是后半程」）：弹簧 k80 / c16 + 尺寸 easeOutCubic，99% 在 321ms、完全停稳 438ms；
  // 收起照 MorphMenu 原数（约 250ms）。
  import { onMount, setContext, untrack } from 'svelte';
  import { liquidGlass } from '../../lib/liquidGlass.js';
  import { homeGlass } from '../../lib/figmaHomeGlass.svelte.js';
  import { liquidPress, pressOf } from '../../lib/liquid/press.js';
  import { triggers, easeOutCubic } from '../../lib/liquid/core.js';
  import FigmaGlass from '../FigmaGlass.svelte';
  import MorphMenu from '../ios27/MorphMenu.svelte';
  import AccountMenu from './AccountMenu.svelte';
  import { ui, me, bareGlass } from '../../lib/state.svelte.js';
  import { openPage } from '../../lib/pageMorph.js';
  import { wcoRightInset } from '../../desktop/chrome/wco.svelte.js';
  import { openSettings as openSettingsAt } from '../../lib/settingsNav.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { loginPage } from '../../lib/login/page.svelte.js';
  import { warmSettings } from '../../lib/settings/warm.js';
  import { shownName } from '../../lib/profile.svelte.js';
  import { trackSlab } from '../../lib/nativeHome.svelte.js';

  // 只在已登录时展开成卡；没登录的「登录」交给整屏登录页（登录页收尾那一下 finishing 时身份已经有了，卡也先别展开）
  const open = $derived(ui.loginOpen && me.kind !== 'none' && !loginPage.finishing);
  const dark = $derived(ui.theme !== 'light');
  setContext('ios27', { get dark() { return dark; } });   // MorphMenu 读它定玻璃的明暗
  const pillLabel = $derived(me.kind === 'none' ? t('登录') : (shownName() || t('我')));

  // —— 胶囊几何（右上角，WCO 无边框壳里让开系统窗控）——
  const PILL_H = 40, M = 16;
  let vw = $state(390), pillW = $state(88);
  let pillEl = $state(), glassEl = $state(), labelEl = $state(), menu = $state();
  // edge-to-edge：胶囊顶距要让出系统状态栏。--sat 由 app.css env() 或 apk 原生注入，
  // getComputedStyle 拿解析后的 px；原生注入晚于挂载，故延迟重读兜底。
  let insetTop = $state(0);
  function readInset() {
    try { insetTop = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0; } catch {}
  }
  onMount(() => {
    const upd = () => { vw = window.innerWidth; readInset(); };
    upd(); window.addEventListener('resize', upd);
    window.addEventListener('bridge-insets', readInset);   // apk 原生注入完成的广播
    const t1 = setTimeout(readInset, 600), t2 = setTimeout(readInset, 2000);
    return () => { window.removeEventListener('resize', upd); window.removeEventListener('bridge-insets', readInset); clearTimeout(t1); clearTimeout(t2); };
  });
  // 量胶囊宽：用隐藏探针量名字的【自然宽度】（同字体样式）。不能量标签自己——它的宽度被 pillW 锁死，量回的是 pillW 自己
  //（循环依赖，旧实现长用户名永远溢出）。上限封顶（不挤左上标题），超长由 ellipsis 兜底。
  function measureLabel(label) {
    const p = document.createElement('span');
    p.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;font-size:14px;font-weight:600;letter-spacing:.02em;';
    p.textContent = label;
    document.body.appendChild(p);
    const w = p.getBoundingClientRect().width;
    p.remove();
    return w;
  }
  $effect(() => {
    const natural = measureLabel(pillLabel) + 30;          // 文字 + 左右 padding 余量
    const max = Math.min(240, Math.round(vw * 0.5));       // 封顶：给左上 THE BRIDGE 留位
    pillW = Math.round(Math.min(Math.max(76, natural), max));
  });
  const pillTop = $derived(M + insetTop);
  const pillLeft = $derived.by(() => {
    const inset = wcoRightInset();          // 依赖 vw：窗口尺寸变化时重测
    void vw;
    return vw - M - pillW - (inset ? inset + 6 : 0);
  });
  const refractGlass = $derived(bareGlass(22));   // 与四入口图标共用同一材质内核（bare 纯折射），仅圆角不同

  // 液滴菜单从胶囊长出来时要它「渐隐 / 撞一下」：展开头 20% 胶囊淡掉，收回交接时被撞一下。
  // 透明度分别给玻璃和字，不给它们的共同父级——父级一带透明度，里面的折射玻璃就采不到页面（backdrop-filter 的规矩）。
  // 收起途中胶囊虽然还藏着，也要接点按（再点一下就原路长回去），所以接不接点按由 hit 明说。
  onMount(() => {
    const el = pillEl;
    triggers.set(el, {
      fade(a, hit = a >= .5) {
        const v = a >= .999 ? '' : a.toFixed(4);
        if (glassEl) {
          glassEl.style.opacity = v;
          // 淡到 0 就藏起来：透明的折射玻璃照样每帧被 WebView 整条重算（菜单开着的整段时间都在算一层看不见的）
          glassEl.style.visibility = a <= 1e-4 ? 'hidden' : '';
        }
        if (labelEl) labelEl.style.opacity = v;
        el.style.pointerEvents = hit ? '' : 'none';
      },
      impact(tf) { pressOf(el)?.setExtra(tf); },
    });
    return () => triggers.delete(el);
  });

  // 原生画胶囊玻璃时：胶囊的液态按压（transform）、液滴菜单展开时的淡出（玻璃壳的 opacity / visibility）、开机落位与淡入
  //（外层的 WAAPI 位移与 opacity 过渡）都得让原生跟上——trackSlab 盯着玻璃壳，有动静就逐帧报此刻的包围盒与实际不透明度
  $effect(() => {
    if (!homeGlass.native || !pillEl || !glassEl) return;
    const tr = trackSlab('pill', glassEl, { watch: [pillEl, pillEl.parentElement] });
    return () => tr.stop();
  });

  function toggle() { ui.loginOpen = !ui.loginOpen; }
  function close() { ui.loginOpen = false; }

  // 卡上「设置」是最常走的下一步：形状停稳之后（438ms）再把设置根页要的数据拉上（lib/settings/warm），
  // 点进去时多半已经回来了；不在展开途中发，回包落在动画中间会抢主线程
  $effect(() => {
    if (!open || me.kind === 'none') return;
    const id = setTimeout(() => untrack(warmSettings), 480);
    return () => clearTimeout(id);
  });

  // 工作空间从卡片里这一行长出来（与主页四入口同一套转场）
  function onaction(k, ev) {
    if (k === 'account') { openSettingsAt('account'); close(); }
    else if (k === 'files') openPage('files', { from: ev?.currentTarget || null, radius: 16, onSwitch: close });
    // 手机端：全屏取景层（PairScan，App 挂载），扫网页登录页上的码替它登录
    else if (k === 'scan') { close(); ui.pairScan = { mode: 'scan' }; }
    else if (k === 'server') { close(); ui.serverSwitcherOpen = true; }
    else if (k === 'settings') { ui.settingsOpen = true; close(); }
  }
</script>

<!-- 胶囊：玻璃 + 名字，整块接液态按压（只给变换，不加光斑：光斑是 plus-lighter 混合，会让同一层里的折射玻璃采不到页面） -->
<div class="lc-fade" class:appeared={ui.booted}>
  <div class="pill" bind:this={pillEl} use:liquidPress={{ glow: false }}
    style:left="{pillLeft}px" style:top="{pillTop}px" style:width="{pillW}px" style:height="{PILL_H}px">
    {#if homeGlass.native}
      <!-- 原生壁纸接管：玻璃由原生画（lib/nativeHome），这里只留一块空壳——它的变换、透明度逐帧报给原生 -->
      <div class="refract" bind:this={glassEl} aria-hidden="true"></div>
    {:else if homeGlass.on}
      <!-- Figma 玻璃（与四个入口同一套，见 Home / FigmaGlass）；几何直接给 -->
      <div class="refract" bind:this={glassEl} aria-hidden="true"><FigmaGlass bg={homeGlass.bg} radius={PILL_H / 2} rect={{ x: pillLeft, y: pillTop, w: pillW, h: PILL_H }} /></div>
    {:else}
      <div class="refract" bind:this={glassEl} use:liquidGlass={refractGlass} aria-hidden="true"></div>
    {/if}
    <button class="plabel" bind:this={labelEl} type="button" onclick={toggle} aria-expanded={me.kind !== 'none' ? open : undefined}>{pillLabel}</button>
  </div>
</div>

<!-- 账户卡：液滴菜单要平铺在主页这块不透明的容器里（玻璃要采得到底下的壁纸，见 MorphMenu 的挂法），所以不放进上面那层 -->
<MorphMenu {open} anchor={me.kind !== 'none' ? pillEl : null} width={280} drift={0} steady
  openSpring={[80, 16]} sizeEase={easeOutCubic} dim={dark ? .45 : .26} dimRgb={dark ? '0, 0, 0' : '24, 21, 17'}
  onclose={close} onframe={(c) => menu?.progress(c)}>
  <AccountMenu bind:this={menu} {open} {dark} {onaction} />
</MorphMenu>

<style>
  /* 出场动画：随主页露出，胶囊（玻璃 + 名字）一起淡入，略晚于入口图标。
     fixed 子元素靠外层 opacity group 一并淡入；外层占满视口、自身不拦事件（子元素各自接管）。 */
  .lc-fade { position: fixed; inset: 0; z-index: 30; pointer-events: none; opacity: 0; transition: opacity 180ms var(--ea-fade) 50ms;
    font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased; }
  .lc-fade.appeared { opacity: 1; }

  .pill { position: fixed; pointer-events: auto; border-radius: 20px; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  /* 自成层叠上下文：Figma 玻璃的画布 z-index:-1 垫在宿主里（见 FigmaGlass） */
  .refract { position: absolute; inset: 0; border-radius: 22px; pointer-events: none; isolation: isolate; }
  .plabel {
    position: absolute; inset: 0; border: 0; margin: 0; background: none; cursor: pointer; font: inherit;
    /* 块级 + 行高居中（而非 flex），让超长用户名能 ellipsis（pillW 封顶后的兜底） */
    display: block; line-height: 40px; text-align: center; padding: 0 14px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: #fff; font-size: 14px; font-weight: 600; letter-spacing: .02em; text-shadow: 0 1px 3px rgba(0,0,0,.35);
    -webkit-tap-highlight-color: transparent;
  }
  /* 桌面：胶囊本身是个按钮，鼠标划过得亮一下 */
  @media (hover: hover) {
    .plabel:hover { text-shadow: 0 0 12px rgba(255,255,255,.55), 0 1px 3px rgba(0,0,0,.35); }
  }
  .plabel:focus-visible { outline: 2px solid rgba(255, 255, 255, .7); outline-offset: 2px; border-radius: 20px; }
</style>
