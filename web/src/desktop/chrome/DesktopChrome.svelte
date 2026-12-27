<script>
  // 桌面壳 frameless+WCO 时的窗口 chrome 层：
  //   ① 顶部整宽拖拽区（-webkit-app-region:drag，Chromium 按几何并集计算，
  //      与 z-index/pointer-events 无关；顶带内的交互元素必须逐个打 no-drag 洞）；
  //   ② 窗控按钮配色随页面/主题同步（主页深壁纸→白 glyph、浅→深 glyph）；
  //   ③ html[data-wco] 标记：全局 CSS 据此给顶带内既有元素（品牌标/登录 pill）
  //      打免拖标记与避让。
  // 非 WCO 环境（网页/安卓/旧壳/系统边框）：active=false，整组件零渲染零副作用。
  import { ui } from '../../lib/state.svelte.js';
  import { isNativeDesktop } from '../../lib/nativeDesktop.js';
  import { wcoActive, wcoHeight, setOverlayColors } from './wco.svelte.js';
  import { requestCloseSettings } from '../../settings/index.js';

  const active = wcoActive();

  // 桌面通用快捷键：Ctrl/⌘+, 开关设置（任何分页都生效；焦点在输入框里不抢，
  // 编辑器类组件可能自己绑了这个组合）。手机/网页没有 BridgeDesktop，整段不挂。
  function onAppKey(e) {
    if (!isNativeDesktop()) return;
    if (e.key !== ',' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
    if (ui.settingsOpen) requestCloseSettings(); else ui.settingsOpen = true;
  }
  const h = $derived(wcoHeight());   // geometrychange 驱动（早期 rect 可能还是 0）

  $effect(() => {
    if (!active) return;
    document.documentElement.dataset.wco = '1';
    return () => { delete document.documentElement.dataset.wco; };
  });

  // 窗控 glyph 颜色：主页跟壁纸方案（A=flux 深色壁纸→白；B=风景浅→深），
  // 其余页面跟明暗主题。底色恒透明——按钮条悬浮在页面之上，不压一条色带。
  // 同时把窗口 backgroundColor 交给壳：拖边改窗口大小时新露出的那一条由它填，
  // 壳里写死的浅色在暗色主题下每次缩放都闪一道白边。
  // 分页自报的 chrome 配色优先（ui.pageChrome，dimensio 分页有独立明暗档）：
  // 否则 glyph 按 bridge 主题刷，dimensio 浅底 + bridge 深色主题时三颗窗控钮是白的，
  // 落在白底上根本看不见。
  $effect(() => {
    if (!active) return;
    const page = ui.screen !== 'home' ? ui.pageChrome : null;
    const dark = page ? page.dark : ui.screen === 'home' ? ui.glassMode !== 'B' : ui.theme === 'dark';
    let bg = dark ? '#1f1f1e' : '#f8f8f6';
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      if (/^#[0-9a-f]{6}$/i.test(v)) bg = v;
    } catch {}
    if (page?.bg) bg = page.bg;
    if (ui.screen === 'home') bg = dark ? '#0a0a0a' : '#f8f8f6';   // 主页底是壁纸，跟 --bg 无关
    setOverlayColors({ color: '#00000000', symbolColor: dark ? '#ffffff' : '#1f1f1e', bg });
  });

  // 滚动条免拖洞：滚动容器顶到窗口最上沿时，它的滚动条上端落在拖拽带里，按住滑块会直接拖走窗口
  // （拖拽区在系统层命中，渲染进程连 mousedown 都收不到）。滚动条没法单独挂 app-region，
  // 所以在顶带里叠一块与滚动条同宽的 no-drag 条。按需发现：指针接近顶带时（拖拽带里本身收不到
  // mousemove，但手总是从下面移上来的）沿命中元素往上找「有经典竖滚动条且上沿伸进顶带」的容器登记，
  // 之后每次处理都重测已登记的，已卸载 / 不再有滚动条 / 不再伸进顶带的就丢掉。
  let holes = $state([]);          // [{ x, y, w, hgt }]
  const tracked = new Set();       // 登记过的滚动容器
  let raf = 0, lastTarget = null;

  function sbRect(el, band) {
    if (!el.isConnected) return null;
    const gap = el.offsetWidth - el.clientWidth - el.clientLeft;   // 竖滚动条 + 右边框
    if (gap <= 1) return null;
    const r = el.getBoundingClientRect();
    if (r.top >= band || r.bottom <= 0 || r.width <= 0) return null;
    const cs = getComputedStyle(el);
    const sbw = gap - (parseFloat(cs.borderRightWidth) || 0);
    if (sbw <= 1) return null;
    const top = Math.max(0, r.top + el.clientTop);
    const bottom = Math.min(band, r.bottom);
    if (bottom <= top) return null;
    // 只认右侧滚动条（RTL / 左侧滚动条本项目不用）
    const x = r.right - (parseFloat(cs.borderRightWidth) || 0) - sbw;
    return { x: Math.round(x), y: Math.round(top), w: Math.ceil(sbw), hgt: Math.ceil(bottom - top) };
  }

  function refresh() {
    raf = 0;
    const band = h;
    if (!band) { if (holes.length) holes = []; return; }
    for (let el = lastTarget; el && el !== document.documentElement; el = el.parentElement) {
      if (!tracked.has(el) && el.offsetWidth - el.clientWidth - el.clientLeft > 1) tracked.add(el);
    }
    lastTarget = null;
    const next = [];
    for (const el of tracked) {
      const s = sbRect(el, band);
      if (s) next.push(s); else tracked.delete(el);
    }
    const same = next.length === holes.length &&
      next.every((s, i) => s.x === holes[i].x && s.y === holes[i].y && s.w === holes[i].w && s.hgt === holes[i].hgt);
    if (!same) holes = next;
  }

  function schedule() { if (!raf) raf = requestAnimationFrame(refresh); }

  function onMove(e) {
    // 只在接近顶带时做事：远处移动零开销
    if (!active || e.clientY > h + 160) return;
    lastTarget = e.target instanceof Element ? e.target : null;
    schedule();
  }

  $effect(() => {
    if (!active) return;
    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('resize', schedule);
      if (raf) cancelAnimationFrame(raf);
      raf = 0; tracked.clear(); holes = [];
    };
  });
</script>

<svelte:window onkeydown={onAppKey} />

{#if active}
  <div class="drag" style:height="{h}px" aria-hidden="true"></div>
  <!-- 必须排在 .drag 之后：Chromium 按文档顺序合成拖拽区，后来的 no-drag 才能从拖拽区里挖掉 -->
  {#each holes as s}
    <div class="sb-hole" style:left="{s.x}px" style:top="{s.y}px" style:width="{s.w}px" style:height="{s.hgt}px" aria-hidden="true"></div>
  {/each}
{/if}

<style>
  /* pointer-events:none 的元素 Chromium 不收它的拖拽区（12-06 实测：这条带原先根本没生效，Claude 页能拖窗口
     全靠休眠 Codex 页的标题栏，见 app.css .keep.dormant）。所以要可命中；垫到最底层（z-index:-1），
     点击永远落在上面的页面元素上，不会被这条带截走。 */
  .drag {
    position: fixed; top: 0; left: 0; right: 0; z-index: -1;
    -webkit-app-region: drag;
  }
  /* 同 .drag：可命中才进拖拽区计算，垫在最底层不截点击 */
  .sb-hole {
    position: fixed; z-index: -1;
    -webkit-app-region: no-drag;
  }
  /* 顶带内既有交互元素的免拖洞（属性门控：data-wco 只在 WCO 壳里出现，
     手机/网页永不匹配，规则零成本）。 */
  :global(html[data-wco="1"] .brand),
  :global(html[data-wco="1"] .plabel),
  :global(html[data-wco="1"] .acct-bd),
  :global(html[data-wco="1"] .card),
  :global(html[data-wco="1"] .card-bd) {
    -webkit-app-region: no-drag;
  }
</style>
