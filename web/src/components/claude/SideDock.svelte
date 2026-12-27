<script>
  // Claude 侧栏：入口行滚到标题行底下时，它的图标沿自己那一行滑到座位下方、拐个弯升进标题行；滚回来沿原路落回行里。座位有两种：
  //   · 标题行里（字标与侧栏开关之间）——坐得下三枚就用这种；
  //   · 架子：字标下面另起的一排——标题行坐不下时（折叠屏展开、侧栏拉窄）四枚全收到这里。架子就是列表最顶上
  //     那一行的位置：头一行的图标原地不动，后面的行升到这里时图标滑到右边的空位。
  // 座位、路线、节奏的算法在 lib/claudePage/sideDock.js，这里只管量和画。
  //
  // 这一层盖在整个侧栏上（不吃指针），每枚图标是一颗独立的按钮：没放手时不显示（行里那枚照常在），一放手行里那枚就隐身、
  // 换这一枚接着走——两枚画的是同一个图标、同一个位置、同样的浓淡，看上去是一个东西。
  // 位置、浓淡、名字的擦除、架子底板全由同一个 rAF 循环写，都停下就不再跑；分给几处驱动的话主线程一忙就会撕开。
  //
  // 用法：放在侧栏根（定位元素）里，和 .brand / .d-mid 做兄弟（列表的滚动容器是 .d-body）。行要带 data-dock="<键>"，
  // 行里的图标格是 .d-lead、名字是 .d-lab；行自己读两个自定义属性：--dk-icon（图标格不透明度）、--dk-lab（名字不透明度）。
  // 要用架子，滚动容器里还得放一块 .dk-shelf（吸顶的底板，盖住从架子底下滚过去的行）：这里写它的不透明度和
  // 吃不吃指针，高度写在滚动容器的 --dk-shelf-h 上（顶上那条渐隐带也读它，挪到架子下面）。没有这块就只用标题行。
  // 用架子时这一层自己也搬进滚动容器（吸顶、不占位）：架子占的是列表最顶上那一行，手指按在图标上往下拖、
  // 滚轮停在图标上，都得照样能滚列表——留在外面的话图标那几块就成了滚不动的死区。标题行座位在滚动容器的
  // 裁切范围之外，所以那种时候还得待在外面。
  import SideNavIcon from './SideNavIcon.svelte';
  import { seatPlan, needShelf, shelfPlan, turnPoint, launchAt, releaseAt, mouthY, MOUTH, passUnder, inkAt, tripMs, springStep, clamp01 } from '../../lib/claudePage/sideDock.js';

  // items：[{ k, label, kbd?, run, disabled? }]，按行的先后
  let { items = [] } = $props();
  let layer = $state();
  let home = null;       // 这一层原本挂在哪（侧栏根）：搬进滚动容器以后还得认得回来的路

  const WM_GAP = 19;     // 图标钮外框到字标右缘至少留这么多
  const SHELF_PAD = 3;   // 架子底板比图标钮的下缘多出这么多
  const SHELF_EDGE = 8;  // 架子上的钮离侧栏右缘至少这么多
  const FEATHER = 18;    // 名字被擦掉的那条边有多软
  const T_IN = 460, T_OUT = 380;     // 收上去 / 放回去走满全程的用时（毫秒；路短的按 tripMs 缩短）
  const GAP_IN = 64, GAP_OUT = 16;   // 前后两枚隔多久。收上去走同一条道要拉开，放回去各奔各的行、几乎一起走
  const GAP_SHELF = 1.4;             // 架子上几枚挤在短短一段路里，隔得再开一点
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  // 沿 offsetParent 链把 el 的左上角换算到 root 的坐标（排版坐标：不受滚动、缩放、转场变换影响）
  function offsetTo(el, root) {
    let x = 0, y = 0;
    for (let n = el; n && n !== root; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    return { x, y };
  }

  $effect(() => {
    if (layer) home ??= layer.parentElement;
    const host = home;
    const list = items;   // 入口有增减就重排
    if (!host) return;
    const brand = host.querySelector('.brand');
    const scroller = host.querySelector('.d-body');
    const inner = scroller?.querySelector('.d-in') || scroller;
    const shelf = scroller?.querySelector('.dk-shelf');
    if (!brand || !scroller) return;
    const cells = [...layer.querySelectorAll('.dk')].map((el) => ({ el, k: el.dataset.k, row: null, lead: null, lab: null,
      cx: null, x0: 0, iconY: 0, st0: 0, still: false, labA: 0, labB: 0, p: 0, v: 0, target: 0, seated: false, drawn: false }));
    let seatY = 0, edge = 0, org = { x: 0, y: 0 }, head = null, shelfO = -1;
    let raf = 0, last = -1, lastSt = 0, launched = -1e9, first = true;

    // 这一层待在哪：用架子时在滚动容器里（吸顶），否则在侧栏根上。org = 它的原点在侧栏坐标里的位置
    function dwell(onShelf) {
      const want = onShelf ? scroller : host;
      if (layer.parentElement !== want) { if (onShelf) scroller.prepend(layer); else host.append(layer); }
      layer.classList.toggle('in', onShelf);
      org = onShelf ? offsetTo(scroller, host) : { x: 0, y: 0 };
    }

    function measure() {
      const cs = getComputedStyle(layer);
      const size = parseFloat(cs.getPropertyValue('--dk-size')) || 28, pitch = parseFloat(cs.getPropertyValue('--dk-pitch')) || 30;
      const reserve = parseFloat(getComputedStyle(host).getPropertyValue('--dock-reserve')) || 9;
      const bcs = getComputedStyle(brand), pt = parseFloat(bcs.paddingTop) || 0, pb = parseFloat(bcs.paddingBottom) || 0;
      const headH = brand.offsetHeight, wm = brand.firstElementChild;
      const left = (wm ? offsetTo(wm, host).x + wm.offsetWidth : 0) + WM_GAP, right = host.clientWidth - reserve;
      let rowC = 16.6;
      for (const c of cells) {
        c.row = scroller.querySelector(`[data-dock="${c.k}"]`);
        c.lead = c.row?.querySelector('.d-lead') || null;
        c.lab = c.row?.querySelector('.d-lab') || null;
        if (!c.row || !c.lead) { c.row = null; continue; }
        const lp = offsetTo(c.lead, host), rp = offsetTo(c.row, host);
        rowC = lp.y - rp.y + c.lead.offsetHeight / 2;
        c.x0 = lp.x + c.lead.offsetWidth / 2;
        c.iconY = rp.y + rowC;   // 列表没滚时这一行图标中心的 y
        if (c.lab) { c.labA = offsetTo(c.lab, host).x; c.labB = c.labA + c.lab.offsetWidth; }
      }
      const rows = cells.filter((c) => c.row), keys = rows.map((c) => c.k);
      let seats = seatPlan(keys, { left, right, size, pitch });
      const onShelf = !!shelf && rows.length > 0 && needShelf(keys, seats);
      // 架子上的钮不能比行高：它在滚动容器里，高出去的那一点会被容器上沿裁掉（触屏的钮 36、行 33）
      const btnH = onShelf ? Math.min(size, rowC * 2) : size;
      const shelfH = onShelf ? rowC + btnH / 2 + SHELF_PAD : 0;
      if (onShelf) seats = shelfPlan(keys, { x0: rows[0].x0, right: host.clientWidth - SHELF_EDGE, size, pitch });
      seatY = onShelf ? headH + rowC : pt + (headH - pt - pb) / 2;
      edge = headH + shelfH;
      for (const c of cells) {
        const had = c.cx != null;
        c.cx = c.row ? seats[c.k] ?? null : null; c.el.dataset.edge = '';
        c.still = c.cx != null && Math.abs(c.cx - c.x0) < 1;
        c.st0 = launchAt(c.iconY, edge, c.still);
        if (first || !had || c.cx == null) { c.p = c.target = c.cx != null && scroller.scrollTop > c.st0 ? 1 : 0; c.v = 0; }   // 新来的座位不补演
      }
      const seated = cells.filter((c) => c.cx != null);
      // 说明签别伸出侧栏：标题行里最右两枚靠右对齐，架子上最左两枚靠左对齐
      (onShelf ? seated.slice(0, 2) : seated.slice(-2)).forEach((c) => { c.el.dataset.edge = onShelf ? 'l' : 'r'; });
      head = onShelf ? seated[0] || null : null;
      if (onShelf) layer.style.setProperty('--dk-h', btnH.toFixed(1) + 'px'); else layer.style.removeProperty('--dk-h');
      scroller.style.setProperty('--dk-shelf-h', shelfH.toFixed(1) + 'px');
      dwell(onShelf);
      if (first) { first = false; lastSt = scroller.scrollTop; }
      kick();
    }

    // 谁该走：滚过放手点就去座位，滚回来就回行里。一次放一枚，隔一小会儿再放下一枚（去：上面的先走；回：路最长的先走，外弧在前）
    function decide(now, st) {
      let next = null;
      for (const c of cells) {
        if (c.cx == null) continue;
        const want = st <= 0.25 ? 0 : st > c.st0 ? 1 : st < releaseAt(c.st0) ? 0 : c.target;
        if (want === c.target) continue;
        if (!next || (!want && !next.want) || (!want && next.want)) next = { c, want };   // 回去的优先，且取最后一枚
      }
      if (!next) return false;
      if (now - launched >= (next.want ? GAP_IN * (head ? GAP_SHELF : 1) : GAP_OUT) || next.c.still) {
        next.c.target = next.want;
        if (!next.c.still) launched = now;   // 原地换手的那枚不上路，不占后一枚的间隔
      }
      return true;
    }

    // 名字：图标从它上面走过去，走到哪擦到哪（软边），回来时原样露出来。路短的（架子）按进度补足，走完一半多一点就擦净
    function wipe(c, x) {
      if (!c.lab || c.still) return;
      if (c.p <= 0) { c.lab.style.removeProperty('mask-image'); c.lab.style.removeProperty('-webkit-mask-image'); return; }
      const e = Math.max(x + 10 + FEATHER * 0.7 * clamp01((x - c.x0) / 14), c.x0 + (c.labB + FEATHER - c.x0) * clamp01(c.p / 0.6)) - c.labA;
      const m = `linear-gradient(90deg, transparent ${(e - FEATHER).toFixed(1)}px, #000 ${e.toFixed(1)}px)`;
      c.lab.style.setProperty('mask-image', m); c.lab.style.setProperty('-webkit-mask-image', m);
    }

    function paint(st) {
      const ahead = [];
      for (const c of cells) {
        const fly = c.cx != null && !!c.row && (c.p > 0 || c.target > 0);
        if (!fly) {
          if (c.drawn) {
            c.drawn = false; c.el.classList.remove('fly');
            if (c.row) { c.row.style.setProperty('--dk-icon', '1'); c.row.style.setProperty('--dk-lab', '1'); wipe(c, c.x0); }
          }
        } else {
          const live = c.iconY - st;
          let at;
          if (c.still) at = { x: c.cx, y: Math.max(seatY, live) };
          else at = passUnder(turnPoint(c.p, { x0: c.x0, y0: mouthY(live, edge), cx: c.cx, cy: seatY }), ahead);
          if (!c.still) ahead.push(at);
          c.el.style.transform = `translate(${(at.x - org.x).toFixed(2)}px, ${(at.y - org.y).toFixed(2)}px)`;
          c.el.style.opacity = c.still ? '1' : inkAt(at.x - c.x0, live, edge, st).toFixed(3);
          if (!c.drawn) { c.drawn = true; c.el.classList.add('fly'); c.row.style.setProperty('--dk-icon', '0'); }
          c.row.style.setProperty('--dk-lab', (1 - clamp01(c.p / 0.3)).toFixed(3));
          wipe(c, at.x);
        }
        // 坐稳了才能点、才进 Tab 顺序
        const seated = fly && c.target === 1 && c.p > 0.97;
        if (seated !== c.seated) { c.seated = seated; c.el.classList.toggle('seated', seated); c.el.tabIndex = seated ? 0 : -1; }
      }
      // 架子的底板：头一枚换手的同时垫上来（之后滚进架子的行都压在它下面）；垫实了才拦指针
      if (shelf) {
        const o = head ? +clamp01(head.p / 0.2).toFixed(3) : 0;
        if (o !== shelfO) { shelfO = o; shelf.style.opacity = String(o); shelf.style.pointerEvents = o > 0.5 ? 'auto' : 'none'; }
      }
    }

    function step(now) {
      raf = 0;
      const dt = last < 0 ? 1000 / 60 : Math.min(100, Math.max(0, now - last));
      last = now;
      const st = scroller.scrollTop;
      const moved = st !== lastSt;
      lastSt = st;
      let busy = decide(now, st) || moved;
      for (const c of cells) {
        if (c.cx == null || (c.p === c.target && !c.v)) continue;
        if (calm.matches) { c.p = c.target; c.v = 0; } else springStep(c, c.target, dt / 1000, tripMs(c.target ? T_IN : T_OUT, c.cx - c.x0, edge + MOUTH - seatY));
        busy = true;
      }
      paint(st);
      if (busy) raf = requestAnimationFrame(step); else last = -1;
    }
    function kick() { if (!raf) raf = requestAnimationFrame(step); }

    const ro = new ResizeObserver(measure);
    ro.observe(host); ro.observe(inner);
    scroller.addEventListener('scroll', kick, { passive: true });
    measure();
    paint(scroller.scrollTop);
    void list;
    return () => {
      ro.disconnect(); scroller.removeEventListener('scroll', kick);
      if (raf) cancelAnimationFrame(raf);
      for (const c of cells) {
        c.el.classList.remove('fly', 'seated'); c.el.tabIndex = -1;   // 重排时按钮还是这几颗，不清掉会留一枚悬在上面
        if (!c.row) continue;
        c.row.style.removeProperty('--dk-icon'); c.row.style.removeProperty('--dk-lab');
        c.lab?.style.removeProperty('mask-image'); c.lab?.style.removeProperty('-webkit-mask-image');
      }
      scroller.style.removeProperty('--dk-shelf-h');
      if (shelf) { shelf.style.removeProperty('opacity'); shelf.style.removeProperty('pointer-events'); }
    };
  });
</script>

<div class="sdk" bind:this={layer}>
  {#each items as it (it.k)}
    <button class="dk cni-host" data-k={it.k} data-tip={it.kbd ? `${it.label}　${it.kbd}` : it.label} aria-label={it.label}
      tabindex="-1" disabled={!!it.disabled} onclick={it.run}><SideNavIcon name={it.k} /></button>
  {/each}
</div>

<style>
  .sdk { position: absolute; inset: 0; pointer-events: none; z-index: 4; --dk-size: 28px; --dk-pitch: 30px; }
  /* 用架子时搬进了滚动容器：吸顶、不占位（in 是脚本运行时挂的类） */
  .sdk:global(.in) { position: sticky; inset: auto; top: 0; height: 0; }
  @media (pointer: coarse) { .sdk { --dk-size: 36px; --dk-pitch: 40px; } }
  /* 每枚钮的原点在自己的中心：脚本写的 translate 就是中心点的位置 */
  .dk { position: absolute; left: 0; top: 0; width: var(--dk-size); height: var(--dk-h, var(--dk-size));
    margin: calc(var(--dk-h, var(--dk-size)) / -2) 0 0 calc(var(--dk-size) / -2); border-radius: 8px;
    display: grid; place-items: center; color: var(--serif); visibility: hidden;
    transition: background-color .12s ease, color .12s ease; -webkit-tap-highlight-color: transparent; }
  /* fly / seated 是脚本运行时挂的类：要写 :global，否则被编译器当成没用到的剪掉 */
  .dk:global(.fly) { visibility: visible; will-change: transform, opacity; }
  .dk:global(.seated) { pointer-events: auto; will-change: auto; }
  .dk:disabled { color: var(--muted); }
  .dk:global(.seated):not(:disabled):active { background: var(--hover-strong); color: var(--text); }
  @media (hover: hover) {
    .dk:global(.seated):not(:disabled):hover { background: var(--hover); color: var(--text); }
  }
  /* 桌面壳：标题行整行是窗口拖拽区，坐进去的钮要挖出来才点得到 */
  :global(html[data-wco="1"]) .dk:global(.seated) { -webkit-app-region: no-drag; }

  /* 悬停说明（名字 + 快捷键）：停 0.35 秒才出，移开马上收。只给鼠标 */
  @media (hover: hover) {
    .dk::after { content: attr(data-tip); position: absolute; left: 50%; top: calc(100% + 6px); translate: -50% -3px;
      padding: 4px 8px; border-radius: 6px; white-space: nowrap; background: var(--q-card); color: var(--text);
      box-shadow: var(--q-shadow); font-size: 12px; line-height: 16px; opacity: 0; pointer-events: none;
      transition: opacity .1s ease, translate .1s ease; }
    .dk:global(.seated):hover::after, .dk:global(.seated):focus-visible::after { opacity: 1; translate: -50% 0;
      transition: opacity .12s ease .35s, translate .16s cubic-bezier(.165, .84, .44, 1) .35s; }
    .dk:global([data-edge="r"])::after { left: auto; right: -2px; translate: 0 -3px; }
    .dk:global(.seated[data-edge="r"]):hover::after, .dk:global(.seated[data-edge="r"]):focus-visible::after { translate: 0 0; }
    .dk:global([data-edge="l"])::after { left: -2px; translate: 0 -3px; }
    .dk:global(.seated[data-edge="l"]):hover::after, .dk:global(.seated[data-edge="l"]):focus-visible::after { translate: 0 0; }
  }
</style>
