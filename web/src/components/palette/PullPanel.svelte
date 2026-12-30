<script>
  // 手指用的命令面板（手机；折叠屏展开、平板上也是它，宽到 600 起里面分两列）。在主页往下拉，右上的账户胶囊长成面板、底部的 Dock 变成搜索框；往上推，原路收回去。
  //
  // 全程只有两块玻璃（components/collab/glass 的果冻玻璃，和胶囊、Dock 同一套材质）：
  //   上面  胶囊 → 面板：里面的东西有多高就长到多高，名字留在原地不动，成了面板右上角的账户入口
  //   下面  Dock → 搜索框：聚焦时往上长出一排范围；长按一行时长成这一行的动作卡。面板随之让出地方，两块从不相叠
  // 一个循环推全部（lib/palette/pull.js 算数，这里写样式）：外形、材质、字、图标、背后的虚化都读同一个进度，写完当场 glassFlush()。
  // 不挂 CSS 过渡、不逐帧裁切：字等玻璃长到了才显出来，收起时先于玻璃退干净。
  //
  // 交接：起手那一帧把主页的胶囊和 Dock 藏起来（visibility），由这里两块玻璃从同样的外框、同样的材质接着动；收完那一帧还回去。
  // Dock 上的图标是照着克隆的一份。分页里没有胶囊和 Dock（从侧栏「搜索」呼出）：两块各在原位浮现，底是磨砂。
  import '../ios27/ink.css';
  import '../collab/tokens.css';
  import { flushSync, onDestroy, setContext, tick, untrack } from 'svelte';
  import Groups from './Groups.svelte';
  import Preview from './Preview.svelte';
  import Pi from './Pi.svelte';
  import Mark from '../collab/Mark.svelte';
  import { NAME, HINT } from './words.js';
  import { glass, backdrop, drive as glassDrive, glassFlush, glassState, jellyHandoff } from '../collab/glass/engine.svelte.js';
  import { nextFrame } from '../collab/glass/frame.js';
  import { calm } from '../collab/calm.js';
  import { CARD } from '../collab/glass/materials.js';
  import { SCOPES } from '../../lib/palette/view.js';
  import { createDrive } from '../../lib/palette/drive.js';
  import { createRowFx } from '../../lib/palette/rowFx.js';
  import { speedometer, stickTo, once } from '../../lib/palette/pulldown.js';
  import { held } from '../../lib/palette/held.svelte.js';
  import { PULL, SPRING, stiff, smooth, still, travelOf, progressAt, distanceAt, lands, targets, reachOf, panelAt, dockAim, barAt, keepApart, veilAt, gateAt, headAt, leanAt, swayAt, rowAt, capAt, gripAt, lensAt, hintAt } from '../../lib/palette/pull.js';
  import { columns } from '../../lib/palette/columns.js';
  import { cloneDock } from './dock.js';
  import { pushBackLayer } from '../../lib/nav/layers.js';
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';

  // glassy：玻璃引擎画得出来，而且人在主页（分页里网页拿不到背后的像素，退回磨砂）
  let { m, dark = false, glassy = true } = $props();
  setContext('ios27', { get dark() { return dark; }, ink: true });
  const veil = $derived(dark ? 0.14 : 0.26);   // 背后虚化之上再盖多浓：暗色是薄黑，明亮主页是薄白（照片壁纸的暗处也要托得住小字）

  // —— 状态 ——
  let shown = $state(false);               // 挂着（手指刚落下、还没拉动时也算）
  let live = $state(false);                // 看得见
  let ready = $state(false);               // 开到位了，点按归里面的东西
  let sheet = $state(false);               // 搜索框正长成选中那一行的动作卡
  let gone = $state(false);                // 动作卡的内容还挂着（收起途中也算）
  let focused = $state(false);
  let roll = $state(false);                // 里面的东西放不下，列表要滚
  let who = $state.raw(null);              // 胶囊上的名字：{ text, x, y, w }（视口坐标）
  let headIn = $state.raw([]);             // 滚动时头上写的是哪一组（一列一个）
  let two = $state(false);                 // 分两列
  let phase = 'off';                       // off 没挂 / arm 预备 / pull 手指拉着 / open 往开走（或开着）/ shut 往回收
  let scrimEl = $state(), pnEl = $state(), plateA = $state(), wobA = $state(), headEl = $state(), whoEl = $state(), listEl = $state(), innerEl = $state(), footEl = $state(), gripEl = $state();
  let brEl = $state(), plateB = $state(), wobB = $state(), barEl = $state(), iconsEl = $state(), lensEl = $state(), lineEl = $state(), inputEl = $state(), toolsEl = $state(), padEl = $state(), sheetEl = $state();

  const layout = $derived.by(() => { let i = 0; return m.view.groups.map((g) => ({ ...g, rows: g.items.map((it) => ({ it, i: i++ })) })); });
  const tools = $derived(!sheet && (focused || !!m.text || m.scope !== 'all' || !!m.flow));
  const hint = $derived(m.flow ? m.param.label + (m.param.hint ? ' · ' + m.param.hint : '') : HINT[m.scope]());
  const cols = $derived(two ? columns(layout) : [layout]);
  $effect(() => { m.track = two ? cols.flatMap((c) => c.flatMap((g) => g.rows.map((r) => r.i))) : null; return () => { m.track = null; }; });
  const heads = $derived(cols.map((c, k) => c.find((g) => g.id === headIn[k])?.label || c[0]?.label || ''));

  // —— 驱动 ——
  let driving = false;
  const drive = createDrive(render, {
    next: nextFrame, keep: () => phase === 'pull',
    onStart() { if (!driving) { driving = true; glassDrive(true); } },
    onStop() { if (driving) { driving = false; glassDrive(false); } },
  });
  const spr = ([period, zeta], eps) => drive.spring(0, stiff(period), zeta, eps);
  const sP = spr(SPRING.open, 0.0006);     // 进度
  const sD = spr(SPRING.dock, 0.0012);     // Dock → 搜索框，追着手指走（dockAim）
  const sH = spr(SPRING.size, 0.12);       // 面板多高
  const sB = spr(SPRING.bar, 0.12), sY = spr(SPRING.bar, 0.12);   // 搜索框多高、底边在哪（键盘出来时往上走）
  const sQ = spr(SPRING.bar, 0.002);       // 搜索框 → 动作卡
  const sX = drive.spring(0, 900, 0.92, 0.1), sW = drive.spring(0, 900, 1, 0.1);   // 范围那一排的选中底
  // 开着的时候被换掉（折叠屏展开，换成电脑那套面板）：胶囊和 Dock 还回去，候选交给接手的那一个
  onDestroy(() => { drive.stop(); if (phase === 'off') return; giveBack(); phase = 'off'; m.hold = false; m.origin = null; if (!m.open) m.leave(); });

  let homeEl = null, pillEl = null, dockEl = null, z = null, T = null, vh0 = 0, natural = 0, fitH = -1;   // z 起点、T 落点（pull.js 的 targets）；natural 列表里一共多高；fitH 列表此刻按多高的玻璃排的
  let icons = null, R = [], S = [], staged = false, K = 0, upWas = 0, pickedEl = null, after = null;
  let at = ui.screen;                      // 挂上时人在哪一页
  let keyed = $state(false);               // 键盘呼出来的（平板接着键盘）：开了就能打字，选中的那一条一直垫着底
  function keys() { keyed = !!m.byKey; if (keyed) inputEl?.focus({ preventScroll: true }); }
  const geo = { a: { x: 0, y: 0, w: 76, h: 40, r: 20, tone: 0 }, b: { x: 0, y: 0, w: 318, h: 70, r: 30, tone: 0 } };
  const L = () => travelOf(sH.x || PULL.min, z.pill.h);   // 全程按面板此刻的高算：高度在变的那一小段，下沿也还贴着手指

  // —— 挂上与交接 ——
  const seen = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.width > 1 && b.height > 1 ? b : null; };
  /** 挂好、量好，摆成合着的样子（看不见） */
  function mount() {
    if (phase !== 'off') return;
    phase = 'arm'; m.hold = m.stay = true; m.narrow = true;
    vh0 = innerHeight; at = ui.screen; keyed = false; sheet = gone = focused = ready = live = false; headIn = []; two = innerWidth >= PULL.two; pickedEl = after = null;
    homeEl = at === 'home' ? document.querySelector('.home') : null;
    pillEl = homeEl?.querySelector('[data-home-pill]') || null; dockEl = homeEl?.querySelector('[data-home-dock]') || null;
    locate();
    shown = true;
    flushSync();
    T = aimed(0); place();                   // 先按宽度排一遍，才量得出里面多高
    icons = cloneDock(dockEl, iconsEl, z.dock);
    sP.snap(0); sQ.snap(0); sD.snap(0);
    aim(true);
  }
  // 起点：胶囊和 Dock 此刻的外框（藏着也量得到；键盘出来时 Dock 跟着视口的底边走，所以每次重定落点都量一遍）。
  // 没有它们的地方（分页里）：两块就在自己的落点上，只差一点位置
  function locate() {
    const a = seen(pillEl), b = seen(dockEl), vw = innerWidth, vh = innerHeight, css = getComputedStyle(document.documentElement);
    const sat = parseFloat(css.getPropertyValue('--sat')) || 0, sab = parseFloat(css.getPropertyValue('--sab')) || 0;
    const gap = Math.max(10, sab) + 8, { panel: P, bar: B } = targets({ vw, vh, top: sat + 16, right: vw - PULL.side, dockGap: gap });
    z = {
      own: !a, pill: a ? { x: a.left, y: a.top, w: a.width, h: a.height, r: Math.min(a.height / 2, 20) } : { x: P.x, y: P.y, w: P.w, h: PULL.head, r: 20 },
      dock: b ? { x: b.left, y: b.top, w: b.width, h: b.height, r: 30 } : { x: B.x, y: B.bottom - PULL.bar, w: B.w, h: PULL.bar, r: PULL.barRadius },
    };
    z.low = z.dock.y + z.dock.h;
    const tx = pillEl?.querySelector('.tx') || null, r = seen(tx);
    who = r ? { text: tx.textContent, x: r.left, y: r.top, w: r.width, cut: tx.classList.contains('cut') } : null;
  }
  function takeOver() {
    for (const el of [pillEl, dockEl]) if (el) el.style.visibility = 'hidden';
    held.dock = !!dockEl;
  }
  function giveBack() {
    for (const el of [pillEl, dockEl]) if (el) el.style.visibility = '';
    held.dock = false;
    homeEl?.classList.remove('nh-dt'); homeEl?.style.removeProperty('--nh-under');
  }
  function off() {
    phase = 'off'; shown = live = ready = sheet = gone = focused = false;
    fx.clear(); R = []; S = []; icons = null; staged = false; K = 0;
    m.hold = false; m.origin = null; m.close();
  }
  // 收到底：形状里剩的那点晃动也交还给胶囊和 Dock，看上去是同一块果冻
  function finish() {
    sP.snap(0); sD.snap(0); sQ.snap(0); sB.snap(sB.to); sY.snap(sY.to);
    apply();
    if (glassy && !z.own) { jellyHandoff(plateA, pillEl); jellyHandoff(plateB, dockEl); }
    const f = after;
    giveBack(); off(); f?.();
    flushSync();
    glassFlush();
  }
  // 已经换到别的分页了：那一页盖住了一切，当场撤掉
  $effect.pre(() => {
    const s = ui.screen;
    untrack(() => { if (phase !== 'off' && s !== at) { giveBack(); off(); } });
  });

  // —— 手势接口（PaletteHost 把主页上的下拉接进来） ——
  let fingered = false;                    // 手指已经在屏幕上（预热到一半时按下来，就归手指管，别去撤）
  export function arm() { fingered = true; if (phase !== 'off') return; m.arm(); mount(); }
  export function disarm() { if (phase === 'arm') off(); }
  /** 预热：主页闲下来时在看不见的地方挂一次、过几帧撤掉。头一次排这些字要现做一批字形，不预热就落在第一次拉动的半路上 */
  export function warm() {
    if (phase !== 'off') return;
    arm();
    let n = 4;
    const next = () => { if (phase === 'arm' && !fingered) { if (--n > 0) nextFrame(next); else disarm(); } };
    fingered = false;
    nextFrame(next);
  }
  let base = 0, span = 1, from = 0, far = 0;   // 起手时已经走了多少、那时的全程、从哪头起手、这一趟手指又走了多少（像素）
  export function grab() {
    if (phase === 'off') { m.arm(); mount(); }
    from = 0; hold();
  }
  export function pull(d) {
    if (phase !== 'pull') return;
    far = d;
    drive.wake();
  }
  // 松手算不算数按起手那一刻的全程算：拉着的时候列表少了一行、面板跟着变矮，不影响判定
  const verdict = (v) => lands(base, far, v, span);
  const follow = () => sP.snap(calm() ? verdict(0) : progressAt(base + far, L()));
  export function drop(v, cancelled = false) {
    if (phase !== 'pull') return;
    follow();
    let to = cancelled ? from : verdict(v);
    if (from && !m.open) to = 0;            // 拉着的时候被返回键、别处关了
    if (to && !m.open) { m.show(); keyed = false; if (!m.open) to = 0; }   // 登出了：开不成就收回去
    settle(to, v);
  }
  // 手指接管：从此刻的进度起算，不跳
  function hold() {
    span = L(); base = distanceAt(sP.x, span); far = 0;
    if (phase === 'arm') { takeOver(); live = true; flushSync(); }
    phase = 'pull'; ready = false;
    pace(1);
    drive.wake(2);
  }
  const pace = (on) => { const [period, zeta] = on ? SPRING.dock : SPRING.undock; sD.set(stiff(period), zeta); };
  function settle(to, v = 0) {
    const [period, zeta] = to ? SPRING.open : SPRING.close;
    sP.set(stiff(period), zeta);
    sP.to = to; sP.v = calm() ? 0 : Math.max(-14, Math.min(14, v / L()));
    if (calm()) sP.snap(to);
    pace(to);
    phase = to ? 'open' : 'shut'; ready = !!to;
    if (to) after = null; else { sheet = false; sQ.to = 0; inputEl?.blur(); }
    drive.wake(2);
    if (to && !m.open) m.show();
    if (!to && (m.open || m.leaving)) m.close();   // 正等着那一页打开的时候往上推收起 = 不去了
  }
  // 别处开的（侧栏「搜索」、键盘快捷键）、别处关的（返回键、点了一条）
  $effect(() => {
    const open = m.open, leaving = m.leaving;
    untrack(() => {
      if (open && (phase === 'off' || phase === 'arm')) queueMicrotask(() => { if (m.open && (phase === 'off' || phase === 'arm')) { mount(); takeOver(); live = true; flushSync(); settle(1, 500); keys(); } });
      else if (open && phase === 'shut') { settle(1); keys(); }
      else if (!open && !leaving && phase === 'open') settle(0, -300);
    });
  });

  // —— 落点 ——
  function aimed(natural) {
    const vw = innerWidth, vh = innerHeight, kb = vh < vh0 - 110;
    const barH = sheet && sheetEl ? sheetEl.offsetHeight : PULL.bar + (tools ? PULL.tools : 0);
    return targets({ vw, vh, top: z.pill.y, right: z.pill.x + z.pill.w, dockGap: Math.max(8, vh - z.low), kb, barH, natural, foot: PULL.foot + (m.receipt ? PULL.receipt : 0) });
  }
  function aim(snap = false) {
    if (!shown || !innerEl || !z) return;
    locate();
    T = aimed(natural = innerEl.offsetHeight);
    if (two !== T.two) { two = T.two; tick().then(() => aim(snap)); }
    sH.to = T.panel.h; sB.to = T.bar.h; sY.to = T.bar.bottom;
    if (snap) { sH.snap(sH.to); sB.snap(sB.to); sY.snap(sY.to); }
    roll = T.scroll;
    place();
    measureRows();
    placePad(snap);
    apply();                                // 落点一换，两块的外框和里面的字当场一起摆，不留半新半旧的一帧
    if (phase !== 'arm') drive.wake(1);
  }
  // 两块的外框直接摆在落点上（字按落点排好不动），玻璃和字的位移都相对它算
  function place() {
    const box = (el, x, y, w, h) => { const s = el.style; s.left = x + 'px'; s.top = y + 'px'; s.width = w + 'px'; s.height = h + 'px'; };
    box(pnEl, T.panel.x, T.panel.y, T.panel.w, T.panel.h);
    box(brEl, T.bar.x, T.bar.bottom - T.bar.h, T.bar.w, T.bar.h);
    fitList(Math.max(T.panel.h, sH.x));
    iconsEl.style.left = z.dock.x - T.bar.x + 'px'; iconsEl.style.height = z.dock.h + 'px';
    if (whoEl) { whoEl.style.left = who.x - T.panel.x + 'px'; whoEl.style.top = who.y - T.panel.y + 'px'; whoEl.style.width = Math.ceil(who.w) + 'px'; }
  }
  // 列表多高。放得下：当场就给落点那么高，字在那儿等着，由玻璃的下沿一行行放出来（rowAt）；
  // 放不下：跟着玻璃的下沿走，两头的渐隐按「还能往那头滚多少」给，滚到头就没有
  function fitList(H) {
    fitH = H;
    const h = Math.max(0, H - PULL.head - PULL.foot - (m.receipt ? PULL.receipt : 0));
    listEl.style.height = h.toFixed(2) + 'px';
    if (T.scroll) fade(h);
  }
  function fade(h = listEl.clientHeight) {
    const y = listEl.scrollTop;
    listEl.style.setProperty('--ft', Math.min(18, y).toFixed(1) + 'px');
    listEl.style.setProperty('--fb', Math.max(0, Math.min(26, natural - y - h)).toFixed(1) + 'px');
  }
  function measureRows() {
    const top = PULL.head - listEl.scrollTop;
    R = [...innerEl.querySelectorAll('.row, .gh, .ctxc, .hint')].map((el) => ({ el, top: top + el.offsetTop, h: el.offsetHeight }));
    // 动作卡从下往上长：里面每一样离底边多远（按排版量，不算它们此刻的位移；动作太多要滚的时候按滚在最上面算）
    const y = (el) => { let v = 0; for (let n = el; n && n !== sheetEl; n = n.offsetParent) v += n.offsetTop; return v; };
    S = sheetEl ? [...sheetEl.querySelectorAll('.ph, .act')].map((el) => ({ el, low: sheetEl.clientHeight - y(el) - el.offsetHeight, h: el.offsetHeight, cap: el.matches('.ph') })) : [];
  }
  $effect(() => {
    void m.view; void m.receipt; void tools; void sheet; void m.flow; void m.scope; void m.askAgent;
    untrack(() => { if (shown) tick().then(() => aim(phase === 'arm')); });
  });
  $effect(() => {
    if (!innerEl) return;
    const ro = new ResizeObserver(() => aim(phase === 'arm'));
    ro.observe(innerEl);
    const onR = () => { vh0 = innerWidth === vwas ? Math.max(vh0, innerHeight) : innerHeight; vwas = innerWidth; aim(); };
    let vwas = innerWidth;
    addEventListener('resize', onR);
    return () => { ro.disconnect(); removeEventListener('resize', onR); };
  });

  // —— 一帧 ——
  const fx = createRowFx(drive, { rows: () => innerEl?.querySelectorAll('.row, .gh') || [], busy: () => phase !== 'open' || sP.x < 0.9 });
  const mutate = (fn) => fx.mutate(fn, () => tick().then(() => aim()));
  // 预备着的时候（整层几乎全透明）每样东西都留一丝不透明度：正好是 0 的层浏览器不画，要等它头一回显出来那一帧才光栅化，
  // 那一帧就卡在拉动的半路上
  const op = (v) => (phase === 'arm' ? Math.max(0.02, v) : v).toFixed(3);
  const px = (v) => v.toFixed(2) + 'px';
  const shift = (el, y, x = 0) => { el.style.transform = x || y ? `translate3d(${px(x)}, ${px(y)}, 0)` : ''; };
  function plate(el, g, o) {
    const s = el.style;
    s.left = (g.x - o.x).toFixed(3) + 'px'; s.top = (g.y - o.y).toFixed(3) + 'px'; s.width = g.w.toFixed(3) + 'px'; s.height = g.h.toFixed(3) + 'px'; s.borderRadius = px(g.r); s.setProperty('--k', g.tone.toFixed(3));
  }
  function render() {
    if (!shown || !T) return;
    if (phase === 'pull') follow();
    sD.to = dockAim(Math.max(0, sP.x) * L());
    if (calm()) sD.snap(sD.to);
    if (phase === 'shut' && sP.x <= 0 && (z.own || sD.x < 0.01)) { finish(); return; }   // 两块都收到底才交还
    apply();
    if (glassy) glassFlush();
  }
  function apply() {
    if (!plateA || !plateB || !T) return;
    const p = Math.max(0, sP.x), u = p * L(), own = z.own;   // u：长出了多少像素
    // 底下那块的两头都贴着视口的底边：键盘一来，两头一起由 sY 往上带
    const low = sY.x, dock = { ...z.dock, y: low + (z.low - T.bar.bottom) - z.dock.h };
    const d = own ? 1 : Math.max(0, sD.x), E = reachOf(T.panel);
    const b = geo.b = barAt(d, { dock }, { x: T.bar.x, w: T.bar.w, bottom: low, h: sB.x });
    const a = geo.a = panelAt(own ? 1 : p, own ? 999 : u, { pill: z.pill, panel: T.panel }, sH.x);
    a.h = keepApart(a.h, a.y, b.y);
    if (own) { shift(pnEl, (1 - p) * -18); shift(brEl, (1 - p) * 22); }
    K = veilAt(u);
    scrimEl.style.opacity = K.toFixed(3);
    // 原生画玻璃时玻璃和整屏虚化都在网页底下，盖不住主页上的字（协作卡、插件卡片）：一拉就先淡掉，赶在面板长到它们那儿之前
    //（样式在 Home，同协作详情卡；协作卡的玻璃按不透明度跟着一起淡）
    if (glassState.native && homeEl && phase !== 'arm') { homeEl.classList.add('nh-dt'); homeEl.style.setProperty('--nh-under', (1 - smooth(8, 110, u)).toFixed(3)); }
    plate(plateA, a, T.panel);
    plate(plateB, b, { x: T.bar.x, y: T.bar.bottom - T.bar.h });
    if (!glassy) { const o = own ? smooth(0, 0.5, p).toFixed(3) : '1'; plateA.style.opacity = o; plateB.style.opacity = o; }

    // 上面那块里的字
    const lean = own ? 0 : leanAt(a, T.panel);
    headEl.style.opacity = op(headAt(u, E)); shift(headEl, 0, lean); shift(innerEl, 0, lean);
    if (whoEl) {
      whoEl.style.opacity = (1 - 0.34 * smooth(100, 230, u)).toFixed(3);
      // 名字留在原地；大平板上面板居中、右边收进来一截，名字跟着玻璃的右沿走
      const far = T.panel.x + T.panel.w - z.pill.x - z.pill.w;
      shift(whoEl, 0, Math.abs(far) > 8 ? a.x + a.w - z.pill.x - z.pill.w : 0);
    }
    shift(footEl, a.h); gripEl.style.opacity = op(gripAt(u));
    const moving = p < 1 || !sH.idle, touched = fx.sweep(), gate = gateAt(u, E);
    if (moving) {
      if (T.scroll) fitList(a.h);
      for (const r of R) {
        const f = fx.of(r.el), v = T.scroll ? gate : Math.min(gate, rowAt(a.h, r.top, r.h)), o = v * (f ? f.o : 1);
        r.el.style.opacity = op(o); shift(r.el, (f ? f.y : 0) - (1 - v) * 10);
      }
      staged = true;
    } else {
      const H = T.scroll ? a.h : Math.min(a.h, T.panel.h);   // 冲过头又落回来的那几帧、拉过头的时候，要滚的列表也贴着玻璃的下沿
      if (Math.abs(H - fitH) > 0.05) fitList(H);
      if (staged) { staged = false; for (const r of R) touched.add(r.el); }
      for (const el of touched) { const f = fx.of(el); el.style.opacity = f && f.o < 1 ? f.o.toFixed(3) : ''; shift(el, f ? f.y : 0); }
    }

    // 下面那块里的：图标沉下去，放大镜和提示浮上来；里面的东西都贴着它的底边排，跟着底边走
    const dy = b.y + b.h - T.bar.bottom, q = Math.max(0, Math.min(1, sQ.x));
    shift(barEl, still(dy));
    if (iconsEl) shift(iconsEl, still((dock.h - b.h) / 2));
    icons?.paint(d);
    // 放大镜和提示字跟着玻璃的左沿走（屏幕越宽，Dock 往左展得越多），不会比它先到
    const lens = lensAt(d), words = hintAt(d), rest = 1 - smooth(0, 0.45, q), edge = own ? 0 : b.x - T.bar.x;
    lensEl.style.opacity = op(lens * rest); lensEl.style.transform = lens < 1 || Math.abs(edge) > 0.05 ? `translate3d(${px(edge)}, ${px((1 - lens) * 8)}, 0) scale(${(0.7 + 0.3 * lens).toFixed(4)})` : '';
    lineEl.style.opacity = op(words * rest); shift(lineEl, 0, edge + (1 - words) * 10);
    // 范围那一排看的是搜索框长出来多高；长成动作卡时不算——那时只许它从原来的样子淡下去
    let up = smooth(PULL.bar + 12, PULL.bar + PULL.tools - 3, b.h) * words;
    if (!tools && q > 0.001) up = Math.min(up, upWas * (1 - smooth(0, 0.3, q))); else { up *= rest; upWas = up; }
    toolsEl.style.opacity = op(up); shift(toolsEl, (1 - up) * 8);
    if (padEl) { shift(padEl, 0, sX.x); padEl.style.width = px(Math.max(0, sW.x)); }
    if (sheetEl) {
      const on = smooth(0.08, 0.5, q);
      for (const r of S) { const o = Math.min(on, r.cap ? capAt(b.h, r.low + r.h) : rowAt(b.h, r.low, r.h)); r.el.style.opacity = o.toFixed(3); shift(r.el, (1 - o) * 10); }
      if (!sheet && q < 0.01) gone = false;
    }
  }

  // —— 玻璃 ——
  const under = () => ({ blur: CARD.fanBlur, layers: [{ blur: CARD.fanBlur, a: K }], fills: [{ color: dark ? 'k' : 'w', a: veil * K }], live: K < 0.999 });
  const GA = $derived({ radius: () => geo.a.r, size: () => geo.a, morph: true, cap: () => ({ w: T.panel.w + 10, h: T.panel.h + 44 }), tone: () => geo.a.tone,
    ink: 'menu', shadow: true, under, z: 2001, touch: 'parent', give: 0.3, get flow() { return swayAt(geo.a.h); }, calm, content: () => wobA });
  const GB = $derived({ radius: () => geo.b.r, size: () => geo.b, morph: true, cap: () => ({ w: T.bar.w + 10, h: Math.max(T.bar.h, z.dock.h) + 16 }), tone: () => geo.b.tone * 0.9,
    ink: 'menu', shadow: true, under, z: 2002, touch: 'parent', give: 0.7, calm, content: () => wobB });   // 字和图标跟着玻璃一起晃：交还给 Dock 那一刻两边的图标才对得上

  // —— 往上推收回、往下拉伸一点（开着时）。列表自己还滚得动的那个方向归列表 ——
  let touch = null, unstick = null;
  const speed = speedometer();
  function tdown(e) {
    if (e.touches.length !== 1 || (phase !== 'open' && phase !== 'shut')) { if (!touch?.on) touch = null; return; }
    const p = e.touches[0];
    touch = { id: p.identifier, x: p.clientX, y: p.clientY, on: false, el: e.target };
    speed.reset(p.clientY, e.timeStamp);
  }
  const tmove = once((e) => {
    if (!touch) return;
    const p = [...e.touches].find((q) => q.identifier === touch.id);
    if (!p) return;
    speed.add(p.clientY, e.timeStamp);
    if (!touch.on) {
      const dx = p.clientX - touch.x, dy = p.clientY - touch.y;
      if (Math.hypot(dx, dy) < 8) return;
      clearTimeout(pressT);
      const rolls = listEl?.contains(touch.el) && T.scroll && (dy < 0 ? listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight - 1 : listEl.scrollTop > 0);
      if (Math.abs(dx) > Math.abs(dy) || rolls || sheet) { touch = null; return; }
      touch.on = true; touch.y = p.clientY; from = sP.to ? 1 : 0;
      unstick = stickTo(touch.el, tmove, tup);
      hold();
    }
    if (e.cancelable) e.preventDefault();
    pull(p.clientY - touch.y);
  });
  const tup = once((e) => {
    if (!touch || [...e.touches].some((q) => q.identifier === touch.id)) return;
    const on = touch.on;
    touch = null; unstick?.(); unstick = null;
    if (on) drop(speed.read(e.timeStamp), e.type === 'touchcancel');
  });
  // touchmove 要拦得住（不让列表跟着滚），不能走模板里的事件属性：那样挂上去的是 passive 的
  function touches(node) {
    const soft = { passive: true }, hard = { passive: false }, ON = [['touchstart', tdown, soft], ['touchmove', tmove, hard], ['touchend', tup, soft], ['touchcancel', tup, soft]];
    for (const [k, f, o] of ON) node.addEventListener(k, f, o);
    return { destroy() { for (const [k, f, o] of ON) node.removeEventListener(k, f, o); } };
  }

  // —— 点、长按、打字 ——
  let pressT = 0, longed = false, sheetKey = '';
  const elOf = (i) => innerEl?.querySelector(`[data-i="${i}"]`) || null;
  function onpick(i) {
    if (longed) { longed = false; return; }
    if (sheet) { closeSheet(); return; }
    m.hi = i; m.col = 'list'; pickedEl = elOf(i);
    m.origin = () => pickedEl;
    mutate(() => m.enter());
  }
  function ondown(e, i) {
    longed = false;
    clearTimeout(pressT);
    if (e.target.closest('button, .tg')) return;
    pressT = setTimeout(() => { longed = true; openSheet(i); }, 430);
  }
  const onup = () => clearTimeout(pressT);
  function onmenu(e, i) { e.preventDefault(); if (!longed) { longed = true; openSheet(i); } }
  function openSheet(i) {
    clearTimeout(pressT);
    if (phase !== 'open') return;
    m.hi = i;
    if (m.actions.length < 2) return;
    inputEl?.blur();
    pickedEl = elOf(i); m.origin = () => pickedEl;
    pickedEl?.setAttribute('data-held', '');
    sheetKey = m.cur?.key || '';
    sheet = gone = true; sQ.to = 1;
    drive.wake(2);
  }
  function closeSheet() { sheet = false; sQ.to = 0; pickedEl?.removeAttribute('data-held'); drive.wake(2); }
  $effect(() => { if (sheet) return pushBackLayer(closeSheet, { screen: null, name: 'palette-actions' }); });
  // 动作卡对着的是那一条、不是第几条：开着的时候列表重排了，跟着它走；它不在了就收起
  $effect(() => {
    if (!sheet) return;
    const i = m.flat.findIndex((x) => x.key === sheetKey);
    untrack(() => { if (i < 0) closeSheet(); else if (i !== m.hi) m.hi = i; });
  });
  // 等那一页打开的时候，点的那一行垫着底
  $effect(() => { const on = m.leaving; untrack(() => { if (on) pickedEl?.setAttribute('data-held', ''); }); });
  function fromSheet(fn) { closeSheet(); return mutate(fn); }

  function oninput(e) { m.setText(e.currentTarget.value); if (e.currentTarget.value !== m.text) e.currentTarget.value = m.text; }
  function onkey(e) {
    if (m.leaving) { if (e.key === 'Escape') m.close(); if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); } return; }   // 正等着那一页：只认叫停
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }   // 同 Palette.svelte：按住不放只算一下
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); pickedEl = elOf(m.hi); m.origin = () => pickedEl; mutate(() => m.enter(e.ctrlKey || e.metaKey)); return; }
    if (m.key(e)) { e.preventDefault(); e.stopPropagation(); }
  }
  $effect(() => { const s = m.text; if (inputEl && inputEl.value !== s) inputEl.value = s; });
  // 接着键盘：选中的那一条滚到看得见；焦点不在输入框里时 Esc 也收得掉
  $effect(() => { const i = m.hi; untrack(() => { if (keyed && phase === 'open' && T?.scroll) elOf(i)?.scrollIntoView({ block: 'nearest' }); }); });
  function onEsc(e) { if (e.key === 'Escape' && !e.defaultPrevented && phase === 'open' && (m.open || m.leaving)) { e.preventDefault(); if (sheet) closeSheet(); else m.close(); } }
  // 名字那里：收回胶囊，接着长成账户菜单
  function onwho() { m.close(); after = () => { ui.loginOpen = true; }; }

  // 滚到哪一组，头上就写哪一组
  function onscroll() {
    const y = listEl.scrollTop;
    fade();
    headIn = [...innerEl.children].map((c) => { let id = ''; for (const el of c.querySelectorAll('.gh')) { if (el.offsetTop > y + 10) break; id = el.dataset.g; } return id; });
    for (const r of R) r.top = PULL.head + r.el.offsetTop - y;
  }
  // 换了范围、开始搜：回到最上面
  $effect(() => { void m.scope; void m.text; void m.flow; untrack(() => { if (listEl) { listEl.scrollTop = 0; headIn = []; } }); });
  function placePad(snap) {
    const b = toolsEl?.querySelector('[data-on]');
    if (!b) { sW.to = 0; if (snap) sW.snap(0); return; }
    sX.to = b.offsetLeft; sW.to = b.offsetWidth;
    if (snap || sW.x < 1) { sX.snap(sX.to); sW.snap(sW.to); }
  }
  // 明暗换了、玻璃退到磨砂：重摆一遍；图标的明暗也跟着主页换，重抄一份（主页先换完）
  $effect(() => { void dark; void glassy; untrack(() => { if (shown) tick().then(() => { if (!shown || phase === 'pull') return; icons = cloneDock(dockEl, iconsEl, z.dock); drive.wake(2); }); }); });
</script>

<svelte:window onkeydown={onEsc} />
{#if shown}
  <div class="pp i27ink collab-ink" class:dark class:frost={!glassy} class:page={ui.screen !== 'home'} class:idle={!live} class:ready class:busy={m.busy} use:touches inert={!live}>
    <button type="button" class="scrim" bind:this={scrimEl} tabindex="-1" aria-label={t('关闭')} onclick={() => (sheet ? closeSheet() : m.close())}>
      {#if glassy}<canvas class="sbc" use:backdrop={{ blur: CARD.fanBlur, z: 1900, fill: () => ({ c: dark ? 0 : 1, a: veil }) }} aria-hidden="true"></canvas>{/if}
      <i class="dim" style:--v={veil}></i>
    </button>

    <!-- 上面那块：胶囊 → 面板 -->
    <div class="pn" bind:this={pnEl} role="dialog" aria-modal="true" aria-label={t('命令面板')}>
      {#if glassy}<i class="plate" bind:this={plateA} use:glass={GA} aria-hidden="true"></i>{:else}<i class="plate" bind:this={plateA} aria-hidden="true"></i>{/if}
      <div class="wob" bind:this={wobA}>
        <div class="hds" bind:this={headEl}>{#each heads as h}<span class="hd">{h}</span>{/each}</div>
        {#if who}
          <button type="button" class="who" class:cut={who.cut} bind:this={whoEl} tabindex="-1" aria-label={t('账户')} onclick={onwho}>{who.text}</button>
        {/if}
        <div class="list" class:roll class:typing={(keyed || !!m.text) && !sheet} bind:this={listEl} role="listbox" aria-label={t('结果')} {onscroll}>
          <div class="inner" class:two bind:this={innerEl}>
            {#each cols as c, k (k)}
              <div class="col"><Groups groups={c} {m} {dark} phone first={false} hint={!k} enter={fx.enter} {mutate} {onpick} {ondown} {onup} {onmenu} /></div>
            {/each}
          </div>
        </div>
        <div class="foot" bind:this={footEl}>
          {#if m.receipt}
            {#key m.receipt.id}
              <span class="rc" class:err={m.receipt.err}>
                <Pi name={m.receipt.err ? 'warn' : 'check'} size={14} sw={1.8} /><span class="rct">{m.receipt.text}</span>
                {#if m.receipt.undo}<button type="button" class="rbtn" onclick={() => mutate(() => m.undo())}>{t('撤销')}</button>{/if}
                {#if m.receipt.open}<button type="button" class="rbtn" onclick={() => m.openReceipt()}>{t('打开')}</button>{/if}
              </span>
            {/key}
          {/if}
          <button type="button" class="grip" bind:this={gripEl} tabindex="-1" aria-label={t('收起')} onclick={() => m.close()}><i></i></button>
        </div>
      </div>
    </div>

    <!-- 下面那块：Dock → 搜索框 → 选中那一行的动作卡 -->
    <div class="br" bind:this={brEl}>
      {#if glassy}<i class="plate" bind:this={plateB} use:glass={GB} aria-hidden="true"></i>{:else}<i class="plate" bind:this={plateB} aria-hidden="true"></i>{/if}
      <div class="wob" bind:this={wobB}><div class="bar" bind:this={barEl}>
        <div class="icons" bind:this={iconsEl} aria-hidden="true" inert></div>
        <div class="tools" bind:this={toolsEl} inert={!tools} role={m.flow ? undefined : 'tablist'} aria-label={m.flow ? undefined : t('范围')}>
          {#if m.flow}
            <span class="chip head">{m.flow.cmd.label}</span>
            {#each m.flow.cmd.params.slice(0, m.flow.step) as p (p.id)}
              <span class="chip">{#if m.flow.shown[p.id]?.agent}<Mark agent={m.flow.shown[p.id].agent} bare size={15} {dark} />{/if}<span>{m.flow.shown[p.id]?.label}</span></span>
            {/each}
            {#if m.flow.cmd.params.length > 1}
              <span class="prog" aria-label={t('第 {i} / {n} 步', { i: m.flow.step + 1, n: m.flow.cmd.params.length })}>{#each m.flow.cmd.params as p, i (p.id)}<i class:on={i <= m.flow.step}></i>{/each}</span>
            {/if}
          {:else}
            <i class="pad" bind:this={padEl}></i>
            {#each SCOPES as s (s.id)}
              <button type="button" class="sc" role="tab" tabindex="-1" aria-selected={m.scope === s.id} data-on={m.scope === s.id ? '' : undefined}
                onpointerdown={(e) => e.preventDefault()} onclick={() => m.setScope(s.id)}>{NAME[s.id]()}</button>
            {/each}
          {/if}
        </div>
        <label class="line" inert={sheet}>
          <span class="lens" bind:this={lensEl}><Pi name={m.flow ? m.flow.cmd.icon || 'cmd' : 'search'} size={20} sw={1.6} /></span>
          <span class="field" bind:this={lineEl}>
            <input bind:this={inputEl} type="text" spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="go" placeholder={hint} aria-label={hint}
              {oninput} onkeydown={onkey} onfocus={() => (focused = true)} onblur={() => (focused = false)} />
            {#if m.text || m.flow}
              <button type="button" class="clr" tabindex="-1" aria-label={t('清除')} onpointerdown={(e) => e.preventDefault()} onclick={(e) => { e.preventDefault(); m.clearInput(); if (m.flow) m.flowBack(); }}><Pi name="x" size={12} sw={2} /></button>
            {/if}
          </span>
        </label>
        {#if gone}
          <div class="sheet" bind:this={sheetEl} inert={!sheet}><Preview {m} it={m.cur} {dark} compact mutate={fromSheet} /></div>
        {/if}
      </div></div>
    </div>
  </div>
{/if}

<style>
  /* 字色比全局那套深一档：落在玻璃上，最暗的那一截也要有 4.5 : 1 */
  .pp { --i-label2: rgba(29, 27, 24, .76); --i-label3: rgba(29, 27, 24, .68); --i-label4: rgba(29, 27, 24, .22); --i-fill1: rgba(29, 27, 24, .12); --i-knob: #fff; --i-knob-on: #fff;
        --sel: rgba(29, 27, 24, .08); --gh: rgba(29, 27, 24, .68); --row-h: 56px;
        position: fixed; inset: 0; z-index: 150; font-family: var(--sans); color: var(--i-label); -webkit-font-smoothing: antialiased;
        user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .pp.dark { --i-label: #f6f2ea; --i-label2: rgba(246, 242, 234, .78); --i-label3: rgba(246, 242, 234, .66); --i-label4: rgba(246, 242, 234, .2); --i-fill1: rgba(246, 242, 234, .16); --i-knob: #f1ece2; --i-knob-on: #151412;
        --sel: rgba(255, 255, 255, .11); --gh: rgba(246, 242, 234, .66); }
  /* 预备着（手指刚落下）：几乎全透明、不接事件。不用 visibility: hidden——那样不光栅化，拉动的第一帧才头一回画这些字 */
  .pp.idle { opacity: .004; pointer-events: none; }
  button { border: 0; margin: 0; padding: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }

  .scrim { position: absolute; inset: 0; opacity: 0; will-change: opacity; touch-action: none; }
  .sbc { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .dim { position: absolute; inset: 0; background: rgba(255, 255, 255, var(--v)); }
  .dark .dim { background: rgba(0, 0, 0, var(--v)); }
  /* 原生画玻璃时整屏虚化也是原生画的（它们垫在网页底下），网页这层不再盖 */
  :global(html.nh-home) .pp:not(.page) :is(.sbc, .dim) { display: none; }
  .frost .dim { background: rgba(24, 21, 17, .22); }
  .frost.dark .dim { background: rgba(0, 0, 0, .46); }

  .pn, .br { position: absolute; pointer-events: none; }
  /* 玻璃单独一层，字不在它里面：它每帧换尺寸，字不用跟着重排 */
  .plate { position: absolute; isolation: isolate; pointer-events: auto; touch-action: none; }
  /* 玻璃没画上（分页里、没有 WebGPU、壁纸还没出帧、GPU 正在重建）：磨砂。画上之后引擎给它挂 data-glass */
  :global(.pp .plate:not([data-glass])) { background: rgba(250, 249, 246, calc(.4 + .46 * var(--k, 1))); -webkit-backdrop-filter: blur(24px) saturate(1.5); backdrop-filter: blur(24px) saturate(1.5);
                  box-shadow: 0 10px 34px rgba(0, 0, 0, .16), inset 0 0 0 .5px rgba(255, 255, 255, .6); }
  :global(.pp.dark .plate:not([data-glass])) { background: rgba(20, 20, 22, calc(.34 + .5 * var(--k, 1))); box-shadow: 0 14px 40px rgba(0, 0, 0, .44), inset 0 0 0 .5px rgba(255, 255, 255, .15); }
  .wob, .bar { position: absolute; inset: 0; }

  /* —— 面板 —— 头和胶囊同高，名字还在原来的地方，小标题在左边 */
  .hds { position: absolute; left: 0; right: 0; top: 0; height: 40px; padding: 0 8px; display: flex; gap: 12px; will-change: opacity, transform; }
  .hd { flex: 1; min-width: 0; padding-left: 12px; line-height: 40px; font-size: 13px; font-weight: 600; letter-spacing: .01em; color: var(--gh); white-space: nowrap; }
  .who { position: absolute; height: 20px; font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
         font-size: 14px; line-height: 20px; font-weight: 600; letter-spacing: .02em; text-align: left; white-space: nowrap; will-change: opacity; }
  .who::after { content: ''; position: absolute; inset: -12px -16px; }
  .who.cut { -webkit-mask: linear-gradient(90deg, #000 calc(100% - 22px), transparent); mask: linear-gradient(90deg, #000 calc(100% - 22px), transparent); }
  .list { position: absolute; left: 0; right: 0; top: 40px; overflow: hidden; touch-action: none; }
  .list.roll { overflow-y: auto; touch-action: pan-y; overscroll-behavior: contain; scrollbar-width: none;
               --m: linear-gradient(to bottom, transparent, #000 var(--ft, 0px) calc(100% - var(--fb, 0px)), transparent); -webkit-mask-image: var(--m); mask-image: var(--m); }
  .list.roll::-webkit-scrollbar { display: none; }
  .inner { position: relative; padding: 0 8px; }
  .inner.two { display: flex; gap: 12px; align-items: flex-start; }
  .col { flex: 1; min-width: 0; }
  .ready .list :global(.row) { pointer-events: auto; }
  .list :global(.row) { pointer-events: none; will-change: opacity, transform; border-radius: 20px; }
  .list :global(.gh) { height: 36px; padding-top: 16px; font-size: 13px; letter-spacing: .01em; will-change: opacity, transform; }
  /* 手指底下垫一层，松手化开 */
  .list :global(.row)::before { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--sel); opacity: 0; transition: opacity .28s linear; pointer-events: none; }
  .list :global(.row:active)::before, .list :global(.row[data-held])::before { opacity: 1; transition-duration: .05s; }
  /* 打着字的时候：键盘上的回车会执行哪一条 */
  .list.typing :global(.row[data-on]:not(:active))::before { opacity: .6; }

  .foot { position: absolute; left: 0; right: 0; top: 0; height: 0; }
  .grip { position: absolute; left: 50%; bottom: 0; width: 88px; height: 22px; margin-left: -44px; display: grid; place-items: center; will-change: opacity; touch-action: none; }
  .ready .grip, .ready .who, .ready .rc { pointer-events: auto; }
  .grip i { width: 34px; height: 4px; margin-top: 4px; border-radius: 2px; background: var(--i-label4); }
  .rc { position: absolute; left: 20px; right: 14px; bottom: 22px; height: 34px; display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 18px; color: var(--i-label); }
  .rc.err { color: var(--c-err-ink); }
  .rct { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .rbtn { flex: none; height: 28px; padding: 0 12px; border-radius: 14px; background: var(--i-fill1); font-size: 13px; font-weight: 600; color: var(--i-label); }

  /* —— 搜索框 —— 里面的东西都贴着底边排，玻璃往上长 */
  .bar { will-change: transform; }
  .icons { position: absolute; bottom: 0; }
  .line { position: absolute; left: 0; right: 0; bottom: 0; height: 56px; display: flex; align-items: center; gap: 12px; padding: 0 10px 0 20px; }
  .ready .line, .ready .tools { pointer-events: auto; }
  .lens { flex: none; width: 20px; height: 20px; display: grid; place-items: center; color: var(--i-label); opacity: 0; will-change: opacity, transform; }
  .busy .lens { color: var(--i-label3); }
  .field { flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; opacity: 0; will-change: opacity, transform; }
  input { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: none; font: inherit; font-size: 17px; letter-spacing: -.2px; color: var(--i-label); caret-color: var(--i-label); user-select: text; -webkit-user-select: text; }
  input::placeholder { color: var(--i-label2); opacity: 1; }
  .clr { flex: none; width: 36px; height: 36px; display: grid; place-items: center; position: relative; color: var(--i-label2); }
  .clr::before { content: ''; position: absolute; width: 22px; height: 22px; border-radius: 50%; background: var(--i-fill1); }
  .tools { position: absolute; left: 8px; right: 8px; bottom: 54px; height: 34px; display: flex; align-items: center; opacity: 0; will-change: opacity, transform; }
  .sc { position: relative; flex: 1; min-width: 0; height: 34px; font-size: 13px; font-weight: 500; color: var(--i-label2); white-space: nowrap; border-radius: 17px; }
  .sc[data-on] { color: var(--i-label); font-weight: 600; }
  .pad { position: absolute; left: 0; top: 0; width: 0; height: 34px; border-radius: 17px; background: var(--sel); will-change: transform, width; }
  .chip { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 5px; height: 26px; margin-right: 6px; padding: 0 10px; border-radius: 13px; background: var(--sel); font-size: 13px; white-space: nowrap; }
  .chip span { overflow: hidden; text-overflow: ellipsis; }
  .chip.head { flex: none; margin-left: 4px; background: var(--i-accent); color: var(--i-on-accent); font-weight: 600; }
  .prog { margin-left: auto; display: flex; gap: 4px; padding-right: 8px; }
  .prog i { width: 12px; height: 3px; border-radius: 2px; background: var(--i-label4); }
  .prog i.on { background: var(--i-label); }

  .sheet { position: absolute; left: 0; right: 0; bottom: 0; max-height: 62vh; padding-bottom: 10px; overflow: hidden auto; scrollbar-width: none; pointer-events: auto; }
  .sheet::-webkit-scrollbar { display: none; }
  .sheet[inert] { pointer-events: none; }
  /* 还没轮到的先藏着：一挂上就整块露出来会比玻璃快一帧 */
  .sheet :global(:is(.ph, .act)) { opacity: 0; will-change: opacity, transform; }
</style>
