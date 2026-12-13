<script>
  // agy 分页统一弹层外壳：有锚点（输入框底栏芯片 / 仪表 / 顶栏文件夹）时在桌面端实时跟踪锚点弹出；
  // 窄屏一律自底向上的抽屉并支持把手下滑关闭；无锚点时为居中对话框。支持方向键选单与 Esc 关闭。
  //
  // 桌面端有锚点元素时「包住芯片」（12-06，demo：bridge前端设计/agy-popover-morph-demo）：
  //   · 视觉锚＝被点的按钮所在的那块亮底（祖先上标了 data-pop-pill 的那层，例如「模型名 + 档位」一组；没有就是按钮本身）。
  //   · 卡片把这块亮底外扩 5px 整个包进来：亮底原地不动、一直可见（卡片里放一份它的克隆当底座，点它也能收起），
  //     菜单内容在它朝屏幕空的一侧展开；卡片圆角 13 = 亮底圆角 8 + 外扩 5，两者同心。
  //   · 开合（container transform）：形状从「亮底外扩 5px」长到整张卡片，形状始终包含亮底，所以任何一帧都不会出现
  //     卡片插在胶囊中间的凹口、或者把锚点影子横着切开的直线（11-19 旧做法的毛病：只从被点的半截长、整卡平移、
  //     影子钉在原地）。横向一根临界阻尼弹簧先到位，竖向带一点回弹后到位；底色从锚点身后的颜色渐成弹层色，
  //     阴影后段才浮起；菜单行从离亮底最近的一行开始逐行出现。收起反着走，最后一帧和输入框底色一致、无痕交接。
  //   · 底面（底色 + 阴影）是两块按帧摆放的真圆角元素，可以回弹出界；卡片本身透明、只用 clip-path 裁内容。
  //   打开途中关闭从当下进度接着走（弹簧可打断）。
  import { onMount, onDestroy, untrack, tick } from 'svelte';
  import { pushBackLayer } from '../../lib/nav.js';
  import { t } from '../../lib/i18n.js';
  import { Spring, stepAll } from '../../lib/agy/springs.js';
  import { clamp01, lerp, reducedMotion, emphDecel, standard } from '../../lib/agy/motion.js';

  const {
    anchor = null,
    anchorEl = null,
    width = 320,
    title = '',
    cover = false,       // 只有锚点矩形、没有锚点元素时：卡片盖住锚点（有元素时一律包住亮底）
    skin = 'var(--ag-cbox-bg)',   // 锚点身后的底色：底面起点就是这个颜色，渐变成弹层底色
    locked = false,      // 上层盖着子浮层（如长按上下文菜单）时暂停本层键盘与下滑关闭
    onClose,
    children,
  } = $props();

  const O = 5;           // 卡片包住亮底的外扩量（亮底圆角 8 + 5 = 卡片圆角 13）

  let innerW = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  let innerH = $state(typeof window !== 'undefined' ? window.innerHeight : 900);
  let geomTick = $state(0);
  let cardEl = $state(null);
  let bodyEl = $state(null);
  let scrollEl = $state(null);
  let shadowEl = $state(null);
  let surfEl = $state(null);
  let pillBoxEl = $state(null);
  let kbIdx = $state(-1);
  let dragY = $state(0);
  let dragging = $state(false);
  let closing = $state(false);
  let touchStartY = null;
  let scrimArmed = false;

  const narrow = $derived(innerW < 600);
  // 视觉锚：按钮所在的那块亮底
  const pillEl = $derived(anchorEl?.closest?.('[data-pop-pill]') || anchorEl || null);
  // 有锚点、没开减弱动态效果 → 走 container transform；变形用的两层（阴影 / 底面）常驻，只在变形途中显示
  // 窄屏（手机）不变形：抽屉从屏幕底滑上来，从输入框中间的芯片长成整宽抽屉又灰又乱、收回还抽一下（维护者 11-19）
  const morphCapable = untrack(() => !!anchorEl && !reducedMotion() && (typeof window === 'undefined' || window.innerWidth >= 600));
  let morphing = $state(morphCapable);
  // 走过 container transform 的弹层永远不再播 CSS 入场动画：形变结束摘掉 .morph 时，被它压住的
  // agy-pop-up（抽屉从屏幕底滑上来）/ agy-pop-in 会从头重播一遍 → 手机上菜单开完又往下一跳再滑上来
  let morphed = $state(morphCapable);

  $effect(() => pushBackLayer(() => close()));

  // 监听布局与滚动变化，使锚定弹层在侧栏/工作区开合或窗口缩放时实时跟紧触发按钮
  $effect(() => {
    const el = anchorEl;
    if (!el || typeof window === 'undefined') return;
    const bump = () => { geomTick++; };
    window.addEventListener('scroll', bump, { passive: true, capture: true });
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(bump);
      ro.observe(document.documentElement);
      if (el.parentElement) ro.observe(el.parentElement);
      const p = el.closest?.('[data-pop-pill]');
      if (p && p !== el) ro.observe(p);
    }
    return () => {
      window.removeEventListener('scroll', bump, { capture: true });
      ro?.disconnect();
    };
  });

  const liveRect = $derived.by(() => {
    void geomTick;
    void innerW;
    void innerH;
    if (anchorEl?.isConnected) {
      const r = anchorEl.getBoundingClientRect();
      if (r.width || r.height) return r;
    }
    return anchor;
  });
  const pillRect = $derived.by(() => {
    void geomTick;
    void innerW;
    void innerH;
    const el = pillEl;
    if (el?.isConnected) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) return r;
    }
    return null;
  });

  // 包住亮底：卡片宽至少能装下亮底 + 两侧外扩；亮底在屏幕右半就右缘对齐、否则左缘对齐；
  // 亮底在视口下半部 → 菜单向上展开、亮底在卡片底部；上半部 → 向下展开、亮底在卡片顶部
  // 只有锚点矩形时沿用旧规则：上方 6px 弹出；cover 右缘对齐、外扩 5px 盖住锚点
  const placement = $derived.by(() => {
    if (narrow) return null;
    let sat = 0;
    try { sat = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0; } catch {}
    const p = pillRect;
    if (p) {
      const w = Math.min(Math.max(width, p.width + 2 * O), innerW - 24);
      const alignRight = p.left + p.width / 2 > innerW / 2;
      let left = alignRight ? p.right + O - w : p.left - O;
      left = Math.max(12, Math.min(left, innerW - w - 12));
      const base = { wrap: true, left, width: w, foot: p.height + 2 * O, pillX: p.left - left, pillW: p.width, pillH: p.height };
      if (p.top - 12 - sat >= innerH - p.bottom - 12) {
        const b = p.bottom + O;
        return { ...base, up: true, bottom: innerH - b, maxH: Math.max(180, b - 12 - sat) };
      }
      const tp = p.top - O;
      return { ...base, up: false, top: tp, maxH: Math.max(180, innerH - tp - 12) };
    }
    const r = liveRect;
    if (!r) return null;
    const w = Math.min(width, innerW - 24);
    if (cover) {
      const right = (r.left + (r.width || 0)) + O;
      const left = Math.max(12, Math.min(right - w, innerW - w - 12));
      const bottomEdge = (r.bottom ?? r.top) + O;
      const topEdge = r.top - O;
      if (topEdge - 12 - sat >= innerH - bottomEdge - 12) {
        return { left, width: w, bottom: innerH - bottomEdge, maxH: Math.max(180, bottomEdge - 12 - sat) };
      }
      return { left, width: w, top: topEdge, maxH: Math.max(180, innerH - topEdge - 12) };
    }
    const left = Math.max(12, Math.min(r.left, innerW - w - 12));
    const spaceAbove = r.top - 12 - sat;
    const spaceBelow = innerH - r.bottom - 12;
    if (spaceAbove >= spaceBelow) {
      return { left, width: w, bottom: innerH - r.top + 6, maxH: Math.max(180, spaceAbove - 6) };
    }
    return { left, width: w, top: r.bottom + 6, maxH: Math.max(180, spaceBelow - 6) };
  });

  // —— 亮底的克隆（卡片里的底座）——
  // 收回时重新克隆一次：选完模型 / 档位后芯片上的字已经变了，缩回去时应当是新字
  function makePill() {
    const src = pillEl;
    if (!pillBoxEl || !src?.isConnected) return;
    const g = src.cloneNode(true);
    // 容器查询 / 祖先选择器在卡片里不成立：原件里被藏起来的部分（窄输入框里电脑芯片的名字等）克隆里也藏住
    const a = [src, ...src.querySelectorAll('*')];
    const b = [g, ...g.querySelectorAll('*')];
    for (let i = 0; i < a.length && i < b.length; i++) {
      try { if (getComputedStyle(a[i]).display === 'none') b[i].style.display = 'none'; } catch {}
      b[i].removeAttribute?.('id');
      if (b[i].matches?.('button, a, input, [tabindex]')) b[i].setAttribute('tabindex', '-1');
    }
    // 仪表自带一块输入框底色的圆垫（发送键从它后面探出来），放进弹层里会是一块暗圆：只留悬停底
    if (src.classList.contains('agy-gauge-btn')) g.style.background = 'var(--ag-chip-hover)';
    Object.assign(g.style, { width: '100%', height: '100%', margin: '0', transform: 'none', boxSizing: 'border-box' });
    pillBoxEl.replaceChildren(g);
  }

  // —— container transform ——
  const SX = new Spring(0, 520, 1);    // 左右两边
  const SY = new Spring(0, 380, 0.86); // 上下两边：带一点回弹
  let raf = 0, last = 0, clock = 0;
  let geo = null;           // 起点几何（相对卡片）：亮底外扩 5px 的矩形 { x0,y0,x1,y1, r0, c, fromBottom, fromRight }
  let canMorph = false;
  let rows = [];            // 参与逐行出现的菜单行（离亮底近的在前）
  let rowsUp = true;

  function cardBox() {
    if (!cardEl) return null;
    // offset* 不含 transform，根是 fixed inset:0，所以就是视口坐标
    return { left: cardEl.offsetLeft, top: cardEl.offsetTop, width: cardEl.offsetWidth, height: cardEl.offsetHeight };
  }
  function radiusPx(el) {
    try {
      const s = getComputedStyle(el).borderTopLeftRadius;
      return s.endsWith('%') ? (parseFloat(s) / 100) * el.offsetWidth : parseFloat(s) || 0;
    } catch { return 0; }
  }
  function measure() {
    const el = pillEl;
    if (!el?.isConnected) return null;
    const a = el.getBoundingClientRect(), c = cardBox();
    if (!a.width || !a.height || !c || !c.width || !c.height) return null;
    const x0 = Math.max(0, Math.min(c.width, a.left - O - c.left));
    const x1 = Math.max(0, Math.min(c.width, a.right + O - c.left));
    const y0 = Math.max(0, Math.min(c.height, a.top - O - c.top));
    const y1 = Math.max(0, Math.min(c.height, a.bottom + O - c.top));
    if (x1 - x0 < 4 || y1 - y0 < 4) return null;
    const r0 = Math.min(Math.min(radiusPx(el), a.width / 2, a.height / 2) + O, (x1 - x0) / 2, (y1 - y0) / 2);
    return { x0, y0, x1, y1, r0, c, fromBottom: (y0 + y1) / 2 > c.height / 2, fromRight: (x0 + x1) / 2 > c.width / 2 };
  }

  // 卡片四角的终点圆角
  let rEnd = [13, 13, 13, 13];
  function endRadii() {
    if (!cardEl) return [13, 13, 13, 13];
    try {
      const cs = getComputedStyle(cardEl);
      return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) => parseFloat(v) || 0);
    } catch { return [13, 13, 13, 13]; }
  }

  // —— 效果通道：透明度 / 颜色按时间补间（用弹簧进度当时钟会被快起步压成一瞬）；换方向时从当前值重新起算 ——
  const lin = (x) => x;
  const lift = (x) => Math.pow(standard(x), 1.6);     // 阴影后段才浮起，发丝外圈最后出现
  const chan = (v) => ({ v, from: v, to: v, t0: 0, delay: 0, dur: 1, ease: lin });
  const FX = { skin: chan(1), shadow: chan(0), body: chan(1) };
  function aim(ch, to, delay, dur, ease = standard) {
    ch.from = ch.v; ch.to = to; ch.t0 = clock; ch.delay = delay; ch.dur = dur; ch.ease = ease;
  }
  function tickFx() {
    let busy = false;
    for (const k in FX) {
      const ch = FX[k];
      const p = clamp01((clock - ch.t0 - ch.delay) / ch.dur);
      ch.v = ch.from + (ch.to - ch.from) * ch.ease(p);
      if (p < 1) busy = true;
    }
    return busy;
  }
  // 菜单行：70ms 起，离亮底最近的一行先出，每行间隔 16ms、200ms 走完，从亮底那一侧移入 6px
  const ROW_T0 = 70, ROW_GAP = 16, ROW_DUR = 200, ROW_MAX = 10;
  const rowsDone = () => clock >= ROW_T0 + Math.min(rows.length, ROW_MAX) * ROW_GAP + ROW_DUR;

  const px = (n) => n.toFixed(2) + 'px';
  function paint() {
    if (!geo || !cardEl) return;
    const c = cardBox();
    if (!c) return;
    const ex = SX.x, ey = SY.x;
    // 卡片尺寸途中可能变（额度数据到了、下半段长高）：起点跟着离亮底近的那条边走
    const W = c.width, H = c.height;
    const fx0 = geo.fromRight ? W - (geo.c.width - geo.x0) : geo.x0;
    const fx1 = geo.fromRight ? W - (geo.c.width - geo.x1) : geo.x1;
    const fy0 = geo.fromBottom ? H - (geo.c.height - geo.y0) : geo.y0;
    const fy1 = geo.fromBottom ? H - (geo.c.height - geo.y1) : geo.y1;
    const il = lerp(fx0, 0, ex), ir = lerp(W - fx1, 0, ex), it = lerp(fy0, 0, ey), ib = lerp(H - fy1, 0, ey);
    const w = Math.max(0, W - il - ir), h = Math.max(0, H - it - ib), half = Math.min(w, h) / 2;
    // 圆角：起形圆角走到卡片圆角；任何一帧都不低于 8（形状小到放不下就是胶囊 / 圆），也不超过短边一半
    const k = clamp01(ey);
    const rr = rEnd.map((r) => px(Math.max(Math.min(8, half), Math.min(lerp(geo.r0, r, k), half)))).join(' ');
    const z = (v) => px(Math.max(0, v));
    cardEl.style.clipPath = `inset(${z(it)} ${z(ir)} ${z(ib)} ${z(il)} round ${rr})`;
    for (const el of [surfEl, shadowEl]) {
      if (!el) continue;
      el.style.left = px(c.left + il); el.style.top = px(c.top + it);
      el.style.width = px(w); el.style.height = px(h);
      el.style.borderRadius = rr;
    }
    if (surfEl) surfEl.style.background = `color-mix(in srgb, ${skin} ${(FX.skin.v * 100).toFixed(1)}%, var(--ag-pop-bg))`;
    if (shadowEl) shadowEl.style.opacity = FX.shadow.v.toFixed(3);
    const bv = FX.body.v, dir = rowsUp ? 1 : -1;
    rows.forEach((el, i) => {
      const raw = emphDecel(clamp01((clock - ROW_T0 - Math.min(i, ROW_MAX) * ROW_GAP) / ROW_DUR));
      el.style.opacity = (raw * bv).toFixed(3);
      el.style.transform = raw < 1 ? `translateY(${px(dir * (1 - raw) * 6)})` : '';
    });
  }

  function clearMorphStyles() {
    if (cardEl) cardEl.style.clipPath = '';
    for (const el of rows) { el.style.opacity = ''; el.style.transform = ''; }
  }

  function loop(ts) {
    const dt = last ? (ts - last) / 1000 : 1 / 60;
    last = ts;
    clock += Math.min(dt, 1 / 30) * 1000;
    stepAll([SX, SY], dt);
    const fxBusy = tickFx();
    paint();
    if (SX.settled(0.002) && SY.settled(0.002) && !fxBusy && (closing || rowsDone())) {
      raf = 0; last = 0;
      SX.jump(SX.target); SY.jump(SY.target);
      paint();
      if (closing) { finalClose(); return; }
      morphing = false;
      clearMorphStyles();
      return;
    }
    raf = requestAnimationFrame(loop);
  }
  function run() { if (!raf) { last = 0; raf = requestAnimationFrame(loop); } }

  function collectRows() {
    const list = scrollEl ? Array.from(scrollEl.children) : [];
    rowsUp = !!placement?.up;
    rows = rowsUp ? list.reverse() : list;
  }

  // 卡片挂上后、首帧绘制之前起算（onMount 在 DOM 就位后、浏览器绘制前跑），第一帧就是亮底外扩 5px 的形状
  onMount(() => {
    if (placement?.wrap) makePill();
    canMorph = morphCapable && !!placement?.wrap;
    if (canMorph && cardEl) geo = measure();
    if (!canMorph || !geo) { canMorph = false; morphing = false; morphed = false; return; }
    rEnd = endRadii();
    collectRows();
    clock = 0;
    SX.tune(520, 1).jump(0).to(1);
    SY.tune(380, 0.86).jump(0).to(1);
    FX.skin.v = 1; FX.shadow.v = 0; FX.body.v = 1;
    aim(FX.skin, 0, 40, 220);
    aim(FX.shadow, 1, 20, 300, lift);
    tickFx();
    paint();
    run();
  });
  onDestroy(() => { if (raf) cancelAnimationFrame(raf); raf = 0; });

  function finalClose() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    onClose?.();
  }

  /** 关闭（带收回亮底的动效）；父组件选完项也调它，而不是直接把弹层摘掉 */
  export function close() {
    if (closing) return;
    // 手机抽屉：顺着往下滑走再摘掉（CSS agy-pop-down），不再瞬间消失
    if (narrow && !canMorph && !dragging && !reducedMotion()) {
      closing = true;
      setTimeout(finalClose, 200);
      return;
    }
    if (!canMorph || !geo || !cardEl || reducedMotion() || dragging) { finalClose(); return; }
    // 锚点没了（输入框被换掉）就别往回缩了
    if (!pillEl?.isConnected) { finalClose(); return; }
    closing = true;
    // 选项刚改了配置：等这一轮 DOM 更新落地（芯片换成新名字、宽度变了）再量、再克隆
    tick().then(() => {
      if (!cardEl) return;
      if (!pillEl?.isConnected) { finalClose(); return; }
      geomTick++;
      makePill();
      const g2 = measure();
      if (g2) geo = g2;
      rEnd = endRadii();
      if (!morphing) collectRows();
      morphing = true;
      SX.tune(700, 1).to(0);
      SY.tune(640, 1).to(0);
      aim(FX.body, 0, 0, 90, lin);
      aim(FX.skin, 1, 40, 170);
      aim(FX.shadow, 0, 30, 200);
      paint();
      run();
    });
  }

  function menuRows() {
    if (!bodyEl) return [];
    return Array.from(bodyEl.querySelectorAll('button.agy-menu-row:not(:disabled)'));
  }

  function syncKbHighlight(nextIdx) {
    const list = menuRows();
    if (!list.length) return;
    const idx = ((nextIdx % list.length) + list.length) % list.length;
    kbIdx = idx;
    list.forEach((btn, i) => btn.classList.toggle('kb', i === idx));
    list[idx]?.scrollIntoView?.({ block: 'nearest' });
  }

  function onKey(ev) {
    if (closing || locked) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const list = menuRows();
      if (!list.length) return;
      ev.preventDefault();
      const base = kbIdx < 0 ? list.findIndex((b) => b.classList.contains('cur')) : kbIdx;
      const step = ev.key === 'ArrowDown' ? 1 : -1;
      syncKbHighlight(base < 0 ? (step > 0 ? 0 : list.length - 1) : base + step);
      return;
    }
    if (ev.key === 'Enter' && kbIdx >= 0) {
      const list = menuRows();
      if (list[kbIdx]) {
        ev.preventDefault();
        list[kbIdx].click();
      }
    }
  }

  function onSheetTouchStart(ev) {
    if (!narrow || morphing || locked || ev.touches.length !== 1) { touchStartY = null; return; }
    if (scrollEl && scrollEl.scrollTop > 2 && !ev.target?.closest?.('.pop-grab, .pop-head')) {
      touchStartY = null;
      return;
    }
    touchStartY = ev.touches[0].clientY;
    dragging = false;
  }

  function onSheetTouchMove(ev) {
    if (locked || touchStartY === null || ev.touches.length !== 1) return;
    const dy = ev.touches[0].clientY - touchStartY;
    if (dy > 6) {
      dragging = true;
      dragY = Math.round(dy * 0.88);
    } else if (dragging) {
      dragY = 0;
    }
  }

  function onSheetTouchEnd() {
    if (touchStartY === null) return;
    touchStartY = null;
    const shouldClose = dragY > 76;
    dragging = false;
    // 下滑关闭：顺着手势滑走就好，不再缩回锚点
    if (shouldClose) { finalClose(); return; }
    dragY = 0;
  }
</script>

<svelte:window
  onresize={() => { innerW = window.innerWidth; innerH = window.innerHeight; }}
  onkeydown={onKey}
/>

<div class="agy-pop-root" class:sheet={narrow} class:dialog={!placement && !narrow} class:closing class:morph={morphing} class:morphed>
  <!-- 遮罩只认「在它身上按下」的那次点击：仪表的长按语音手势在抬手时就打开面板，紧跟着的合成 click
       落点处抽屉还在往上滑、命中的是遮罩，原先会把刚开的面板立刻关掉（手机上开了又缩回）。键盘 click 的 detail 为 0，照常放行 -->
  <button
    type="button"
    class="agy-pop-scrim"
    aria-label={t('关闭')}
    onpointerdown={() => { scrimArmed = true; }}
    onclick={(e) => { const ok = scrimArmed || e.detail === 0; scrimArmed = false; if (ok) close(); }}
  ></button>
  {#if morphCapable}
    <div class="agy-pop-shadow" bind:this={shadowEl} aria-hidden="true"></div>
    <div class="agy-pop-surf" bind:this={surfEl} aria-hidden="true"></div>
  {/if}
  <div
    bind:this={cardEl}
    class="agy-pop-card"
    class:dragging
    class:wrap={placement?.wrap}
    role="dialog"
    aria-modal="true"
    aria-label={title}
    style:left={placement ? placement.left + 'px' : null}
    style:width={placement ? placement.width + 'px' : (!narrow ? Math.min(width, innerW - 32) + 'px' : null)}
    style:bottom={placement && placement.bottom !== undefined ? placement.bottom + 'px' : null}
    style:top={placement && placement.top !== undefined ? placement.top + 'px' : null}
    style:max-height={placement ? placement.maxH + 'px' : null}
    style:transform={narrow && dragY > 0 ? `translateY(${dragY}px)` : null}
    ontouchstart={onSheetTouchStart}
    ontouchmove={onSheetTouchMove}
    ontouchend={onSheetTouchEnd}
    ontouchcancel={onSheetTouchEnd}
  >
    {#if placement?.wrap && !placement.up}<div class="pop-foot" style:height={placement.foot + 'px'}></div>{/if}
    <div class="pop-content" bind:this={bodyEl}>
      {#if narrow}<div class="pop-grab" aria-hidden="true"></div>{/if}
      {#if title && (narrow || !placement)}
        <div class="pop-head">
          <span>{title}</span>
          <!-- 抽屉有拖拽把手（下滑 / 点遮罩 / 返回键都能关），不再放关闭键；居中对话框才有 -->
          {#if !narrow}
            <button type="button" class="pop-x" onclick={close} aria-label={t('关闭')}>
              <span class="msr4">close</span>
            </button>
          {/if}
        </div>
      {/if}
      <div class="pop-body" bind:this={scrollEl}>
        {@render children?.()}
      </div>
    </div>
    {#if placement?.wrap && placement.up}<div class="pop-foot" style:height={placement.foot + 'px'}></div>{/if}
    {#if placement?.wrap}
      <!-- 亮底的克隆：卡片的底座，原地不动；点它和点遮罩一样收起 -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="pop-pill"
        bind:this={pillBoxEl}
        aria-hidden="true"
        style:left={placement.pillX + 'px'}
        style:top={placement.up ? null : O + 'px'}
        style:bottom={placement.up ? O + 'px' : null}
        style:width={placement.pillW + 'px'}
        style:height={placement.pillH + 'px'}
        onclick={close}
      ></div>
    {/if}
  </div>
</div>

<style>
  .agy-pop-root {
    position: fixed;
    inset: 0;
    z-index: 70;
  }
  .agy-pop-root.closing { pointer-events: none; }
  .agy-pop-scrim {
    position: absolute;
    inset: 0;
    background: transparent;
  }
  .sheet .agy-pop-scrim,
  .dialog .agy-pop-scrim {
    background: var(--ag-scrim);
    animation: agy-pop-fade var(--ag-dur-quick) var(--ag-ease-fade) both;
  }
  .sheet.closing .agy-pop-scrim {
    animation: agy-pop-unfade 0.24s cubic-bezier(0.3, 0, 0.8, 0.15) both;
  }
  /* 手机抽屉不压灰（维护者 11-19：灰色块看着乱）；遮罩只留透明的点外关闭，抽屉靠向上的阴影浮起来 */
  .sheet .agy-pop-scrim { background: transparent; animation: none; }

  .agy-pop-card {
    position: absolute;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-radius: 13px;
    background: var(--ag-pop-bg);
    box-shadow: var(--ag-elev-shadow);
    color: var(--ag-on);
    overflow: hidden;
    animation: agy-pop-in var(--ag-dur-quick) var(--ag-ease-decel) both;
  }
  /* 变形途中：底色与阴影交给外面两块按帧摆放的底面（clip-path 会把卡片自己的阴影一起裁掉），卡片只负责裁内容 */
  .morph .agy-pop-card {
    animation: none;
    box-shadow: none;
    background: transparent;
  }
  .agy-pop-shadow,
  .agy-pop-surf {
    position: absolute;
    pointer-events: none;
  }
  .agy-pop-shadow { box-shadow: var(--ag-elev-shadow); }
  .agy-pop-surf { background: var(--ag-pop-bg); }
  .agy-pop-root:not(.morph) .agy-pop-shadow,
  .agy-pop-root:not(.morph) .agy-pop-surf { display: none; }
  .pop-content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .pop-foot { flex: none; }
  .pop-pill {
    position: absolute;
    z-index: 3;
    cursor: pointer;
  }
  .pop-pill > :global(*) { pointer-events: none; }
  .agy-pop-card.dragging {
    animation: none;
    transition: none;
  }
  .dialog .agy-pop-card {
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    max-height: min(640px, 80vh);
    animation: agy-pop-fade var(--ag-dur-quick) var(--ag-ease-fade) both;
  }
  .sheet .agy-pop-card {
    left: 0;
    right: 0;
    bottom: 0;
    max-height: 82vh;
    border-radius: 28px 28px 0 0;
    padding-bottom: var(--sab, 0px);
    box-shadow: 0 -10px 36px -10px rgba(0, 0, 0, 0.28), var(--ag-elev-shadow);
    animation: agy-pop-up var(--ag-dur-base) var(--ag-ease-decel) both;
  }
  .sheet.closing .agy-pop-card { animation: agy-pop-down 0.2s cubic-bezier(0.3, 0, 0.8, 0.15) both; }
  .agy-pop-root.morphed .agy-pop-card { animation: none; }
  @keyframes agy-pop-in { from { opacity: 0; transform: translateY(4px) scale(0.985); } }
  @keyframes agy-pop-fade { from { opacity: 0; } }
  @keyframes agy-pop-unfade { to { opacity: 0; } }
  /* 起点 / 终点比卡片高度再低 48px：只到 100% 时第一帧（和收起最后一帧）卡片还在屏幕外，向上的投影却在底边露出一条灰带
     （速度档样稿检测判成「闪一下」，12-12）；再低 48px 投影也藏在屏幕外 */
  @keyframes agy-pop-up { from { transform: translateY(calc(100% + 48px)); } }
  @keyframes agy-pop-down { to { transform: translateY(calc(100% + 48px)); } }

  /* Material 3 拖拽把手：32×4、on-surface-variant 四成 */
  .pop-grab {
    width: 32px;
    height: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--ag-on-dim) 40%, transparent);
    margin: 14px auto 4px;
    flex: none;
  }
  .sheet .pop-head { padding: 10px 22px 8px; min-height: 30px; }
  .pop-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 10px 6px 16px;
    font-size: 14.5px;
    font-weight: 550;
  }
  .pop-x {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ag-on-dim);
  }
  .pop-x:hover { background: var(--ag-hover); color: var(--ag-on); }
  .pop-x .msr4 { font-size: 18px; }

  .pop-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 5px;
  }
  @supports not (selector(::-webkit-scrollbar)) {
    .pop-body {
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
    }
    .pop-body:hover {
      scrollbar-color: var(--ag-sb-thumb) transparent;
    }
  }
</style>
