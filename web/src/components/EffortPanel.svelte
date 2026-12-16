<script>
  // Effort 拉条面板：尺寸、明暗配色、动效节奏对齐 claude.ai/code 的 Effort 弹层（数值是对着官方界面量出来的，代码自写）：
  // - 卡片 220px / p10 / gap16 / r12，surface-popover + stroke-shadow 双模式；
  // - 标题行 Effort(t6) + 档名(t7, 换档 0.2s easeOut ±0.55em blur2px 方向交换) + ?(U+e088)
  //   悬停 200ms 出帮助浮层；Faster/Smarter 12px t6；
  // - 轨道 24 命中/20 视高 r6，fill 按 --slider-drag-pos/--slider-rest-pos 走；
  //   拖拽自由跟手（起拖 120ms 内从当前位置追上手指）、松手/点按按 CSS 过渡吸附，
  //   拖动中档名跟随高亮、松手才提交；
  // - 档位点 3px、35ms 步进错峰；把手 16×19 r6 双模式色；
  // - Ultracode（10-30 起与档位独立，对齐桌面端 4.29 的 ultracodeSeparate）：拉条下面一行勾选，勾上 = 拉条充能——
  //   填充段点亮能量层、档名 / 档位点 / 把手转紫，任意档位都行。能量层是原版 WebGL 能量场
  //   （visuals/modules/effort-field.js，懒加载；爆发点跟着把手位置）。prefers-reduced-motion 全静。
  import { cubicOut } from 'svelte/easing';
  import { caps, settings } from '../lib/state.svelte.js';
  import { claudeEffortFallback, claudeDefaultModel } from '../lib/caps.js';
  import { isCustomModel, effortChoices, defaultEffortFor } from '../lib/claudeProviders.svelte.js';   // 自定义模型按它自己的档位表
  import { rememberCurrentPrefs } from '../lib/chat.svelte.js';
  import { pushBackLayer } from '../lib/nav.js';
  import { clampX } from '../lib/clampx.js';
  import { menuNav } from '../lib/menuMotion.js';
  import { IS_CSNAP } from '../lib/csnap.js';
  import { t as tt } from '../lib/i18n.js';   // 本文件动画代码里 t 是插值进度变量，翻译函数取别名
  import { cs } from '../lib/claudeSettings.svelte.js';
  // 受控模式（设置 › Claude › 子 agent 调用策略 的档位自定义，2026-11）：给了 onpick 就只回调、不读写全局 settings，
  // 也不调 rememberCurrentPrefs。下面这些参数都不传时，输入栏里的行为与外观和原来完全一样。
  //   value          当前档位 id（'' / 空 = 没指定，高亮这个模型的默认档）
  //   onpick(id)     选了一档（自定义模型的「默认」项回 ''）
  //   model          档位表按哪个模型取（claude-* 或 custom:…）；不给就按当前会话的模型
  //   showUltracode  false = 不出 Ultracode 勾选（它改的是当前会话），也不加载能量场
  //   anchor         触发按钮的视口矩形。给了就改用 fixed 定位贴着它展开（调用方把本组件挪到 body 上时用）
  let { onClose, dir = 'up', value = undefined, onpick = null, model = undefined, showUltracode = true, anchor = null } = $props();
  const controlled = $derived(typeof onpick === 'function');

  $effect(() => pushBackLayer(() => { onClose?.(); }));

  // 自定义 API 的模型（custom:<服务>:<模型>）：档位是它自己的表（设置 › Claude › 模型服务，含「默认」= 什么都不发）
  // 旧服务端的档位表末尾还挂着 {id:'ultracode'}（它曾是拉条末档）：滤掉，Ultracode 只走下面的勾选
  const curModel = $derived((controlled && model) || settings.model || claudeDefaultModel(caps.data));
  const custom = $derived(isCustomModel(curModel));
  const efforts = $derived((custom ? effortChoices(curModel, caps.data) : (caps.data?.claude?.efforts || [])).filter((e) => e.id !== 'ultracode'));
  const N = $derived(efforts.length);
  // 选中的档、以及「没选时按哪个模型取默认档」：受控时由调用方给，否则读当前会话
  const selEffort = $derived(controlled ? (value || null) : settings.effort);
  const fallbackModel = $derived(controlled ? (model || settings.model) : settings.model);
  const idx = $derived.by(() => {
    // 自定义模型：没选 = 默认档；默认档为空时列表头上那一项「默认」（id ''）就是它
    const want = custom ? (selEffort && efforts.some((e) => e.id === selEffort) ? selEffort : defaultEffortFor(curModel)) : (selEffort || claudeEffortFallback(caps.data, fallbackModel));
    const i = efforts.findIndex((e) => e.id === want);
    return i < 0 ? Math.min(2, Math.max(0, N - 1)) : i;
  });
  // Ultracode 勾选：快照访客没有（服务端也不给）。设置 › Claude › 对话 › 动态工作流 关着 → 勾选置灰；
  // 已经勾着的会话不动、还能取消（服务端对 Ultracode 轮仍强制开工作流）。
  const ucAvail = $derived(!IS_CSNAP && showUltracode);
  const ultraOff = $derived(cs.values.enableWorkflows === false);
  const ultra = $derived(ucAvail && !!settings.ultracode);
  const ucLocked = $derived(ultraOff && !ultra);
  function toggleUltra() {
    if (ucLocked) return;
    settings.ultracode = !settings.ultracode;
    settings.effortAt = Date.now();   // 芯片先按所选显示，别被上一轮的实况盖住
    rememberCurrentPrefs();
  }

  // 拖动中的高亮档（官方 onValueChange 只改高亮、onValueCommitted 才落值）
  let hlIdx = $state(null);
  const disp = $derived(hlIdx == null ? idx : hlIdx);
  const restPct = $derived(N > 1 ? (disp / (N - 1)) * 100 : 0);
  // 充能 = Ultracode 勾着：能量层、紫档名、紫点、亮把手（原来只在顶档 Ultracode 才有，现在任意档位）
  const charged = $derived(ultra && N > 1);
  const label = $derived((efforts[disp] || {}).name || '');

  let dragging = $state(false);
  let control = $state(), trackEl = $state(), fillEl = $state(), thumbEl = $state(), railEl = $state(), inputEl = $state(), canvasEl = $state();

  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  function commit(i) {
    const e = efforts[i];
    // 受控：只回调（和当前值一样就不回），不碰 settings
    if (controlled) { if (e && (e.id || '') !== (value || '')) onpick(e.id || ''); hlIdx = null; return; }
    // 改即记，杀后台不丢；effortAt 让输入栏芯片知道「用户刚改过」——上一轮 Stop hook 回报的
    // 实际生效档位比这个时刻旧就不再盖住用户的新选择（下一轮跑完再更新）。
    // 自定义模型的「默认」项 id 为空 = 不选（null）
    const v = e ? (e.id || null) : undefined;
    if (e && settings.effort !== v) { settings.effort = v; settings.effortAt = Date.now(); rememberCurrentPrefs(); }
    hlIdx = null;
  }

  // —— 档名交换动画（官方 framer popLayout 逐行对位：0.2s easeOut、±0.55em、blur 2px）——
  let lbDir = $state(1);
  function setDisp(i) {
    if (i === disp) return;
    lbDir = i > disp ? 1 : -1;
    hlIdx = i;
  }
  const lbIn = (n, { d }) => ({ duration: 200, easing: cubicOut, css: (t, u) => `opacity:${t};filter:blur(${(2 * u).toFixed(2)}px);transform:translateY(${(0.55 * u * d).toFixed(3)}em)` });
  const lbOut = (n, { d }) => ({ duration: 200, easing: cubicOut, css: (t, u) => `position:absolute;left:0;top:0;max-width:100%;opacity:${t};filter:blur(${(2 * u).toFixed(2)}px);transform:translateY(${(-0.55 * u * d).toFixed(3)}em)` });

  // —— 拖拽：按下先把最近一档高亮（rest-pos 一变，把手按 CSS 过渡滑过去）；移动超过 3px 进入跟手，
  //    起拖 120ms 内从当前位置缓动追上手指（免得跳一下）；松手落值，去掉 drag-pos 回到 rest-pos，同样按过渡吸附。
  //    过渡写在 CSS（.ef-slider:not(.dragging)），减少动态效果时没有。
  let drag = null;   // { rail, grab, x0, x, moved, from, t0, raf }
  const fracAt = (d) => Math.min(Math.max((d.x - d.grab - d.rail.left) / (d.rail.width || 1), 0), 1);
  const easeOut3 = (k) => 1 - (1 - k) ** 3;
  function down(e) {
    if (N < 2 || e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    control.style.removeProperty('--slider-drag-pos'); control.style.removeProperty('--slider-drag-k');
    const tr = thumbEl.getBoundingClientRect();
    const grab = thumbEl.contains(e.target) ? e.clientX - (tr.left + tr.width / 2) : 0;
    drag = { rail: railEl.getBoundingClientRect(), grab, x0: e.clientX, x: e.clientX, moved: false, from: 0, t0: 0, raf: 0 };
    setDisp(Math.round(fracAt(drag) * (N - 1)));
  }
  function frame() {
    const d = drag;
    if (!d || !control || !railEl) return;
    d.raf = 0;
    d.rail = railEl.getBoundingClientRect();
    let f = fracAt(d);
    const k = (performance.now() - d.t0) / 120;
    if (k < 1) { f = d.from + (f - d.from) * easeOut3(Math.max(k, 0)); d.raf = requestAnimationFrame(frame); }
    control.style.setProperty('--slider-drag-pos', (100 * f) + '%');
    control.style.setProperty('--slider-drag-k', String(f));
    setDisp(Math.round(f * (N - 1)));
  }
  function move(e) {
    const d = drag;
    if (!d) return;
    d.x = e.clientX;
    if (e.buttons === 0) { up(); return; }
    if (!d.moved) {
      if (Math.abs(d.x - d.x0) < 3) return;
      d.moved = true; dragging = true;
      const w = control.getBoundingClientRect().width;
      // 填充末端 = 把手中心（8 + k·(宽 − 16)），反推当前 k
      d.from = w > 16 ? Math.min(Math.max((fillEl.getBoundingClientRect().width - 8) / (w - 16), 0), 1) : fracAt(d);
      d.t0 = reduced() ? -1e9 : performance.now();
    }
    if (!d.raf) d.raf = requestAnimationFrame(frame);
  }
  function up() {
    const d = drag;
    drag = null;
    if (!d || !control) { dragging = false; return; }
    if (d.raf) cancelAnimationFrame(d.raf);
    commit(d.moved ? Math.round(fracAt(d) * (N - 1)) : disp);
    dragging = false;
    control.style.removeProperty('--slider-drag-pos'); control.style.removeProperty('--slider-drag-k');
  }
  function dotTap(e, i) {
    e.stopPropagation();
    if (drag) { if (drag.raf) cancelAnimationFrame(drag.raf); drag = null; dragging = false; }
    control.style.removeProperty('--slider-drag-pos'); control.style.removeProperty('--slider-drag-k');
    setDisp(i); commit(i);
  }
  // 键盘（隐藏 input）：即时落值（把手照常按过渡滑过去）
  function onInput() { const i = +inputEl.value; setDisp(i); commit(i); }
  // Esc 关卡、关后焦点回输入框：卡片上的 use:menuNav（Esc 截在 window 捕获阶段——焦点多半还在输入框里，
  // 输入栏又在卡开着时把 Esc 让了出来）。只借它这两样：方向键归拉条、打开时不动焦点，样子与进场不变（官方 click 即现）。
  // 给了 anchor（设置页的浮层层）焦点由调用方还。

  // —— Ultracode 能量层 ——
  // 原版 WebGL 能量场（清单 modules.effortField：mountEffortField(canvas) → { pressStart(pos), pressEnd(pos), destroy }）
  // 挂在 canvas 上，勾着 Ultracode 就常按（爆发点 = 把手所在档位）、取消勾选冷却。
  // canvas 一直挂着（N > 1 就挂），勾选进出不重建 WebGL。
  const hasTrack = $derived(ucAvail && N > 1);
  let fieldMod = $state(null);
  let fieldAsked = false;
  $effect(() => {
    if (!hasTrack || fieldAsked) return;
    fieldAsked = true;
    import('../visuals/modules/effort-field.js').then((m) => { fieldMod = m; });
  });
  let energyApi = $state.raw(null);   // { pressStart(k), pressEnd(k), destroy() }
  $effect(() => {
    const cnv = canvasEl, m = fieldMod;
    if (!cnv || !hasTrack || !m) return;
    let api = null;
    try { api = m.mountEffortField(cnv); } catch (e) { console.warn('[visuals] effortField 挂载失败：', e?.message || e); }   // i18n-ignore 只进控制台
    if (!api) return;
    energyApi = api;
    return () => { energyApi = null; try { api.destroy?.(); } catch {} };
  });
  // 勾着 Ultracode → 能量场常按；换档 = 在新档位重新按一下（爆发跟着把手走）；取消勾选 → 冷却。
  // 爆发点 / 充能渐变的终点 = 把手中心在轨道上的比例。把手在内缩 8px 的滑轨上（中心 = 8 + k·(宽 − 16)），
  // 不是 k·宽——以前按 k 算，档位越低爆发点越落在把手左边（最低档差 8px），看着光流和把手对不上。
  let trackW = $state(0);
  const pressPos = $derived.by(() => {
    if (N < 2) return 1;
    const k = disp / (N - 1);
    return trackW > 16 ? (8 + k * (trackW - 16)) / trackW : k;
  });
  $effect(() => { const api = energyApi, k = pressPos; if (charged && api) { api.pressStart(k); return () => api.pressEnd(k); } });

  // 贴着 anchor 的 fixed 定位（同 ModelPicker）：下方放得下就朝下，否则朝上。横向在这里直接按卡片的宽度夹进视口，
  // 不靠 clampX 去量：调用方会把本组件挪到 body 上，而 action 跑的那一刻节点还在原来的祖先里——那个祖先带 transform 时
  //（设置页的面板）fixed 是相对它算的，量出来的 left 不是视口坐标，面板会被多往左收一截、和触发的片对不上。
  // anchor 给的本来就是视口坐标，卡片宽度是定值，算出来的位置和节点此刻挂在哪儿无关。
  const CARD_W = 220, EDGE = 8;   // .ef 的 width（border-box）、离视口边的留白（同 clampX 的默认 pad）
  const place = $derived.by(() => {
    if (!anchor) return null;
    const vh = window.innerHeight, vw = window.innerWidth, gap = 6;
    const below = vh - anchor.bottom, above = anchor.top;
    const down = below >= above || below >= 200;
    const x = Math.max(EDGE, Math.min(Math.round(anchor.left), vw - EDGE - CARD_W));
    return { down, x, y: Math.round(down ? anchor.bottom + gap : vh - anchor.top + gap) };
  });
  // 横向兜底（use:fit）：平时（输入栏）就是 clampX，和原来一样；给了 anchor 时位置已经在 place 里夹好，不挂
  const fit = (node) => (anchor ? undefined : clampX(node));

  // —— help 悬浮层：200ms 延迟出、离开即收（官方 tooltip Root delay 200）——
  let helpOpen = $state(false);
  let helpT = 0;
  const helpEnter = () => { clearTimeout(helpT); helpT = setTimeout(() => (helpOpen = true), 200); };
  const helpLeave = () => { clearTimeout(helpT); helpOpen = false; };
  // 文案：勾着 Ultracode 时给它的专属 title/body（官方 ultracodeHelpBody 的独立版说法：档位照所选，再加工作流），
  // 否则默认句。勾选置灰（动态工作流关着）的原因写在勾选行下面。
  const helpTitle = $derived(ultra ? 'Ultracode' : 'Effort');
  const helpBody = $derived(ultra
    ? 'Ultracode adds workflows on top of the effort you pick. Most thorough, slowest, and heaviest on your limits. Applies to this session only. New sessions start without it.'
    : 'Higher effort means more thorough responses, but takes longer and uses your limits faster.');
</script>

<!-- 给了 anchor（挪到 body 上的那种用法）：遮罩不进 Tab 顺序，键盘走位由调用方的浮层管；输入栏里不带这个属性，和原来一样 -->
<button class="ef-backdrop" data-mm-bd aria-label={tt('关闭')} tabindex={anchor ? -1 : undefined} onclick={() => onClose?.()}></button>
<div class="ef" class:down={!place && dir === 'down'} class:fixed={!!place} class:fup={!!place && !place.down} role="dialog" aria-label="Effort"
  style:--ef-x={place ? place.x + 'px' : null} style:--ef-y={place ? place.y + 'px' : null}
  use:fit use:menuNav={{ onClose, keys: false, focus: false, restore: anchor ? null : 'composer' }}>
  <div class="ef-head">
    <div class="ef-head-l">
      <h2 class="ef-title">Effort</h2>
      <span class="ef-valwrap">
        {#key disp}<span class="ef-val" class:accent={ultra} in:lbIn={{ d: lbDir }} out:lbOut={{ d: lbDir }}>{label}</span>{/key}
      </span>
    </div>
    <button type="button" class="ef-help" aria-label="About effort"
      onpointerenter={helpEnter} onpointerleave={helpLeave} onfocus={helpEnter} onblur={helpLeave}>
      <span class="ef-help-ic" aria-hidden="true">&#xe088;</span>
    </button>
    {#if helpOpen}
      <div class="ef-help-pop" role="tooltip">
        <span class="ef-help-t">{helpTitle}</span>
        <span class="ef-help-b">{helpBody}</span>
      </div>
    {/if}
  </div>
  <!-- 只有一档（自定义模型的档位表可能就一项）：只显示档名，不画拉条 -->
  {#if N > 1}
  <div class="ef-sec">
    <div class="ef-ends"><span>Faster</span><span>Smarter</span></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="ef-slider" class:dragging class:charged bind:this={control}
      style:--slider-rest-pos={restPct + '%'} style:--slider-rest-k={restPct / 100}
      onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onlostpointercapture={up}>
      <div class="ef-track" bind:this={trackEl} bind:clientWidth={trackW}>
        <span class="ef-fill" bind:this={fillEl}>
          {#if hasTrack}
            <span class="ef-energy-wrap" aria-hidden="true">
              {#if fieldMod}<canvas class="ef-energy" bind:this={canvasEl}></canvas>{/if}
            </span>
          {/if}
        </span>
      </div>
      <span class="ef-dots" aria-hidden="true">
        {#each efforts as e, i (e.id)}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <!-- 充能时：填充段里的点隐去（被能量层盖住，同原版顶档），其余点转紫 -->
          <span class="ef-dot" class:lit={charged && i <= disp} style:--ds={35 * (N - 1 - i) + 'ms'} title={e.name}
            onpointerdown={(ev) => dotTap(ev, i)}><span class="ef-dot-hit"></span></span>
        {/each}
      </span>
      <span class="ef-rail" bind:this={railEl}>
        <span class="ef-thumb" bind:this={thumbEl} aria-hidden="true"></span>
        <span class="ef-thumb ef-focusring" aria-hidden="true"></span>
        <input class="ef-input" bind:this={inputEl} type="range" min="0" max={N - 1} step="1" value={disp}
          aria-label="Effort" aria-valuetext={label} oninput={onInput} />
      </span>
    </div>
  </div>
  {/if}
  {#if ucAvail}
    <!-- Ultracode：与档位独立的勾选（任意档位都能开）；勾上 = 上面拉条充能 -->
    <label class="ef-uc" class:on={ultra} class:locked={ucLocked}>
      <input class="ef-uc-input" type="checkbox" checked={ultra} disabled={ucLocked} onchange={toggleUltra} />
      <span class="ef-uc-box" aria-hidden="true">
        <svg viewBox="0 0 12 12"><path d="M2.6 6.2 4.9 8.4 9.4 3.6" /></svg>
      </span>
      <span class="ef-uc-name">Ultracode</span>
      <span class="ef-uc-sub">+ workflows</span>
    </label>
    {#if ucLocked}<span class="ef-uc-note">{tt('Ultracode 需要动态工作流，请先在「设置 › Claude」中开启。')}</span>{/if}
  {/if}
</div>

<style>
  /* ===== 官方 token（claude.ai/code 实测）。bridge 暗=:root 默认，亮=html[data-theme=light] ===== */
  .ef {
    --ef-pop-bg: rgb(44, 44, 42);
    --ef-pop-shadow: inset 0 0 0 1px rgba(255, 255, 255, .08), 0 6px 16px rgba(11, 11, 11, .24);
    --ef-t5: rgba(255, 255, 255, .25);
    --ef-t6: rgba(255, 255, 255, .48);
    --ef-t7: rgba(255, 255, 255, .7);
    --ui-slider-background: rgb(26, 26, 25);
    --ui-slider-fill: rgba(255, 255, 255, .16);
    --ui-slider-handle: rgb(165, 164, 154);
    --ui-slider-handle-energized: rgb(241, 234, 255);
    --ef-thumb-shadow: 0 0 12px rgba(11, 11, 11, .24);
    --extended-purple: rgb(183, 150, 255);
    --extended-20-purple: rgba(183, 150, 255, .2);
    --ui-slider-energy-hot: rgb(183, 150, 255);
    --ui-slider-energy-cool: rgb(255, 255, 255);
    --ui-slider-fill-charged-start: rgb(158, 128, 235);
    --ui-slider-fill-charged-end: rgb(89, 64, 153);
    --ui-slider-energy-tint-blue: transparent;
    --ui-slider-energy-tint-pink: transparent;
    --ui-slider-energy-bed-fill: 0;
    --ui-slider-energy-charge-max: .85;
    --ui-slider-energy-charge-ramp: 1.1;
    --ui-slider-energy-ink-floor: .08;
    --ui-slider-energy-ink-ceil: .85;
    --ui-slider-energy-gain: 1;
    --ui-slider-energy-reveal: 60%;
    --ef-energy-op-k: .86;      /* 暗：opacity clamp 系数与上限（官方 dark 变体） */
    --ef-energy-op-max: 65%;
  }
  :global(html[data-theme="light"]) .ef {
    --ef-pop-bg: #fff;
    --ef-pop-shadow: 0 0 0 1px rgba(11, 11, 11, .06), 0 6px 16px rgba(11, 11, 11, .06);
    --ef-t5: rgba(11, 11, 11, .25);
    --ef-t6: rgba(11, 11, 11, .5);
    --ef-t7: rgba(11, 11, 11, .8);
    --ui-slider-background: rgb(237, 236, 232);
    --ui-slider-fill: rgba(11, 11, 11, .1);
    --ui-slider-handle: #fff;
    --ui-slider-handle-energized: #fff;
    --ef-thumb-shadow: 0 0 0 1px rgba(11, 11, 11, .04), 0 0 12px rgba(11, 11, 11, .06);
    --extended-purple: rgb(142, 107, 217);
    --extended-20-purple: rgba(142, 107, 217, .2);
    --ui-slider-energy-hot: rgb(251, 237, 241);
    --ui-slider-energy-cool: rgb(210, 196, 240);
    --ui-slider-fill-charged-start: rgb(151, 148, 218);
    --ui-slider-fill-charged-end: rgb(157, 107, 191);
    --ui-slider-energy-tint-blue: rgba(191, 215, 243, .28);
    --ui-slider-energy-tint-pink: rgba(240, 188, 204, .28);
    --ui-slider-energy-bed-fill: 1;
    --ui-slider-energy-charge-max: .92;
    --ui-slider-energy-charge-ramp: .5;
    --ui-slider-energy-ink-floor: .28;
    --ui-slider-energy-ink-ceil: 1;
    --ui-slider-energy-gain: 1.18;
    --ui-slider-energy-reveal: 45%;
    --ef-energy-op-k: 1.33;
    --ef-energy-op-max: 100%;
  }

  .ef { --ef-snap: 380ms cubic-bezier(.2, .9, .3, 1); }
  .ef-backdrop { position: fixed; inset: 0; z-index: 60; }
  /* 卡片：220 / p10 / gap16 / r12（官方 w-[220px] p-p7 gap-[16px] rounded-r8，click 即现无入场动画） */
  .ef {
    position: absolute; bottom: calc(100% + 8px); right: 0; z-index: 61;
    width: 220px; padding: 10px; display: flex; flex-direction: column; gap: 16px;
    background: var(--ef-pop-bg); border-radius: 12px; box-shadow: var(--ef-pop-shadow);
    user-select: none; font-size: 13px; line-height: 18px; font-family: var(--sans);
  }
  .ef.down { bottom: auto; top: calc(100% + 8px); }
  /* 受控模式给了 anchor：fixed 贴着触发按钮（坐标由脚本按视口算好、夹进视口后放在变量里） */
  .ef.fixed { position: fixed; left: var(--ef-x); right: auto; top: var(--ef-y); bottom: auto; }
  .ef.fixed.fup { top: auto; bottom: var(--ef-y); }
  /* 这种用法下打开时焦点直接落在拉条上（键盘左右键就能调）：聚焦环只在键盘操作时亮，鼠标 / 触屏点开的不亮 */
  .ef.fixed .ef-slider:focus-within .ef-focusring { opacity: 0; }
  .ef.fixed .ef-slider:has(.ef-input:focus-visible) .ef-focusring { opacity: 1; }

  /* 标题行：gap 4（g3）；Effort t6、档名 t7、? t5→hover t7 */
  .ef-head { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 4px; }
  .ef-head-l { display: flex; min-width: 0; align-items: center; gap: 4px; }
  .ef-title { flex: none; font-size: 13px; font-weight: 400; color: var(--ef-t6); }
  .ef-valwrap { position: relative; min-width: 0; display: flex; }
  .ef-val { display: block; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--ef-t7); }
  .ef-val.accent { color: var(--extended-purple); font-weight: 500; }
  .ef-help { flex: none; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 999px; color: var(--ef-t5); cursor: default; outline: none; }
  .ef-help:hover { color: var(--ef-t7); }
  .ef-help-ic { font-family: var(--icons); font-size: 16px; line-height: 1; font-variation-settings: "opsz" 16, "wght" 430; }
  /* 帮助浮层：220px、上方右对齐（官方 side top / align end / sideOffset 18 / alignOffset -10） */
  .ef-help-pop { position: absolute; bottom: calc(100% + 8px); right: -10px; width: 220px; z-index: 5;
    display: flex; flex-direction: column; gap: 2px; padding: 10px;
    background: var(--ef-pop-bg); border-radius: 12px; box-shadow: var(--ef-pop-shadow); }
  .ef-help-t { font-size: 12px; line-height: 15px; font-weight: 500; color: var(--ef-t7); padding-bottom: 2px; }
  .ef-help-b { font-size: 13px; line-height: 18px; color: var(--ef-t6); overflow-wrap: break-word; text-wrap: pretty; }

  /* 滑条区：gap 8（g6）；Faster/Smarter 12px t6 */
  .ef-sec { display: flex; width: 100%; flex-direction: column; gap: 8px; }
  .ef-ends { display: flex; align-items: center; justify-content: space-between; gap: 4px;
    font-size: 12px; line-height: 15px; color: var(--ef-t6); }

  /* control 24 高；track 20 高 r6 上下 margin 2 */
  .ef-slider { position: relative; display: flex; height: 24px; width: 100%; align-items: center; touch-action: none; }
  .ef-slider.dragging { cursor: ew-resize; }
  .ef-track { position: relative; width: 100%; margin: 2px 0; height: calc(100% - 4px); border-radius: 6px;
    overflow: hidden; container-type: inline-size; background: var(--ui-slider-background); }
  .ef-fill { position: absolute; inset: 0 auto 0 0; left: 0; overflow: hidden;
    /* 末端落在把手中心：把手走的是两侧内缩 8px 的滑轨，填充也按同一范围（8px → 宽−8px），不是 0 → 100% */
    width: calc(8px + (100% - 16px) * var(--slider-drag-k, var(--slider-rest-k))); background: var(--ui-slider-fill); }
  /* 能量层：官方 opacity clamp((pos-25%)*k) + mask 软渐入（reveal 45%/60%）。
     遮罩层就是填充本身的宽度（width 100% of .ef-fill）：软渐入按填充宽度缩放，吸附时跟填充同一条宽度过渡走，
     末端永远落在把手底下。以前遮罩另按「pos − 8px」算宽度、又不带过渡——低档时紫光停在把手左边几像素
     （差值 = 8 − 16·pos px），松手吸附时遮罩先跳、填充后到，档位越低错位越明显。 */
  .ef-energy-wrap { pointer-events: none; position: absolute; inset: 0 auto 0 0; width: 100%;
    opacity: clamp(0%, calc((var(--slider-drag-pos, var(--slider-rest-pos)) - 25%) * var(--ef-energy-op-k)), var(--ef-energy-op-max));
    mask-image: linear-gradient(to right, transparent 0%, #000 var(--ui-slider-energy-reveal));
    -webkit-mask-image: linear-gradient(to right, transparent 0%, #000 var(--ui-slider-energy-reveal));
    mask-repeat: no-repeat; -webkit-mask-repeat: no-repeat;
    mask-size: 100% 100%; -webkit-mask-size: 100% 100%; }
  /* Ultracode 充能：任意档位都按原版顶档的浓度显示（顶档时 clamp 公式也正好落在上限），不再随位置渐隐 */
  .ef-slider.charged .ef-energy-wrap { opacity: var(--ef-energy-op-max); }
  .ef { --ef-blend: normal; }
  :global(html:not([data-theme="light"])) .ef .ef-energy-wrap { mix-blend-mode: plus-lighter; }
  /* 能量场画布始终铺满整条轨道（100cqw，不随档位改尺寸、不重建帧缓冲），只露出填充那一段 */
  .ef-energy { position: absolute; left: 0; top: 0; width: 100cqw; height: 100%; pointer-events: none;
    color: var(--ui-slider-energy-hot); outline-color: var(--ui-slider-energy-cool);
    border-top: 0 none var(--ui-slider-fill-charged-start); border-bottom: 0 none var(--ui-slider-fill-charged-end);
    text-decoration-color: var(--ui-slider-energy-tint-blue); column-rule-color: var(--ui-slider-energy-tint-pink); }

  /* 档位点：3px、px 10 两端、t5（充能时转紫）、35ms 步进错峰；充能时填充段里的点非拖动隐去；命中区 19×23 */
  .ef-dots { pointer-events: none; position: absolute; inset: 0; display: flex; align-items: center;
    justify-content: space-between; padding: 0 10px; }
  .ef-dot { pointer-events: auto; position: relative; display: flex; width: 3px; height: 3px;
    align-items: center; justify-content: center; border-radius: 999px; background: var(--ef-t5); }
  .ef-slider.charged .ef-dot { background: var(--extended-purple); }
  .ef-dot-hit { position: absolute; inset: -10px -8px; }
  @media (prefers-reduced-motion: no-preference) {
    .ef-dot { transition: opacity .3s ease var(--ds, 0ms), background-color .3s; }
  }
  .ef-slider.dragging .ef-dot { pointer-events: none; }
  .ef-slider.charged .ef-dot.lit { pointer-events: none; }
  .ef-slider.charged:not(.dragging) .ef-dot.lit { opacity: 0; }

  /* 轨内滑轨：两侧内缩半把手（8px）；把手 16×19 r6，背景色 300ms 过渡 */
  .ef-rail { pointer-events: none; position: absolute; top: 0; bottom: 0; left: 8px; right: 8px; }
  .ef-thumb { pointer-events: auto; position: absolute; width: 16px; height: 19px; border-radius: 6px;
    left: var(--slider-drag-pos, var(--slider-rest-pos)); top: 50%; transform: translate(-50%, -50%);
    background: var(--ui-slider-handle); box-shadow: var(--ef-thumb-shadow); cursor: ew-resize; }
  @media (prefers-reduced-motion: no-preference) {
    .ef-thumb { transition: background-color .3s; }
    /* 吸附：不在拖动时，填充宽度与把手位置按过渡滑到档位上（快起慢收、无回弹） */
    .ef-slider:not(.dragging) .ef-fill { transition: width var(--ef-snap); }
    .ef-slider:not(.dragging) .ef-thumb { transition: left var(--ef-snap), background-color .3s; }
  }
  .ef-slider.charged .ef-thumb { background: var(--ui-slider-handle-energized); }
  /* 键盘聚焦环：白 2px + 环 4px + 20% 辉光（官方 shadow-focus-slider；充能换紫） */
  .ef-focusring { pointer-events: none; opacity: 0; background: transparent; cursor: default;
    box-shadow: 0 0 0 2px var(--ef-pop-bg), 0 0 0 4px var(--coral), 0 0 14px 4px color-mix(in srgb, var(--coral) 20%, transparent); }
  .ef-slider:focus-within .ef-focusring { opacity: 1; }
  .ef-slider.charged .ef-focusring {
    box-shadow: 0 0 0 2px var(--ef-pop-bg), 0 0 0 4px var(--extended-purple), 0 0 14px 4px var(--extended-20-purple); }
  /* 真 input：藏在把手位置承载键盘/读屏（官方 clip 内藏 input 同构） */
  .ef-input { position: absolute; width: 16px; height: 19px; top: 50%;
    left: var(--slider-drag-pos, var(--slider-rest-pos)); transform: translate(-50%, -50%);
    opacity: 0; pointer-events: none; margin: 0; }

  /* Ultracode 勾选行：上面细线分隔（卡片 gap 16 收成 12），高 24；方框 14 r4，勾上紫底白勾（勾线 0.2s 描出）；
     名字 t7 → 勾上紫 500，右侧「+ workflows」12px t6；置灰（动态工作流关着）整行 t5、下面一行说明 */
  .ef-uc { position: relative; display: flex; align-items: center; gap: 8px; height: 24px; margin-top: -4px; padding: 0 2px;
    cursor: pointer; }
  .ef-uc::before { content: ''; position: absolute; left: -10px; right: -10px; top: -6px; height: 1px; background: var(--ui-slider-background); }
  .ef-uc.locked { cursor: default; }
  .ef-uc-input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; pointer-events: none; }
  .ef-uc-box { flex: none; width: 14px; height: 14px; border-radius: 4px; display: flex; align-items: center; justify-content: center;
    box-shadow: inset 0 0 0 1px var(--ef-t5); background: transparent; }
  .ef-uc-box svg { width: 12px; height: 12px; fill: none; stroke: #fff; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round;
    stroke-dasharray: 10; stroke-dashoffset: 10; }
  .ef-uc:not(.locked):not(.on):hover .ef-uc-box { box-shadow: inset 0 0 0 1px var(--ef-t6); }
  .ef-uc.on .ef-uc-box { background: var(--extended-purple); box-shadow: none; }
  .ef-uc.on .ef-uc-box svg { stroke-dashoffset: 0; }
  :global(html:not([data-theme="light"])) .ef-uc.on .ef-uc-box svg { stroke: rgb(26, 26, 25); }
  .ef-uc-input:focus-visible + .ef-uc-box { box-shadow: 0 0 0 2px var(--ef-pop-bg), 0 0 0 4px var(--extended-purple); }
  .ef-uc-name { flex: none; color: var(--ef-t7); }
  .ef-uc.on .ef-uc-name { color: var(--extended-purple); font-weight: 500; }
  .ef-uc-sub { min-width: 0; margin-left: auto; font-size: 12px; line-height: 15px; color: var(--ef-t6);
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .ef-uc.locked .ef-uc-name, .ef-uc.locked .ef-uc-sub { color: var(--ef-t5); }
  .ef-uc-note { margin-top: -12px; font-size: 12px; line-height: 16px; color: var(--ef-t6); text-wrap: pretty; }
  @media (prefers-reduced-motion: no-preference) {
    .ef-uc-box { transition: background-color .2s, box-shadow .2s; }
    .ef-uc-box svg { transition: stroke-dashoffset .2s cubic-bezier(.2, .9, .3, 1); }
    .ef-uc-name { transition: color .2s; }
  }
</style>
