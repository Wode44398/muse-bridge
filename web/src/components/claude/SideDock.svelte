<script module>
  // 浏览器能不能把图标的位置挂到列表的滚动上、在合成线程里算（滚动驱动动画 + 让兄弟元素引用列表的时间线）。
  // 能：图标和列表同一帧动。不能：退回脚本逐帧写——脚本读到的滚动量比合成线程画出来的晚一帧，手指甩得快时图标会落后自己那一行一截。
  const SDA = typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('animation-timeline: --a')
    && CSS.supports('timeline-scope: --a') && CSS.supports('animation-range: 0px 1px');
  let seq = 0;
</script>

<script>
  // Claude 侧栏：入口行滚到标题行底下时，它的图标留在上面、停进座位，滚回来原路放回。座位有两种：
  //   · 标题行里（字标与侧栏开关之间）——坐得下三枚就用这种；
  //   · 架子：字标下面另起的一排——标题行坐不下时（折叠屏展开、侧栏拉窄）四枚全收到这里。架子就是列表最顶上
  //     那一行的位置：头一行的图标原地不动，后面的行升到这里时图标滑到右边的空位。
  // 座位与路线的算法在 lib/claudePage/sideDock.js，这里只管量和画。
  //
  // 这一层盖在整个侧栏上（不吃指针），每枚图标是一颗独立的按钮：没起步时不显示（行里那枚照常在），
  // 一起步行里那枚就隐身、换这一枚接着走——两枚画的是同一个图标、同一个位置，看上去是一个东西。
  // 位置只是滚动量的函数（不追赶、不缓冲，见 sideDock.js 开头）。怎么画：
  //   · 支持滚动驱动动画时（SDA），量完一次就把整条路线写成挂在列表滚动上的动画——图标的位置和隐身、行里
  //     图标与名字的隐身、架子底板垫上来，全由浏览器在画列表的同一帧里算；脚本只在滚动时更新「能不能点」。
  //   · 不支持时脚本逐帧（rAF）写 transform 和行上的两个自定义属性。
  //
  // 用法：放在侧栏根（定位元素）里，和 .brand / .d-mid 做兄弟（列表的滚动容器是 .d-body）。行要带 data-dock="<键>"，
  // 行里的图标格是 .d-lead、名字是 .d-lab；行自己读两个自定义属性：--dk-icon（图标格不透明度）、--dk-lab（名字不透明度，
  // SDA 时只剩悬停才露的快捷键在读它）。
  // 要用架子，滚动容器里还得放一块 .dk-shelf（吸顶的底板，盖住从架子底下滚过去的行）：这里写它的不透明度和
  // 吃不吃指针，高度写在滚动容器的 --dk-shelf-h 上（顶上那条渐隐带也读它，挪到架子下面）。没有这块就只用标题行。
  // 用架子时这一层自己也搬进滚动容器（吸顶、不占位）：架子占的是列表最顶上那一行，手指按在图标上往下拖、
  // 滚轮停在图标上，都得照样能滚列表——留在外面的话图标那几块就成了滚不动的死区。标题行座位在滚动容器的
  // 裁切范围之外，所以那种时候还得待在外面。
  import SideNavIcon from './SideNavIcon.svelte';
  import { seatPlan, needShelf, shelfPlan, dockTrack, dockProgress, dockPoint, dockSpans, labelFade, clamp01, LAB_FADE } from '../../lib/claudePage/sideDock.js';

  // items：[{ k, label, kbd?, run, disabled? }]，按行的先后
  let { items = [] } = $props();
  let layer = $state();
  let home = null;       // 这一层原本挂在哪（侧栏根）：搬进滚动容器以后还得认得回来的路

  const WM_GAP = 19;     // 图标钮外框到字标右缘至少留这么多（钮内字形两侧还有 5px 留白，字形到字标 = 24px）
  const SHELF_PAD = 3;   // 架子底板比图标钮的下缘多出这么多
  const SHELF_EDGE = 8;  // 架子上的钮离侧栏右缘至少这么多
  const EASE = 'cubic-bezier(.65, 0, .35, 1)';   // 横移的慢起慢停（= sideDock.js dockPoint 的 easeInOut）
  const uid = ++seq, TL = `--dk-tl${uid}`, KF = `dk${uid}`;   // 时间线和关键帧的名字：每个实例一套，分屏两格互不串

  // 沿 offsetParent 链把 el 的左上角换算到 root 的坐标（排版坐标：不受滚动、缩放、转场变换影响）
  function offsetTo(el, root) {
    let x = 0, y = 0;
    for (let n = el; n && n !== root; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    return { x, y };
  }

  // 给元素挂一串滚动驱动动画：[关键帧名, 缓动, [起, 止]（列表的滚动量）]
  function bind(el, list) {
    if (!el) return;
    el.style.animation = list.map(([name, ease]) => `${name} ${ease} both`).join(', ');
    // 简写会把时间线重置成 auto，所以时间线和区段要在它后面写
    el.style.setProperty('animation-timeline', list.map(() => TL).join(', '));
    el.style.setProperty('animation-range', list.map(([, , s]) => `${s[0].toFixed(2)}px ${s[1].toFixed(2)}px`).join(', '));
  }
  function unbind(el) {
    if (!el) return;
    for (const p of ['animation', 'animation-timeline', 'animation-range']) el.style.removeProperty(p);
  }

  $effect(() => {
    if (layer) home ??= layer.parentElement;
    const host = home;
    const list = items;   // 入口有增减（单页模式没有主页、没登录没有搜索）就重排
    if (!host) return;
    const brand = host.querySelector('.brand');
    const scroller = host.querySelector('.d-body');
    const inner = scroller?.querySelector('.d-in') || scroller;   // 行的容器：入口上方多出 / 少了东西时它的高度会变
    const shelf = scroller?.querySelector('.dk-shelf');
    if (!brand || !scroller) return;
    const sda = SDA;
    let sheet = null;
    if (sda) {
      sheet = document.head.appendChild(document.createElement('style'));
      scroller.style.setProperty('scroll-timeline', `${TL} block`);
      host.style.setProperty('timeline-scope', TL);   // 标题行座位时这一层在滚动容器外面（兄弟），要把时间线提到侧栏根才看得见
    }
    layer.classList.toggle('sda', sda);
    const cells = [...layer.querySelectorAll('.dk')].map((el) => ({ el, k: el.dataset.k, row: null, lead: null, lab: null, cx: null, st0: 0, x0: 0, y0: 0, iconY: 0, p: 0, seated: false }));
    let geo = { seatY: 0, range: 0 }, org = { x: 0, y: 0 }, head = null, shelfO = -1, raf = 0;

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
      const headH = brand.offsetHeight;
      const wm = brand.firstElementChild;
      const left = (wm ? offsetTo(wm, host).x + wm.offsetWidth : 0) + WM_GAP;
      const right = host.clientWidth - reserve;
      let rowC = 16.6;
      for (const c of cells) {
        const was = [c.lead, c.lab];
        c.row = scroller.querySelector(`[data-dock="${c.k}"]`);
        c.lead = c.row?.querySelector('.d-lead') || null;
        c.lab = c.row?.querySelector('.d-lab') || null;
        if (was[0] && was[0] !== c.lead) unbind(was[0]);
        if (was[1] && was[1] !== c.lab) unbind(was[1]);
        if (!c.row || !c.lead) { c.row = null; continue; }
        const lp = offsetTo(c.lead, host), rp = offsetTo(c.row, host);
        rowC = lp.y - rp.y + c.lead.offsetHeight / 2;
        c.x0 = lp.x + c.lead.offsetWidth / 2;
        c.iconY = rp.y + rowC;   // 列表没滚时这一行图标中心的 y
      }
      const rows = cells.filter((c) => c.row), keys = rows.map((c) => c.k);
      let seats = seatPlan(keys, { left, right, size, pitch });
      const onShelf = !!shelf && rows.length > 0 && needShelf(keys, seats);
      if (onShelf) {
        // 架子：座位线 = 贴着标题行的那一行里图标的位置；行的上沿到架子下沿时起步，滚一行高落座
        seats = shelfPlan(keys, { x0: rows[0].x0, right: host.clientWidth - SHELF_EDGE, size, pitch });
        geo = { seatY: headH + rowC, range: rowC * 2 };
      } else {
        // 标题行：行的上沿碰到标题行下沿时起步，图标升到标题行的中线落座
        const seatY = pt + (headH - pt - pb) / 2;
        geo = { seatY, range: headH + rowC - seatY };
      }
      const seated = cells.filter((c) => seats[c.k] != null);
      for (const c of cells) {
        c.cx = seats[c.k] ?? null; c.el.dataset.edge = '';
        if (c.row) Object.assign(c, dockTrack(c.iconY, geo.seatY, geo.range));
      }
      // 说明签别伸出侧栏：标题行里最右两枚靠右对齐，架子上最左两枚靠左对齐
      (onShelf ? seated.slice(0, 2) : seated.slice(-2)).forEach((c) => { c.el.dataset.edge = onShelf ? 'l' : 'r'; });
      head = onShelf ? seated[0] || null : null;
      // 架子上的钮不能比行高：它在滚动容器里，高出去的那一点会被容器上沿裁掉（触屏的钮 36、行 33）
      const btnH = onShelf ? Math.min(size, rowC * 2) : size;
      if (onShelf) layer.style.setProperty('--dk-h', btnH.toFixed(1) + 'px'); else layer.style.removeProperty('--dk-h');
      scroller.style.setProperty('--dk-shelf-h', (onShelf ? rowC + btnH / 2 + SHELF_PAD : 0).toFixed(1) + 'px');
      dwell(onShelf);
      if (sda) scrub();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      step();
    }

    // SDA：把整条路线写成挂在列表滚动上的动画（每次量完重写一遍；滚动时不用再碰）。
    // 图标的竖向和横向分在 translate / transform 两个属性上，各走各的区段和缓动（竖向 1:1 线性，横向前一半慢起慢停）。
    // 时间线不活跃（列表短到滚不动）时动画不生效，退回样式表的底：图标层这枚不显示、行里照常——正是没起步的样子。
    function scrub() {
      const px = (v) => v.toFixed(2) + 'px';
      const css = [`@keyframes ${KF}-in { from { opacity: 0 } to { opacity: 1 } }`, `@keyframes ${KF}-out { from { opacity: 1 } to { opacity: 0 } }`];
      for (const c of cells) {
        if (c.cx == null || !c.row) { unbind(c.el); unbind(c.lead); unbind(c.lab); continue; }
        const s = dockSpans({ st0: c.st0, y0: c.y0, range: geo.range, seatY: geo.seatY });
        const n = `${KF}-${c.k}`;
        css.push(`@keyframes ${n}-y { from { translate: 0 ${px(s.yA - org.y)} } to { translate: 0 ${px(s.yB - org.y)} } }`);
        css.push(`@keyframes ${n}-x { from { transform: translateX(${px(c.x0 - org.x)}) } to { transform: translateX(${px(c.cx - org.x)}) } }`);
        bind(c.el, [[`${n}-y`, 'linear', s.y], [`${n}-x`, EASE, s.x], [`${KF}-in`, 'linear', s.show]]);
        bind(c.lead, [[`${KF}-out`, 'linear', s.show]]);
        bind(c.lab, [[`${KF}-out`, 'linear', s.lab]]);
      }
      if (shelf) {
        if (head) bind(shelf, [[`${KF}-in`, 'linear', dockSpans({ st0: head.st0, y0: head.y0, range: geo.range, seatY: geo.seatY }).lab]]);
        else unbind(shelf);
      }
      sheet.textContent = css.join('\n');
    }

    function place(c) {
      const p = c.p, fly = p > 0 && c.cx != null && !!c.row;
      if (c.row) {
        if (!sda) c.row.style.setProperty('--dk-icon', fly ? '0' : '1');
        c.row.style.setProperty('--dk-lab', fly ? labelFade(p).toFixed(3) : '1');
      }
      const at = fly ? dockPoint(p, { x0: c.x0, cx: c.cx, y0: c.y0, range: geo.range, seatY: geo.seatY }) : null;
      // 坐稳 = 人已经在座位上（架子上头一枚一起步就在）：这时才能点、才进 Tab 顺序
      const seated = !!at && Math.abs(at.x - c.cx) < 0.5 && at.y - geo.seatY < 0.5;
      if (seated !== c.seated) { c.seated = seated; c.el.classList.toggle('seated', seated); c.el.tabIndex = seated ? 0 : -1; }
      if (sda) return;
      c.el.classList.toggle('fly', fly);
      if (at) c.el.style.transform = `translate(${(at.x - org.x).toFixed(2)}px, ${(at.y - org.y).toFixed(2)}px)`;
    }

    // 架子的底板：头一枚的名字淡掉的同时垫上来（之后滚进架子的行都压在它下面）；垫实了才拦指针，免得点到底下看不见的行
    function paintShelf() {
      if (!shelf) return;
      const o = head ? +clamp01(head.p / LAB_FADE).toFixed(3) : 0;
      if (o === shelfO) return;
      shelfO = o;
      if (!sda) shelf.style.opacity = String(o);
      shelf.style.pointerEvents = o > 0.5 ? 'auto' : 'none';
    }

    function step() {
      raf = 0;
      const st = scroller.scrollTop;
      for (const c of cells) {
        c.p = c.cx != null && c.row ? dockProgress(st, c.st0, geo.range) : 0;
        place(c);
      }
      paintShelf();
    }
    function kick() { if (!raf) raf = requestAnimationFrame(step); }

    // 侧栏拉宽 / 换档、入口上方多出或少了东西：座位和每行的起步点都要重量
    const ro = new ResizeObserver(measure);
    ro.observe(host); ro.observe(inner);
    scroller.addEventListener('scroll', kick, { passive: true });
    measure();
    void list;
    return () => {
      ro.disconnect(); scroller.removeEventListener('scroll', kick);
      if (raf) cancelAnimationFrame(raf);
      for (const c of cells) {
        unbind(c.el); unbind(c.lead); unbind(c.lab);
        if (c.row) { c.row.style.removeProperty('--dk-icon'); c.row.style.removeProperty('--dk-lab'); }
      }
      scroller.style.removeProperty('--dk-shelf-h');
      if (shelf) { unbind(shelf); shelf.style.removeProperty('opacity'); shelf.style.removeProperty('pointer-events'); }
      if (sheet) { sheet.remove(); scroller.style.removeProperty('scroll-timeline'); host.style.removeProperty('timeline-scope'); }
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
  .dk:global(.fly) { visibility: visible; will-change: transform; }
  /* SDA（滚动驱动动画）：显隐也交给挂在滚动上的不透明度动画，和位置同一帧；这里是动画不生效时（列表滚不动、没座位）的底 */
  .sdk:global(.sda) .dk { visibility: visible; opacity: 0; }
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
