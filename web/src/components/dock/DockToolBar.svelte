<script>
  // Claude 桌面版同款的【工具开关组】：终端 / 审阅 / 浏览器三颗常驻 + ⋮（文件、记忆、任务、明暗），
  // 分屏格再多一颗 ✕。两处宿主、同一时刻只挂一处：
  //   · 工作台收着：TopBar 把它挂在这一格右上角（桌面壳 WCO 下坐进标题栏带、和最小化/关闭同一排）；
  //   · 工作台展开：ClaudeDock 把它挂进自己顶上那条带里（docked），就坐在卡片正上方——
  //     位置跟着工作台这一列走，不靠这一格右上角的坐标去「碰巧」对上。
  // 材质：触屏（手机 / 折叠屏 / 平板）用桌面主页 Dock 同款的 Figma 液态玻璃（见样式区 .fg），
  // `?oldglass` 退回原来的纯毛玻璃；鼠标设备（电脑浏览器、桌面壳）一律扁平实底（.flat）。
  import { session } from '../../lib/state.svelte.js';
  import { toggleRail, railVisible } from '../../lib/sessionRail.svelte.js';
  import { IS_CSNAP } from '../../lib/csnap.js';
  import { dock, toggleDockView, closeDock, ensureDockMeta, claudeHost, claudeTools, dockSnapMode, browserMountedNow } from '../../lib/dock.svelte.js';
  import { toolAllowed } from '../../lib/dock/tools.js';
  import { bgHoldNow } from '../../lib/chat.svelte.js';
  import { dockIcon } from '../../lib/dockIcons.js';
  import { t } from '../../lib/i18n.js';
  import { menuNav, menuLeave } from '../../lib/menuMotion.js';
  // top：宿主算好的 top（TopBar 按 sat 属性给；docked 时由工作台带内的规则定，不用它）
  // split：分屏里的一格；onClose 给了就在末尾多一颗 ✕（关掉这一格）
  let { top = '10px', split = false, onClose = null, docked = false } = $props();
  const flat = typeof matchMedia !== 'undefined' && !matchMedia('(pointer: coarse)').matches;
  const fg = !flat && (typeof location === 'undefined' || !new URLSearchParams(location.search).has('oldglass'));

  // 工具表就是 Claude 宿主那一份（共用工具 + 任务 + 插件的工作台标签），这里只管怎么分摆：
  // 标题栏常驻三颗（官方同款），其余收进 ⋮——先是文件 / 记忆 / 任务，后面跟插件标签和以后新登记的共用工具。
  const BAR = ['term', 'review', 'browser'];
  const MORE = ['files', 'memory', 'tasks'];
  const tools = $derived(claudeTools().filter((x) => toolAllowed(x, claudeHost, { snap: dockSnapMode() })));
  const toolOf = (k) => tools.find((x) => x.key === k);
  const pick = (order, rest) => [...order.filter(toolOf), ...(rest ? tools.map((x) => x.key).filter((k) => !BAR.includes(k) && !MORE.includes(k)) : [])];
  const barTools = $derived(pick(BAR, false));
  const moreTools = $derived(pick(MORE, true));
  const dockToolLabel = (k) => toolOf(k)?.label || '';
  const dockToolIcon = (k) => toolOf(k)?.icon || '';
  const kbdOf = (k) => toolOf(k)?.kbd || '';
  const isOn = (k) => dock.open && dock.views.includes(k);
  // 浏览器：状态灯——这个对话的浏览器里有标签（已挂载）就亮，卡片开着也亮；关掉最后一个标签 / 浏览器被关即灭。
  // 终端动了手、本轮挂着等后台任务，而对应卡片没开：那颗开关亮呼吸点（点开即清）
  const bgLive = $derived(!!bgHoldNow());
  const live = (k) => (k === 'browser' ? browserMountedNow() : !isOn(k) && ((k === 'term' && dock.termLive) || (k === 'tasks' && bgLive)));
  const moreLive = $derived(moreTools.some(live));
  const tip = (k) => (kbdOf(k) ? t('{label}（{kbd}）', { label: dockToolLabel(k), kbd: kbdOf(k) }) : dockToolLabel(k));

  // 开关组要知道这个身份有没有 shell（终端 / 浏览器给不给）——meta 在工作台没开时也得有
  $effect(() => { if (dock.ws && !dock.meta) ensureDockMeta(); });

  let moreOpen = $state(false);
  let barEl = $state(), moreBtn = $state();
  // Esc、方向键、关后焦点回「⋮」：菜单上的 use:menuNav。这里只管点外面 / 失焦收起
  $effect(() => {
    if (!moreOpen) return;
    const down = (e) => { if (barEl && !barEl.contains(e.target)) moreOpen = false; };
    // 点进分屏的另一格（另一份文档）不会有 pointerdown 到本文档：宿主与格子互发消息后
    // 各自在本窗口派 bridge-pane-away（见 ClaudePage / SoloPage）；窗口失焦再兜一层。
    const away = () => { moreOpen = false; };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('blur', away);
    window.addEventListener('bridge-pane-away', away);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('blur', away);
      window.removeEventListener('bridge-pane-away', away);
    };
  });
  function choose(k) { moreOpen = false; toggleDockView(k); }
</script>

<div class="tbar" class:fg class:flat class:split class:docked style:top={docked ? null : top} bind:this={barEl}>
  {#if session.id && !dock.snap && !IS_CSNAP}
    <!-- 会话信息面板开关（官方标题栏第一颗 Info：Show/Hide session rail） -->
    <button class="tb" class:on={railVisible()} aria-pressed={railVisible()} data-rail-toggle aria-label={t('会话信息')}
      title={railVisible() ? t('隐藏会话信息') : t('显示会话信息')} onclick={() => toggleRail()}>{@html dockIcon('info')}</button>
  {/if}
  {#each barTools as k (k)}
    <button class="tb" class:on={isOn(k)} aria-pressed={isOn(k)} aria-label={dockToolLabel(k)} title={tip(k)} onclick={() => toggleDockView(k)}>
      {@html dockIcon(k)}
      {#if live(k)}<span class="live-dot"></span>{/if}
    </button>
  {/each}
  <button class="tb" class:on={moreOpen} bind:this={moreBtn} aria-label={t('更多')} aria-haspopup="menu" aria-expanded={moreOpen} title={t('更多')} onclick={() => { moreOpen = !moreOpen; }}>
    {@html dockIcon('more')}
    {#if moreLive && !moreOpen}<span class="live-dot"></span>{/if}
  </button>
  {#if onClose}
    <span class="tb-sep" aria-hidden="true"></span>
    <button class="tb x" aria-label={t('关闭这一格')} title={t('关闭这一格')} onclick={onClose}>{@html dockIcon('close')}</button>
  {/if}
  {#if moreOpen}
    <!-- 四个分页共用：尺寸配色不动、进场仍是 tbMenuIn，只补退场（收回「⋮」那一角）、方向键、关后焦点回「⋮」 -->
    <div class="tb-menu" role="menu" use:menuNav={{ onClose: () => (moreOpen = false), trigger: moreBtn }} out:menuLeave={{ at: moreBtn }}>
      {#each moreTools as k (k)}
        <button class="mi" role="menuitemcheckbox" aria-checked={isOn(k)} onclick={() => choose(k)}>
          <span class="mi-ic">{@html dockToolIcon(k)}</span>
          <span class="mi-lab">{dockToolLabel(k)}</span>
          {#if live(k)}<span class="mi-live"></span>{/if}
          {#if kbdOf(k)}<span class="mi-kbd">{kbdOf(k)}</span>{/if}
          <span class="mi-ck">{#if isOn(k)}{@html dockIcon('check')}{/if}</span>
        </button>
      {/each}
      {#if dock.open && dock.views.length > 1}
        <div class="mi-sep" role="separator"></div>
        <button class="mi" role="menuitem" onclick={() => { moreOpen = false; closeDock(); }}>
          <span class="mi-ic">{@html dockIcon('close')}</span>
          <span class="mi-lab">{t('收起全部面板')}</span>
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* 贴宿主右上角。z 压过盖在正文上的工作台（overlay 32）。
     右距：宿主格的右缘；桌面壳下贴着窗口右缘的那一格还要让出系统窗控（--pane-wco-r 由宿主按格下发，
     没下发就用全局 --wco-right）。docked 时工作台子树里 --sat / --wco-right 已归零，改读工作台在自己
     身上存下的 --wb-sat / --wb-wco-r（见 Workbench）。 */
  .tbar {
    position: absolute; right: 10px; z-index: 34; height: 36px; border-radius: 12px;
    display: flex; align-items: center; gap: 1px; padding: 0 4px;
    background: rgba(32, 32, 30, .42);
    -webkit-backdrop-filter: blur(18px) saturate(1.5);
    backdrop-filter: blur(18px) saturate(1.5);
    color: var(--serif);
  }
  :global(html[data-theme="light"]) .tbar { background: rgba(248, 248, 246, .5); }
  .tbar.docked { top: calc(var(--wb-sat, 0px) + 10px); }
  .tb {
    position: relative; flex: none; width: 32px; height: 28px; border-radius: 8px;
    display: flex; align-items: center; justify-content: center; color: var(--serif);
    transition: background-color .12s ease, color .12s ease;
  }
  .tb :global(svg) { width: 18px; height: 18px; }
  .tb.x :global(svg) { width: 16px; height: 16px; }
  .tb:active { background: var(--hover-strong); }
  @media (hover: hover) { .tb:hover { background: var(--hover-strong); color: var(--text); } }
  /* 开着的那几颗：实底 + 正文色（官方是一块高亮底；bridge 的朱色只给「正在发生」，这里用中性色） */
  .tb.on { background: color-mix(in srgb, var(--text) 15%, transparent); color: var(--text); }
  /* 呼吸绿点：浏览器 = 这个对话的浏览器已挂载（有标签）；终端 / 任务 = 有动静而卡片没开 */
  .live-dot { position: absolute; top: 3px; right: 4px; width: 6px; height: 6px; border-radius: 50%;
    background: var(--ok); animation: tbPulse 1.2s ease-in-out infinite; }
  @keyframes tbPulse { 50% { opacity: .35; } }
  .tb-sep { flex: none; width: 1px; height: 16px; margin: 0 3px; background: color-mix(in srgb, var(--text) 16%, transparent); }
  /* 触屏（平板 / 折叠屏展开）：按钮放大到手指好点的尺寸；工作台顶上的带同步加高（ClaudeDock） */
  @media (pointer: coarse) {
    .tbar { height: 40px; border-radius: 14px; }
    .tb { width: 38px; height: 34px; border-radius: 10px; }
  }

  /* ⋮ 菜单：实底（不叠第二层 backdrop-filter——同屏多层会让上层静默失效） */
  .tb-menu {
    position: absolute; top: calc(100% + 6px); right: 0; z-index: 50; min-width: 208px; padding: 5px;
    border-radius: 12px; background: var(--q-card); box-shadow: 0 10px 30px rgba(0, 0, 0, .22), var(--q-shadow);
    display: flex; flex-direction: column; animation: tbMenuIn .14s ease;
  }
  @keyframes tbMenuIn { from { opacity: 0; transform: translateY(-4px); } }
  .mi {
    display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 8px 0 10px; border-radius: 8px;
    color: var(--text); font-size: 13.5px; text-align: left; width: 100%;
  }
  .mi:active { background: var(--hover-strong); }
  @media (hover: hover) { .mi:hover { background: var(--hover); } }
  /* 键盘走到的那一行同悬停；点中的那一行在菜单退场那段时间里亮着（menuNav 运行时挂的类） */
  .mi:focus-visible { outline: none; background: var(--hover); }
  .mi:global(.mm-picked) { background: var(--hover-strong); }
  .mi-ic { width: 17px; height: 17px; flex: none; display: flex; color: var(--serif); }
  .mi-ic :global(svg) { width: 100%; height: 100%; }
  .mi-lab { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mi-live { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); animation: tbPulse 1.2s ease-in-out infinite; flex: none; }
  .mi-kbd { font-size: 11.5px; color: var(--muted); font-family: Consolas, 'Cascadia Mono', Menlo, monospace; }
  @media (pointer: coarse) { .mi-kbd { display: none; } }
  .mi-ck { width: 15px; height: 15px; flex: none; display: flex; color: var(--text); }
  .mi-ck :global(svg) { width: 100%; height: 100%; }
  .mi-sep { height: 1px; margin: 4px 6px; background: var(--divider); }

  /* 桌面壳 WCO：收成 32px 高、坐进 40px 标题栏带、与系统窗控同一条中线；右距让出窗控。
     分屏的 iframe 那一格没有 data-wco（不贴右缘时不该让窗控），宿主告知带高后挂 data-wco-band 对齐；
     贴右缘时宿主连 --wco-right 一起下发、同时挂上 data-wco。 */
  :global(html[data-wco="1"]) .tbar, :global(html[data-wco-band="1"]) .tbar {
    top: calc((var(--wco-h, 40px) - 32px) / 2) !important; height: 32px; border-radius: 10px;
    right: calc(6px + var(--pane-wco-r, var(--wco-right, 0px)));
  }
  :global(html[data-wco="1"]) .tbar.docked, :global(html[data-wco-band="1"]) .tbar.docked {
    right: calc(6px + var(--wb-wco-r, 0px));
  }
  :global(html[data-wco="1"]) .tb, :global(html[data-wco-band="1"]) .tb { height: 26px; width: 30px; border-radius: 7px; }

  /* —— 桌面主页 Dock 同款 Figma 液态玻璃（默认；?oldglass 退回上面的毛玻璃）——
     材质＝桌面 Dock 的 Clear Glass（Figma「Notification」，同 FigmaGlassDock 去掉三道 LINEAR_BURN 描边）。
     ::before 外扩 24px 画构建期用 Figma 原版着色器烘焙的图层（做法与核对数据见
     bridge build/design/figma-glass-controls，锚点＝--bg + 正文那一端），三段切片横向拉伸（两端各 56px 原样）；
     圆角与这里的 border-radius 同值、不平滑，backdrop 裁切与玻璃形状严丝合缝。
     材质里均匀的 #101010 LINEAR_DODGE 是纯加法，over 合成做不出，交给 backdrop 滤镜：
     contrast(1/(1+2d)) brightness(1+2d) = min(1, B + d)，d = 16/255（Edge 实测逐级相等）；blur 2.45 = 磨砂 6。 */
  :global(html) .tbar.fg {
    background: transparent;
    -webkit-backdrop-filter: blur(2.45px) contrast(0.8885) brightness(1.1255);
    backdrop-filter: blur(2.45px) contrast(0.8885) brightness(1.1255);
  }
  .tbar.fg::before {
    content: ''; position: absolute; inset: -24px; z-index: -1; pointer-events: none;
    border-style: solid; border-width: 0 56px;
    border-image: var(--ov-figma-glass-tb-bar36-dark) 0 168 fill / 0 56px / 0 stretch;
  }
  :global(html[data-theme="light"]) .tbar.fg::before { border-image-source: var(--ov-figma-glass-tb-bar36-light); }
  @media (pointer: coarse) {
    .tbar.fg::before { border-image-source: var(--ov-figma-glass-tb-bar40-dark); }
    :global(html[data-theme="light"]) .tbar.fg::before { border-image-source: var(--ov-figma-glass-tb-bar40-light); }
  }
  :global(html[data-wco="1"]) .tbar.fg::before, :global(html[data-wco-band="1"]) .tbar.fg::before { border-image-source: var(--ov-figma-glass-tb-bar32-dark); }
  :global(html[data-theme="light"][data-wco="1"]) .tbar.fg::before, :global(html[data-theme="light"][data-wco-band="1"]) .tbar.fg::before { border-image-source: var(--ov-figma-glass-tb-bar32-light); }

  /* —— 鼠标设备：扁平实底 —— 电脑上不需要玻璃，和页面同色的一块实底 + 一道细描边，
     不模糊、不透色；正文滚到底下时照样挡住，不会透出字来。 */
  :global(html) .tbar.flat {
    background: var(--bg); box-shadow: inset 0 0 0 1px var(--divider);
    -webkit-backdrop-filter: none; backdrop-filter: none;
  }
</style>
