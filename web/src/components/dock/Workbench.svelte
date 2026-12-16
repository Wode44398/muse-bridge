<script>
  // 侧边工作区的统一外壳：Claude / Codex / Antigravity / dimensio 四个分页共用这一份。
  // 各分页只交三样东西——宿主状态（lib/dock/host.svelte.js）、工具表（lib/dock/tools.js 的共用工具 + 自己的专属卡）、
  // 一套配色令牌（skin）；卡片怎么摆、怎么拖、怎么放大、手机上长什么样，全在这里。
  //
  // 侧列（wide）= 平铺的圆角卡片：一颗开关管一张卡，开几张摆几张。任意一格都能再横着或竖着一分为二
  //   （一列三张、左半屏 + 右边两个四分之一屏、通栏、三列……），够宽才并排，窄了自动叠回一列；
  //   卡片标题行是拖拽把手：往工作区哪条边拖 = 占那边一整列 / 一整行，落在另一张卡的边上 = 和它并排 / 叠放，
  //   落在别处一张卡的正中 = 互换（宿主支持时拖出 app 成独立窗口），双击或点放大钮铺满；
  //   卡与卡之间的缝左右、上下都能拖；左缘把手调整个工作区的宽度。
  //   宿主不许多卡时（分屏格 / 独立窗口）一次只放一张，开关就是切换；折叠屏展开与桌面一样多卡（窄就叠成一列）。
  //   触屏上把手、卡间缝的热区放宽并常亮提示（没有悬停），拖卡片排序同样跟手。
  // 手机两种形态（mobile）：'sheet' = 底部抽屉（把手下拉 / 点遮罩可关）+ 工具直切条；
  //   'page' = 整屏页（左上返回 + 自适应标签）。一次一张。
  //
  // 卡片为什么绝对定位、平铺一个 keyed each：列数变化、换位、换列时卡片不换父节点、不重挂——
  // 终端和浏览器的连接、滚回缓冲都留着。位置和大小由逐帧弹簧给；大小在变的那几百毫秒里卡片内容不逐帧重排
  // （钉在一个尺寸上由外框裁切，见 lib/dock/springs.js）。
  // 拖动走指针事件 + 指针捕获而不是 HTML5 拖拽：卡片要真跟手、别的卡实时让位；捕获后拖进 iframe 也收得到松手，
  // 指针出了视口仍收得到 move / up（坐标落在视口外），据此判「拖出 app」。
  // 桌面壳的原生浏览器视图按量出来的矩形落座、恒盖在 DOM 之上：卡片在位移动画里时它跟不住，
  // 所以拖动与排布滑动期间让它整个让位，落定再按新矩形重挂。
  import { untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { cubicIn } from 'svelte/easing';
  import { ui } from '../../lib/state.svelte.js';
  import { layout, pointer } from '../../lib/layout.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { dragSheet } from '../../lib/dockTouch.js';
  import { dockIcon } from '../../lib/dockIcons.js';
  import { preview, closePreview } from '../../lib/preview.svelte.js';
  import { pushNativeOverlay } from '../../lib/nativeDesktop.js';
  import { dropToast } from '../../lib/dragdrop.svelte.js';
  import { t } from '../../lib/i18n.js';
  import * as T from '../../lib/dock/tiles.js';
  import { createIntent, blockKey, TUNE } from '../../lib/dock/intent.js';
  import { createEngine, spr, SP } from '../../lib/dock/springs.js';
  import { toolForKey } from '../../lib/dock/tools.js';
  import { tabMode } from '../../lib/dock/tabs.js';
  import { chatMin, maxSpan, rowLack, fitWidth, dragBounds, DOCK_PAD } from '../../lib/dock/sizing.js';
  import SharedPanel from './SharedPanel.svelte';
  import './workbench-skins.css';

  // host   = 宿主状态与动作（createDockHost 的产物，或同形状的适配对象）
  // tools  = 此刻可用的工具（已过门禁），[{ key, label, closeLabel, icon, kbd, match, own, fixed, live, hot, badge }]
  //          own = 内容由宿主的 panel 片段给；fixed = 不进拖动排序、固定挂在第二列末尾
  //          live = 开关上的提示点（有动静而没在看）；lamp = 状态灯（看着也亮）；hot = 卡片标题行上的在跑点；badge = 计数
  // wide   = 以侧列形态摆（false = 手机）；overlay = 侧列盖在正文上而不是挤开它（分屏的窄格）
  // multi  = 允许几张卡同时开；card = 卡片窗口（整扇窗只放这一张，没有开关 / 多卡 / 拖排）
  // sizing = 'self' 外壳自己管宽度（左缘把手 + 本机记忆）；'host' = 宿主管，外壳铺满容器，用 span 回报此刻并排几列
  //   （two = 是不是多于一列，旧叫法），宿主用 spanOk 说这一栏最多能并排几列（twoOk = 能不能两列，旧叫法）
  // aside = 这一行里除了对话和工作区，还有谁占着宽度（Codex 的线程列表）；侧栏在这一行外面的分页不用给
  //   四个分页的宽度规则全在 lib/dock/sizing.js 一处算：给对话留多少、一列 / 两列的上下限、多宽才摆两列
  // reserve = 直接指定这一行里必须留给别人的宽度（覆盖 aside + 对话下限的算法；一般不用）
  // rowW = 这一行【马上要变成】多宽（宿主正让这一行外面的列让位 / 回来，例如折叠屏上工作区一开侧栏就收起）：
  //   给了就按它定工作区宽度，不跟着逐帧量出来的宽度走——否则开头按窄的那一行定宽、侧栏收着收着再弹簧追宽，
  //   对话列被来回挤三次。0 = 照量出来的
  // planRef(get) = 挂载时交给宿主一个读数函数：get() = 工作区在这一行里将要占多宽（放大 / 盖在正文上 / 收着 = 0）。
  //   读的是响应式的值，宿主在模板里调它就能跟着变；宿主拿它算对话列的终点宽度
  // filesFloat = 文件卡的标题行浮在工作空间页上：'touch' 只在触屏那套文件页时浮，'always' 恒浮
  // band / panel / icon / empty = 宿主片段：顶带、专属卡内容、工具图标、没有工作空间时的空态
  // popOut = { url(view), key(view) }：给了就能把卡拖出 app 成独立窗口；onCardBack = 卡片窗口的「放回工作台」
  // keysOn = 桌面快捷键此刻归这个工作区（人在这一页上）；backLayer = 登记返回键 / 侧滑先收工作区的那一层
  // onShown(keys) = 此刻摆出来的是哪几张（宿主拿去上报给 agent）
  let {
    host, tools = [], wide = false, overlay = false, multi = false, card = '',
    skin = 'claude', mobile = 'sheet', sizing = 'self', twoOk = null, two = $bindable(false), spanOk = null, span = $bindable(1),
    aside = 0, reserve = null, rowW = 0, planRef = null, widthKey = '', filesFloat = 'touch',
    snap = false, theme = '', label = t('工作台'),
    band = null, panel = null, icon = null, empty = null,
    popOut = null, onCardBack = null, keysOn = true, pageActive = true, backLayer = pushBackLayer, onShown = null,
  } = $props();

  const st = $derived(host.state);
  const mid = $derived(layout.medium);
  const keys = $derived(tools.map((x) => x.key));
  const toolOf = (k) => tools.find((x) => x.key === k);
  const fixedKeys = $derived(tools.filter((x) => x.fixed).map((x) => x.key));

  $effect(() => { const on = wide && multi; untrack(() => host.setMulti(on)); });
  // 门禁藏掉的工具（没有命令行的身份没有终端 / 浏览器、插件撤掉了它的卡）：开着的那张跟着收掉
  $effect(() => { const ok = keys; if (st.open && !card) untrack(() => host.prune(ok)); });

  // 手机一次只看一张：最近那张被门禁藏掉就回落宿主的默认卡，再回落第一张
  const mView = $derived(keys.includes(st.view) ? st.view : keys.includes(host.initialView) ? host.initialView : keys[0] || '');
  // 此刻真正摆出来的卡：卡片窗口 = 那一张；侧列 = 开着的全部；手机 = 选中的那一张
  const shown = $derived(card ? [card] : !st.open ? [] : wide ? st.views.filter((k) => keys.includes(k)) : mView ? [mView] : []);
  $effect(() => { if (shown.includes('term') && st.termLive) st.termLive = false; });
  $effect(() => { const list = shown; untrack(() => onShown?.(list)); });

  // meta 由宿主统一拉（工具开关在工作区没展开时可能已经拉过，这里直接复用）
  $effect(() => { if (st.open && st.ws && !st.meta) host.ensureMeta(); });

  // —— 卡片排布 ——
  // 一棵平铺树（lib/dock/tiles.js）：任意一格都能再横着或竖着一分为二。存着的树里关掉的卡也留在原位，
  // 摆出来的是只含开着的卡的那一版——关掉再开、换个顺序开、刷新后一张张开，都回老位置、老大小；
  // 窄了摆不下那么多列时摆挤过的一版，在那种宽度下的改动另记一份，不动宽的那份（见 tiles.js 的 present / commit）。
  // 位置和大小由逐帧弹簧给（lib/dock/springs.js）：卡片按卡片区的右上角定位，工作区宽度怎么变都不跟着跳。
  const eng = createEngine();
  $effect(() => () => eng.destroy());
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  let hostWm = $state(0);   // 这一行的宽度（量出来的）
  // 这一行的宽度：宿主说了「马上要变成多宽」就按那个，否则按量出来的
  const hostW = $derived(rowW > 0 ? rowW : hostWm);
  let areaH = $state(0);    // 卡片区的高
  let areaWm = $state(0);   // 卡片区的宽（量出来的；宽度归宿主管时按它摆）
  const selfW = $derived(sizing === 'self');
  const tiling = $derived(wide && !card && st.open);
  const multiOn = $derived(tiling && multi);
  const resv = $derived(reserve ?? aside + chatMin(mid));
  // 此刻最多并排几列：外壳自己管宽度时按这一行的宽度算；归宿主管时听宿主的
  const spanMax = $derived(!multiOn || overlay ? 1 : selfW ? maxSpan(hostW, aside) : Math.max(1, spanOk ?? (twoOk ? 2 : 1)));

  // —— 宽度：左缘把手（px 持久化）。一列、多列各记各的：多列时默认更宽，拖出来的宽度也不该回灌给一列。——
  const W_LS = $derived(widthKey || `bridge-${host.id}-dock-w`);
  const readW = (k, lo) => { try { const n = +localStorage.getItem(k); return n >= lo ? n : null; } catch { return null; } };
  let dockW = $state(untrack(() => readW(W_LS, 300)));
  let dockW2 = $state(untrack(() => readW(W_LS + '2', 560)));
  // 这种摆法下工作区该多宽（外壳自己管宽度时；规则见 lib/dock/sizing.js）
  const dockWFor = (tree) => {
    const sp = Math.max(1, T.spanX(tree));
    return fitWidth({ want: sp >= 2 ? dockW2 : dockW, hostW, span: sp, mid, overlay, reserve: resv });
  };
  // 这种摆法放不放得下；放不下差多少（w = 这一行还差多少宽，-1 = 说不出具体数；h = 还差多少高）
  const fitsTree = (tree) => !tree || (T.spanX(tree) <= spanMax && (!areaH || T.minH(tree) <= areaH));
  const lackOf = (tree) => {
    const n = T.spanX(tree);
    return { n, w: n > spanMax ? (selfW && !overlay ? rowLack(n, hostW, aside) || -1 : -1) : 0, h: areaH ? Math.max(0, Math.ceil(T.minH(tree) - areaH)) : 0 };
  };
  // 最挤的那张有多宽裕（≥ 1 = 不挤）：新开的卡据此决定接着叠还是另开一列
  const comfyOf = (tree) => {
    // 宽度归宿主管时不知道它会给多宽：并排的按每列 400 估（放不放得下已经由 spanMax 把过关）
    const sp = T.spanX(tree);
    const w = selfW ? dockWFor(tree) - DOCK_PAD : Math.max(areaWm, sp > 1 ? sp * 400 + (sp - 1) * T.GAP : 0, T.minW(tree));
    if (w <= 0) return 1;
    const r = T.layout(tree, 0, 0, w, areaH || 800).rects;
    let m = Infinity;
    for (const k in r) m = Math.min(m, r[k].w / 340, r[k].h / 240);
    return m;
  };
  const placeCtx = { fits: fitsTree, comfy: comfyOf };

  // 桌上该有哪几张（shown）和存着的树对齐：从没摆过的新卡找个位置放进树里。不许多卡时（分屏格）不碰存着的树。
  const sync = $derived(multiOn ? T.reconcile(host.layout.value, shown, placeCtx) : null);
  $effect(() => { const s = sync; if (s?.changed) untrack(() => host.layout.set(s.next)); });
  // 摆哪一棵：摆得下就是存着的那棵（只含开着的卡）；窄了摆不下用窄的那份（在这种宽度下拖过才有），没有就现挤一版
  const presented = $derived(!tiling ? null : multiOn ? T.present(sync.next, shown, spanMax) : shown[0] ? T.leaf(shown[0]) : null);
  // 摆出来的排布改了（拖动落位 / 拖缝）：落到它来的那一份上（窄的时候改的不动宽的那份），没摆出来的卡挂回老邻居旁边
  const commitTree = (vtree, opt, from = host.layout.value) => host.layout.set(T.commit(from, T.norm(vtree), spanMax), opt);
  // 拖动中：{ v, cur, out, dockW, spanHold, edges, tight, block }——cur 是此刻按指针算出的预览（松手才落盘）
  let sort = $state.raw(null);
  const liveTree = $derived(sort ? sort.cur.tree : presented);
  const spanNow = $derived(Math.max(1, T.spanX(liveTree)));
  // 宽度归宿主管时回报此刻并排几列（宿主据此给宽度）；拖动中只增不减，工作区不会在手底下缩走
  $effect(() => { two = tiling && spanNow >= 2; span = !tiling ? 1 : sort ? Math.max(sort.spanHold, spanNow) : spanNow; });
  const maxed = $derived(wide && st.max && shown.includes(st.max) ? st.max : '');
  const dockPlan = $derived(tiling && selfW ? (sort ? sort.dockW : dockWFor(presented)) : null);
  const dockTarget = $derived(maxed ? null : dockPlan);
  // 交给宿主的读数：工作区在这一行里将要占多宽（放大是盖在整格上、overlay 是浮在正文上，都不占这一行）
  // （只在挂载时交一次：宿主给的是个固定的登记函数，不会换）
  untrack(() => planRef)?.(() => (dockTarget != null && !overlay ? dockTarget : 0));
  const areaW = $derived(dockPlan != null ? dockPlan - DOCK_PAD : areaWm);
  const lay = $derived(liveTree && areaW > 0 && areaH > 0 ? T.layout(liveTree, 0, 0, areaW, areaH) : null);
  // 这张卡的格子（按卡片区右上角记）
  const slotOf = (v) => { const r = lay?.rects[v]; return r ? { rx: areaW - r.x - r.w, y: r.y, w: r.w, h: r.h } : null; };
  // 渲染顺序固定（keyed each 不因排布变化而重排出新节点）；on = 此刻有地方摆
  const cards = $derived(tiling ? keys.filter((v) => shown.includes(v)).map((v) => ({ v, tool: toolOf(v), on: tornCard !== v && (!!lay?.rects[v] || sort?.v === v || maxed === v) })) : []);
  const seams = $derived(sort || maxed || !multiOn || !lay ? [] : lay.seams.map((s) => ({ ...s, css: `right:${areaW - s.x - s.w}px;top:${s.y}px;width:${s.w}px;height:${s.h}px` })));

  let dockEl = $state();
  let cardsEl = $state();
  let gripping = $state(false);
  // 这一栏所在的那一行：宿主可能在外面包了只为拿 DOM 的无盒容器（display: contents），量宽度要跳过它
  function hostBox() {
    let el = dockEl?.parentElement || null;
    try { while (el && getComputedStyle(el).display === 'contents') el = el.parentElement; } catch {}
    return el;
  }
  $effect(() => {
    const el = dockEl && hostBox();
    if (!el) return;
    // 这一页被藏起来时（分页保活）量到的是 0：留着上一次的值，别让排布跟着塌成一列
    const read = () => { const w = el.clientWidth; if (w > 0) hostWm = w; };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    // 宿主已经给了终点宽度就不当场量：刚挂上来时当场读 clientWidth 会逼浏览器先把「工作区刚插进来、
    // 侧栏还没让开」那一版整页排一遍（对话列被挤到最窄、长正文全部重新断行），这一版马上又作废
    if (!untrack(() => rowW > 0)) read();
    return () => ro.disconnect();
  });
  $effect(() => {
    const el = cardsEl;
    if (!el) return;
    // 放大铺满时卡片区跟着变宽：那不是「这一栏的宽度」，别的卡的格子照放大前的算
    const read = () => { const w = el.clientWidth, h = el.clientHeight; if (h > 0) areaH = h; if (w > 0 && !untrack(() => maxed)) areaWm = w; };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  });
  function gripDown(e) {
    if (!wide || !dockEl || maxed) return;
    e.preventDefault();
    const rightEdge = dockEl.getBoundingClientRect().right;
    const sp = spanNow;
    // 指针捕获：拖进卡片里的 iframe（文件卡的 HTML 预览）时，pointermove / pointerup 会被那份文档吞掉，
    // 本页收不到松手，宽度就一直黏在指针上。捕获后事件恒发给把手；.gripping 期间 iframe 再关掉命中兜一层。
    const grip = e.currentTarget, pid = e.pointerId;
    try { grip.setPointerCapture(pid); } catch {}
    gripping = true;
    document.body.style.userSelect = 'none';
    const move = (ev) => {
      // 上下限按【宿主容器】宽度算（分屏时工作区只属于那一格，别拿整窗宽度去钳），规则见 lib/dock/sizing.js
      const hW = hostBox()?.clientWidth || window.innerWidth;
      const { lo, hi } = dragBounds({ hostW: hW, span: sp, mid, overlay, reserve: resv });
      const w = Math.round(Math.min(Math.max(rightEdge - ev.clientX, lo), hi));
      if (sp >= 2) dockW2 = w; else dockW = w;
    };
    const up = () => {
      if (!gripping) return;
      gripping = false;
      document.body.style.userSelect = '';
      try { grip.releasePointerCapture(pid); } catch {}
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      grip.removeEventListener('lostpointercapture', up);
      try {
        if (sp >= 2 && dockW2) localStorage.setItem(W_LS + '2', String(dockW2));
        if (sp < 2 && dockW) localStorage.setItem(W_LS, String(dockW));
      } catch {}
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    grip.addEventListener('lostpointercapture', up);
  }
  // 双击把手 = 恢复默认宽度
  function gripReset() {
    nextMode = 'spring';
    if (spanNow >= 2) { dockW2 = null; try { localStorage.removeItem(W_LS + '2'); } catch {} }
    else { dockW = null; try { localStorage.removeItem(W_LS); } catch {} }
  }

  // 原生浏览器视图让位：拖动与排布滑动期间按住；落定后放回（它会按卡片的新矩形重挂）
  let releaseNative = null;
  let nativeTimer = 0;
  function holdNative() {
    clearTimeout(nativeTimer);
    if (!releaseNative && shown.includes('browser')) releaseNative = pushNativeOverlay();
  }
  function freeNative(after = 0) {
    clearTimeout(nativeTimer);
    if (!releaseNative) return;
    nativeTimer = setTimeout(() => { releaseNative?.(); releaseNative = null; }, after);
  }
  $effect(() => () => { clearTimeout(nativeTimer); releaseNative?.(); releaseNative = null; });
  eng.onRest = () => { if (!sort) freeNative(40); };

  // —— 把排布交给弹簧 ——
  // 结构变了（开 / 关一张、换位、列数变化、放大还原）= 滑过去；只是尺寸在变（拖把手、拖缝、窗口缩放）= 直接到位。
  let lastDock = null, prevKey = '', prevMax = '', nextMode = '', springUntil = 0;
  let landing = '', landVel = null;   // 刚松手的那张：带着手上的速度落进格子
  let topCard = $state('');           // 该压在最上面的那张（正在放大 / 还原 / 落位）
  let maxCover = $state('');          // 放大的那张已经盖严了：别的卡这时才藏起来
  // 只在它【此刻仍是放大的那张】时才藏别的卡：放大着整个收起工作区（收起会清掉 max）再打开时，
  // 新的一棵 DOM 看不到「放大 → 还原」这一跳，maxCover 会留着旧值——以前别的卡就全被 display:none，
  // 工作区只剩卡间缝、卡片全丢。按 maxed 校验一遍，旧值不再有效。
  const coverBy = $derived(maxCover && maxCover === maxed ? maxCover : '');
  const fullRect = () => ({ rx: 0, y: 0, w: cardsEl.clientWidth, h: cardsEl.clientHeight });
  const targetOf = (v) => (maxed === v ? fullRect() : slotOf(v));
  function applyLayout() {
    if (!tiling || !cardsEl || !dockEl) return;
    // 换了一棵 DOM（收起再打开、手机抽屉与侧列来回切）：上一棵留下的放大 / 置顶标记一并作废，下面按此刻的 maxed 重新给
    if (dockEl !== lastDock) { eng.setDock(null, null); lastDock = dockEl; prevKey = ''; prevMax = ''; maxCover = ''; topCard = ''; }
    if (selfW && !hostW) return;
    const key = `${sort ? 'S' : ''}${T.skey(liveTree)}|${maxed}`;
    const structural = key !== prevKey;
    prevKey = key;
    let mode = nextMode || (structural || performance.now() < springUntil ? 'spring' : 'snap');
    nextMode = '';
    if (gripping || resizing) mode = 'snap';
    if (mode === 'spring') springUntil = performance.now() + 450;
    eng.setDock(dockEl, dockTarget, mode);
    const maxCard = maxed !== prevMax ? maxed || prevMax : '';
    if (maxCard) { if (!maxed) maxCover = ''; topCard = maxCard; }
    prevMax = maxed;
    const padR = sort && !sort.out && !maxed ? slotOf(sort.v) : null;
    if (padR) eng.padAim(padR); else eng.padHide();
    let moved = false;
    for (const v of shown) {
      const c = eng.get(v);
      if (!c || (sort && sort.v === v)) continue;   // 拎着的那张由指针带着
      const r = targetOf(v);
      if (!r) continue;
      moved = true;
      if (v === landing && c.mode === 'carry') {
        eng.release(v, r, { ...(landVel || {}), sp: SP.land, onRest: () => { if (topCard === v) topCard = ''; } });
        continue;
      }
      const opt = { mode };
      if (v === maxCard) { opt.sp = SP.max; opt.onRest = () => { if (maxed === v) maxCover = v; else if (topCard === v) topCard = ''; }; }
      else if (mode === 'spring') {
        opt.sp = SP.reflow;
        // 别的卡晚一拍让位，离落点近的先动
        if (padR && structural) opt.wait = 0.012 + clamp(Math.hypot(c.rx + c.w / 2 - padR.rx - padR.w / 2, c.y + c.h / 2 - padR.y - padR.h / 2) / 1600, 0, 1) * 0.04;
      }
      eng.aim(v, r, opt);
    }
    landing = '';
    // 直接到位的情形（减少动态效果、后台页）不会有「停稳」那一下：当场把原生浏览器视图放回
    if (mode === 'spring' && moved) { holdNative(); if (eng.idle() && !sort) freeNative(60); }
  }
  $effect(() => {
    void lay; void maxed; void dockTarget; void areaW; void areaH; void tiling; void sort; void hostW;
    untrack(applyLayout);
  });

  // —— 卡片 / 落点垫 / 边缘提示的元素登记 ——
  const ringEls = {};
  const ringRef = (node, v) => {
    ringEls[v] = node;
    return { destroy() { if (ringEls[v] === node) delete ringEls[v]; } };
  };
  function cardRef(node, v) {
    eng.add(v, node);
    const r = untrack(() => (tiling ? targetOf(v) : null));
    if (r) eng.aim(v, r, { mode: 'snap' });
    // 工作区已经开着时新开的卡：别的卡先让位，它晚一拍、带一点回弹地长出来
    if (!eng.fresh()) eng.pop(v);
    return { destroy() { eng.remove(v, node); } };
  }
  function padRef(node) {
    eng.padEl(node);
    const r = untrack(() => (sort ? slotOf(sort.v) : null));
    if (r) eng.padAim(r, { snap: true });
    return { destroy() { eng.padEl(null); } };
  }
  const EDGES = ['left', 'right', 'top', 'bottom'];
  const edgeEls = {};
  const edgeRef = (node, e) => {
    edgeEls[e] = node;
    return { destroy() { if (edgeEls[e] === node) delete edgeEls[e]; } };
  };
  let whyEl = $state();

  // 被点名的卡已经开着：描一圈、退掉
  $effect(() => {
    const f = st.focus;
    if (!f || !wide) return;
    untrack(() => {
      try { ringEls[f.view]?.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], { duration: 900, easing: 'ease-out' }); } catch {}
    });
  });

  // —— 拖卡片标题行：换位置 / 并排 / 叠放 / 互换，拖出 app 成独立的卡片窗口 ——
  // 「往哪拖 = 什么意思」的判定在 lib/dock/intent.js（按拿起那一刻的排布当地图，拖动中不变）。这里管手感：
  //   · 飞快掠过不算（还在路上）；这时松手，按松手那一点补算
  //   · 刚换过预览，小幅来回抖不算
  //   · 贴窗口右缘那条边要停一下才算（往右拖出窗口必经这里）
  //   · 松手够快（甩）：按速度往前推的落点判定
  //   · 工作区只会在手底下变宽：要的列数变少时，等指针回到窄的那一栏里才收窄
  let press = null;   // 按下了标题行：{ v, x, y, pid, head, pop, dead }；sort 非空 = 过了门槛、真在拖
  // 刚拖出去成了窗口的那张：窗口要一会儿才出来，这边先藏掉（别飞回格子里闪一下）
  let tornCard = $state('');
  $effect(() => { if (tornCard && !shown.includes(tornCard)) tornCard = ''; });
  let d = null;       // 拖动中不进响应式的那部分：指针、速度、起手时的地图
  const bdOf = () => { try { return window.BridgeDesktop || (window.parent !== window && window.parent.BridgeDesktop) || null; } catch { return null; } };
  // 这一下能不能拖成窗口：桌面壳走 openChat IPC（'old' = 老壳没有，松手提示更新）；网页走弹窗；
  // 壳里没挂 preload 的窗口（拖出来的对话窗）window.open 会被转给系统浏览器、那边没有登录态——不给拖。
  function popMode(v) {
    if (!popOut || card || snap || !wide || (popOut.ok && !popOut.ok(v))) return '';
    const bd = bdOf();
    if (bd) return bd.window?.openChat ? 'shell' : 'old';
    return /\bElectron\//.test(navigator.userAgent) ? '' : 'web';
  }
  // 指针出没出 app：分屏那一格是 iframe，按顶层窗口的视口算（拖出这一格进了旁边那格不算）
  function outsideApp(x, y) {
    let ox = 0, oy = 0, W = window.innerWidth, H = window.innerHeight;
    try {
      if (window.frameElement && window.top !== window) {
        const r = window.frameElement.getBoundingClientRect();
        ox = r.left; oy = r.top; W = window.top.innerWidth; H = window.top.innerHeight;
      }
    } catch {}
    const X = x + ox, Y = y + oy;
    return X < 0 || Y < 0 || X >= W || Y >= H;
  }
  const sortable = (v) => !toolOf(v)?.fixed;
  function headDown(e, v) {
    if (!wide || card || e.button !== 0 || e.target.closest?.('button') || !sortable(v) || sort) return;
    press = { v, x: e.clientX, y: e.clientY, pid: e.pointerId, head: e.currentTarget, pop: e.pointerType === 'mouse' ? popMode(v) : '' };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }
  function beginSort() {
    const p = press, v = p.v, c = eng.get(v);
    // 一张卡、又拖不出窗口（或放大铺满时）：没什么可排的，按普通按下处理
    if (!c || !c.placed || !cardsEl || !dockEl || (!p.pop && (maxed || shown.length < 2))) { p.dead = true; return; }
    const cr = cardsEl.getBoundingClientRect();
    const R0 = cr.right, Y0 = cr.top;
    const toClient = (r) => ({ x: R0 - r.rx - r.w, y: Y0 + r.y, w: r.w, h: r.h });
    // 判定用的地图：起手那一刻各卡的格子（视口坐标），拖动中不变
    const rects0 = {};
    if (!maxed) for (const k of shown) { const r = slotOf(k); if (r) rects0[k] = toClient(r); }
    const own = toClient({ rx: c.rx, y: c.y, w: c.w, h: c.h });
    const tree0 = presented;
    const it = maxed || !multiOn || !rects0[v] ? null
      : createIntent({ tree: tree0, id: v, rects: rects0, box: { x: R0 - areaW, y: Y0, w: areaW, h: areaH }, p0: { x: p.x, y: p.y }, fits: fitsTree, lack: lackOf });
    const stay = it ? it.stay : { kind: 'stay', tree: tree0, key: T.skey(tree0) };
    const headH = p.head.offsetHeight || 38;
    d = {
      v, it, stay, R0, Y0, own, dockR: dockEl.getBoundingClientRect().right,
      fx: clamp((p.x - own.x) / (own.w || 1), 0.05, 0.95), gy: clamp(p.y - own.y, 6, headH - 6),
      ax: p.x, ay: p.y, avx: 0, avy: 0, p: { x: p.x, y: p.y }, last: { x: p.x, y: p.y },
      samples: [], svx: 0, svy: 0, wsp: 0, lastT: performance.now(), dwell: null, gated: false, narrow: false,
    };
    sort = { v, cur: stay, out: false, dockW: dockPlan ?? 0, spanHold: spanNow, edges: it ? it.edges : {}, tight: it ? it.tight : {}, block: null };
    // 拎起来：同一张卡收成一小块（标题行 + 一截内容），抓住的那一点留在指针底下——看得见底下要落的地方
    eng.carry(v, Math.min(own.w, Math.round(clamp(own.w * 0.55, 200, 320))), Math.min(own.h, headH + Math.round(clamp((own.h - headH) * 0.3, 56, 116))));
    eng.setHold(true);
    document.body.style.userSelect = 'none';
    holdNative();
  }
  // 速度：最近 70ms 的位移 / 时间，再低通（不用逐帧差分——指针事件和画面帧不同步，会一帧 0 一帧双倍）
  function track(x, y, now) {
    const s = d.samples;
    s.push({ x, y, t: now });
    while (s.length > 2 && now - s[0].t > 70) s.shift();
    const a = s[0], dt = (now - a.t) / 1000;
    if (dt > 0.012) {
      const vx = (x - a.x) / dt, vy = (y - a.y) / dt;
      d.wsp = Math.hypot(vx, vy);
      d.svx += (vx - d.svx) * 0.45;
      d.svy += (vy - d.svy) * 0.45;
    }
    d.lastT = now;
  }
  // 换预览：落点垫先滑过去，别的卡晚一拍让位（applyLayout）
  function applyCand(cand, keepLast = false) {
    const changed = cand.key !== sort.cur.key || cand.kind !== sort.cur.kind;
    if (!keepLast) d.last = { x: d.p.x, y: d.p.y };
    let W = sort.dockW;
    d.narrow = false;
    if (selfW) {
      W = dockWFor(cand.tree);
      if (W < sort.dockW && cand.kind !== 'out' && d.p.x < d.dockR - W + 24) { d.narrow = true; W = sort.dockW; }
    }
    if (!changed && W === sort.dockW) return;
    sort = { ...sort, cur: cand, out: cand.kind === 'out', dockW: W, spanHold: Math.max(sort.spanHold, T.spanX(cand.tree) || 1) };
    eng.kick();
  }
  function evaluate() {
    if (!sort || !d) return;
    const p = d.p;
    if (press?.pop && outsideApp(p.x, p.y)) {
      // 拖出去了：这张让出格子，别的卡合拢补位（像把标签页拖出标签栏）
      if (sort.cur.kind !== 'out') applyCand({ kind: 'out', key: '~out', tree: maxed ? presented : T.remove(presented, d.v) });
      return;
    }
    const wasOut = sort.cur.kind === 'out';
    if (!d.it) { if (wasOut) applyCand(d.stay); return; }
    const { cand, block } = d.it.at(p);
    if (blockKey(block) !== blockKey(sort.block)) sort = { ...sort, block };
    if (cand.key === sort.cur.key && !wasOut) { d.dwell = null; d.gated = false; if (d.narrow) applyCand(sort.cur, true); return; }
    if (!wasOut) {
      if (Math.max(d.wsp, Math.hypot(d.svx, d.svy)) > TUNE.FAST) { d.gated = true; return; }
      if (Math.hypot(p.x - d.last.x, p.y - d.last.y) < TUNE.GUARD) return;
      if (cand.dwell) {
        const now = performance.now();
        if (!d.dwell || d.dwell.key !== cand.key) d.dwell = { key: cand.key, t: now };
        if (now - d.dwell.t < TUNE.DWELL) return;
      }
    }
    d.dwell = null; d.gated = false;
    applyCand(cand);
  }
  // 拎着的那张：抓住的那一点用硬弹簧追指针（不是钉死在指针上——带一点分量），顺着横向速度倾一点
  eng.onStep((h) => {
    if (!d) return;
    const c = eng.get(d.v);
    if (!c) return;
    spr(d, 'ax', 'avx', d.p.x, SP.lead[0], SP.lead[1], h);
    spr(d, 'ay', 'avy', d.p.y, SP.lead[0], SP.lead[1], h);
    let x = d.ax - d.fx * c.w, y = d.ay - d.gy;
    // 拖出窗口时卡片在窗口边上留一截（指针已经在外面了，不留的话 app 里看不出手上还拎着它）
    if (sort?.out) {
      const keep = 56;
      x = clamp(x, keep - c.w, window.innerWidth - keep);
      y = clamp(y, keep - c.h, window.innerHeight - keep);
    }
    eng.place(d.v, d.R0 - x - c.w, y - d.Y0, -d.avx, d.avy);
  });
  eng.onFrame((now) => {
    if (!d) return;
    if (now - d.lastT > 60) { d.svx *= 0.8; d.svy *= 0.8; d.wsp *= 0.8; }   // 指针停住了：速度衰减
    eng.tilt(d.v, clamp(-d.svx * 0.0028, -4, 4));
    evaluate();   // 停着不动时也要过「停够了」「回到窄栏了」这两关
    paintHints();
  });
  // 边缘提示：能放的那条边亮一小截，指针越近越亮，预览正用着它时拉长；放不下的边是空心的，
  // 指针压上去时在边上说明原因（不是一声不吭地没反应）
  const blockText = $derived.by(() => {
    const k = sort?.block?.lack;
    if (!sort?.block) return '';
    if (k?.w > 0) return t('无法并排 {n} 张卡片 · 窗口需加宽 {px}px', { n: k.n, px: k.w });
    if (k?.w < 0) return t('无法并排 {n} 张卡片', { n: k.n });
    if (k?.h > 0) return t('无法继续叠放 · 窗口需加高 {px}px', { px: k.h });
    return t('此处空间不足');
  });
  function paintHints() {
    const s = sort;
    if (!s || !d || !d.it || s.out) return;
    const p = d.p, aw = areaW, ah = areaH;
    const geo = {
      left: [aw + 2, ah / 2 - 28, Math.abs(p.x - (d.R0 - aw))], right: [-5, ah / 2 - 28, Math.abs(p.x - d.R0)],
      top: [aw / 2 - 28, -5, Math.abs(p.y - d.Y0)], bottom: [aw / 2 - 28, ah + 2, Math.abs(p.y - d.Y0 - ah)],
    };
    for (const e of EDGES) {
      const el = edgeEls[e];
      if (!el) continue;
      const tight = !!s.tight[e], hot = s.cur.kind === 'root' && s.cur.edge === e, blocked = s.block?.kind === 'root' && s.block.edge === e;
      el.classList.toggle('tight', tight);
      el.classList.toggle('hot', hot);
      el.style.right = `${geo[e][0].toFixed(1)}px`;
      el.style.top = `${geo[e][1].toFixed(1)}px`;
      el.style.opacity = !s.edges[e] && !tight ? '0' : tight ? (blocked ? '.85' : '.3') : hot ? '.95' : (0.22 + 0.5 * (1 - clamp(geo[e][2] / 160, 0, 1))).toFixed(2);
    }
    const w = whyEl, b = s.block;
    if (!w) return;
    if (!b) { w.classList.remove('on'); return; }
    const side = b.edge || b.side, r = b.kind === 'root' ? d.it.box : d.it.cardZones(b.t).r;
    const at = side === 'left' ? [d.R0 - r.x - 8, '100%'] : side === 'right' ? [d.R0 - r.x - r.w + 8, '0'] : [d.R0 - p.x, '50%'];
    w.style.right = `${at[0].toFixed(1)}px`;
    w.style.top = `${clamp(p.y - d.gy - 36 - d.Y0, -36, ah - 32).toFixed(1)}px`;
    w.style.transform = `translateX(${at[1]})`;
    w.classList.add('on');
  }
  function headMove(e) {
    const p = press;
    if (!p || p.dead || e.pointerId !== p.pid) return;
    if (!sort) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < TUNE.SLOP) return;
      beginSort();
      if (!sort) return;
    }
    track(e.clientX, e.clientY, performance.now());
    d.p = { x: e.clientX, y: e.clientY };
    evaluate();
    eng.kick();
  }
  function endPress() {
    const p = press;
    press = null;
    if (!p) return null;
    try { p.head.releasePointerCapture(p.pid); } catch {}
    return p;
  }
  // 松手 / 取消：别的卡滑到最终排布；拎着的那张带着手上的速度落进格子（展开回原样大小）
  function finishDrag(fin) {
    const v = sort.v;
    landing = v;
    landVel = d ? { vrx: -clamp(d.avx, -5000, 5000), vy: clamp(d.avy, -5000, 5000) } : null;
    topCard = v;
    d = null;
    eng.setHold(false);
    document.body.style.userSelect = '';
    nextMode = 'spring';
    sort = null;
    if (fin && fin.kind !== 'stay' && fin.kind !== 'out' && fin.tree) commitTree(fin.tree);
  }
  function headUp(e) {
    if (!press || e.pointerId !== press.pid) return;
    const p = endPress();
    if (!sort || !d) return;   // 没过门槛 = 普通点击
    const v = sort.v, now = performance.now();
    let fin = sort.cur;
    if (fin.kind === 'out') {
      const grab = { pop: p.pop, fx: d.fx }, size = { w: d.own.w, h: d.own.h };
      if (p.pop !== 'old') tornCard = v;
      finishDrag(null);
      tearOut(v, e, grab, size);
      return;
    }
    if (d.it) {
      const smp = d.samples, a = smp[0], b = smp[smp.length - 1];
      let vx = 0, vy = 0;
      if (a && b && b !== a && now - b.t < 50) {
        const dt = (b.t - a.t) / 1000;
        if (dt > 0.008) { vx = (b.x - a.x) / dt; vy = (b.y - a.y) / dt; }
      }
      let c = null;
      if (Math.hypot(vx, vy) >= TUNE.FLICK) {
        // 甩：按松手速度往前推一小段的落点判定
        c = d.it.at({ x: clamp(e.clientX + vx * TUNE.FLICK_T, 2, window.innerWidth - 2), y: clamp(e.clientY + vy * TUNE.FLICK_T, 2, window.innerHeight - 2) }, { flick: true }).cand;
      } else if (d.gated) {
        // 没到「甩」的速度、但刚才嫌快没算预览：按松手那一点本身补算（松在哪就是哪）
        c = d.it.at({ x: e.clientX, y: e.clientY }).cand;
      }
      if (c && c.key !== fin.key) fin = c;
    }
    finishDrag(fin);
  }
  // 取消（pointercancel / 丢了捕获 / Esc）：原样复原
  function headCancel(e) {
    if (!press || (e && e.pointerId != null && e.pointerId !== press.pid)) return;
    endPress();
    if (sort) finishDrag(null);
  }
  $effect(() => {
    if (!sort) return;
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); headCancel(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  // 双击标题行 = 放大 / 还原（同窗口标题栏的习惯）
  function headDbl(e, v) {
    if (card || !wide || e.target.closest?.('button')) return;
    host.toggleMax(v);
  }

  // —— 卡与卡之间的缝：左右、上下都能拖，调这两块的占比；靠近等分吸一下；双击这一排 / 这一叠回到等分 ——
  let resizing = $state('');
  let seamSnap = $state(false);
  let seamRow = $state(false);
  function seamDown(e, s) {
    if (e.button !== 0 || !cardsEl) return;
    e.preventDefault();
    const el = e.currentTarget, pid = e.pointerId, hz = s.axis === 'row';
    const base = presented, stored = host.layout.value, tot = s.a + s.b, start = hz ? e.clientX : e.clientY;
    const lo = Math.min(s.minA, tot / 2), hi = tot - Math.min(s.minB, tot / 2);
    try { el.setPointerCapture(pid); } catch {}
    resizing = s.key;
    seamRow = hz;
    const move = (ev) => {
      if (ev.pointerId !== pid) return;
      let a = clamp(s.a + (hz ? ev.clientX : ev.clientY) - start, lo, hi);
      const snap = Math.abs(a - tot / 2) < 7;
      if (snap) a = tot / 2;
      seamSnap = snap;
      // 每一下都从按下时存着的那一份重新算：没摆出来的卡不会随拖动一点点漂走
      commitTree(T.setPair(base, s.path, s.i, a, tot - a), { live: true }, stored);
    };
    const up = () => {
      if (!resizing) return;
      resizing = '';
      seamSnap = false;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('lostpointercapture', up);
      host.layout.set(host.layout.value);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }
  function seamReset(s) {
    nextMode = 'spring';
    commitTree(T.evenAt(presented, s.path));
  }

  // —— 拖出窗口：一扇只放这张卡的窗口（像把浏览器标签页拖出来）——
  // 桌面壳：主窗口的 window.open 一律交给系统浏览器，走壳的 openChat IPC（同登录态；同一张卡、同一个
  // 工作空间再拖一次 = 聚焦已开的那扇）；网页：浏览器弹窗（同名窗口复用）。窗口大小取这张卡在工作区里
  // 的大小，开在松手处、指针落在新窗口标题栏上。
  const wsName = (ws) => String(ws || '').split(/[\\/]/).filter(Boolean).pop() || '';
  function tearOut(v, e, p, s) {
    if (p.pop === 'old') { dropToast(t('无法将卡片拖出为独立窗口，请更新桌面客户端。')); return; }
    const url = popOut.url(v);
    const width = Math.round(Math.max(480, Math.min(1400, s.w || 560)));
    const height = Math.round(Math.max(420, Math.min(1200, (s.h || 640) + 32)));
    const x = Math.round(e.screenX - (p.fx ?? 0.5) * width);
    const y = Math.round(e.screenY - 16);
    const name = wsName(st.ws);
    const winTitle = (toolOf(v)?.label || '') + (name ? ' · ' + name : '');
    // 工作区里这张先关掉（窗口要一会儿才出来，别让它弹回格子里闪一下）；没开成再摆回来
    host.closeView(v);
    const fail = (msg) => { tornCard = ''; dropToast(msg); if (keys.includes(v)) host.open(v); };
    if (p.pop === 'shell') {
      let bg = '';
      try { bg = getComputedStyle(dockEl || document.documentElement).getPropertyValue('--wb-card').trim(); } catch {}
      Promise.resolve(bdOf().window.openChat({ url, key: popOut.key(v), title: winTitle, x, y, width, height, bg }))
        .then((r) => { if (r && r.ok === false) fail(t('无法打开新窗口')); })
        .catch(() => fail(t('无法打开新窗口')));
      return;
    }
    let w = null;
    try { w = window.open(url, 'bridge-card-' + v, `popup=yes,width=${width},height=${height},left=${x},top=${y}`); } catch {}
    if (!w) fail(t('浏览器已拦截新窗口。请允许此网站弹出窗口后重新拖动。'));
    else { try { w.focus(); } catch {} }
  }
  // 无边框卡片窗口的窗控（桌面壳注入；网页弹窗 / 老壳没有 → 不摆这三颗，用系统标题栏）
  const winCtl = untrack(() => card) && typeof window !== 'undefined' ? window.BridgeCardWindow || null : null;
  let winMax = $state(false);
  $effect(() => winCtl?.onMaximize?.((on) => { winMax = on; }));

  // 返回键 / 侧滑：收起工作区。它是最底下那一层——卡里面的东西（文件夹层级、预览、子 agent 转录、菜单）
  // 各占各的层、都比它晚登记，先一步步退完才轮到这里。折叠屏展开仍是安卓，也要占这一层；
  // 只有 expanded（桌面浏览器 / 大平板，通常没有系统返回键）不占。
  // 先归成一个布尔：层的先后就是登记的先后，条件里别的值变了（转屏）不该让它重新登记、跑到卡里那些层的上面去
  const backOn = $derived(st.open && !layout.expanded && !card);
  $effect(() => { if (backOn) return backLayer(() => host.close(), { name: 'workbench', container: true }); });

  // 桌面快捷键：开关对应那张卡
  $effect(() => {
    if (!keysOn || card) return;
    const onKey = (e) => {
      const v = toolForKey(tools, e);
      if (!v) return;
      e.preventDefault();
      host.toggleView(v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // —— 文件卡：把真·工作空间页原封不动挂进来 ——
  // 定位目标（点了产物卡、agent 让界面跳过去）每次换 key 重挂：初始路径是工作空间页挂载时一次性消费的。
  // filesRoot='identity'（Claude：没有命令行的身份只能走身份文件根）时先把 ui.filesPath 预置成工作空间目录，
  // 下一轮渲染才挂（文件页 onMount 读到的必是它）；工作空间在身份文件根之外就以它自己为根。
  let files = $state(null);   // { key, ws, rel, open, home }；rel=null → 走 ui.filesPath
  const filesShown = $derived(shown.includes('files') && !toolOf('files')?.own);
  $effect(() => {
    if (!filesShown) { files = null; return; }
    const ft = st.filesTarget, meta = st.meta, ws = st.ws;
    if (host.filesRoot !== 'identity') {
      const root = ft?.ws || ws;
      if (!root || (ws && (meta?.gone || meta?.shell === false))) { files = null; return; }
      files = { key: ft ? 't' + ft.seq : 'ws:' + ws, ws: root, rel: ft ? ft.rel || '' : '', open: ft?.open || '', home: ws };
      return;
    }
    if (!meta) { files = null; return; }
    if (ft) { files = { key: 't' + ft.seq, ws: ft.ws || '', rel: ft.rel || '', open: ft.open || '', home: ws }; return; }
    if (meta.rel == null) {
      files = ws && !snap && meta.shell !== false ? { key: 'wsroot:' + ws, ws, rel: '', open: '', home: ws } : null;
      return;
    }
    ui.filesPath = meta.rel;
    files = { key: 'ws', ws: '', rel: null, open: '', home: ws };
  });
  // 文件卡卸载（关卡片 / 切工具 / 换工作空间）时，若它的查看器实例正开着预览，一并收掉——
  // 否则没有实例在渲染，返回层却还压着一层幽灵预览。只认键：meta 晚到等原因让 files 换了个对象但键没变，
  // 卡片并没有重挂（{#key files.key}），这时收掉就是把刚按定位目标打开的那个文件又关了
  const filesKey = $derived(files?.key || '');
  $effect(() => {
    if (!filesKey) return;
    return () => { if (preview.open && preview.host === host.previewHost) closePreview(); };
  });
  const exitFiles = () => (wide ? host.closeView('files') : host.close());
  // 文件卡的标题行浮到页面上：整张卡是同一块底，标题行透明，页面拿它当「状态栏」让位
  const filesFlt = $derived(!!files && (filesFloat === 'always' || !pointer.fine || snap));

  // —— 手机 ——
  let sheetHandle = $state();
  let sheetScrim = $state();
  // 选中的 chip 恒在可视区里（排在最末的会落进右缘渐隐带）：横向滚到刚好露全
  let chipsEl = $state();
  function chipIntoView() {
    const box = chipsEl, on = box?.querySelector('.wb-chip.on');
    if (!box || !on) return;
    const pad = 22, l = on.offsetLeft - box.offsetLeft, r = l + on.offsetWidth;
    if (r > box.scrollLeft + box.clientWidth - pad) box.scrollLeft = r - box.clientWidth + pad;
    else if (l < box.scrollLeft + 6) box.scrollLeft = Math.max(0, l - 10);
    chipEdges();
  }
  // 两缘渐隐只开在真有内容藏着的那一侧：滚到头的一边不该被糊掉
  let chipFade = $state({ l: false, r: false });
  function chipEdges() {
    const box = chipsEl;
    if (!box) return;
    const l = box.scrollLeft > 2, r = box.scrollLeft + box.clientWidth < box.scrollWidth - 2;
    if (l !== chipFade.l || r !== chipFade.r) chipFade = { l, r };
  }
  $effect(() => { mView; untrack(chipIntoView); });
  $effect(() => {
    const box = chipsEl;
    if (!box) return;
    const ro = new ResizeObserver(() => chipIntoView());
    ro.observe(box);
    return () => ro.disconnect();
  });
  // 抽屉里正开着文件预览：进「阅读形态」——升到顶（只让出状态栏）、chip 条收起、预览头压扁
  const sheetPv = $derived(!wide && preview.open && (preview.host === host.previewHost || preview.host === 'memory'));
  // 手机上挂着工作空间页：把手带 / 顶栏浮到页面上，页面拿它的实高当状态栏（--sat）
  const mobileFlt = $derived(!wide && mView === 'files' && !!files);
  let gripH = $state(0);
  // 整页形态：顶栏标签按扣掉返回钮后的净宽三档自适应
  let pageHeadW = $state(0);
  const pageTabs = $derived(tabMode(Math.max(0, pageHeadW - 78), tools.length));
  // 整页形态从左缘 / 顶栏右滑 = 返回对话
  let swipe = null;
  function pageTouchStart(e) {
    if (e.touches.length !== 1) { swipe = null; return; }
    const p = e.touches[0];
    swipe = p.clientX <= 28 || e.target?.closest?.('.wb-page-head') ? { x: p.clientX, y: p.clientY } : null;
  }
  function pageTouchEnd(e) {
    if (!swipe || e.changedTouches.length !== 1) return;
    const p = e.changedTouches[0];
    const dx = p.clientX - swipe.x, dy = Math.abs(p.clientY - swipe.y);
    swipe = null;
    if (dx > 68 && dy < 48) host.close();
  }
  // 整页形态打开时收起软键盘：输入框还握着焦点的话键盘会顶在整页上
  $effect(() => { if (st.open && !wide && mobile === 'page') { try { document.activeElement?.blur?.(); } catch {} } });

  const liveOf = (x, on) => !!x.lamp || (!!x.live && !on);
</script>

{#snippet glyph(x)}
  {#if icon}{@render icon(x.key)}{:else}{@html x.icon || ''}{/if}
{/snippet}

{#snippet body(view, cardActive = true)}
  {@const x = toolOf(view)}
  {#if x?.own && panel}
    {@render panel(view)}
  {:else if !st.ws && !(view === 'files' && st.filesTarget?.ws)}
    <!-- 文件卡带着定位目标时照样能开，不要求这个对话已经绑了工作空间 -->
    {#if empty}{@render empty(view)}{:else}<div class="wb-wait">{t('正在加载工作空间…')}</div>{/if}
  {:else}
    <SharedPanel {host} {view} {wide} {snap} {theme} {files} active={Boolean(pageActive && cardActive)} onExitFiles={exitFiles} />
  {/if}
{/snippet}

{#if card}
<!-- 卡片窗口：整扇窗就是这一张卡。顶上是卡片原本那条标题行（标题 + 工作空间名 + 卡片同款圆钮），其余全给面板。
     桌面壳里窗口无边框：标题行就是窗口拖拽带（双击放大 / 还原），右侧圆钮管这扇窗本身。 -->
<div class="wb wb-cardwin skin-{skin}" class:frameless={!!winCtl} bind:this={dockEl} aria-label={toolOf(card)?.label}>
  <header class="wb-card-head wb-win-head">
    <span class="wb-card-t">{toolOf(card)?.label}</span>
    {#if wsName(st.ws)}<span class="wb-win-ws" title={st.ws}>{wsName(st.ws)}</span>{/if}
    {#if onCardBack}
      <button class="wb-cbtn" aria-label={t('放回工作台')} title={t('放回工作台')} onclick={onCardBack}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/><path d="M11.5 12H6.5m2.5-2.5L6.5 12 9 14.5"/></svg>
      </button>
    {/if}
    {#if winCtl}
      <button class="wb-cbtn" aria-label={t('最小化')} title={t('最小化')} onclick={() => winCtl.minimize()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6.5 12h11"/></svg>
      </button>
      <button class="wb-cbtn" aria-label={winMax ? t('还原') : t('最大化')} title={winMax ? t('还原') : t('最大化')} onclick={() => winCtl.toggleMaximize()}>{@html dockIcon(winMax ? 'shrink' : 'expand')}</button>
      <button class="wb-cbtn" aria-label={t('关闭')} title={t('关闭')} onclick={() => winCtl.close()}>{@html dockIcon('close')}</button>
    {/if}
  </header>
  {@render body(card)}
</div>
{:else if st.open}
{#if wide}
<aside class="wb wb-wide skin-{skin}" class:mid class:overlay class:gripping class:two={spanNow >= 2} class:full={!!maxed} class:sorting={!!sort} class:resizing={!!resizing} class:rzrow={!!resizing && seamRow}
  class:fill={sizing !== 'self'} class:jsw={selfW} class:hostband={!!band} bind:this={dockEl}
  style:--wb-reserve={`${resv}px`} aria-label={label}>
  {#if sizing === 'self' && !maxed}<div class="wb-grip" role="separator" aria-label={t('拖拽调整宽度')} onpointerdown={gripDown} ondblclick={gripReset}></div>{/if}
  {#if band}
    <!-- 宿主自己的顶带（Claude 的工具开关组：工作区收着时它挂在这一格右上角，展开后坐进这条带） -->
    {@render band()}
  {:else}
    <!-- 顶带：左 = 收起整个工作区，右 = 每张卡一颗开关 -->
    <header class="wb-band">
      <button type="button" class="wb-fold" onclick={() => host.close()} title={t('收起工作区')} aria-label={t('收起工作区')}>{@html dockIcon('fold')}</button>
      <div class="wb-toggles" role="group" aria-label={t('工作区工具')}>
        {#each tools as x (x.key)}
          {@const on = shown.includes(x.key)}
          <button type="button" class="wb-tog" class:on aria-pressed={on} aria-label={x.label}
            title={x.kbd ? t('{label}（{kbd}）', { label: x.label, kbd: x.kbd }) : x.label} onclick={() => host.toggleView(x.key)}>
            <span class="wb-ic">{@render glyph(x)}</span>
            {#if liveOf(x, on)}<i class="wb-dot"></i>{/if}
          </button>
        {/each}
      </div>
    </header>
  {/if}
  <div class="wb-cards" bind:this={cardsEl}>
    {#if sort && !sort.out && !maxed}
      <!-- 落点垫：拖着的那张卡将来的轮廓（位置由弹簧给，松手后淡掉） -->
      {@const pt = toolOf(sort.v)}
      <div class="wb-pad" aria-hidden="true" use:padRef out:fade={{ duration: 150 }}>
        <div class="wb-pad-head">{#if pt}<span class="wb-card-ic">{@render glyph(pt)}</span>{/if}<span class="wb-card-t">{pt?.label}</span></div>
      </div>
    {/if}
    {#if sort && !sort.out && !maxed}
      <!-- 四条边的提示（能放的亮一小截，放不下的空心）与「放不下」的说明：位置每帧由脚本给 -->
      {#each EDGES as e (e)}
        <i class="wb-edge" class:v={e === 'left' || e === 'right'} aria-hidden="true" use:edgeRef={e}></i>
      {/each}
      <div class="wb-why" role="status" bind:this={whyEl}>{blockText}</div>
    {/if}
    {#each cards as c (c.v)}
      <section class="wb-card" class:hid={!c.on || (!!coverBy && coverBy !== c.v)} class:flt={c.v === 'files' && filesFlt} class:lifted={sort?.v === c.v} class:top={topCard === c.v} class:tearing={sort?.v === c.v && sort.out}
        aria-label={c.tool?.label} use:cardRef={c.v} out:fade={{ duration: 120, easing: cubicIn }} onpointerdowncapture={() => host.noteFocus?.(c.v)}>
        <!-- 标题行 = 拖拽把手：拖动换位置 / 并排 / 叠放 / 互换，拖出 app 成独立窗口；双击放大 / 还原 -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <header class="wb-card-head" class:grab={pointer.fine && sortable(c.v)}
          onpointerdown={(e) => headDown(e, c.v)} onpointermove={headMove} onpointerup={headUp}
          onpointercancel={headCancel} onlostpointercapture={headCancel} ondblclick={(e) => headDbl(e, c.v)}>
          <span class="wb-card-ic">{@render glyph(c.tool)}</span>
          <span class="wb-card-t">{c.tool?.label}</span>
          {#if c.tool?.badge}<span class="wb-card-n">{c.tool.badge}</span>{/if}
          {#if c.tool?.hot}<i class="wb-hot" aria-hidden="true"></i>{/if}
          <button class="wb-cbtn" aria-label={maxed === c.v ? t('还原') : t('最大化')} title={maxed === c.v ? t('还原') : t('最大化')} onclick={() => host.toggleMax(c.v)}>{@html dockIcon(maxed === c.v ? 'shrink' : 'expand')}</button>
          <button class="wb-cbtn" aria-label={c.tool?.closeLabel || t('关闭')} title={t('关闭')} onclick={() => host.closeView(c.v)}>{@html dockIcon('close')}</button>
        </header>
        <div class="wb-card-body">{@render body(c.v, c.on && !(coverBy && coverBy !== c.v))}</div>
        <span class="wb-ring" aria-hidden="true" use:ringRef={c.v}></span>
      </section>
    {/each}
    {#each seams as s (s.key)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="wb-seam" class:row={s.axis === 'row'} class:col={s.axis === 'col'} class:on={resizing === s.key} class:snap={resizing === s.key && seamSnap} style={s.css}
        title={s.axis === 'row' ? t('拖拽调整左右宽度，双击均分') : t('拖拽调整上下高度，双击均分')}
        onpointerdown={(e) => seamDown(e, s)} ondblclick={() => seamReset(s)}></div>
    {/each}
  </div>
</aside>
{:else if mobile === 'page'}
<!-- 手机整屏页：不压缩、不叠盖对话，左上返回，标签直切工具 -->
<aside class="wb wb-page skin-{skin}" class:flt={mobileFlt} aria-label={label} ontouchstart={pageTouchStart} ontouchend={pageTouchEnd}>
  <header class="wb-page-head" bind:clientWidth={pageHeadW}>
    <button type="button" class="wb-back" onclick={() => host.close()} aria-label={t('返回对话')}>
      {@html dockIcon('back')}<span>{t('对话')}</span>
    </button>
    <div class="wb-tabs" role="tablist" aria-label={t('工作区工具')}>
      {#each tools as x (x.key)}
        {@const on = mView === x.key}
        {@const text = pageTabs === 'all' || (pageTabs === 'active' && on)}
        <button type="button" role="tab" class="wb-tab" class:on class:bare={!text} aria-selected={on} aria-label={x.label} title={x.label} onclick={() => host.open(x.key)}>
          <span class="wb-ic">{@render glyph(x)}</span>
          {#if text}<span class="wb-tab-t">{x.label}{#if x.badge}<em>·{x.badge}</em>{/if}</span>{/if}
          {#if liveOf(x, on)}<i class="wb-dot"></i>{/if}
        </button>
      {/each}
    </div>
  </header>
  <div class="wb-page-body">{@render body(mView)}</div>
</aside>
{:else}
<!-- 手机底部抽屉：点遮罩关、把手下拉关、chip 直切工具 -->
<div class="wb-sheetwrap skin-{skin}">
  <button class="wb-scrim" bind:this={sheetScrim} aria-label={t('关闭工作台')} onclick={() => host.close()}></button>
  <div class="wb wb-sheet" class:pv={sheetPv} class:flt={mobileFlt} style:--wb-grip-h={gripH ? `${gripH}px` : null}
    use:dragSheet={{ onClose: () => host.close(), handle: () => sheetHandle ?? null, scrim: () => sheetScrim ?? null }}>
    <div class="wb-gripzone" bind:this={sheetHandle} bind:clientHeight={gripH}>
      <span class="wb-gripbar"></span>
      <!-- 收起钮钉在右上角、不随 chip 横滑：窄屏放不下时哪个工具的收起都在同一个固定位置 -->
      <div class="wb-chiprow">
        <div class="wb-chips" class:fl={chipFade.l} class:fr={chipFade.r} bind:this={chipsEl} onscroll={chipEdges}>
          {#each tools as x (x.key)}
            {@const on = mView === x.key}
            <button class="wb-chip" class:on onclick={() => host.open(x.key)}>
              <span class="wb-chip-ic">{@render glyph(x)}</span>
              {x.label}
              {#if liveOf(x, on)}<span class="wb-live"></span>{/if}
            </button>
          {/each}
        </div>
        <button class="wb-chipfold" aria-label={t('收起工作台')} onclick={() => host.close()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10l6 6 6-6"/></svg>
        </button>
      </div>
    </div>
    <div class="wb-sheet-body">{@render body(mView)}</div>
  </div>
</div>
{/if}
{/if}

<style>
  /* 配色令牌（--wb-*）与面板用的通用令牌（--bg / --text / --muted…）由各分页的 skin 给，见 workbench-skins.css。
     这里只管结构。 */
  .wb { display: flex; flex-direction: column; background: var(--wb-bg, var(--bg)); color: var(--text); min-width: 0; min-height: 0; }

  /* —— 侧列：常驻右列，与对话分栏 ——
     顶上一条带放工具开关；卡片从带下开始。子树里 --sat / --wco-right 归零：根部已经吃掉了顶部的
     「别人的地盘」，里面的面板头、内嵌文件页、查看器头不必再各自避让（归零必须挂在子节点上——
     同一元素上引用自己刚声明的变量拿的是新值）。带里的开关要读这一格的安全区 / 窗控宽度，先在本元素上
     存一份（var 在声明处解析，子节点继承的是算好的值）；窗控宽度封个顶，免得几何读数异常把开关推出工作区。 */
  .wb-wide {
    position: relative; flex: none;
    width: clamp(400px, 44%, 760px); min-width: 360px; max-width: var(--wb-max, 78%);
    padding: var(--sat, 0px) 8px 8px 6px;
    --wb-sat: var(--sat, 0px); --wb-wco-r: min(var(--pane-wco-r, var(--wco-right, 0px)), 240px);
    --wb-max: calc(100% - var(--wb-reserve, 360px));
  }
  .wb-wide > * { --sat: 0px; --wco-right: 0px; }
  /* 宿主自带顶带（绝对定位坐在这一格右上角）：根部给它留出带高。
     网页 / 平板：开关组（top 10 + 36）+ 8px 缝；桌面壳：带 = 窗控标题栏带，其余是窗口拖拽区；
     分屏的 iframe 那一格由宿主告知带高、挂 data-wco-band，同一条线。 */
  .wb-wide.hostband { padding-top: calc(var(--sat, 0px) + 54px); }
  @media (pointer: coarse) { .wb-wide.hostband { padding-top: calc(var(--sat, 0px) + 58px); } }
  :global(html[data-wco="1"]) .wb-wide.hostband, :global(html[data-wco-band="1"]) .wb-wide.hostband { padding-top: var(--wco-h, 40px); }
  /* 给对话留的宽度（--wb-reserve）由脚本按 lib/dock/sizing.js 统一给，四个分页同一条规则。
     两列：默认更宽（两列各自够用） */
  .wb-wide.two { width: clamp(640px, 62%, 1180px); min-width: 560px; }
  /* medium（折叠屏展开 / 竖屏平板）：默认占一半多一点；min-width 降到 300，否则 max-width 钳不动、面板会顶破视口 */
  /* 宽度归宿主管（.fill）时不套：这条三个类的优先级压过下面的 .fill，dimensio 在折叠屏上拖宽那一栏、卡片却钉在 320px。
     放大（.full）时也不套：同理压过 .full 的 width:auto，inset:0 只剩 left 生效，放大的卡钉在左半边、对话露在右边 */
  .wb-wide.mid:not(.two):not(.fill):not(.full) { width: clamp(320px, 52%, 560px); min-width: 300px; }
  /* 宽度归宿主管：铺满它给的那一栏 */
  .wb-wide.fill { box-sizing: border-box; width: 100%; height: 100%; min-width: 0; max-width: none; }
  /* 盖在正文上（分屏的窄格）：贴这一格的右缘整高浮起，正文不让位；留 48px 给正文露个边 */
  .wb-wide.overlay { position: absolute; top: 0; right: 0; bottom: 0; z-index: 32;
    width: clamp(360px, 62%, 640px); min-width: min(360px, calc(100% - 48px)); max-width: calc(100% - 48px);
    box-shadow: -14px 0 44px rgba(0, 0, 0, .28); animation: wbInOver .22s ease; }
  /* 放大：一张卡铺满这一格（对话暂时让出来），顶上的带照旧 */
  /* 外壳自己管宽度时宽度由脚本算好直接给（lib/dock/sizing.js 的 fitWidth，随排布用弹簧过渡）：上面那些 min / max 不再参与 */
  .wb-wide.jsw { min-width: 0; max-width: none; }
  .wb-wide.full { position: absolute; inset: 0; z-index: 33; height: auto; width: auto; min-width: 0; max-width: none; padding-left: 8px; box-shadow: none; animation: none; }
  @keyframes wbInOver { from { opacity: .4; transform: translateX(28px); } to { opacity: 1; transform: none; } }
  .wb-wide.gripping { animation: none; }
  .wb.gripping :global(iframe), .wb.sorting :global(iframe), .wb.resizing :global(iframe) { pointer-events: none; }
  .wb.sorting, .wb.resizing { user-select: none; }
  .wb.resizing { cursor: row-resize; }
  .wb.resizing.rzrow { cursor: col-resize; }
  /* 左缘把手：12px 骑缝（伸进正文列 5px + 工作区 6px 内边距 + 卡片 1px 边框）。伸进正文列那段会盖住
     正文滚动条的槽——鼠标正落在拇指上时 lib/scrollbars.js 让把手临时不吃指针（拇指优先），别处照常能拖。
     no-drag：桌面壳下顶上那条标题栏带是窗口拖拽区，把手不打洞的话顶端拖不动宽度。 */
  .wb-grip { position: absolute; left: -5px; top: 0; bottom: 0; width: 12px; cursor: col-resize; z-index: 5; touch-action: none; -webkit-app-region: no-drag; }
  .wb-grip::after { content: ''; position: absolute; left: 7px; top: 0; bottom: 0; width: 2px; background: transparent; transition: background-color .15s ease; }
  @media (hover: hover) { .wb-grip:hover::after { background: color-mix(in srgb, var(--muted) 45%, transparent); } }
  .wb.gripping .wb-grip::after { background: var(--wb-accent, var(--coral)); }
  /* 触屏（折叠屏展开 / 平板）：12px 手指按不中、又没有悬停可提示——热区放宽到 24px（照样骑缝），
     缝的正中常亮一枚竖把手（同 iPad 分屏的那根），按住时变实 */
  @media (pointer: coarse) {
    .wb-grip { left: -11px; width: 24px; }
    .wb-grip::after { left: 50%; top: 50%; bottom: auto; width: 4px; height: 40px; margin: -20px 0 0 -2px; border-radius: 2px;
      background: color-mix(in srgb, var(--muted) 38%, transparent); transition: background-color .15s ease, height .2s ease, margin .2s ease; }
    .wb.gripping .wb-grip::after { height: 56px; margin-top: -28px; }
  }

  /* 默认顶带：与对话列顶栏同高；桌面壳无边框窗口下右侧让出系统窗控 */
  .wb-band { flex: none; box-sizing: border-box; height: var(--wb-band-h, 44px); display: flex; align-items: center; gap: 6px; padding: 0 2px; }
  :global(html[data-wco="1"]) .wb-band { padding-right: calc(2px + var(--wb-wco-r)); }
  .wb-toggles { margin-left: auto; display: flex; align-items: center; gap: 2px; min-width: 0; -webkit-app-region: no-drag; }
  .wb-tog, .wb-fold { position: relative; flex: none; width: 30px; height: 30px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--muted); -webkit-app-region: no-drag; transition: background-color .12s ease, color .12s ease; }
  .wb-ic { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; font-size: 18px; line-height: 1; }
  .wb-ic :global(svg), .wb-fold :global(svg) { width: 18px; height: 18px; }
  @media (hover: hover) { .wb-tog:hover, .wb-fold:hover { color: var(--text); background: var(--hover); } }
  .wb-tog.on { color: var(--text); background: var(--hover-strong); }
  .wb-tog.on .wb-ic { color: var(--wb-on, currentColor); }
  @media (pointer: coarse) { .wb-tog, .wb-fold { width: 34px; height: 34px; border-radius: 9px; } }
  .wb-dot { position: absolute; top: 4px; right: 4px; width: 5.5px; height: 5.5px; border-radius: 50%; background: var(--wb-live, var(--ok)); }

  /* 卡片区：卡片绝对定位、按右上角记位置（位置和大小每帧由弹簧给，停稳后是 right / top），外沿与卡间缝都是 8px。
     入场动画只给卡片区：宿主顶带从这一格右上角交接到带里，位置不变，不该跟着滑一下。 */
  .wb-cards { position: relative; flex: 1; min-height: 0; animation: wbIn .22s ease; }
  @keyframes wbIn { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; } }
  /* 卡片里 --bg 换成卡片色：终端（底色从所在元素现取）、面板里的吸顶条 / 渐隐带都画在卡片上 */
  .wb-card {
    position: absolute; right: 0; top: 0; z-index: 2; display: flex; flex-direction: column; overflow: hidden; box-sizing: border-box;
    border-radius: var(--wb-radius, 12px); border: 1px solid var(--wb-line); background: var(--wb-card); --bg: var(--wb-card);
    box-shadow: var(--wb-card-shadow, none); transition: box-shadow .2s ease;
  }
  .wb-card.hid { display: none; }
  /* 动着的时候才挂 transform（停稳后撤掉：卡片上常驻 transform 会让卡里 position:fixed 的浮层改按卡片定位） */
  .wb-card:global(.wb-moving) { will-change: transform; }
  .wb-card-head { flex: none; display: flex; align-items: center; gap: 2px; height: var(--wb-head-h, 38px); padding: 0 5px 0 13px; touch-action: none; user-select: none; -webkit-app-region: no-drag; }
  .wb-card-head.grab { cursor: grab; }
  .wb-card-ic { display: var(--wb-head-ic, none); align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; margin-right: 5px; font-size: 16px; line-height: 1; color: var(--muted); }
  .wb-card-ic :global(svg) { width: 16px; height: 16px; }
  .wb-card-t { font-size: 13.5px; font-weight: var(--wb-title-w, 400); color: var(--wb-title, var(--serif)); white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .wb-card-n { flex: none; margin-left: 5px; font-size: 10.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .wb-hot { flex: none; margin-left: 6px; width: 6px; height: 6px; border-radius: 50%; background: var(--wb-live, var(--ok)); animation: wbPulse 1.4s ease-in-out infinite; }
  .wb-cbtn { width: 28px; height: 28px; border-radius: 7px; display: flex; align-items: center; justify-content: center; color: var(--muted); flex: none; -webkit-app-region: no-drag; }
  .wb-cbtn:first-of-type { margin-left: auto; }
  .wb-cbtn :global(svg), .wb-cbtn svg { width: 15px; height: 15px; }
  .wb-cbtn:active { background: var(--hover-strong); }
  @media (hover: hover) { .wb-cbtn:hover { background: var(--hover); color: var(--text); } }
  .wb-card-body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  /* 浮动标题行（见 filesFlt）：叠在内嵌页之上、不占流；内嵌页拿它当「状态栏」——--sat 设成标题行高，
     工作空间页的顶栏钮 / 滚动边缘 / 菜单锚点 / 工具栏、预览头都按 --sat 让位，滚动内容从标题行底下穿过 */
  .wb-card.flt > .wb-card-head { position: absolute; top: 0; left: 0; right: 0; z-index: 3; }
  .wb-card.flt :global(.wb-embed) { --sat: var(--wb-head-h, 38px); }
  /* 被点名时描一圈（脚本只动它的透明度） */
  .wb-ring { position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1.5px var(--wb-accent, var(--coral)); opacity: 0; pointer-events: none; }
  /* 拖动：拿起的那张收成一小块浮在最上、投影加深，底下一截渐隐（看得出只是一截）；
     拖出窗口时半透明，示意「松手就成独立窗口」。top = 正在放大 / 还原 / 落位的那张，压在别的卡上面 */
  .wb-card.top { z-index: 5; }
  .wb-card.lifted { z-index: 6; box-shadow: 0 22px 54px rgba(0, 0, 0, .42), 0 4px 14px rgba(0, 0, 0, .22); }
  .wb-card.lifted::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 44px; z-index: 4; pointer-events: none;
    background: linear-gradient(transparent, var(--wb-card)); }
  .wb-card.lifted .wb-card-body { pointer-events: none; }
  .wb-card .wb-cbtn { transition: opacity .14s ease; }
  .wb-card.lifted .wb-cbtn { opacity: 0; pointer-events: none; }
  .wb-card.tearing { opacity: .6; }
  .wb.sorting, .wb.sorting .wb-card-head { cursor: grabbing; }
  /* 落点垫：这张卡将来的轮廓——一块浅底、一圈细线、左上角是它的图标和名字；在各个候选位置之间滑动变形 */
  .wb-pad { position: absolute; right: 0; top: 0; z-index: 1; overflow: hidden; pointer-events: none; will-change: transform;
    border-radius: var(--wb-radius, 12px); background: color-mix(in srgb, var(--muted) 7%, transparent);
    box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--muted) 34%, transparent); }
  .wb-pad-head { display: flex; align-items: center; gap: 2px; height: var(--wb-head-h, 38px); padding: 0 13px; opacity: .6; }
  /* 四条边的提示：能放的那条边亮一小截（指针越近越亮，预览正用着它时拉长）；此刻放不下的是空心的 */
  .wb-edge { position: absolute; z-index: 4; width: 56px; height: 3px; border-radius: 2px; background: var(--text); opacity: 0; pointer-events: none;
    transition: opacity .16s ease, right .26s cubic-bezier(.2, .8, .2, 1), transform .24s cubic-bezier(.2, .8, .2, 1); }
  .wb-edge.v { width: 3px; height: 56px; }
  .wb-edge:global(.hot) { transform: scaleX(1.7); }
  .wb-edge.v:global(.hot) { transform: scaleY(1.7); }
  .wb-edge:global(.tight) { background: none; box-shadow: inset 0 0 0 1px var(--muted); }
  /* 放不下时的说明：锚在那条边上，跟着指针上下走 */
  .wb-why { position: absolute; z-index: 8; display: flex; align-items: center; height: 28px; padding: 0 11px; border-radius: 9px; white-space: nowrap;
    font-size: 12px; color: var(--text); background: var(--wb-card); box-shadow: 0 0 0 1px var(--wb-line), 0 8px 22px rgba(0, 0, 0, .3);
    opacity: 0; pointer-events: none; transition: opacity .14s ease; }
  .wb-why:global(.on) { opacity: 1; }
  @keyframes wbFade { from { opacity: 0; } }
  /* 卡间缝（左右、上下都有）：8px 全是命中区，悬停 / 拖动时中间亮出一截短线；吸到等分时拉长变实 */
  .wb-seam { position: absolute; z-index: 3; touch-action: none; -webkit-app-region: no-drag; }
  .wb-seam.col { cursor: row-resize; }
  .wb-seam.row { cursor: col-resize; }
  .wb-seam::after { content: ''; position: absolute; left: 50%; top: 50%; border-radius: 2px;
    background: color-mix(in srgb, var(--muted) 55%, transparent); opacity: 0;
    transition: opacity .12s ease, transform .18s cubic-bezier(.2, .8, .2, 1), background-color .12s ease; }
  .wb-seam.col::after { width: 36px; height: 3px; margin: -1.5px 0 0 -18px; }
  .wb-seam.row::after { width: 3px; height: 36px; margin: -18px 0 0 -1.5px; }
  @media (hover: hover) { .wb-seam:hover::after { opacity: 1; } }
  .wb-seam.on::after { opacity: 1; background: var(--muted); }
  .wb-seam.col.snap::after { transform: scaleX(1.9); background: var(--text); }
  .wb-seam.row.snap::after { transform: scaleY(1.9); background: var(--text); }
  /* 触屏：缝的热区向两侧各外扩 8px（手指按不中 8px 的缝），短线常亮——没有悬停，看不见就不知道能拖 */
  @media (pointer: coarse) {
    .wb-seam.col::before { content: ''; position: absolute; left: 0; right: 0; top: -8px; bottom: -8px; }
    .wb-seam.row::before { content: ''; position: absolute; top: 0; bottom: 0; left: -8px; right: -8px; }
    .wb-seam::after { opacity: .7; }
    .wb-cbtn { width: 32px; height: 32px; border-radius: 8px; }
    .wb { --wb-head-h: 42px; }
  }

  /* —— 卡片窗口（拖出 app 的那一张）：整扇窗就是卡片底色，顶上一条细标题行 —— */
  .wb-cardwin { flex: 1; min-height: 0; background: var(--wb-card); --bg: var(--wb-card); }
  .wb-win-head { cursor: default; }
  .wb-cardwin.frameless .wb-win-head { -webkit-app-region: drag; }
  .wb-win-ws { min-width: 0; margin-left: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--muted); }

  .wb-live { width: 7px; height: 7px; border-radius: 50%; background: var(--wb-live, var(--ok)); animation: wbPulse 1.2s ease-in-out infinite; flex: none; }
  @keyframes wbPulse { 50% { opacity: .35; } }
  .wb-wait { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 14px; padding: 0 24px; text-align: center; line-height: 1.7; }

  /* —— 手机底部抽屉 —— */
  .wb-sheetwrap { position: fixed; inset: 0; z-index: var(--wb-mobile-z, 58); display: flex; align-items: flex-end; }
  .wb-scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, .45); animation: wbFade .24s ease; }
  .wb-sheet { --wb-sheet-r: 20px; position: relative; width: 100%; height: calc(100dvh - 52px - var(--sat, 0px)); border-radius: var(--wb-sheet-r) var(--wb-sheet-r) 0 0;
    background: var(--wb-sheet, var(--bg));
    padding-bottom: max(var(--sab, 0px), var(--kb, 0px));
    box-shadow: 0 -10px 44px rgba(0, 0, 0, .35); overflow: hidden;
    animation: wbSheetUp .36s cubic-bezier(.32, .9, .35, 1) both;
    transition: transform .3s cubic-bezier(.32, .9, .35, 1), height .3s cubic-bezier(.32, .9, .35, 1); }
  @keyframes wbSheetUp { from { transform: translateY(52%); opacity: .7; } }
  /* 抽屉顶边本就在状态栏之下、底边已吃掉手势条 / 键盘：子树里安全区归零，否则内嵌工作空间页与
     预览头会在抽屉里再让一遍状态栏，chip 条下凭空多出一条空带 */
  .wb-sheet > * { --sat: 0px; --sab: 0px; }
  /* 阅读形态（抽屉里开着预览）：升到顶、chip 条收起、预览头压扁（变量由各查看器头读） */
  .wb-sheet.pv { height: calc(100dvh - var(--sat, 0px) - 6px); --pv-pad-y: 4px; --pv-bar-h: 44px; }
  .wb-sheet.pv .wb-chiprow { display: none; }
  .wb-gripzone { flex: none; touch-action: none; }
  .wb-sheet-body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  /* 浮动把手带（见 mobileFlt）：叠在内嵌页之上、不占流；内嵌页的 --sat = 这条带的实高
     （阅读形态 chip 条收起、带变矮，--sat 跟着变）。量到之前先按常态高度兜底。 */
  .wb-sheet.flt > .wb-gripzone { position: absolute; top: 0; left: 0; right: 0; z-index: 3; }
  .wb-sheet.flt :global(.wb-embed) { --sat: var(--wb-grip-h, 62px); }
  /* 文件页顶上那层滚动边缘磨砂（.wg-edge：backdrop-filter + mask，透明度随滚动变）在安卓 WebView 里单独合成，
     会跳出抽屉 overflow:hidden 的圆角裁切——一滚动顶角就闪成直角。让它自己带同样的顶角，不靠祖先裁 */
  .wb-sheet.flt :global(.wsp > .wg-edge) { border-radius: var(--wb-sheet-r) var(--wb-sheet-r) 0 0; }
  .wb-gripbar { display: block; width: 38px; height: 4.5px; border-radius: 3px; background: var(--divider); margin: 8px auto 2px; }
  .wb-sheet.pv .wb-gripbar { margin: 6px auto 5px; }
  .wb-chiprow { display: flex; align-items: center; padding: 6px 8px 8px 0; }
  /* 横滑容器的 overflow-x:auto 会连带把纵向也裁掉：上下各留 8px 给选中钮的描边与投影，
     再用等量负外边距抵掉，行高不变。只在真有内容藏着的那一侧渐隐，一看就知道还能横滑。 */
  .wb-chips { --fl: 0px; --fr: 0px; flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px;
    padding: 8px 14px 8px 10px; margin: -8px 0; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none;
    touch-action: pan-x;  /* 竖向手势留给抽屉下拉（见 dockTouch.js 方向锁），浏览器只认领横滑 */
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--fl), #000 calc(100% - var(--fr)), transparent);
    mask-image: linear-gradient(to right, transparent, #000 var(--fl), #000 calc(100% - var(--fr)), transparent); }
  .wb-chips.fl { --fl: 24px; }
  .wb-chips.fr { --fr: 28px; }
  .wb-chips::-webkit-scrollbar { display: none; }
  .wb-chip { position: relative; flex: none; display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 13px 0 11px; border-radius: 12px;
    color: var(--muted); font-size: 13px; white-space: nowrap;
    transition: background-color .16s ease, color .16s ease, box-shadow .2s ease, transform .16s cubic-bezier(.3, .7, .4, 1); }
  .wb-chip:active { transform: scale(.96); }
  .wb-chip:not(.on):active { background: var(--hover); }
  /* 选中：浮起的一枚——发丝描边定边缘，近处一层实影贴地、远处一层软影托起；
     不借全站 --card-shadow（16px 的糊影塞不进这条里，裁出来就是一块灰方框） */
  .wb-chip.on { background: var(--wb-chip-on, var(--card)); color: var(--text); font-weight: 540;
    box-shadow: 0 0 0 .5px rgba(0, 0, 0, .1), 0 1px 1.5px rgba(0, 0, 0, .06), 0 3px 8px -2px rgba(0, 0, 0, .1); }
  :global(html:not([data-theme="light"])) .wb-chip.on {
    box-shadow: 0 0 0 .5px rgba(255, 255, 255, .1), inset 0 .5px 0 rgba(255, 255, 255, .06), 0 1px 2px rgba(0, 0, 0, .3), 0 3px 8px -2px rgba(0, 0, 0, .35); }
  .wb-chip-ic { width: 16px; height: 16px; display: flex; align-items: center; justify-content: center; flex: none; font-size: 16px; line-height: 1; }
  .wb-chip-ic :global(svg) { width: 100%; height: 100%; }
  .wb-chip:not(.on) .wb-chip-ic { opacity: .85; }
  .wb-chipfold { margin-left: 2px; width: 32px; height: 32px; border-radius: 9px; display: flex; align-items: center; justify-content: center; color: var(--muted); flex: none; }
  .wb-chipfold svg { width: 17px; height: 17px; }
  .wb-chipfold:active { background: var(--hover); }

  /* —— 手机整屏页 —— */
  .wb-page { --wb-sat0: var(--sat, 0px); position: fixed; inset: 0; z-index: var(--wb-mobile-z, 58); box-sizing: border-box;
    padding-top: var(--sat, 0px); padding-bottom: var(--sab, 0px); animation: wbPageIn .26s cubic-bezier(.05, .7, .1, 1) both; }
  @keyframes wbPageIn { from { transform: translateX(100%); } }
  .wb-page-head { flex: none; box-sizing: border-box; height: 46px; display: flex; align-items: center; justify-content: space-between; gap: 6px;
    padding: 0 8px 0 6px; border-bottom: 1px solid var(--divider); overflow: hidden; }
  .wb-page-body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; --sat: 0px; --sab: 0px; --wco-right: 0px; }
  /* 文件视图：顶栏浮在工作空间页上（不画分割线、不占流），页面一直铺到状态栏顶上，
     页面的 --sat = 状态栏 + 顶栏高，玻璃钮、滚动边缘、菜单锚点都让到顶栏下面 */
  .wb-page.flt { padding-top: 0; }
  .wb-page.flt > .wb-page-head { position: absolute; top: var(--wb-sat0); left: 0; right: 0; z-index: 3; border-bottom: 0; }
  .wb-page.flt :global(.wb-embed) { --sat: calc(var(--wb-sat0) + 46px); }
  .wb-back { flex: none; display: inline-flex; align-items: center; gap: 3px; height: 32px; padding: 0 8px 0 4px; border-radius: 8px; font-size: 13px; font-weight: 540; color: var(--text); }
  .wb-back :global(svg) { width: 20px; height: 20px; }
  .wb-back:active { background: var(--hover); }
  .wb-tabs { display: flex; align-items: center; gap: 2px; min-width: 0; flex: 0 1 auto; margin-left: auto; }
  .wb-tab { position: relative; flex: none; height: 32px; padding: 0 8px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    font-size: 12.5px; color: var(--muted); white-space: nowrap; transition: background-color .12s ease, color .12s ease; }
  .wb-tab.bare { width: 32px; padding: 0; }
  .wb-tab.on { background: var(--hover-strong); color: var(--text); font-weight: 520; }
  .wb-tab.on .wb-ic { color: var(--wb-on, currentColor); }
  .wb-tab .wb-ic, .wb-tab .wb-ic :global(svg) { width: 16px; height: 16px; font-size: 16px; }
  .wb-tab-t { max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wb-tab-t em { font-style: normal; font-size: 10.5px; margin-left: 1px; opacity: .8; }

  @media (prefers-reduced-motion: reduce) {
    .wb-cards, .wb-sheet, .wb-page { animation-duration: 1ms; }
    .wb-hot, .wb-live { animation: none; }
  }
</style>
