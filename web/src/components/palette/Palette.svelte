<script>
  // 电脑上的命令面板（Ctrl / ⌘ + K；用手指的屏是 PullPanel）。四个分页和主页共用，所以只用墨色，不带哪一家的品牌色。
  //
  // 两块玻璃，和手机上是同一套材质、同一套动作：
  //   下面  Dock 原地变成搜索框，图标沉下去、放大镜浮上来（lib/palette/pull.js 的 barAt / iconAt）
  //   上面  面板从它背后升起来，再和它分开（lib/palette/rise.js）。里面左边是结果，右边是细看：上半看、下半做
  // 主页上由玻璃引擎画，折射壁纸；分页里网页拿不到背后的像素，换成 ./pane.js 那一种，折射的是页面本身，没有 Dock 就从一颗小水珠长出来。
  // 用哪一种在呼出的那一刻定，开着的时候不换（动画途中换材质会闪）。
  //
  // 一个循环推全部（lib/palette/drive.js）：外形、材质、字、图标、背后的虚化读同两个进度，写完当场 glassFlush()。不挂任何 CSS 过渡。
  // 交接同手机：起手那一帧把 Dock 藏起来，由下面这块从同样的外框接着动；收完那一帧还回去。
  import '../ios27/ink.css';
  import '../collab/tokens.css';
  import { flushSync, tick, onDestroy, setContext, untrack } from 'svelte';
  import Groups from './Groups.svelte';
  import Preview from './Preview.svelte';
  import Pi from './Pi.svelte';
  import Mark from '../collab/Mark.svelte';
  import { cloneDock } from './dock.js';
  import { pane } from './pane.js';
  import { NAME, HINT } from './words.js';
  import { glass, backdrop, drive as glassDrive, glassFlush, glassState, jellyHandoff } from '../collab/glass/engine.svelte.js';
  import { nextFrame } from '../collab/glass/frame.js';
  import { calm } from '../collab/calm.js';
  import { CARD } from '../collab/glass/materials.js';
  import { SCOPES } from '../../lib/palette/view.js';
  import { createDrive, easeOut } from '../../lib/palette/drive.js';
  import { createRowFx } from '../../lib/palette/rowFx.js';
  import { held } from '../../lib/palette/held.svelte.js';
  import { stiff, smooth, still, barAt, lensAt, hintAt } from '../../lib/palette/pull.js';
  import { RISE, RISE_SPRING, places, seedOf, riseAt, sheetAt, peekAt, dusk } from '../../lib/palette/rise.js';
  import { ui } from '../../lib/state.svelte.js';
  import { t, tc } from '../../lib/i18n.js';

  let { m, dark = false } = $props();
  setContext('ios27', { get dark() { return dark; }, ink: true });

  const LEGEND = SCOPES.filter((s) => s.ch), PAD = 8;
  let vw = $state(innerWidth), vh = $state(innerHeight);
  const two = $derived(!m.sys && vw >= RISE.two);
  $effect(() => { m.narrow = !two; });
  const placeholder = $derived(m.flow ? m.param.label + (m.param.hint ? ' · ' + m.param.hint : '') : HINT[m.scope]());
  const layout = $derived.by(() => { let i = 0; return m.view.groups.map((g) => ({ ...g, rows: g.items.map((it) => ({ it, i: i++ })) })); });
  const primary = $derived(m.actions[0]);
  const tabHint = $derived(m.cur?.kind === 'ask' || (m.cur?.kind === 'nl' && primary?.id === 'ask') ? (m.askAgents.length > 1 ? t('切换 agent') : '') : m.actions.length > 1 && two ? tc('palette', '操作') : '');
  const scopeCh = $derived(SCOPES.find((s) => s.id === m.scope)?.ch || '');

  let shown = $state(false), live = $state(false), on = $state(false), painted = $state(false);   // on：接键盘与点按（收起途中不接：候选还留着，多按一下会把动作再做一遍）；painted：这一趟由玻璃引擎画（主页）
  let scrimEl = $state(), pnEl = $state(), plateA = $state(), wobA = $state(), clipEl = $state(), resEl = $state(), listEl = $state(), innerEl = $state(), padEl = $state(), peekEl = $state();
  let brEl = $state(), plateB = $state(), wobB = $state(), barEl = $state(), iconsEl = $state(), leadEl = $state(), leadIn = $state(), lineEl = $state(), inputEl = $state(), endEl = $state();
  let pvBodyEl = $state(), apadEl = $state(), actsEl = $state(), rcptEl = $state();
  // 背后虚化之上再盖多浓：主页上同手机；分页里没有整屏虚化，压暗一点让两块浮起来，又不能暗到折射不出页面
  const veil = $derived(painted ? (dark ? 0.14 : 0.26) : dark ? 0.42 : 0.2);

  // ———————————————— 驱动 ————————————————
  let driving = false, drove = false, wet = false, last = 0;   // wet：分页里那两块的果冻身体还在晃
  const drive = createDrive(render, {
    // 收起的全程、面板等着起步的那几帧：没有弹簧在动也接着跑
    next: nextFrame, keep: () => wet || phase === 'shut' || (live && phase === 'open' && sP.to < 1),
    onStart() { if (!driving) { last = 0; driving = true; drove = painted; if (drove) glassDrive(true); } },
    // 停的时候按起步时登记的撤，不看这一刻在哪：面板开着时点一条结果就进了分页
    onStop() { if (driving) { driving = false; if (drove) glassDrive(false); drove = false; } },
  });
  const spr = ([period, zeta], eps) => drive.spring(0, stiff(period), zeta, eps);
  const sP = spr(RISE_SPRING.up, 0.0008), sD = spr(RISE_SPRING.dock, 0.0012);
  const sPadY = drive.spring(0, 900, 0.92, 0.15), sPadH = drive.spring(52, 900, 1, 0.15), sPadA = drive.spring(1, 520, 1, 0.004);
  const sAY = drive.spring(0, 900, 0.92, 0.15), sAA = drive.spring(0, 520, 1, 0.004);
  const leadTw = drive.tween(), pvTw = drive.tween(), rcptTw = drive.tween();
  leadTw.end(); pvTw.end(); rcptTw.end();
  let phase = 'off';                       // off / arm 挂好了还看不见 / open / shut
  let at = ui.screen, homeEl = null, dockEl = null, z = null, T = null, icons = null, paneA = null, paneB = null, K = 0;
  let staged = false, padLive = false, springNext = false, lastView = null, lastKey = '';
  const geo = { a: { x: 0, y: 0, w: 480, h: 68, r: 30, tone: 0, lift: 0 }, b: { x: 0, y: 0, w: 480, h: 68, r: 30, tone: 0 } };
  const moving = () => phase === 'shut' || sP.to < 1 || !sP.idle || !sD.idle;

  const fx = createRowFx(drive, { rows: () => innerEl?.querySelectorAll('.row, .gh') || [], busy: moving });
  function mutate(fn) { springNext = true; return fx.mutate(fn, tick); }

  // ———————————————— 开合 ————————————————
  $effect(() => { const open = m.open, leaving = m.leaving; untrack(() => { if (open) doOpen(); else if (!leaving && phase === 'open') doClose(); }); });
  let turn = 0;
  function pace(open) {
    const set = (s, [period, zeta]) => s.set(stiff(period), zeta);
    set(sP, open ? RISE_SPRING.up : RISE_SPRING.down); set(sD, open ? RISE_SPRING.dock : RISE_SPRING.undock);
  }
  /** 挂好、量好，摆成合着的样子（看不见，Dock 还是主页自己的那块） */
  function mount() {
    phase = 'arm'; m.hold = true;
    at = ui.screen; live = false; painted = at === 'home' && glassState.on;   // 主页上玻璃引擎就绪了才用它：刚打开页面、显卡设备还没起来时用另一种，不露磨砂底
    m.stay = at === 'home';
    homeEl = at === 'home' ? document.querySelector('.home, .dh') : null;
    dockEl = homeEl?.querySelector('[data-home-dock]') || null;
    sP.snap(0); sD.snap(0); padLive = false; lastView = null; fx.clear();
    shown = true;
    flushSync();
    if (!painted) { paneA = pane(plateA, paneOpts(() => wobA, 0.3)); paneB = pane(plateB, paneOpts(() => wobB, 0.7)); }
    place();
    icons = cloneDock(dockEl, iconsEl, z.dock);
    apply(0);
  }
  /** 预热：主页闲下来时在看不见的地方挂一次、过几帧撤掉。头一次排这些字、建那两块画布要几十毫秒，不预热就落在第一次展开的半路上 */
  export function warm() {
    if (phase !== 'off' || m.open) return;
    m.arm(); mount(); measure(true);
    let n = 5;
    const my = ++turn, next = () => { if (phase !== 'arm' || my !== turn) return; if (--n > 0) nextFrame(next); else off(); };
    nextFrame(next);
  }
  async function doOpen() {
    const my = ++turn;
    if (phase === 'open') return;
    const fresh = phase === 'off' || phase === 'arm';
    if (phase === 'off') mount();
    phase = 'open'; m.hold = on = true;
    flushSync();                           // 先解开 inert，焦点才给得进去
    pace(true);
    inputEl?.focus({ preventScroll: true });
    await tick();
    if (my !== turn) return;
    measure(true);
    if (fresh) {
      apply(0);
      // 主页上头一次呼出，玻璃引擎要现建一块画布：等它画上再把 Dock 换下来，最多等 150 毫秒
      await glassPainted();
      if (my !== turn || phase !== 'open') return;
    }
    borrow(true); live = true; flushSync();
    if (calm()) { sP.snap(1); sD.snap(1); } else { sD.to = 1; if (sP.x > 0.02) sP.to = 1; }
    drive.wake(2);
  }
  function doClose() {
    turn++;
    if (phase !== 'open') return;
    if (!live) { off(); return; }          // 还没露面就叫停了
    phase = 'shut'; on = false;
    inputEl?.blur();
    pace(false);
    sP.to = 0;
    if (calm()) { sP.snap(0); sD.snap(0); }
    drive.wake(2);
  }
  const borrow = (on) => { if (dockEl) dockEl.style.visibility = on ? 'hidden' : ''; held.dock = on && !!dockEl; if (!on) { homeEl?.classList.remove('nh-dt'); homeEl?.style.removeProperty('--nh-under'); } };
  function off() {
    phase = 'off'; shown = live = on = false; K = 0; padLive = false; staged = false; icons = null; wet = false;
    paneA?.destroy(); paneB?.destroy(); paneA = paneB = null;
    fx.clear();
    m.hold = false; m.origin = null; m.close();
  }
  function finish() {
    sP.snap(0); sD.snap(0);
    apply(0);
    if (painted && dockEl) jellyHandoff(plateB, dockEl);
    borrow(false); off();
    flushSync();
    glassFlush();
  }
  // 已经换到别的分页了：那一页盖住了一切，当场撤掉
  $effect.pre(() => { const s = ui.screen; untrack(() => { if (phase !== 'off' && s !== at) { turn++; borrow(false); off(); } }); });
  // 开着的时候被换掉（笔记本翻成平板，换成手指那套）：Dock 还回去，候选交给接手的那一个
  onDestroy(() => { turn++; drive.stop(); if (phase === 'off') return; borrow(false); paneA?.destroy(); paneB?.destroy(); phase = 'off'; m.hold = false; m.origin = null; if (!m.open) m.leave(); });

  function glassPainted() {
    if (!painted) return Promise.resolve();
    const done = () => glassState.native || (!!plateA?.dataset.glass && !!plateB?.dataset.glass);
    if (done()) return Promise.resolve();
    return new Promise((res) => {
      const t0 = performance.now();
      const poll = () => { if (!shown || done() || performance.now() - t0 > 150) res(); else { glassFlush(); requestAnimationFrame(poll); } };
      requestAnimationFrame(poll);
    });
  }

  // ———————————————— 摆位置 ————————————————
  function place() {
    if (!pnEl) return;
    const r = dockEl?.getBoundingClientRect(), dock = r?.width > 2 ? { x: r.left, y: r.top, w: r.width, h: r.height, r: 30 } : null;
    T = places({ vw, vh, two, dockBottom: dock ? Math.max(12, vh - dock.y - dock.h) : RISE.bottom });
    z = { dock: dock || seedOf(T.bar), own: !dock };
    const box = (el, x, y, w, h) => Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    box(pnEl, T.panel.x, T.panel.y, T.panel.w, T.panel.h);
    box(brEl, T.bar.x, T.bar.bottom - T.bar.h, T.bar.w, T.bar.h);
    iconsEl.style.left = z.dock.x - T.bar.x + 'px'; iconsEl.style.height = z.dock.h + 'px';
    paneA?.fit(T.panel.w + 8, T.panel.h + z.dock.h + 24, RISE.radius, T.panel.h);
    paneB?.fit(T.bar.w + 8, Math.max(T.bar.h, z.dock.h) + 12, RISE.radius, T.bar.h);
  }
  $effect(() => { vw; vh; two; untrack(() => { if (shown) tick().then(() => { if (!shown) return; place(); measure(true); apply(0); drive.wake(2); }); }); });

  // ———————————————— 一帧 ————————————————
  const px = (v) => v.toFixed(2) + 'px';
  // 还没露面时里面的东西都按显全了摆，只由最外层压到几乎看不见（.idle）：不透明度正好是 0、乘下来不到一档的层，浏览器根本不画，
  // 要等头一回显出来那一帧才光栅化、才编那几层裁切用的着色器
  const op = (v) => (live ? v : 1).toFixed(3);
  const shift = (el, y, x = 0) => { if (el) el.style.transform = x || y ? `translate3d(${px(x)}, ${px(y)}, 0)` : ''; };
  function render() {
    if (!shown || !T || phase === 'off') return;
    const now = performance.now(), dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    // 先后：Dock 先开始抽宽，面板随后从它背后升起来；收的时候反过来
    if (phase === 'open' && live && sD.x > 0.1) sP.to = 1;
    if (phase === 'shut') {
      if (sP.x < 0.75) sD.to = 0;
      if (sP.x <= 0 && sD.x < 0.008) { finish(); return; }
    }
    apply(dt);
    if (painted) glassFlush();
  }
  function plate(el, g, o) {
    Object.assign(el.style, { left: (g.x - o.x).toFixed(3) + 'px', top: (g.y - o.y).toFixed(3) + 'px', width: g.w.toFixed(3) + 'px', height: g.h.toFixed(3) + 'px', borderRadius: px(g.r) });
    el.style.setProperty('--k', g.tone.toFixed(3));
  }
  function apply(dt) {
    if (!plateA || !plateB || !T) return;
    const p = Math.max(0, sP.x), d = Math.max(0, sD.x), oB = { x: T.bar.x, y: T.bar.bottom - T.bar.h };
    const b = geo.b = barAt(d, z, T.bar), a = geo.a = riseAt(p, z, b, T.panel);
    K = dusk(p);
    scrimEl.style.opacity = K.toFixed(3);
    if (glassState.native && homeEl) { homeEl.classList.add('nh-dt'); homeEl.style.setProperty('--nh-under', (1 - smooth(0, 0.3, p)).toFixed(3)); }
    const alpha = z.own ? smooth(0, 0.22, d) : 1;
    if (painted) { plate(plateA, a, T.panel); plate(plateB, b, oB); }
    else {
      const go = driving && !calm();
      const wa = paneA.draw({ ...a, x: a.x - T.panel.x, y: a.y - T.panel.y }, { dark, org: T.panel, dt, driving: go, a: alpha * smooth(0, 0.06, p), lift: a.lift });
      const wb = paneB.draw({ ...b, x: b.x - oB.x, y: b.y - oB.y }, { dark, org: oB, dt, driving: go, a: alpha });
      wet = wa || wb;
    }

    // 面板里的：整张跟着玻璃的上沿升起来，左边的贴左沿、右边的贴右沿，玻璃的边在哪就裁到哪
    const edge = a.y - T.panel.y;
    if (moving()) {
      const l = a.x - T.panel.x, r = T.panel.x + T.panel.w - a.x - a.w, foot = T.panel.y + T.panel.h - a.y - a.h;
      // 还没露面时裁一个整张的：里面的东西都要先画出来，裁切用的那层也要先建好（头一回建要几十毫秒）
      clipEl.style.clipPath = !live ? `inset(1px 1px 1px 1px round ${px(RISE.radius)})` : `inset(${px(edge)} ${px(r)} ${px(foot)} ${px(l)} round ${px(a.r)})`;
      const y = Math.max(0, edge), v = sheetAt(p), q = peekAt(p, l + r);
      resEl.style.opacity = op(v); shift(resEl, y, Math.max(0, l));
      if (peekEl) { peekEl.style.opacity = op(q); shift(peekEl, y, Math.min(0, -r) + (1 - q) * 26); }
      staged = true;
    } else if (staged) {
      staged = false;
      clipEl.style.clipPath = '';
      for (const el of [resEl, peekEl]) if (el) { el.style.opacity = ''; shift(el, 0); }
    }
    for (const el of fx.sweep()) { const f = fx.of(el); el.style.opacity = f && f.o < 1 ? f.o.toFixed(3) : ''; shift(el, f ? f.y : 0); }
    // 选中底：一块，在行与行之间滑；焦点进了动作那一列，它淡成一半，动作列自己那块亮起来
    if (padEl) { shift(padEl, sPadY.x); padEl.style.height = px(sPadH.x); padEl.style.opacity = padLive ? (0.45 + 0.55 * sPadA.x).toFixed(3) : '0'; }
    if (apadEl) { shift(apadEl, sAY.x); apadEl.style.opacity = sAA.x.toFixed(3); }
    if (pvBodyEl) pvBodyEl.style.opacity = pvTw.p < 1 ? pvTw.p.toFixed(3) : '';
    if (rcptEl) { const q = easeOut(rcptTw.p); rcptEl.style.opacity = q < 1 ? q.toFixed(3) : ''; shift(rcptEl, (1 - q) * 7); }

    // 搜索框里的：都跟着玻璃的边走
    const dy = b.y + b.h - T.bar.bottom, lens = lensAt(d), words = hintAt(d), left = b.x - T.bar.x, right = b.x + b.w - T.bar.x - T.bar.w;
    shift(barEl, still(dy));
    shift(iconsEl, still((z.dock.h - b.h) / 2));
    icons?.paint(d);
    leadEl.style.opacity = op(lens); leadEl.style.transform = lens < 1 || Math.abs(left) > 0.05 ? `translate3d(${px(left)}, ${px((1 - lens) * 10)}, 0) scale(${(0.7 + 0.3 * lens).toFixed(4)})` : '';
    lineEl.style.opacity = op(words); shift(lineEl, 0, left + (1 - words) * 12);
    if (endEl) { endEl.style.opacity = op(words); shift(endEl, 0, right); }
    if (leadIn) { const q = easeOut(leadTw.p); leadIn.style.transform = q < 1 ? `scale(${(0.55 + 0.45 * q).toFixed(4)})` : ''; leadIn.style.opacity = q < 1 ? (0.2 + 0.8 * q).toFixed(3) : ''; }
  }

  // ———————————————— 玻璃 ————————————————
  const under = () => ({ blur: CARD.fanBlur, layers: [{ blur: CARD.fanBlur, a: K }], fills: [{ color: dark ? 'k' : 'w', a: veil * K }], live: K < 0.999 });
  const GA = { radius: () => geo.a.r, size: () => geo.a, morph: true, cap: () => (T ? { w: T.panel.w + 10, h: T.panel.h + z.dock.h + 24 } : null), tone: () => geo.a.tone,
    ink: 'menu', shadow: () => geo.a.lift, under, z: 2001, touch: 'parent', give: 0.3, flow: 0.6, calm, content: () => wobA };
  const GB = { radius: () => geo.b.r, size: () => geo.b, morph: true, cap: () => (T ? { w: T.bar.w + 10, h: Math.max(T.bar.h, z.dock.h) + 16 } : null), tone: () => geo.b.tone * 0.9,
    ink: 'menu', shadow: true, under, z: 2002, touch: 'parent', give: 0.7, calm, content: () => wobB };
  const paneOpts = (content, give) => ({ give, flow: 0.7, calm, content, wake: () => drive.wake() });

  // ———————————————— 量位置 ————————————————
  function measure(snapAll = false) {
    if (!shown || !innerEl) return;
    const row = innerEl.querySelector('.row[data-on]');
    if (row) {
      const y = row.offsetTop, h = row.offsetHeight;
      // 滚到看得见；第一条时连小标题一起露出来
      if (m.hi === 0) listEl.scrollTop = 0;
      else if (y < listEl.scrollTop + 6) listEl.scrollTop = y - 6;
      else if (y + h > listEl.scrollTop + listEl.clientHeight - 14) listEl.scrollTop = y + h - listEl.clientHeight + 14;
      sPadY.to = y; sPadH.to = h;
      if (snapAll || !padLive) { sPadY.snap(y); sPadH.snap(h); }
      padLive = true;
    } else padLive = false;
    const inAct = m.col === 'act' && !!actsEl;
    sPadA.to = inAct ? 0 : 1; sAA.to = inAct ? 1 : 0;
    if (snapAll) { sPadA.snap(sPadA.to); sAA.snap(sAA.to); }
    const a = actsEl?.querySelector(`[data-a="${m.actHi}"]`);
    if (a) {
      const was = sAA.x < 0.02, y = a.offsetTop, h = a.offsetHeight;
      sAY.to = y; if (was || snapAll) sAY.snap(y);
      if (!inAct) actsEl.scrollTop = 0;
      else if (y < actsEl.scrollTop + 4) actsEl.scrollTop = y - 6; else if (y + h > actsEl.scrollTop + actsEl.clientHeight - 4) actsEl.scrollTop = y + h - actsEl.clientHeight + 8;
    }
    drive.wake(1);
  }
  $effect(() => {
    const v = m.view; m.hi; m.col; m.actHi; m.nl; m.scope; m.flow; m.receipt; m.result; m.askAgent;
    const viewChanged = v !== lastView;
    untrack(() => {
      if (!shown) return;
      const doSnap = viewChanged && !springNext;
      lastView = v; springNext = false;
      tick().then(() => measure(doSnap));
    });
  });
  // 换了一条：细看那一栏的内容淡进来
  $effect(() => { const k = m.cur?.key || ''; untrack(() => { if (k !== lastKey) { lastKey = k; if (shown && !moving()) { pvTw.start(130); drive.wake(); } } }); });
  // 范围变了：左边的引导图形弹一下
  let lastScope = 'all', lastFlow = null;
  $effect(() => {
    const sc = m.scope, fl = m.flow?.cmd?.id ?? null;
    untrack(() => { if (sc !== lastScope || fl !== lastFlow) { lastScope = sc; lastFlow = fl; if (shown) { leadTw.start(220); drive.wake(); } } });
  });
  let lastRcpt = 0;
  $effect(() => { const id = m.receipt?.id || 0; untrack(() => { if (id && id !== lastRcpt && shown) { rcptTw.start(200); drive.wake(); } lastRcpt = id; }); });
  // 输入框的值以模型为准（范围前缀被收走时）
  $effect(() => { const s = m.text; if (inputEl && inputEl.value !== s) inputEl.value = s; });
  // 明暗换了：玻璃重画，图标跟着主页换（主页先换完）
  $effect(() => { dark; untrack(() => { if (shown) tick().then(() => { if (!shown) return; icons = cloneDock(dockEl, iconsEl, z.dock); drive.wake(2); }); }); });

  // ———————————————— 指针与键盘 ————————————————
  const elOf = (i) => innerEl?.querySelector(`[data-i="${i}"]`) || null;
  // 去别的分页时，那一页从选中的这一行长出来（在主页上；分页之间是纵深淡换）
  function aimAt(i) { const el = at === 'home' ? elOf(i) : null; m.origin = el && (() => el); }
  function onInput(e) { m.setText(e.currentTarget.value); if (e.currentTarget.value !== m.text) e.currentTarget.value = m.text; }
  function onKey(e) {
    if (phase !== 'open') return;
    if (m.leaving) { if (e.key === 'Escape') m.close(); if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); } return; }   // 正等着那一页：只认叫停
    if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }   // 按住不放只算一下，不然确认那一步会被重复按键答应掉
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); aimAt(m.hi); mutate(() => m.enter(e.ctrlKey || e.metaKey)); return; }
    if (m.key(e)) { e.preventDefault(); e.stopPropagation(); }
  }
  function hover(e, i) { if (e.pointerType === 'mouse' && (e.movementX || e.movementY) && (m.hi !== i || m.col !== 'list')) { m.hi = i; m.col = 'list'; } }
  function clickRow(i) { if (phase !== 'open') return; m.hi = i; m.col = 'list'; aimAt(i); mutate(() => m.enter()); }
  const refocus = () => inputEl?.focus({ preventScroll: true });
</script>

<svelte:window bind:innerWidth={vw} bind:innerHeight={vh} />

{#if shown}
  <div class="pal i27ink collab-ink" class:dark class:painted class:idle={!live} class:busy={m.busy} inert={!on}>
    <button type="button" class="scrim" bind:this={scrimEl} tabindex="-1" aria-label={t('关闭')} onclick={() => m.close()}>
      {#if painted}<canvas class="sbc" use:backdrop={{ blur: CARD.fanBlur, z: 1900, fill: () => ({ c: dark ? 0 : 1, a: veil }) }} aria-hidden="true"></canvas>{/if}
      <i class="dim" style:--v={veil}></i>
    </button>

    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="both" role="dialog" tabindex="-1" aria-modal="true" aria-label={t('命令面板')} onclick={refocus}>
      <!-- 上面那块：结果 ｜ 细看 -->
      <div class="pn" bind:this={pnEl}>
        {#if painted}<i class="plate" bind:this={plateA} use:glass={GA} aria-hidden="true"></i>{:else}<i class="pane" bind:this={plateA} aria-hidden="true"></i>{/if}
        <div class="clip" bind:this={clipEl}><div class="wob" bind:this={wobA}>
          <div class="res" bind:this={resEl}>
            <div class="list" bind:this={listEl} role="listbox" aria-label={t('结果')}>
              <div class="inner" bind:this={innerEl}>
                <span class="pad" bind:this={padEl}></span>
                <Groups groups={layout} {m} {dark} wide={two} enter={fx.enter} {mutate} onpick={clickRow} onhover={hover} />
              </div>
            </div>
            <div class="foot">
              <div class="rcpt">
                {#if m.receipt}
                  {#key m.receipt.id}
                    <span class="rc" class:err={m.receipt.err} bind:this={rcptEl}>
                      <Pi name={m.receipt.err ? 'warn' : 'check'} size={14} sw={1.8} /><span class="rct">{m.receipt.text}</span>
                      {#if m.receipt.undo}<button type="button" class="rbtn" tabindex="-1" onclick={(e) => { e.stopPropagation(); mutate(() => m.undo()); }}>{t('撤销')}</button>{/if}
                      {#if m.receipt.open}<button type="button" class="rbtn" tabindex="-1" onclick={(e) => { e.stopPropagation(); m.openReceipt(); }}>{t('打开')}</button>{/if}
                    </span>
                  {/key}
                {/if}
              </div>
              <div class="hints" aria-hidden="true">
                {#if m.col === 'act'}<span><kbd>←</kbd>{t('返回')}</span>{:else if tabHint}<span><kbd>tab</kbd>{tabHint}</span>{/if}
                {#if primary}<span class="pri"><kbd>↵</kbd>{m.col === 'act' ? m.actions[m.actHi]?.label : primary.label}</span>{/if}
              </div>
            </div>
          </div>
          {#if two}
            <div class="peek" bind:this={peekEl} style:width="{RISE.peek}px" style:margin="{PAD}px">
              <Preview {m} it={m.cur} {dark} {mutate} bind:apadEl bind:actsEl bind:bodyEl={pvBodyEl} />
            </div>
          {/if}
        </div></div>
      </div>

      <!-- 下面那块：Dock → 搜索框 -->
      <div class="br" bind:this={brEl}>
        {#if painted}<i class="plate" bind:this={plateB} use:glass={GB} aria-hidden="true"></i>{:else}<i class="pane" bind:this={plateB} aria-hidden="true"></i>{/if}
        <div class="wobb" bind:this={wobB}><div class="bar" bind:this={barEl}>
          <div class="icons" bind:this={iconsEl} aria-hidden="true" inert></div>
          <span class="lead" bind:this={leadEl}><span class="li" bind:this={leadIn}>
            {#if m.flow}<Pi name={m.flow.cmd.icon || 'cmd'} size={20} />
            {:else if scopeCh}<b class="ch">{scopeCh}</b>
            {:else}<Pi name="search" size={20} sw={1.6} />{/if}
          </span></span>
          <div class="line" bind:this={lineEl}>
            {#if m.flow}
              <span class="chips">
                <span class="chip head">{m.flow.cmd.label}</span>
                {#each m.flow.cmd.params.slice(0, m.flow.step) as p (p.id)}
                  <span class="chip">{#if m.flow.shown[p.id]?.agent}<Mark agent={m.flow.shown[p.id].agent} bare size={16} {dark} />{/if}<span>{m.flow.shown[p.id]?.label}</span></span>
                {/each}
              </span>
            {/if}
            <input bind:this={inputEl} class="in" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="go"
              {placeholder} aria-label={placeholder} oninput={onInput} onkeydown={onKey} />
          </div>
          <div class="end" bind:this={endEl}>
            {#if m.flow}
              {#if m.flow.cmd.params.length > 1}
                <span class="prog" aria-label={t('第 {i} / {n} 步', { i: m.flow.step + 1, n: m.flow.cmd.params.length })}>
                  {#each m.flow.cmd.params as p, i (p.id)}<i class:on={i <= m.flow.step}></i>{/each}
                </span>
              {/if}
            {:else}
              <!-- 范围：就是要打的那个前缀字符本身。名字在悬停提示和读屏里 -->
              <div class="legend" role="tablist" aria-label={t('范围')}>
                {#each LEGEND as s (s.id)}
                  <button type="button" class="pfx" class:on={m.scope === s.id} role="tab" tabindex="-1" aria-selected={m.scope === s.id}
                    title={NAME[s.id]()} aria-label={NAME[s.id]()} onclick={(e) => { e.stopPropagation(); m.setScope(m.scope === s.id ? 'all' : s.id); refocus(); }}>{s.ch}</button>
                {/each}
              </div>
            {/if}
          </div>
        </div></div>
      </div>
    </div>
  </div>
{/if}

<style>
  /* 字号五级：输入 19 ｜ 细看的标题 17 ｜ 标题 15 ｜ 正文 13 ｜ 注记 12。间距走 4 的倍数。字色同手机面板：落在玻璃上，最暗的那一截也要看得清 */
  .pal { --i-label2: rgba(29, 27, 24, .76); --i-label3: rgba(29, 27, 24, .68); --i-label4: rgba(29, 27, 24, .22); --i-fill1: rgba(29, 27, 24, .13); --i-knob: #fff; --i-knob-on: #fff;
         --sel: rgba(29, 27, 24, .075); --card: rgba(255, 255, 255, .2); --cardl: rgba(255, 255, 255, .3);
         position: fixed; inset: 0; z-index: 150; font-family: var(--sans); -webkit-font-smoothing: antialiased; color: var(--i-label);
         user-select: none; -webkit-user-select: none; }
  .pal.dark { --i-label: #f6f2ea; --i-label2: rgba(246, 242, 234, .78); --i-label3: rgba(246, 242, 234, .66); --i-label4: rgba(246, 242, 234, .2); --i-fill1: rgba(246, 242, 234, .17); --i-knob: #f1ece2; --i-knob-on: #151412;
         --sel: rgba(255, 255, 255, .11); --card: rgba(255, 255, 255, .045); --cardl: rgba(255, 255, 255, .06); }

  /* 挂好了还没露面：几乎全透明、不接事件 */
  .pal.idle { opacity: .008; pointer-events: none; }
  .scrim { position: absolute; inset: 0; border: 0; padding: 0; background: none; opacity: 0; cursor: default; will-change: opacity; }
  .sbc { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  /* 主页上是薄白 / 薄黑（同手机）；分页里只压暗 */
  .dim { position: absolute; inset: 0; background: rgba(0, 0, 0, var(--v)); }
  .painted:not(.dark) .dim { background: rgba(255, 255, 255, var(--v)); }
  /* 原生画玻璃时整屏虚化也是原生画的，网页这层不再盖 */
  :global(html.nh-home) .painted :is(.sbc, .dim) { display: none; }

  .both { outline: 0; }
  .pn, .br { position: absolute; }
  /* 玻璃单独一层，字不在它里面：它每帧换尺寸，字不用跟着重排 */
  .plate { position: absolute; isolation: isolate; pointer-events: none; }
  .pane { position: absolute; left: 0; top: 0; width: 0; height: 0; }
  /* 主页上玻璃还没画上的那几帧、GPU 正在重建时：磨砂 */
  :global(.pal .plate:not([data-glass])) { background: rgba(250, 249, 246, calc(.4 + .46 * var(--k, 1))); -webkit-backdrop-filter: blur(24px) saturate(1.5); backdrop-filter: blur(24px) saturate(1.5);
                  box-shadow: 0 10px 34px rgba(0, 0, 0, .16), inset 0 0 0 .5px rgba(255, 255, 255, .6); }
  :global(.pal.dark .plate:not([data-glass])) { background: rgba(20, 20, 22, calc(.34 + .5 * var(--k, 1))); box-shadow: 0 14px 40px rgba(0, 0, 0, .44), inset 0 0 0 .5px rgba(255, 255, 255, .15); }
  .clip, .wob, .wobb, .bar { position: absolute; inset: 0; }

  /* —— 面板 —— */
  .wob { display: flex; min-height: 0; }
  .res { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; will-change: transform, opacity; }
  .list { position: relative; flex: 1; min-height: 0; margin-top: 4px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
          -webkit-mask-image: linear-gradient(to bottom, transparent, #000 8px calc(100% - 28px), transparent); mask-image: linear-gradient(to bottom, transparent, #000 8px calc(100% - 28px), transparent); }
  .list::-webkit-scrollbar { display: none; }
  .inner { position: relative; padding: 8px 8px 12px; }
  .list :global(.row) { border-radius: 22px; }
  .pad { position: absolute; left: 8px; right: 8px; top: 0; height: 52px; border-radius: 22px; background: var(--sel); opacity: 0; pointer-events: none; will-change: transform, height, opacity; }
  /* 细看：玻璃里再嵌一小片，圆角和外面同心。它自己不许再带 overflow: hidden：圆角裁切套在外层的裁切里，头一回画要卡五十来毫秒 */
  .peek { flex: none; margin-left: 0 !important; border-radius: 22px; background: linear-gradient(var(--card), var(--cardl)); min-height: 0; }
  .foot { flex: none; height: 36px; display: flex; align-items: center; gap: 12px; padding: 0 20px 6px; }
  .rcpt { flex: 1; min-width: 0; }
  .rc { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; font-size: 13px; line-height: 18px; color: var(--i-label); will-change: transform, opacity; }
  .rc.err { color: var(--c-err-ink); }
  .rct { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .rbtn { flex: none; height: 24px; margin-left: 6px; padding: 0 10px; border: 0; border-radius: 12px; background: var(--sel); font: inherit; font-size: 12px; font-weight: 600; color: var(--i-label); cursor: pointer; }
  .rbtn + .rbtn { margin-left: 0; }
  .rbtn:hover { background: var(--i-fill1); }
  .hints { flex: none; display: flex; align-items: center; gap: 16px; font-size: 12px; line-height: 16px; color: var(--i-label3); max-width: 64%; }
  .hints span { display: inline-flex; align-items: baseline; gap: 6px; white-space: nowrap; min-width: 0; overflow: hidden; }
  .hints .pri { color: var(--i-label2); }
  kbd { flex: none; font-family: var(--cv-mono); font-size: 11.5px; color: var(--i-label2); }

  /* —— 搜索框 —— */
  .bar { will-change: transform; }
  .icons { position: absolute; bottom: 0; }
  .lead { position: absolute; left: 22px; bottom: 0; width: 20px; height: 60px; display: grid; place-items: center; color: var(--i-label); opacity: 0; will-change: transform, opacity; }
  .li { display: grid; place-items: center; }
  .busy .li { color: var(--i-label3); }
  .ch { font-family: var(--cv-mono); font-weight: 600; font-size: 19px; line-height: 1; }
  .line { position: absolute; left: 56px; right: 200px; bottom: 0; height: 60px; display: flex; align-items: center; gap: 10px; opacity: 0; will-change: transform, opacity; }
  .in { flex: 1; min-width: 60px; height: 100%; border: 0; outline: 0; background: none; font: inherit; font-size: 19px; letter-spacing: -.3px; color: var(--i-label); caret-color: var(--i-label);
        user-select: text; -webkit-user-select: text; }
  .in::placeholder { color: var(--i-label2); opacity: 1; }
  .end { position: absolute; right: 14px; bottom: 0; height: 60px; display: flex; align-items: center; opacity: 0; will-change: transform, opacity; }
  .chips { flex: 0 1 auto; display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
  .chip { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 16px; background: var(--sel); font-size: 15px; color: var(--i-label); white-space: nowrap; }
  .chip span { overflow: hidden; text-overflow: ellipsis; max-width: 170px; }
  .chip.head { flex: none; background: var(--i-accent); color: var(--i-on-accent); font-weight: 600; }
  .prog { flex: none; display: flex; gap: 4px; padding: 0 12px; }
  .prog i { width: 16px; height: 3px; border-radius: 2px; background: var(--i-label4); }
  .prog i.on { background: var(--i-label); }
  .legend { flex: none; display: flex; gap: 2px; }
  .pfx { width: 32px; height: 32px; display: grid; place-items: center; border: 0; padding: 0; border-radius: 16px; background: none; cursor: pointer;
         font-family: var(--cv-mono); font-size: 15px; font-weight: 500; color: var(--i-label3); }
  .pfx:hover { color: var(--i-label); background: var(--sel); }
  .pfx.on { color: var(--i-on-accent); background: var(--i-accent); font-weight: 600; }
</style>
