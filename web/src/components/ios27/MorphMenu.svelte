<script>
  // 液态玻璃菜单，两种出场：
  //   · 按钮菜单：点一下就从按钮长出来（iOS 26「下拉按钮」：Pull-Down Button / GlassMenu）；
  //   · 长按菜单：长按 / 右键时从按压点弹出（iOS 26 上下文菜单：GlassContextMenu 的动作盘）。
  // 长什么样 = kit「Menu」：Liquid Glass - Regular - Medium 圆角 34、上下内距 10；行与 kit Menu Items 同一套排版。
  //           材质对页面实时折射（lib/liquid/glass.js MorphGlass：形状按距离场逐帧重算）；WebKit / Firefox 上同样的形状与边光、只是磨砂不折射（frost.js）。
  // 怎么动（按钮）= sdegenaar/liquid_glass_widgets 1.17.0 GlassMenu（liquid_morph_physics.dart + glass_menu_internal.dart，样稿逐数核对）：
  //           单个不限范围的弹簧 v（展开 k120/c16 初速 0；收起 k200/c21 初速 −3.2），位置走 back-out J 曲线（幅度 2.5，漂移钳 ±8），
  //           尺寸 linearToEaseOut（收起 v^1.4），圆角 easeInExpo 收到 34；按钮幽灵在前 40% 缩没，两块用 SDF 二次平滑并集融合
  //           （融合量 |pathT−sizeT|·150，上限 28）；内容 v>0.25 起淡入、从 0.7 放大；收起越过 0 时交接回真按钮并「撞一下」；
  //           展开后按住菜单可滑动换高亮、松手选中，按住时整块 LiquidStretch（1.02 + 远离锚点方向的拉伸）。
  //           neighbors（按钮旁边的同排玻璃按钮）：终态菜单会盖到的那几个，菜单边缘扫到时并进同一块液滴（SDF 平滑并集），
  //           缩成水滴流进菜单；收起时从退回的菜单边缘滴出来、回到原位，交接回原按钮并弹一下（同 GlassMenu 的交接）。
  //           也可以给函数 (按钮) => 元素数组：每次量几何时现取（按下预热、空闲排练也算得到它们，外包范围和真展开一样大，
  //           展开那一帧不用重建滤镜；给数组的话预热时多半还是空的）。
  //           dripGlass：邻钮滴回来时，它自己的玻璃跟着符号一起按大小显出来（缺省照样稿：滴回来的一路只有实时水滴，交接那一下才换回按钮的玻璃）。
  //           按钮底下是一片纯色时给（电脑工具栏）：实时玻璃没东西可折射、水滴又不带高光边，深色下几乎看不见，只剩符号悬着、交接时玻璃一下冒出来。
  //           样稿 bridge前端设计/液态玻璃组件样稿/顶栏融合菜单demo.html。只在实时液滴材质下有；退路材质照旧盖在上面。
  // 怎么动（长按）= 同库 GlassContextMenu（glass_context_menu.dart）的提交段：190ms 线性时间轴，t>0.12 起动作盘从靠手指那条边、
  //           手指横坐标处 0.4→1 放大（easeOutCubic）、透明度 ×3 淡入，压暗层 easeOut 走前 25%；收起 170ms：前 25% 里淡出并缩到 0.88，
  //           压暗层线性退。按住滑选同上（没有 LiquidStretch）；按住时弹出的（鼠标长按、壁纸长按），同一根手指不松开直接滑进来也能选。
  //           没有原版「行先抬起」那一段：工作空间里长按是「拿起来拖」（lib/dragdrop），原地松手才出菜单。
  // 用法：按钮 <GlassButton bind:el={btn} onclick={() => (open = !open)} /> + <MorphMenu {open} anchor={btn} {items} onclose={() => (open = false)} />；
  //       长按 <MorphMenu {open} point={{ x: e.clientX, y: e.clientY }} ... />（anchor 为空就按 point）。
  //       point 另有三个可选项（贴着一个被按住的物件弹出时用）：side: 'above' 优先放上面；gap 离这一点多远（缺省 14）；
  //       dim: false 不画自己的压暗（调用方在物件浮起时已经压暗过页面了）。
  //   菜单一直挂着（open 只管展开 / 收起，收起动画才放得完）；按钮 / 按压点在展开那一刻取定，收起途中照旧显示收起前那一份
  //   items / title（调用方关菜单时把状态清空也没关系）。items：{ label, symbol?, icon?, tint?, destructive?, disabled?, detail?, checked?, onclick } 或 { sep: true }。
  //   refit()（自定义内容用）：内容换了（面板里切到另一页），按新的自然高度用弹簧改尺寸——贴着按钮的那条边不动，
  //   菜单原地长高 / 缩短，不重开。
  //   按住滑选 / LiquidStretch 只给菜单本身：按在里面的控件上（滑块、开关、输入框、data-no-stretch）不拉伸整块。
  //   header（可选 snippet）：条目上方的一块自定义头（如长按文件菜单顶上的缩略图 + 名称），不参与按住滑选；
  //   同 items 一样在收起途中保留展开时那一份，调用方让它读一份关菜单时不清空的状态即可。
  //   prewarm(el)：按钮是点的那一刻才定的（每行各有一枚「…」、共用一个菜单）时，在那枚按钮的 pointerdown 里调一下，
  //   效果同下面的「按下预热」；anchor 一直是同一枚按钮的不用管，组件自己听它的按下。
  //   warmOn（选择器）：同一件事的省事写法——所在容器里匹配这个选择器的元素被按下时，组件自己做按下预热
  //   （调用方给那几枚会打开本菜单的按钮打个记号就行，不用逐个接 pointerdown）。
  //   onwarm(el)：一份菜单给好几枚按钮共用、内容要到点的那一刻才定时，调用方在这里把「这枚按钮会打开的那一份内容」先填进来
  //   （同步填完，Svelte 的话 flushSync）。按下预热、空闲排练都先问它：内容头一回建出来的排版就不落在展开那一帧上，
  //   预热量到的尺寸也才是展开时真用的尺寸（量错了展开第一帧要重建整条滤镜）。
  // 自定义内容的卡（主页账户卡）另有几项（都不给就是原来的样子）：
  //   onframe(c, closing, sizeT, rehearsing)：每帧把展开进度交给内容，内容按它编排自己的入场；rehearsing＝空闲预热的排练帧（看不见），
  //     这一帧只摆内容、别借机启动别的动画（起了液态控件，预热见有东西在动就让路、过会儿重来，没完没了）。收完再调一次 (0, false, 0)。
  //   dim / dimRgb：按钮菜单也压暗背后（dim＝最大不透明度），压暗量跟着形状的尺寸进度走、收起时随形状一起退。
  //   openSpring [k, c] / sizeEase：展开的弹簧与尺寸曲线（缺省 GlassMenu 原数 [120, 16] + linearToEaseOut）；大卡片用更软的一组，后半程不急。
  //   steady：展开到收完，内容、裁切框、投影、装饰各自一直是独立合成层（逐帧只挪层、不重画），投影按终态尺寸只出一次图。
  //     内容大的卡用：手机 WebView 里逐帧重光栅偶尔来不及，某一帧整块内容会空着（12-04 账户卡）。
  // 头一次展开不掉帧靠预热（lib/liquid/warm.js）：空闲时排练一遍（rehearse），每次按下按钮时先把玻璃挂上（seed）；
  //   这一类还没排练过（刚进页面就点）就在手指按着的那几十毫秒里当场排练，能演几帧算几帧。
  // 收起途中不挡人：挡板只挡「收起那一刻还按着的那根手指」到它抬起、那一下的 click 落完为止，之后底下照常接点按；
  //   收起途中再点同一枚按钮，菜单从当前形状原路长回去（不用等收完）。
  // 挂的位置：放在一个本身有不透明底色、包住页面内容的容器里（如 .ws-root），中间别隔会建层叠上下文的父级——
  //   玻璃（backdrop-filter）和装饰（mix-blend）平铺在同一层，玻璃才采得到底下的页面（Chromium 合成面规则，见 glass.js）。
  import { getContext, onMount, untrack } from 'svelte';
  import Sym from './Sym.svelte';
  import { Spring, flutterSpring, durSpring, register, wake, clamp, lerp, linearToEaseOut, easeInExpo, flutterEaseOut, easeOutCubic, reduceMotion, triggers } from '../../lib/liquid/core.js';
  import { KIT } from '../../lib/liquid/kit.js';
  import { LIQUID, FROST, sdfOf, cssShadow, smin, fuseSdf } from '../../lib/liquid/glass.js';
  import { newMorph } from '../../lib/liquid/frost.js';
  import { warmAct, warmHold, onScreen } from '../../lib/liquid/warm.js';
  import { haptic } from '../../lib/dragdrop.svelte.js';
  import { pushBackLayer } from '../../lib/nav/layers.js';

  // flat：只要这套展开 / 收起的动作、不要玻璃材质（电脑端的纸面菜单）——不建折射滤镜，玻璃层只是个跟着形状走的空壳，
  //       底色、描边、投影由调用方经 class 给（:global(.xx .mm-glass) / .mm-shadow）。
  // radius：终态圆角（缺省 = kit 菜单的 34；纸面菜单按自己设计语言给小一些的）。
  // drift：J 形路径的漂移钳（缺省 = 样稿的 ±8）。内容多的自定义面板给 0：内容已经显形后整块再回位 8px，看着像抖了一下。
  let { open = false, anchor = null, point = null, neighbors = [], onfuse, dripGlass = false, items = [], title = '', header = null, width = 250, flat = false, radius = 0, drift = 8, warmOn = '', onwarm, class: cls = '', onclose, children,
    onframe, dim = 0, dimRgb = '24, 21, 17', openSpring = null, sizeEase = null, steady = false } = $props();
  const ios = getContext('ios27');
  const dark = $derived(!!ios?.dark);

  const M = KIT.menu;
  const MR = () => radius || M.r;
  let root = $state(), glassEl, shadowEl, clipEl, bodyEl, barrierEl;
  // 压暗层：底色定死、逐帧只改 opacity（动画期间单独成层，合成线程做）。以前逐帧改 rgba 的 alpha，整屏这层每帧重画；
  // 纯色无子元素的层，「颜色 × opacity」与「alpha 改成同值」合成出来一样，玻璃采到的底也一样。
  function setDim(rgb, a) { const s = barrierEl.style; s.background = `rgb(${rgb})`; s.opacity = a; s.willChange = 'opacity'; }
  function clearDim() { const s = barrierEl.style; s.background = ''; s.opacity = ''; s.willChange = ''; }
  let rowEls = $state([]);
  let shown = $state(false);   // 挂着（展开、停着、收起中）
  let sel = $state(-1);        // 高亮的行

  // 收起途中显示收起前那一份（调用方关菜单时常把状态清成 null，items 随之变空）
  let keep = { items: [], title: '', header: null };
  const view = $derived.by(() => {
    if (open || !shown) keep = { items, title, header };
    return keep;
  });

  const ctl = {
    v: flutterSpring(0, 120, 16),
    iscale: durSpring(1, .3, 0), stX: durSpring(0, .15, .15), stY: durSpring(0, .15, .15),
    ctx: false, ct: 0, anchor: null, ar: null,
    closing: false, handedOff: false, dragging: false,
    block: '',   // 收起途中挡板还挡着：'down' 等那根手指抬起 | 'click' 等它的 click 落完 | '' 放行
    W: 250, H: 100, tw: 44, th: 44, align: { x: -1, y: -1 }, fdx: 0, fdy: 0, ext: null,
    L: 0, T: 0, ox: 0, oy: 0,
    morph: null, lastKey: '', clipKey: '', shQ: '', clipX: 0, clipY: 0,
    hs: null, B: null, acy: 0,   // 展开后改尺寸（refit）：高度弹簧、展开时的可用范围与按钮中线
    nb: [],   // 融进液滴的邻近按钮 { el, geo（容器坐标）, mode: 'rest' | 'fused', s（大小弹簧，1 = 原大）}
    step(dt) {
      if (!shown) return;
      for (const n of this.nb) n.s.step(dt);
      if (this.ctx) {
        this.ct = Math.min(1, this.ct + dt / (this.closing ? .17 : .19));
        if (this.closing && this.ct >= 1) finish();
        return;
      }
      const v = this.v;
      v.step(dt); this.iscale.step(dt); this.stX.step(dt); this.stY.step(dt);
      if (this.hs) {
        this.hs.step(dt);
        if (this.hs.idle) this.hs.x = this.hs.t;
        placeV(this.hs.x);
        if (this.hs.idle) this.hs = null;
      }
      if (Math.abs(v.x - v.t) < .001 && Math.abs(v.v) < .05) { v.x = v.t; v.v = 0; }   // Tolerance(0.001, 0.05)，snapToEnd
      if (this.closing && !this.handedOff && v.x <= 0) this.handedOff = true;
      if (this.closing && v.x <= .001 && Math.abs(v.v) < .5 && this.nb.every((n) => n.mode === 'rest' && n.s.idle)) finish();
    },
    isIdle() {
      if (!shown) return true;
      if (this.ctx) return !this.closing && this.ct >= 1;
      return !this.closing && this.v.x === 1 && !this.dragging && !this.hs && this.iscale.idle && this.stX.idle && this.stY.idle && this.nb.every((n) => n.s.idle);
    },
    render() { if (shown) (this.ctx ? frameCtx() : frame()); },
  };

  // steady：展开 / 收起 / 排练的整段里，内容、裁切框、投影、装饰各自一直是独立合成层（will-change），透明度淡到 1、
  // 装饰淡满时分层方式都不变——分层一变，新的那一层在安卓 WebView 里这一帧还没光栅好，整块内容会空一帧。收完再放掉。
  function layers(on) {
    if (!steady) return;
    const v = (n, w) => { if (n) n.style.willChange = on ? w : ''; };
    v(clipEl, 'transform'); v(bodyEl, 'opacity'); v(shadowEl, 'transform, opacity');
    for (const d of ctl.morph?.decor || []) v(d.el, 'transform, opacity');
  }

  // —— 材质（Chromium：实时折射；WebKit / Firefox：磨砂液滴）。头一次展开才建（一页挂着好几个菜单，没开过的不占滤镜）——
  const GLASS = LIQUID || FROST;
  function buildMorph() {
    ctl.morph?.destroy(); ctl.morph = null;
    if (!GLASS || flat || !root) return;
    ctl.morph = newMorph({ layers: KIT.medium(dark, 238, 300), dark, fastDpr: .5 });
    ctl.morph.mount(root, clipEl);
    for (const d of ctl.morph.decor) d.el.style.zIndex = '96';
    ctl.morph.setDecorVisible(false);
    ctl.morph.attach(glassEl);
    ctl.lastKey = '';
  }
  const kitShadow = $derived(KIT.medium(dark, 238, 300)[0].effects.find((e) => e.type === 'DROP_SHADOW' && e.blend === 'NORMAL'));

  onMount(() => {
    const off = register(ctl);
    const onWin = () => { if (shown) wake(ctl); };
    const onKey = (e) => { if (e.key === 'Escape' && shown && !ctl.closing) { e.stopPropagation(); requestClose(); } };
    addEventListener('scroll', onWin, { passive: true, capture: true });
    addEventListener('resize', onWin, { passive: true });
    addEventListener('keydown', onKey, true);
    const o = { capture: true, passive: true };
    addEventListener('pointerdown', ptrDown, o); addEventListener('pointerup', ptrUp, o); addEventListener('pointercancel', ptrUp, o); addEventListener('click', ptrClick, o);
    return () => {
      removeEventListener('pointerdown', ptrDown, o); removeEventListener('pointerup', ptrUp, o); removeEventListener('pointercancel', ptrUp, o); removeEventListener('click', ptrClick, o);
      clearTimeout(blockT); clearTimeout(pressT); cancelAnimationFrame(pressRaf);
      warm?.off(); unseed();
      off(); ctl.morph?.destroy(); glide(false);
      removeEventListener('scroll', onWin, { capture: true }); removeEventListener('resize', onWin); removeEventListener('keydown', onKey, true);
      if (ctl.anchor && shown) trig(ctl.anchor)?.fade(1);
      releaseNb();
    };
  });
  $effect(() => { dark; untrack(() => { if (root && ctl.morph) { warm?.halt(); unseed(); buildMorph(); if (shown) { ctl.morph?.setDecorVisible(true); layers(true); wake(ctl); } } }); });   // wake：停稳的菜单帧循环在休眠，不叫醒的话新材质一帧都没画过
  // 排练：两种出场（从按钮长出来 / 从按压点弹出）各算一类，明暗再各算一类（滤镜图不同）；纸面菜单没有玻璃，不用
  let warm = null;
  $effect(() => {
    const t = dark ? '|dark' : '|light';
    if (!LIQUID || flat || !root) return;
    // 按钮是圆的还是胶囊也各算一类：展开时它在玻璃底下淡出，两种形状画法不同。两类各登记一个候选、各找各的按钮——
    // 原先合成一个候选、类名跟着「挑到的那枚」走：文件页先挑到位置胶囊，胶囊那类演完候选就销了，
    // 圆钮（加号、「···」）的菜单一直没排练过，头一次展开照旧现编
    const mk = (wide) => warmAct('menu|btn|' + (wide ? 'wide' : 'round') + t, () => warmBtn(wide), () => rehearse(false, warmBtn(wide)), { first: true });
    const bR = mk(false), bW = mk(true);
    const ctx = warmAct('menu|ctx' + t, () => root?.offsetParent, () => rehearse(true));
    const w = (warm = { halt() { bR.halt(); bW.halt(); ctx.halt(); }, off() { bR.off(); bW.off(); ctx.off(); }, now: (el) => (isWide(el) ? bW : bR).now() });
    return () => { w.off(); if (warm === w) warm = null; };
  });
  // 排练用哪枚按钮（wide：要胶囊还是圆钮）：正按着的那枚；固定的 anchor；按钮是点的那一刻才定的（warmOn）就在容器里
  // 挑一枚此刻在屏上的——不然这类菜单（文件页从按钮点开的那些）永远等不到排练
  const isWide = (a) => !!a && a.offsetWidth > a.offsetHeight * 1.3;
  function warmBtn(wide) {
    if (pressEl?.isConnected) return isWide(pressEl) === wide ? pressEl : null;
    if (anchor?.isConnected) return isWide(anchor) === wide ? anchor : null;
    const host = root?.offsetParent;
    if (!warmOn || !host) return null;
    for (const el of host.querySelectorAll(warmOn)) if (isWide(el) === wide && onScreen(el)) return el;
    return null;
  }
  // 菜单开着的整段不做预热（别的菜单、别的控件的排练都让路）
  let unhold = null;
  $effect(() => { if (shown) { const u = (unhold = warmHold()); return () => { u(); if (unhold === u) unhold = null; }; } });
  // 按下预热：组件自己听固定按钮的按下
  const canWarm = () => (LIQUID && !flat) || !!onwarm;
  $effect(() => {
    const a = anchor;
    if (!a || !canWarm()) return;
    const h = (e) => { if (e.pointerType !== 'mouse' || e.button === 0) pressed(a); };
    a.addEventListener('pointerdown', h, { passive: true });
    return () => a.removeEventListener('pointerdown', h);
  });
  // 按钮是点的那一刻才定的：听所在容器里带记号的那几枚（捕获阶段，先于按钮自己的处理）
  $effect(() => {
    const sel = warmOn, host = root?.offsetParent;
    if (!sel || !host || !canWarm()) return;
    const h = (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; const el = e.target?.closest?.(sel); if (el && host.contains(el)) pressed(el); };
    host.addEventListener('pointerdown', h, { passive: true, capture: true });
    return () => host.removeEventListener('pointerdown', h, { capture: true });
  });
  $effect(() => { const o = open; untrack(() => { if (o) openNow(); else closeNow(); wake(ctl); }); });
  // 系统返回先收菜单。写在组件里而不是各调用方：这个菜单到处在用（主页入口、终端、文件、账户卡……），漏接一处就是「开着菜单按返回，底下的页先没了」
  $effect(() => { if (open) return pushBackLayer(() => requestClose(), { name: 'menu' }); });

  // 触发按钮：玻璃按钮登记过渐隐 / 撞一下接口；别的元素直接改样式
  // fade(a, hit)：hit 明说接不接点按（收起途中按钮虽然还藏着，照样要接——再点一下就原路长回去）；不给就按看不看得见
  const trig = (el) => triggers.get(el) || (el && {
    fade(a, hit = a >= .5) { el.style.opacity = a >= .999 ? '' : a.toFixed(4); el.style.pointerEvents = hit ? '' : 'none'; },
    impact(t) { el.style.transform = t || ''; },
  });
  // 邻近按钮的融合接口：玻璃按钮登记过 fuse（玻璃、符号分开淡）；别的元素整体淡 + 变换
  const nbFx = (el) => { const t = triggers.get(el); return t?.fuse ? t : { fuse(ga, ia, tf, hit = ia >= .5) { el.style.opacity = ia >= .999 ? '' : ia.toFixed(4); el.style.transform = tf || ''; el.style.pointerEvents = hit ? '' : 'none'; } }; };
  // onfuse(true / false)：有按钮融着的整段（展开到收完）。调用方借它把那排按钮抬到菜单玻璃之上——
  //   融进去 / 滴回来的符号才看得见，不被液滴的磨砂盖住（抬起期间那排按钮不接点击，点到的是挡板）
  function releaseNb() { const had = ctl.nb.length; for (const n of ctl.nb) nbFx(n.el).fuse(1, 1, ''); ctl.nb = []; if (had) onfuse?.(false); }
  // 形状 f 与胶囊按钮 g 的间隙：中心处的距离减去按钮沿 f 梯度方向的支撑长度（< 0 = 已经搭上）
  function gapTo(f, g) {
    const cx = g.x + g.w / 2, cy = g.y + g.h / 2, d = f(cx, cy);
    let gx = f(cx + .5, cy) - f(cx - .5, cy), gy = f(cx, cy + .5) - f(cx, cy - .5);
    const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl;
    const r = g.h / 2, sup = (g.w / 2 - r) * Math.abs(gx) + (g.h / 2 - r) * Math.abs(gy) + r;
    return { gap: d - sup, sup };
  }

  // 按钮的位置：收起途中按钮被移出页面（选了一项、列表跟着刷新）就停在它最后的位置，照样收回那儿
  // 展开着的时候按展开那一刻的位置摆（ctl.held）：菜单里的操作常让按钮自己变宽变窄（开 Fast 后型号胶囊多出「· Fast」），
  // 跟着按钮走的话整块菜单会横着挪、挪出屏幕。收起那一刻再换回按钮的实时位置（closeNow 里把偏移折进 fdx / fdy，不跳）。
  function liveRect() {
    const a = ctl.anchor;
    if (a?.isConnected) { const r = a.getBoundingClientRect(); if (r.width || r.height) ctl.ar = r; }
    return ctl.ar;
  }
  function anchorRect() {
    return !ctl.closing && ctl.held ? ctl.held : liveRect();
  }
  // 可用范围：菜单所在容器（内嵌在工作台里时不是整块视口）与视口的交集，再让开状态栏和手势条
  function bounds() {
    const cs = getComputedStyle(document.documentElement);
    const sat = parseFloat(cs.getPropertyValue('--sat')) || 0, sab = parseFloat(cs.getPropertyValue('--sab')) || 0;
    const c = (root.offsetParent || document.documentElement).getBoundingClientRect();
    return { l: Math.max(c.left, 0), r: Math.min(c.right, innerWidth), t: Math.max(c.top, sat), b: Math.min(c.bottom, innerHeight - sab) };
  }

  // 量尺寸，写进 g.W、返回内容的自然高：至少调用方给的宽、内容更宽就撑开，不出容器；高度量排版后的真高，
  // 放不下就截短、停稳后自身滚动（根节点收起时只是 visibility:hidden，照常排版，量得到）
  function measure(g, B) {
    const bs = bodyEl.style;
    if (children) {
      // 自定义内容（传输列表这类）按调用方给的宽，不用先放开宽度量一遍。宽、高都只在真变了时才写：
      // 按下预热刚量过、内容没变，展开时这里就是一次不引起重排的读取（原先每次展开都先清宽再设宽，内容白排两遍）
      g.W = Math.min(width, B.r - B.l - 16);
      const w = g.W + 'px';
      if (bs.width !== w) bs.width = w;
      if (bs.height) bs.height = '';
      return bodyEl.scrollHeight;
    }
    // 菜单行按内容撑开
    bs.width = ''; bs.height = '';
    g.W = Math.min(Math.max(width, bodyEl.scrollWidth), B.r - B.l - 16);
    bs.width = g.W + 'px';
    return bodyEl.scrollHeight;
  }
  // 按钮菜单的几何，写进 g（展开时就是 ctl；预热时是一份草稿——它得算出同一个外包范围，展开那一帧才不用重建滤镜），
  // 返回终态菜单盖到的邻近按钮。a：按钮；r：它的矩形；B：可用范围；natural：内容的自然高。
  function plan(g, a, r, B, natural) {
    // 注意：邻钮正被融着 / 滴回来时身上带着变换，量到的矩形不是它的原位——所以收起途中原路长回去不重新 plan（见 openNow）
    g.tw = a.offsetWidth || r.width; g.th = a.offsetHeight || r.height;
    const acx = r.left + r.width / 2, acy = r.top + r.height / 2;
    g.align.x = acx > (B.l + B.r) / 2 ? 1 : -1;
    const below = B.b - 12 - (acy - g.th / 2), above = acy + g.th / 2 - B.t - 12;
    g.align.y = below < natural && above > below ? 1 : -1;
    g.H = Math.max(g.th, Math.min(natural, B.b - B.t - 24));
    g.acy = acy;
    g.tall = g.H < natural - .5;
    g.fdx = -g.align.x * (g.W - g.tw) / 2;
    // 竖向：贴着按钮的那条边展开（向下＝上缘对齐按钮上缘，向上＝下缘对齐按钮下缘）；两边都放不下（按钮在屏幕中段、
    // 条目又多）就整块挪进屏内、盖住按钮也行——不截短，免得最后一项（多半是「删除」）要滚才看得到
    const top = clamp(g.align.y < 0 ? acy - g.th / 2 : acy + g.th / 2 - g.H, B.t + 12, Math.max(B.t + 12, B.b - 12 - g.H));
    g.fdy = top + g.H / 2 - acy;
    // 横向夹进容器（终态左缘 ≥ 左界 + 8、右缘 ≤ 右界 − 8）
    const fl = acx + g.fdx - g.W / 2;
    if (fl < B.l + 8) g.fdx += B.l + 8 - fl; else if (fl + g.W > B.r - 8) g.fdx -= fl + g.W - (B.r - 8);
    // 整段形变的外包范围（容器坐标）：滤镜区域固定成它、整段只换图（改区域会重建整条滤镜，真机一次 15–20ms）
    const o = root.getBoundingClientRect();
    const tx = acx - g.tw / 2 - o.left, ty = acy - g.th / 2 - o.top;
    const fx = tx + g.tw / 2 + g.fdx - g.W / 2, fy = ty + g.th / 2 + g.fdy - g.H / 2;
    let x0 = Math.min(tx, fx), y0 = Math.min(ty, fy), x1 = Math.max(tx + g.tw, fx + g.W), y1 = Math.max(ty + g.th, fy + g.H);
    // 终态菜单盖到的邻近按钮才融（隔着缝的不动）；外包范围把它们也包进去
    const nb = [];
    if (ctl.morph && !reduceMotion()) {
      const fF = sdfOf({ x: fx, y: fy, w: g.W, h: g.H, r: MR() });
      for (const el of (typeof neighbors === 'function' ? neighbors(a) : neighbors) || []) {
        if (!el || el === a || !el.isConnected) continue;
        const nr = el.getBoundingClientRect();
        if (!nr.width || !nr.height) continue;
        const w = el.offsetWidth || nr.width, h = el.offsetHeight || nr.height;
        const geo = { x: nr.left + nr.width / 2 - w / 2 - o.left, y: nr.top + nr.height / 2 - h / 2 - o.top, w, h };
        if (gapTo(fF, geo).gap >= .5) continue;
        nb.push({ el, geo, mode: 'rest', s: new Spring(1, .62, 300) });
        x0 = Math.min(x0, geo.x); y0 = Math.min(y0, geo.y); x1 = Math.max(x1, geo.x + w); y1 = Math.max(y1, geo.y + h);
      }
    }
    const ex0 = Math.floor(x0 - 40), ey0 = Math.floor(y0 - 40);
    g.ext = [ex0, ey0, Math.ceil(x1 + 40) - ex0, Math.ceil(y1 + 40) - ey0];
    // 按钮与终态菜单在容器里的位置（预热要用；展开的逐帧自己另算）
    g.at = { tx, ty, fx, fy };
    return nb;
  }

  // —— 预热（为什么要、怎么排，见 lib/liquid/warm.js）——
  // 按下预热：手指按到按钮上时，先把液滴玻璃按「展开前的形状、整段形变的外包范围」几乎全透明地挂上去。新建渲染面、
  // 把滤镜区域定下来、头一张位移图，这几笔每次展开都有的开销就付在按下与抬起之间，不落在展开的第一帧上
  // （样稿 lg-controls.js 的 prewarm：真机上它让展开第一帧从 25–35ms 回到满帧；当初接进来时漏了）。
  // 根节点照旧藏着（挡板、内容都不露面、不接指针），只把玻璃这一层单独露出来；没等来展开就原样收回。
  let seeded = false, seedT = 0;
  // 手指按到一枚会打开本菜单的按钮上。分两拍：这一拍只记下是哪枚（按钮自己的按下反馈先画出来），
  // 下一帧画完再干活——填内容；这一类还没排练过就当场排练（warm.js 的 now），排练过就只把玻璃挂上
  let pressEl = null, pressT = 0, pressRaf = 0;
  function pressed(el) {
    if (shown || !root || !el?.isConnected) return;
    pressEl = el;
    clearTimeout(pressT);
    pressT = setTimeout(() => { if (pressEl === el) pressEl = null; }, 900);
    cancelAnimationFrame(pressRaf);
    pressRaf = requestAnimationFrame(() => setTimeout(() => {
      if (pressEl !== el || shown || !el.isConnected) return;
      onwarm?.(el);
      if (!LIQUID || flat) return;
      if (!warm?.now(el)) seed(el);
    }, 0));
  }
  function seed(a) {
    if (shown || seeded || !LIQUID || flat || !root || !bodyEl || !a?.isConnected) return;
    const r = a.getBoundingClientRect();
    if (!r.width || !r.height) return;
    warm?.halt();
    if (seeded) return;   // 收掉的那场排练自己留了一层（见 rehearse 的收尾）
    if (!ctl.morph) buildMorph();
    if (!ctl.morph) return;
    const B = bounds(), g = { align: { x: -1, y: -1 } };
    plan(g, a, r, B, measure(g, B));
    const { tx, ty } = g.at;
    ctl.morph.frame(g.ext, sdfOf({ x: tx, y: ty, w: g.tw, h: g.th, r: g.th / 2 }), [tx + g.tw / 2, ty + g.th / 2]);
    ghost(glassEl, g.ext[0], g.ext[1], g.ext[2], g.ext[3]);
    seeded = true;
    seedT = setTimeout(unseed, 700);
  }
  function unseed() {
    clearTimeout(seedT);
    if (!seeded) return;
    seeded = false;
    unghost(glassEl);
  }
  export function prewarm(el) { pressed(el || anchor); }
  // 预热时单独露出一层：1% 不透明度，看不出来，但合成器照画不误
  function ghost(n, x, y, w, h) {
    const st = n.style;
    st.left = x + 'px'; st.top = y + 'px'; st.width = w + 'px'; st.height = h + 'px'; st.transform = '';
    st.opacity = '.01'; st.visibility = 'visible';
  }
  function unghost(n) { n.style.visibility = ''; n.style.opacity = ''; }
  // 排练（空闲时由 warm.js 挑一块在屏上的菜单来做）：把展开的全过程按真的逐帧代码走几帧，各层压到 1% 不透明度——
  // 看不出来，但滤镜图的着色器、各层的混合与模糊、内容层的几种合成方式就此编好，逐像素的距离场循环也跑熟了。
  // 直接调展开用的 frame() / frameCtx()、不另写一套摆放：管线的键跟几何、分层方式都有关，另写的那套对不上（试过）。
  // 每帧调完当场把各层压暗、把按钮的显隐改回去（同一段脚本里，浏览器还没来得及画）；做完原样藏回去。
  // 排练不到的：内容完全不透明之后的两种合成方式（行还缩着 / 落定）——那得真的不透明地画出来才是同一条管线，藏不住。
  // 所以磁盘上没有着色器缓存的第一次（刚装好、刚升级），展开到后半段仍会现编这两条；之后就都在缓存里了。
  let rehearsing = false;   // 排练中：onframe 带上这一位
  function* rehearse(asCtx, btn) {
    if (shown || seeded || !root || !bodyEl || !LIQUID || flat) return false;
    const a = asCtx ? null : btn;
    if (!asCtx && !a?.isConnected) return false;
    if (a) onwarm?.(a);   // 演的是这枚按钮真会打开的那一份内容
    const B = bounds();
    if (B.r - B.l < 80 || B.b - B.t < 80) return false;
    const r = a ? a.getBoundingClientRect() : null;
    if (a && (!r.width || !r.height)) return false;
    if (!ctl.morph) buildMorph();
    const morph = ctl.morph;
    if (!morph) return false;
    const was = { anchor: ctl.anchor, ar: ctl.ar };
    const natural = measure(ctl, B);
    ctl.closing = false; ctl.handedOff = false; ctl.dragging = false; ctl.ctx = !a;
    ctl.lastKey = ''; ctl.clipKey = ''; ctl.shQ = '';
    ctl.iscale.snap(1); ctl.stX.snap(0); ctl.stY.snap(0); ctl.hs = null;
    if (a) {
      ctl.anchor = a; ctl.ar = r; ctl.held = r; ctl.B = B;
      plan(ctl, a, r, B, natural);   // 邻近按钮不演（真的缩它们会被看见），但外包范围照样把它们算进去
    } else {
      // 长按菜单：没有按压点，按容器正中摆
      ctl.H = Math.max(40, Math.min(natural, B.b - B.t - 24)); ctl.tall = false;
      ctl.L = (B.l + B.r - ctl.W) / 2; ctl.T = (B.t + B.b - ctl.H) / 2; ctl.ox = ctl.W / 2; ctl.oy = 0;
    }
    const bs = bodyEl.style, cs = clipEl.style, tb = a ? trig(a) : null;
    // 一帧画完后压暗：根节点照旧藏着（挡板不露面、不接指针），几层各自单独露出来
    const veil = () => {
      root.style.visibility = 'hidden';
      for (const n of [glassEl, shadowEl, clipEl]) n.style.visibility = 'visible';
      glassEl.style.opacity = shadowEl.style.opacity = '.01';
      for (const d of morph.decor) if (d.el.style.visibility !== 'hidden') { d.el.style.visibility = 'visible'; d.el.style.opacity = '.01'; }
      bs.opacity = '.01';
      barrierEl.style.pointerEvents = cs.pointerEvents = 'none'; clearDim();
      // 按钮：真展开时它在玻璃底下淡出、收回时被撞一下；这里只淡 1%、缩万分之二（再大胶囊上的字会晃），把那两种画法带到
      if (tb) { tb.fade(.99); tb.impact('scale(.9998)'); }
    };
    const draw = (t) => { if (a) { ctl.v.x = t; frame(); } else { ctl.ct = t; frameCtx(); } veil(); };
    try {
      rehearsing = true;
      layers(true);   // 排练用和真展开一样的分层，编好的才是同一批管线
      morph.setDecorVisible(true);
      for (const t of a ? [0, .12, .3, .5, .72, .9, 1] : [.14, .3, .6, 1]) { draw(t); yield; }
      yield;
      return true;
    } finally {
      if (rehearsing) { rehearsing = false; onframe?.(0, false, 0, true); if (!shown) layers(false); }   // 内容的进度放回 0
      root.style.visibility = 'hidden';
      for (const n of [glassEl, shadowEl, clipEl, bodyEl]) { n.style.visibility = ''; n.style.opacity = ''; }
      bs.height = '';   // 留给下一次量尺寸一个干净的自然高
      morph.setDecorVisible(false);
      for (const d of morph.decor) d.el.style.visibility = '';
      for (const n of rowEls) if (n) n.style.transform = '';
      barrierEl.style.pointerEvents = cs.pointerEvents = 'none'; clearDim();
      if (tb) { tb.fade(1); tb.impact(''); }
      ctl.v.snap(0); ctl.ct = 0; ctl.held = null; ctl.anchor = was.anchor; ctl.ar = was.ar;
      ctl.clipKey = ''; ctl.shQ = ''; ctl.lastKey = '';
      // 手指还按在这枚按钮上（按下时当场排练的那一场，演完了或者被真的展开打断）：玻璃这一层留着不收，
      // 展开第一帧接着用同一块渲染面、同一个滤镜区域（等于 seed 过）
      if (a && pressEl === a && ctl.ext) { ghost(glassEl, ctl.ext[0], ctl.ext[1], ctl.ext[2], ctl.ext[3]); seeded = true; clearTimeout(seedT); seedT = setTimeout(unseed, 700); }
    }
  }

  function openNow() {
    const a = anchor, p = point;
    if ((!a && !p) || !root) return;
    if (shown && !ctl.closing) return;
    // 收起途中又点了同一枚按钮：从当前形状原路长回去——几何、融着的邻钮都沿用，只把弹簧掉头
    //（不重新量：邻钮正滴回来、按钮正被撞着，身上都带着变换，这时量到的不是原位）
    const back = shown && !!a && !ctl.ctx && ctl.anchor === a && a.isConnected && !!ctl.B;
    // 换了一种出场、换了一枚按钮：从头长
    const anew = !shown || ctl.anchor !== a || ctl.ctx !== !a;
    // 收起途中换了触发源（「…」那份还没收完又长按了别的行）：先把上一个按钮还原
    if (shown && ctl.anchor && ctl.anchor !== a) { const t0 = trig(ctl.anchor); t0?.fade(1); t0?.impact(''); }
    warm?.halt(); unseed();
    pressEl = null; cancelAnimationFrame(pressRaf);
    setBlock('');
    if (back) {
      ctl.closing = false; ctl.handedOff = false; ctl.dragging = false;
      ctl.held = liveRect();
      for (const n of ctl.nb) if (n.mode === 'fused') n.s.t = 0;   // 正滴回来的掉头流回去
      const v = ctl.v, [k, c] = reduceMotion() ? [500, 32.4] : (openSpring || [120, 16]);
      v.k = k; v.z = c / (2 * Math.sqrt(k)); v.t = 1; v.v = 0;
      ctl.iscale.snap(1); ctl.stX.snap(0); ctl.stY.snap(0);
      sel = -1;
      root.style.visibility = ''; barrierEl.style.visibility = '';
      hits();
      wake(ctl);
      return;
    }
    releaseNb();
    if (GLASS && !flat && !ctl.morph) buildMorph();
    ctl.anchor = a; ctl.ar = null; ctl.held = null; ctl.ctx = !a;
    const B = bounds();
    const natural = measure(ctl, B);
    ctl.closing = false; ctl.handedOff = false; ctl.dragging = false;
    ctl.lastKey = ''; ctl.clipKey = ''; ctl.shQ = '';
    glassEl.style.opacity = shadowEl.style.opacity = '';
    ctl.morph?.fade(1);
    sel = -1;
    if (ctl.ctx) {
      // 手指下方 14 处展开，放不下放上方，再放不下就夹进屏内；横向以手指为中、夹进容器；从靠手指那条边、手指的横坐标处放大
      const top0 = B.t + 12, bot0 = B.b - 12, H = Math.max(40, Math.min(natural, bot0 - top0));
      const gap = p.gap ?? 14, up = p.side === 'above';
      ctl.dim = p.dim !== false;
      let T, oy;
      if (up && p.y - gap - H >= top0) { T = p.y - gap - H; oy = H; }
      else if (p.y + gap + H <= bot0) { T = p.y + gap; oy = 0; }
      else if (p.y - gap - H >= top0) { T = p.y - gap - H; oy = H; }
      else { T = clamp(p.y - H / 2, top0, bot0 - H); oy = clamp(p.y - T, 0, H); }
      const L = clamp(p.x - ctl.W / 2, B.l + 12, Math.max(B.l + 12, B.r - 12 - ctl.W));
      ctl.H = H; ctl.tall = H < natural - .5;
      ctl.L = L; ctl.T = T; ctl.ox = clamp(p.x - L, 0, ctl.W); ctl.oy = oy;
      ctl.ct = 0;
    } else {
      const r = liveRect() || a.getBoundingClientRect();
      ctl.held = r;
      ctl.B = B; ctl.hs = null;
      ctl.nb = plan(ctl, a, r, B, natural);
      const v = ctl.v, [k, c] = reduceMotion() ? [500, 32.4] : (openSpring || [120, 16]);
      if (anew) v.snap(0);
      v.k = k; v.z = c / (2 * Math.sqrt(k)); v.t = 1; v.v = 0;
      ctl.iscale.snap(1); ctl.stX.snap(0); ctl.stY.snap(0);
      clearDim();
      if (ctl.nb.length) onfuse?.(true);
    }
    shown = true;
    layers(true);
    root.style.visibility = ''; barrierEl.style.visibility = '';
    ctl.morph?.setDecorVisible(true);
    glide(true);
    // 挡板当场就挡（不等展开到一半）：长按松手后浏览器补发的那下 click、展开头几帧里的第二下点按，都落在它上面，
    // 不会落到底下的行上——按钮这时已经淡出、不接点按了，挡板不挡就直接漏到按钮背后的文件夹
    hits();
    wake(ctl);
  }

  // —— 谁接点按 ——
  // 指针跟踪（挂在 window 的捕获阶段）：收起那一刻要知道「有没有手指还按着」「刚抬起的那一下 click 落了没有」
  const ptr = { downs: new Set(), upAt: -1e9, clickAt: -1e9 };
  let blockT = 0;
  const ptrDown = (e) => { ptr.downs.add(e.pointerId); };
  const ptrUp = (e) => { ptr.downs.delete(e.pointerId); ptr.upAt = performance.now(); if (ctl.block === 'down' && !ptr.downs.size) setBlock('click'); };
  // click 派到谁身上在这之前已经定了，这里放行不会让它改落到底下
  const ptrClick = () => { ptr.clickAt = performance.now(); if (ctl.block) setBlock(''); };
  // 收起途中挡板挡多久：只挡到「收起那一刻还按着的手指」抬起、它那一下 click 落完（手指挪过、不出 click 的，160ms 后放）。
  // 以前一直挡到收完、水滴滴回原位，将近一秒里点什么都没反应；被抬到菜单玻璃之上的那排按钮又在挡板上面、自己不接点按，
  // 点它们就漏到了背后的文件夹上
  function setBlock(b) {
    clearTimeout(blockT);
    ctl.block = b;
    if (b) blockT = setTimeout(() => setBlock(''), b === 'down' ? 1500 : 160);
    hits();
  }
  // 展开、收起、挡不挡，谁接点按都从这一处定：逐帧调，状态一变也当场调一次（不等下一帧——卡的时候一帧可以很长）
  function hits() {
    if (!shown || !barrierEl) return;
    const closing = ctl.closing;
    barrierEl.style.pointerEvents = !closing || ctl.block ? 'auto' : 'none';
    if (ctl.ctx) { clipEl.style.pointerEvents = closing ? 'none' : 'auto'; return; }
    clipEl.style.pointerEvents = closing || ctl.v.x < .8 ? 'none' : 'auto';
    // 收起途中还挡着的那一小段，挡板抬到最上面：连调用方抬到菜单玻璃之上的那排按钮（onfuse）一起挡住
    barrierEl.style.zIndex = closing && ctl.block ? '99' : '';
    if (ctl.handedOff) barrierEl.style.visibility = ctl.block ? 'visible' : '';   // 交接后根节点藏了，挡板要单独露着才挡得住
  }
  // 竖向摆放（按钮菜单）：贴着按钮的那条边展开（向下＝上缘对齐按钮上缘，向上＝下缘对齐按钮下缘），放不下就整块挪进可用范围
  const topAt = (H) => { const B = ctl.B; return clamp(ctl.align.y < 0 ? ctl.acy - ctl.th / 2 : ctl.acy + ctl.th / 2 - H, B.t + 12, Math.max(B.t + 12, B.b - 12 - H)); };
  function placeV(H) {
    if (!ctl.B) return;
    ctl.H = H;
    ctl.fdy = topAt(H) + H / 2 - ctl.acy;
  }
  // 外包范围（ctl.ext）是按展开那一刻的尺寸定的：改到比它还高就一起放大。融着邻钮时玻璃只画在这个范围里，不放大的话长出去的那截没有底
  function growExt(H) {
    const E = ctl.ext;
    if (!E) return;
    const top = topAt(H) - root.getBoundingClientRect().top;
    const y0 = Math.min(E[1], Math.floor(top - 40)), y1 = Math.max(E[1] + E[3], Math.ceil(top + H + 40));
    if (y0 !== E[1] || y1 !== E[1] + E[3]) ctl.ext = [E[0], y0, E[2], y1 - y0];
  }
  export function refit() {
    if (!shown || ctl.closing || ctl.ctx || !ctl.B || !bodyEl) return;
    const h0 = bodyEl.style.height;
    bodyEl.style.height = '';
    const natural = bodyEl.scrollHeight;
    bodyEl.style.height = h0;
    const B = ctl.B, H = Math.max(ctl.th, Math.min(natural, B.b - B.t - 24));
    ctl.tall = H < natural - .5;
    if (Math.abs(H - ctl.H) < .5) return;
    growExt(H);
    // 临界阻尼略带一点回弹的弹簧：长高 / 缩短像同一块玻璃在变形，不是换了一块
    if (!ctl.hs) ctl.hs = new Spring(ctl.H, .82, 260);
    ctl.hs.t = H;
    if (reduceMotion()) { ctl.hs.snap(H); }
    wake(ctl);
  }
  function closeNow() {
    if (!shown || ctl.closing) return;
    ctl.closing = true; ctl.handedOff = false; ctl.dragging = false;
    sel = -1;
    // 收起的那一下是谁点的：手指还按着（点在挡板上）就等它抬起；刚抬起、click 还没落（按住滑选松手选中）就等 click；
    // 在 click 里收的（点了一项）、键盘或程序收的，没有还在路上的点按，不用挡
    setBlock(ptr.downs.size ? 'down' : ptr.upAt > ptr.clickAt && performance.now() - ptr.upAt < 120 ? 'click' : '');
    if (ctl.hs) { placeV(ctl.hs.t); ctl.hs = null; }   // 改尺寸途中收起：直接按目标尺寸收
    if (ctl.ctx) { ctl.ct = 0; wake(ctl); return; }
    // 按钮、融着的邻钮此刻还藏着，但从这一刻起就接点按（逐帧那边会一直这么给，这里先给一次）
    if (ctl.anchor?.isConnected) ctl.anchor.style.pointerEvents = '';
    for (const n of ctl.nb) n.el.style.pointerEvents = '';
    // 展开期间按钮挪过 / 变过尺寸：把差值折进路径偏移，菜单从原地开始收、收到按钮现在的位置和大小
    const h = ctl.held, r = liveRect();
    ctl.held = null;
    if (h && r && ctl.anchor?.isConnected) {
      ctl.fdx += h.left + h.width / 2 - (r.left + r.width / 2);
      ctl.fdy += h.top + h.height / 2 - (r.top + r.height / 2);
      ctl.tw = ctl.anchor.offsetWidth || r.width; ctl.th = ctl.anchor.offsetHeight || r.height;
    }
    const v = ctl.v, [k, c] = reduceMotion() ? [500, 32.4] : [200, 21];
    v.k = k; v.z = c / (2 * Math.sqrt(k)); v.t = 0; v.v = -3.2;
    wake(ctl);
  }
  function finish() {
    shown = false; ctl.closing = false;
    clearTimeout(blockT); ctl.block = '';
    root.style.visibility = 'hidden';
    barrierEl.style.visibility = ''; barrierEl.style.zIndex = ''; barrierEl.style.pointerEvents = 'none'; clearDim(); clipEl.style.pointerEvents = 'none';
    ctl.morph?.setDecorVisible(false);
    layers(false);
    glide(false);
    if (ctl.anchor) { const t = trig(ctl.anchor); t?.fade(1); t?.impact(''); }
    releaseNb();
    bodyEl.style.height = '';   // 收完就放开高度：重排落在这会儿（没人看），下次按下 / 展开时量尺寸不用再排
    onframe?.(0, false, 0);     // 收完：内容回到初始状态
  }
  function requestClose() { closeNow(); onclose?.(); }
  function pick(i) {
    const it = view.items[i];
    if (!it || it.sep || it.disabled || ctl.closing) return;
    requestClose();
    it.onclick?.();
  }

  // 内阴影、边缘高光之外的公共摆放：外投影（σ≈20 的柔影）尺寸按 16px 台阶取整、余下用缩放补齐（每帧改尺寸会整块重新光栅化）
  // fixed（steady 的按钮菜单）：按终态尺寸（ctl.W × ctl.H、终态圆角）只出一次图，整段只靠缩放——不再每长 16px 重出一次图
  function placeShadow(bL, bT, W, H, R, tf, a, fixed = false) {
    const fw = fixed ? ctl.W : W, fh = fixed ? ctl.H : H, fr = fixed ? MR() : R;
    const qw = Math.max(16, Math.ceil(fw / 16) * 16), qh = Math.max(16, Math.ceil(fh / 16) * 16), qr = Math.round(fr / 4) * 4, s = shadowEl.style;
    const q = qw + 'x' + qh + 'x' + qr;
    if (ctl.shQ !== q) { ctl.shQ = q; s.width = qw + 'px'; s.height = qh + 'px'; s.borderRadius = qr + 'px'; }
    s.left = bL + 'px'; s.top = bT + 'px';
    s.transform = `${tf(bL, bT)} scale(${(W / qw).toFixed(5)}, ${(H / qh).toFixed(5)})`;
    s.opacity = a >= .9999 ? '' : a.toFixed(4);
  }
  // 内容：由本体裁出（圆角容器）
  function placeClip(bL, bT, W, H, R, tf) {
    const ck = [Math.round(bL), Math.round(bT), Math.round(W), Math.round(H), Math.round(R)];
    if (ck.join() !== ctl.clipKey) {
      ctl.clipKey = ck.join(); ctl.clipX = ck[0]; ctl.clipY = ck[1];
      const s = clipEl.style; s.left = ck[0] + 'px'; s.top = ck[1] + 'px'; s.width = ck[2] + 'px'; s.height = ck[3] + 'px'; s.borderRadius = ck[4] + 'px';
    }
    clipEl.style.transform = tf(ctl.clipX, ctl.clipY);
  }

  // —— 按钮菜单逐帧：LiquidMorphPhysics.compute → 液滴形状、玻璃、内容 ——
  function frame() {
    const ar = anchorRect();
    if (!ar || !root) return;
    const v = ctl.v, raw = v.x, c = clamp(raw, 0, 1), und = raw < 0 ? raw : 0, closing = ctl.closing;
    const o = root.getBoundingClientRect(), r = ar, tw = ctl.tw, th = ctl.th;
    const trigX = r.left + r.width / 2 - tw / 2 - o.left, trigY = r.top + r.height / 2 - th / 2 - o.top;
    const fdx = ctl.fdx, fdy = ctl.fdy;
    const adaptive = Math.abs(fdy) > 100;
    const amp = adaptive ? clamp(2.5 * 100 / Math.abs(fdy), .7, 2.5) : 2.5;
    const backOut = (t) => { const u = t - 1; return u * u * ((amp + 1) * u + amp) + 1; };
    const pathT = closing ? c + und : backOut(c) + und;
    const sizeT = (closing ? Math.pow(c, 1.4) : (sizeEase || linearToEaseOut)(c)) + und;
    let pushFactor = 1;
    if (adaptive) { const mg = Math.hypot(fdx, fdy); pushFactor = mg > 0 ? clamp(80 / mg, 0, 1) : 1; }
    const pushDx = raw < 0 ? fdx * raw * pushFactor : 0, pushDy = raw < 0 ? fdy * raw * pushFactor : 0;
    const anchorScale = closing ? clamp(1 - (c - .45) / .4, 0, 1) : clamp(1 - c / .4, 0, 1);
    const blend = closing ? clamp(flutterEaseOut(clamp(1 - c / .6, 0, 1)) * 28, 0, 28) : clamp(Math.abs(pathT - sizeT) * 150, 0, 28);
    // 菜单本体（Blob B）
    const W = sizeT < 0 ? Math.max(1, tw * (1 + sizeT * .25)) : Math.max(0, lerp(tw, ctl.W, sizeT));
    const H = sizeT < 0 ? Math.max(1, th * (1 + sizeT * .25)) : Math.max(0, lerp(th, ctl.H, sizeT));
    const maxR = Math.min(W, H) / 2;
    const R = closing ? maxR : lerp(maxR, MR(), easeInExpo(clamp(sizeT, 0, 1)));
    let dx, dy;
    if (closing) { dx = fdx * pathT; dy = fdy * pathT; }
    else { dx = fdx * sizeT + clamp(fdx * (pathT - sizeT), -drift, drift); dy = fdy * sizeT + clamp(fdy * (pathT - sizeT), -drift, drift); }
    const bL = trigX + tw / 2 + dx - W / 2, bT = trigY + th / 2 + dy - H / 2;
    // 形状：本体 ∪ 按钮幽灵（Blob A），SDF 二次平滑并集
    const sB = sdfOf({ x: bL, y: bT, w: W, h: H, r: R });
    const aS = anchorScale;
    const ax = trigX + tw / 2 + pushDx, ay = trigY + th / 2 + pushDy, ahw = tw / 2 * aS, ahh = th / 2 * aS;
    const sA = aS > 1e-3 ? sdfOf({ x: ax - ahw, y: ay - ahh, w: 2 * ahw, h: 2 * ahh, r: ahh }) : null;
    const k = blend;
    const bodyOn = !ctl.handedOff;
    // 邻近按钮：搭上就并进液滴（水滴），收起时滴回原位、交接回原按钮
    const drops = [], dkey = [];
    for (const n of ctl.nb) {
      const h = n.geo, hcx = h.x + h.w / 2, hcy = h.y + h.h / 2;
      const G0 = bodyOn ? gapTo(sB, h) : { gap: Infinity, sup: 1 };
      if (n.mode === 'rest') {
        if (!closing && bodyOn && G0.gap < 1) { n.mode = 'fused'; n.s.t = 0; }
      } else if (closing || !bodyOn) {
        // 菜单退到只盖住它不到一半：开始滴出来；长回原大、和菜单分开了：交接回原按钮（弹簧的余量就是「弹一下」）
        if (n.s.t === 0 && G0.gap > -.4 * G0.sup) n.s.t = 1;
        if (n.s.t === 1 && n.s.x > .96 && G0.gap > 3) n.mode = 'rest';
      }
      const nf = nbFx(n.el);
      if (n.mode === 'fused') {
        const sz = Math.max(0, n.s.x);
        let px = hcx, py = hcy;
        if (bodyOn) {   // 往菜单里流：目标点＝原中心夹进菜单本体（内缩半个按钮高）
          const ix = Math.min(h.h / 2, W / 2), iy = Math.min(h.h / 2, H / 2);
          px = clamp(hcx, bL + ix, bL + W - ix); py = clamp(hcy, bT + iy, bT + H - iy);
        }
        const cx = px + (hcx - px) * sz, cy = py + (hcy - py) * sz, w = h.w * sz, hh = h.h * sz;
        if (sz > .02) { drops.push(sdfOf({ x: cx - w / 2, y: cy - hh / 2, w, h: hh, r: hh / 2 })); dkey.push(cx.toFixed(1), cy.toFixed(1), sz.toFixed(3)); }
        const t = `translate(${(cx - hcx).toFixed(2)}px, ${(cy - hcy).toFixed(2)}px) scale(${sz.toFixed(4)})`;
        // 搭上的那一下：按钮自己的玻璃在前 20% 里交给液滴；符号跟着流进去、缩到 6 成就淡没，滴回来时晚一点才显出来
        // 收起途中它虽然还是一滴水，照样接点按（不然点它就漏到背后去了）
        const back = clamp((sz - .5) / .4, 0, 1);
        nf.fuse(n.s.t === 0 ? clamp((sz - .8) / .2, 0, 1) : dripGlass ? back : 0, n.s.t === 0 ? clamp((sz - .6) / .35, 0, 1) : back, t, closing ? true : undefined);
      } else {
        const sz = n.s.x;
        nf.fuse(1, 1, Math.abs(sz - 1) > 1e-3 ? `scale(${sz.toFixed(4)})` : '');
      }
    }
    const KD = 20;   // 水滴与菜单的融合半径
    const base = !bodyOn ? null : !sA ? sB : fuseSdf(sA, sB, k);
    const sdf = !drops.length ? base : (x, y) => { let d = base ? base(x, y) : Infinity; for (const f of drops) d = smin(d, f(x, y), KD); return d; };
    const anyGlass = bodyOn || drops.length > 0;
    // LiquidStretch（展开完成后按住才有）：绕本体中心
    const stx = ctl.stX.x, sty = ctl.stY.x, is = ctl.iscale.x;
    const rx = Math.abs(stx) / Math.max(W, 1), ry = Math.abs(sty) / Math.max(H, 1);
    const bx = 1 + rx, by = 1 + ry, corr = Math.sqrt((1 + Math.hypot(rx, ry) * .5) / (bx * by));
    const Sx = bx * corr * is, Sy = by * corr * is, Ox = bL + W / 2, Oy = bT + H / 2;
    const stretchAt = (ex, ey) => `translate(${(Ox - ex + stx).toFixed(3)}px, ${(Oy - ey + sty).toFixed(3)}px) scale(${Sx.toFixed(5)}, ${Sy.toFixed(5)}) translate(${(ex - Ox).toFixed(3)}px, ${(ey - Oy).toFixed(3)}px)`;
    const place = (n, x, y, w, h) => { const s = n.style; s.left = x + 'px'; s.top = y + 'px'; s.width = w + 'px'; s.height = h + 'px'; s.transform = stretchAt(x, y); };
    root.style.visibility = anyGlass ? '' : 'hidden';
    shadowEl.style.visibility = clipEl.style.visibility = bodyOn ? '' : 'hidden';   // 交接后只剩滴回去的水滴
    // 玻璃
    if (ctl.morph) {
      const pad = 24 + k / 4;
      const x0 = Math.min(bL, sA ? ax - ahw : bL) - pad, y0 = Math.min(bT, sA ? ay - ahh : bT) - pad;
      const x1 = Math.max(bL + W, sA ? ax + ahw : 0) + pad, y1 = Math.max(bT + H, sA ? ay + ahh : 0) + pad;
      let box = [Math.floor(x0), Math.floor(y0), Math.ceil(x1 - Math.floor(x0)), Math.ceil(y1 - Math.floor(y0))];
      const E = ctl.ext;
      // 有邻近按钮融着就固定用外包范围（水滴在本体之外）
      if (E && (ctl.nb.length || (box[0] >= E[0] && box[1] >= E[1] && box[0] + box[2] <= E[0] + E[2] && box[1] + box[3] <= E[1] + E[3]))) box = E;
      else { box[2] = Math.ceil(box[2] / 24) * 24; box[3] = Math.ceil(box[3] / 24) * 24; }
      const key = box.join() + [W, H, R, k, ax, ay, aS].map((t) => t.toFixed(2)).join() + bodyOn + dkey.join();
      if (anyGlass && key !== ctl.lastKey) { ctl.lastKey = key; ctl.morph.frame(box, sdf, [Ox, Oy], { body: bodyOn ? { x: bL, y: bT, w: W, h: H, r: R } : null, plain: !sA && !drops.length }); }
      place(glassEl, box[0], box[1], box[2], box[3]);
      // 内阴影、边缘高光只贴菜单本体：按钮残影消失、接近终态尺寸时才淡入（免得和液滴错位、省掉逐帧重画）
      const near = clamp((Math.min(W / ctl.W, H / ctl.H) - .85) / .15, 0, 1);
      ctl.morph.placeDecor(bL, bT, W, H, R, stretchAt, bodyOn ? (1 - aS) * (1 - aS) * near * near * (3 - 2 * near) : 0);
    } else {
      place(glassEl, bL, bT, W, H);
      glassEl.style.borderRadius = R + 'px';
    }
    if (steady) {
      // 投影按终态只出一次图（终态圆角），所以只在外形快到位、圆角已收到终态附近时才淡出来（尺寸进度 .95 → .995）——
      // 更早时液滴圆角还大，固定圆角的投影会在四个角露出方框。读起来是卡片落定时从桌面上浮起来；收起时一开始缩就先没了
      const shA = clamp((sizeT - .95) / .045, 0, 1);
      placeShadow(bL, bT, W, H, R, stretchAt, shA * shA * (3 - 2 * shA), true);
    } else placeShadow(bL, bT, W, H, R, stretchAt, 1);
    // 内容：锚在对齐角；0.25 起淡入、从 0.7 放大到 1（每行绕自己的中心）
    const cx0 = bL + (ctl.align.x > 0 ? W - ctl.W : 0), cy0 = bT + (ctl.align.y > 0 ? H - ctl.H : 0);
    const mounted = closing ? c > .85 : c > .25;
    const op = closing ? clamp((c - .85) / .15, 0, 1) : clamp((c - .25) / .45, 0, 1);
    const sc0 = lerp(.7, 1, flutterEaseOut(clamp((c - .25) / .75, 0, 1)));
    placeClip(bL, bT, W, H, R, stretchAt);
    const bs = bodyEl.style;
    // 取整：裁切框按整像素摆，内容若带小数偏移，每帧落在不同的亚像素上、字形重新栅格化——看着在抖
    bs.left = Math.round(cx0 - ctl.clipX) + 'px'; bs.top = Math.round(cy0 - ctl.clipY) + 'px'; bs.height = ctl.H + 'px';
    bs.visibility = mounted ? '' : 'hidden';
    bs.opacity = op.toFixed(4);
    bs.overflowY = ctl.tall && c > .98 && !closing ? 'auto' : 'hidden';
    for (let i = 0; i < rowEls.length; i++) {
      const n = rowEls[i]; if (!n) continue;
      const sc = ctl.dragging && sel === i ? sc0 * .98 : sc0;
      n.style.transform = sc > .9995 ? '' : `scale(${sc.toFixed(4)})`;
    }
    // 命中：展开到 0.8 之后菜单才接手势；点外面随时能关；收起途中只挡到点它的那根手指抬起（见 setBlock）
    hits();
    if (dim) setDim(dimRgb, (dim * clamp(sizeT, 0, 1)).toFixed(4));
    onframe?.(c, closing, sizeT, rehearsing);
    // 真按钮：展开前 20% 淡出；收起时隐藏到交接（藏着也接点按：再点一下原路长回去），交接后被「撞」一下
    const tb = trig(ctl.anchor);
    if (tb) {
      if (!closing) { tb.fade(1 - clamp(c / .2, 0, 1)); tb.impact(''); }
      else if (!ctl.handedOff) tb.fade(0, true);
      else { tb.fade(1); const pv = Math.min(raw, 0); tb.impact(`translate(${(fdx * pv).toFixed(3)}px, ${(fdy * pv).toFixed(3)}px) scale(${clamp(1 + pv * .35, .88, 1).toFixed(4)})`); }
    }
  }

  // —— 长按菜单逐帧：GlassContextMenu 动作盘（缩放 + 淡入淡出，形状不变）——
  function frameCtx() {
    const o = root.getBoundingClientRect(), closing = ctl.closing, t = ctl.ct;
    let a, s, dim;
    if (!closing) {
      const pt = clamp((t - .12) / .88, 0, 1);
      a = clamp(pt * 3, 0, 1); s = .4 + .6 * easeOutCubic(pt); dim = flutterEaseOut(clamp(t / .25, 0, 1));
    } else {
      const q = clamp(t / .25, 0, 1);
      a = 1 - q; s = 1 - .12 * q; dim = 1 - t;
    }
    if (reduceMotion()) s = 1;
    const W = ctl.W, H = ctl.H, R = MR(), bL = ctl.L - o.left, bT = ctl.T - o.top, Ox = bL + ctl.ox, Oy = bT + ctl.oy;
    const at = (ex, ey) => `translate(${(Ox - ex).toFixed(3)}px, ${(Oy - ey).toFixed(3)}px) scale(${s.toFixed(5)}) translate(${(ex - Ox).toFixed(3)}px, ${(ey - Oy).toFixed(3)}px)`;
    const place = (n, x, y, w, h) => { const st = n.style; st.left = x + 'px'; st.top = y + 'px'; st.width = w + 'px'; st.height = h + 'px'; st.transform = at(x, y); };
    root.style.visibility = '';
    if (ctl.dim === false) clearDim(); else setDim('41, 41, 58', (.12 * dim).toFixed(4));
    if (ctl.morph) {
      const box = [Math.floor(bL - 24), Math.floor(bT - 24), Math.ceil(W + 48), Math.ceil(H + 48)];
      const key = box.join() + 'c';
      if (key !== ctl.lastKey) { ctl.lastKey = key; ctl.morph.frame(box, sdfOf({ x: bL, y: bT, w: W, h: H, r: R }), [bL + W / 2, bT + H / 2], { body: { x: bL, y: bT, w: W, h: H, r: R }, plain: true }); }
      place(glassEl, box[0], box[1], box[2], box[3]);
      ctl.morph.placeDecor(bL, bT, W, H, R, at, a);
    } else {
      place(glassEl, bL, bT, W, H);
      glassEl.style.borderRadius = R + 'px';
    }
    if (ctl.morph) ctl.morph.fade(a); else glassEl.style.opacity = a >= .9999 ? '' : a.toFixed(4);
    placeShadow(bL, bT, W, H, R, at, a);
    placeClip(bL, bT, W, H, R, at);
    const bs = bodyEl.style;
    bs.left = '0px'; bs.top = '0px'; bs.height = H + 'px';
    bs.visibility = a > .002 ? '' : 'hidden';
    bs.opacity = a.toFixed(4);
    bs.overflowY = ctl.tall && t >= 1 && !closing ? 'auto' : 'hidden';
    for (const n of rowEls) if (n) n.style.transform = '';
    hits();
  }

  // —— 按住滑选：按下即高亮手指下那一行，滑动换行，松手选中；按钮菜单按住时整块 LiquidStretch ——
  let press = null;
  const rowAt = (e) => {
    const br = bodyEl.getBoundingClientRect();
    const y = (e.clientY - br.top) * (bodyEl.offsetHeight / Math.max(1, br.height)) + bodyEl.scrollTop;
    if (e.clientX < br.left - 20 || e.clientX > br.right + 20) return -1;
    const list = view.items;
    for (let i = 0; i < rowEls.length; i++) {
      const n = rowEls[i]; if (!n) continue;
      if (y >= n.offsetTop && y < n.offsetTop + n.offsetHeight) return list[i] && !list[i].sep && !list[i].disabled ? i : -1;
    }
    return -1;
  };
  function setSel(i) { if (i === sel) return; if (i >= 0) haptic('tick'); sel = i; wake(ctl); }
  const CONTROL = 'input, textarea, select, [role="slider"], [role="switch"], [data-no-stretch]';
  function pdown(e) {
    if (!shown || ctl.closing || (!ctl.ctx && ctl.v.x < .8) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // 按在面板里的控件上：交给控件自己（滑块拖动、开关），整块菜单不跟着放大拉伸
    if (children && e.target?.closest?.(CONTROL)) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, scroll: bodyEl.scrollTop };
    // 自定义内容里有自己的按钮：不抓指针（抓了 click 就落到容器上），只做 LiquidStretch
    if (!children && (e.pointerType !== 'touch' || !ctl.tall)) { try { clipEl.setPointerCapture(e.pointerId); } catch {} }
    ctl.dragging = true;
    if (!children) setSel(rowAt(e));
    if (!ctl.ctx) {
      ctl.iscale.t = 1.02;
      ctl.stX = durSpring(ctl.stX.x, .15, .15); ctl.stY = durSpring(ctl.stY.x, .15, .15);
    }
    wake(ctl);
  }
  function pmove(e) {
    if (!press || e.pointerId !== press.id) return;
    if (!children) setSel(rowAt(e));
    if (ctl.ctx) return;
    const dead = (m) => (Math.abs(m) <= 3 ? 0 : m * (1 - 3 / Math.abs(m)));
    const resist = (m) => Math.sign(m) * Math.abs(m) / (1 + Math.abs(m) * .08);
    let ox = resist(dead(e.clientX - press.x)), oy = resist(dead(e.clientY - press.y));
    ox = ctl.align.x < 0 ? Math.max(ox, 0) : Math.min(ox, 0);   // 只往远离锚点的方向拉
    oy = ctl.align.y < 0 ? Math.max(oy, 0) : Math.min(oy, 0);
    if (ctl.tall) oy = 0;
    ctl.stX.t = ox * .5; ctl.stY.t = oy * .5;
    wake(ctl);
  }
  function pup(e) {
    if (!press || e.pointerId !== press.id) return;
    const scrolled = Math.abs(bodyEl.scrollTop - press.scroll) > 4;
    press = null;
    ctl.dragging = false;
    if (!ctl.ctx) {
      ctl.iscale.t = 1;
      ctl.stX = durSpring(ctl.stX.x, .5, .45); ctl.stY = durSpring(ctl.stY.x, .5, .45);
      ctl.stX.t = ctl.stY.t = 0;
    }
    wake(ctl);
    const i = sel;
    if (e.type === 'pointerup' && i >= 0 && !scrolled) pick(i);
    else sel = -1;
  }
  // 长按菜单是按住时弹出来的（鼠标长按、壁纸长按）：那根手指 / 鼠标不松开直接滑进菜单也算滑选，松在哪行选哪行。
  // 只认弹出前就按着的那一根——弹出后新按下的都落在压暗层上、菜单随即收起；按钮菜单是松手后才展开的，用不上
  // 先得真滑起来才算滑选（iOS 同款：长按出菜单后原地松手，菜单留着等点）：手指按着总会抖几个像素，
  // 菜单又高（图片长按 11 项，上下都放不下就压在手指正中），不设门槛的话一抖就高亮了指下那行、松手直接选中（12-14 图片长按误点「复制路径」）
  const GLIDE_SLOP = 10;
  let carry = null, carryAt = null, gliding = false;
  function wmove(e) {
    if (!shown || ctl.closing || press || children || !ctl.ctx) return;
    if (carry == null) { if (!e.buttons) return; carry = e.pointerId; carryAt = { x: e.clientX, y: e.clientY }; }
    if (e.pointerId !== carry) return;
    if (carryAt) { if (Math.hypot(e.clientX - carryAt.x, e.clientY - carryAt.y) < GLIDE_SLOP) return; carryAt = null; }
    setSel(rowAt(e));
  }
  function wup(e) {
    if (carry == null || e.pointerId !== carry) return;
    const slid = !carryAt;
    carry = null; carryAt = null;
    const i = sel;
    if (e.type === 'pointerup' && slid && i >= 0) pick(i); else sel = -1;
  }
  function glide(on) {
    if (on === gliding) return;
    gliding = on; carry = null; carryAt = null;
    const f = on ? addEventListener : removeEventListener;
    f('pointermove', wmove, true); f('pointerup', wup, true); f('pointercancel', wup, true);
  }
</script>

<div class="mm {cls}" class:dark class:liquid={GLASS && !flat} class:flat bind:this={root} style="visibility:hidden">
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="mm-barrier" bind:this={barrierEl} onpointerdown={(e) => { e.preventDefault(); if (!ctl.closing) requestClose(); }} oncontextmenu={(e) => e.preventDefault()}></div>
  <div class="mm-shadow" bind:this={shadowEl} style:box-shadow={kitShadow && !flat ? cssShadow(kitShadow) : null}></div>
  <div class="mm-glass" bind:this={glassEl}></div>
  <div class="mm-clip" bind:this={clipEl} role="presentation" onpointerdown={pdown} onpointermove={pmove} onpointerup={pup} onpointercancel={pup}>
    <div class="mm-body" class:custom={!!children} bind:this={bodyEl} role={children ? 'dialog' : 'menu'} aria-label={view.title}>
      {#if children}
        {@render children()}
      {:else}
        {#if view.header}{@render view.header()}{/if}
        {#if view.title}<div class="mm-title">{view.title}</div>{/if}
        {#each view.items as it, i (it.sep ? 'sep' + i : it.label + '\x1f' + i)}
          {#if it.sep}
            <div class="mm-sep" role="separator" bind:this={rowEls[i]}></div>
          {:else}
            <button type="button" role="menuitem" class="mm-it" class:danger={it.destructive} class:on={sel === i} disabled={it.disabled}
              bind:this={rowEls[i]} onclick={(e) => { if (e.detail === 0) pick(i); }}>
              <span class="mm-sym" style:color={it.tint || null}>{#if it.symbol}<Sym name={it.symbol} weight={400} size={17} />{:else if it.icon}{@html it.icon}{/if}</span>
              <span class="mm-lbl">{it.label}{#if it.detail}<small class="mm-detail">{it.detail}</small>{/if}</span>
              {#if it.checked}<span class="mm-check"><Sym name="checkmark" weight={600} size={15} /></span>{/if}
            </button>
          {/if}
        {/each}
      {/if}
    </div>
  </div>
</div>

<style>
  /* 根节点不建层叠上下文：子元素各自带 z-index，平铺进外层容器的层叠上下文（玻璃要采得到底下的页面） */
  .mm { position: absolute; left: 0; top: 0; width: 0; height: 0; }
  .mm-barrier { position: fixed; inset: 0; z-index: 93; }
  .mm-shadow, .mm-glass, .mm-clip { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; }
  .mm-shadow { z-index: 94; }
  .mm-glass { z-index: 95; }
  /* 连背景滤镜都没有的浏览器：一块半透的底，跟着本体的圆角矩形走 */
  .mm:not(.liquid):not(.flat) .mm-glass { background: rgba(250, 250, 250, .8); -webkit-backdrop-filter: blur(20px) saturate(1.7); backdrop-filter: blur(20px) saturate(1.7); }
  .mm.dark:not(.liquid):not(.flat) .mm-glass { background: rgba(32, 32, 32, .74); }
  .mm-clip { z-index: 97; overflow: hidden; touch-action: pan-y; }
  .mm-body { position: absolute; left: 0; top: 0; padding: 10px 0; box-sizing: border-box; color: #0c0c0e; overscroll-behavior: contain; scrollbar-width: none; user-select: none; -webkit-user-select: none; }
  .mm.dark .mm-body { color: #fff; }
  .mm-body.custom { padding: 0; color: var(--i-label, #0c0c0e); user-select: auto; -webkit-user-select: auto; }
  /* 标题、副标题不撑宽菜单（contain: inline-size）：长文件名标题按菜单宽折行，副标题（路径这类）超长省略；菜单宽只由行标签决定 */
  .mm-title { contain: inline-size; padding: 4px 24px 10px; font-size: 13px; line-height: 15px; font-weight: 500; letter-spacing: -.08px; color: #b1b1b3; overflow-wrap: anywhere; }
  .mm.dark .mm-title { color: #5a5a5a; }
  .mm-it {
    position: relative; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; padding: 10px 24px 10px 22px; box-sizing: border-box;
    border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; white-space: nowrap; -webkit-tap-highlight-color: transparent;
  }
  /* 高亮（kit 没有菜单项按下态：借快捷操作按下底 Fills - Vibrant/Tertiary，左右内缩 10、圆角 20；
     LINEAR_BURN / DODGE 落在玻璃上的等效色） */
  .mm-it::before { content: ''; position: absolute; inset: 0 10px; border-radius: 20px; background: rgba(0, 0, 0, .075); opacity: 0; transition: opacity 120ms linear; pointer-events: none; }
  .mm.dark .mm-it::before { background: rgba(255, 255, 255, .085); }
  .mm-it.on::before { opacity: 1; transition: none; }
  .mm-it.danger { color: var(--i-red, #ff383c); }
  .mm-it:disabled { color: #b1b1b3; cursor: default; }
  .mm.dark .mm-it:disabled { color: #5a5a5a; }
  .mm-sym { width: 28px; flex: none; display: flex; justify-content: center; }
  .mm-sym :global(svg:not(.sym)) { width: 21px; height: 21px; }
  .mm-lbl { flex: 1; min-width: 0; font-size: 17px; line-height: 20px; letter-spacing: -.43px; }
  .mm-detail { contain: inline-size; display: block; margin-top: 1px; font-size: 15px; line-height: 18px; letter-spacing: -.23px; color: #8a8a8e; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mm.dark .mm-detail { color: #98989d; }
  .mm-check { flex: none; display: flex; margin-left: 8px; }
  .mm-sep { height: 1px; margin: 6px 24px; background: #e3e3e5; }
  .mm.dark .mm-sep { background: #363638; }
  .mm-it:focus-visible { outline: none; }
  .mm-it:focus-visible::before { opacity: 1; }
</style>
