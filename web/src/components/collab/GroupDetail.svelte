<script>
  // 点一块：这一块原地变大成详情卡（iOS 点开通知、卡片长大看详细内容的那种），背后的主页压暗虚化。
  // 形变（2026-12-12 重做，参数见 glass/motion.js）：一根弹簧 v（展开 0→1、收回 1→0）直接推整张卡的矩形——
  //   宽、高、位置同一条曲线，从静止起步、加速、减速，到位后多长出约 1.5% 再收回来（v 略超出 1 的那一点）；
  //   收回用一根更硬、几乎不弹的弹簧，v 第一次穿过 0 就把原块交还。中途反向（变大途中点收回）速度留着：先慢下来再往回，不当场掉头。
  //   宽高与位置都是小数（亚像素），边是一点点挪过去的；终点对到整设备像素，停住时是清楚的。
  //   原来照 liquid_glass_widgets 的 sheet 形变把弹簧再过一道 linearToEaseOut：75 毫秒就长到九成，剩下一点爬三百多毫秒，
  //   位置另走一条回弹曲线、宽高取整——维护者 12-12：「很生硬，缺物理感，有点傻快」「高光会抽搐」。
  //   内容交接：块原来的内容（GoalBlock 的 bare 层）先让开，详情的标题跟上，正文最后、一边显出一边升上来；收回反过来、各自更短。
  //   标志从头到尾不淡（块和详情的标志在同一个位置、同一个样子）——看上去是同一张卡在变。
  //   遮罩 = 透明度 × curve(u)（展开 easeOut、收回 easeIn）；边光跟着变形速度偏一点、亮一点（glass/rim.js）。
  // 卡的几何由这里的脚本逐帧推，推完当场 flushSync() + glassFlush()：卡和玻璃里透出的背景同一帧提交（glass/engine.svelte.js 的规矩 ②）。
  // 变形途中每帧只许改合成器上的东西（12-11 Z Fold 实测：原来外壳、正文、块原层、墨层、投影每层都跟着尺寸改大小或改裁切路径，
  // 每帧整块重新光栅化、新建二十来张瓦片，GPU 线程每帧三十来毫秒，展开只剩二三十帧、正文一闪一闪）：
  //   平滑圆角在外壳上裁一层（--dt-clip），玻璃画布、正文都不各自裁；墨层与投影各是一张尺寸一次定好的画布，每帧只重画内容
  //   （glass/inkCanvas.js、glass/dropShadow.js）；正文的高度在变形途中钉在终点，淡入与位移在合成器上。
  //   玻璃与墨只被外壳裁一次，圆角上不再漏出一圈锯齿状的高光（原来两层各裁各的，见 inkCanvas.js）。
  //   边光是另一张画布（glass/rim.js），盖在墨层和内容上面，同样尺寸一次定好、每帧只重画。
  // 正文：进度条（一段 = 一名成员）｜分工（规划者与各成员，点一行进那条会话、返回时回到详情）｜计划（看板的前几行，点开看全文）｜最近决定。
  // 关：点外面、关闭键、Esc、系统返回（CollabHome 接）。
  // 原生画玻璃时（手机 App 的原生壁纸，glassState.native）：卡的玻璃、墨层、投影与背后的虚化都在 WebView 底下由原生画，
  // 它们盖不住网页这边的东西——主页上的字和图标跟着虚化的进度淡掉（.home 上的 --nh-under），
  // 变形途中通览按卡此刻的形状挖掉一块（卡底下那几块的字不从卡里透出来）。
  import { onMount, flushSync, untrack } from 'svelte';
  import Mark from './Mark.svelte';
  import Row from './Row.svelte';
  import GoalBlock from './GoalBlock.svelte';
  import { dropShadow } from './glass/dropShadow.js';
  import { inkCanvas } from './glass/inkCanvas.js';
  import { rimCanvas } from './glass/rim.js';
  import { agentName } from '../../lib/collab/agents.js';
  import { segsOf } from '../../lib/collab/viewCore.js';
  import { splitTitles } from '../../lib/collab/pagesCore.js';
  import { longPress } from '../../lib/longPress.js';
  import { relTime } from '../../lib/format.js';
  import { groupHead, treeItems, planLines } from './shape.js';
  import { calm } from './calm.js';
  import { cachedBoard, loadBoard } from './boardCache.js';
  import { glass, backdrop, drive, glassFlush, fanUnder, stage, glassState } from './glass/engine.svelte.js';
  import { CARD, materialOf } from './glass/materials.js';
  import { squirclePath } from './glass/squircle.js';
  import { growSpring, shrinkSpring, MOTION, clamp, easeOut, easeIn } from './glass/motion.js';
  import { t, tc } from '../../lib/i18n.js';
  import '../ios27/ink.css';
  import './tokens.css';

  // view / G：视图与这个组；wsName：它所在的工作空间名；from：点的那一块的按钮（从它长出来、收回到它）；
  // fanned：从展开着的一叠里点开的（那时块底不写工作空间名，垫在里面的块原样也不写，交接时才对得上）；
  // wide：宽屏（就近展开，不飞到屏幕中间）；top / bottom：详情卡最高、最低到哪（CSS 长度，同通览）；
  // blocked：上面盖着别的（从详情里点进去的分页、表单、菜单）——这时 Esc 与点外面都不收详情；
  // board(组 id) → Promise<{ board: { plan, decisions } }>、boardRev：看板的版本（变了再取）；pendingSid：正在打开的那一行。
  // onopen(s, 按钮)、onmenu(行的键, i)、onblockmenu(组 id, i)、onboard(组 id)：看看板全文、onclosed()。
  let { view, G, wsName = '', now = 0, dark = false, from = null, fanned = false, wide = false, top = null, bottom = null, blocked = false, quiet = false,
        board = null, boardRev = 0, pendingSid = '', onopen = null, onmenu = null, onblockmenu = null, onboard = null, onclosed = null } = $props();

  const P = $derived(view.sess[G.planner]);
  const segs = $derived(segsOf(view, G));
  const head = $derived(groupHead(view, G));
  let unfold = $state(false);
  const items = $derived(treeItems(view, G, unfold));
  const cuts = $derived.by(() => {
    const ids = (G.members || []).filter((id) => view.sess[id]);
    const r = splitTitles(ids.map((id) => view.sess[id].title));
    return new Map(ids.map((id, i) => [id, r[i]]));
  });
  const tone = (x) => (x === 'seen' || x === 'done' ? 'in' : x === 'need' ? 'need' : x === 'err' ? 'err' : 'out');
  // 分工里规划者那一行：标题写「哪一家 · 规划者」（目标已经在卡头上了）
  const plannerRow = $derived(P ? { ...P, title: P.agent ? t('{agent} · 规划者', { agent: agentName(P.agent) }) : t('规划者') } : null);
  function since(t0) {
    const min = Math.floor(Math.max(0, now - t0) / 60000);
    if (min < 1) return tc('collab', '刚刚');
    if (min < 60) return t('{n} 分钟', { n: min });
    return t('{n} 小时', { n: Math.floor(min / 60) });
  }
  const sub = $derived(!P ? '' : [wsName, P.agent ? t('{agent} 规划', { agent: agentName(P.agent) }) : t('待接任'), P.t0 ? since(P.t0) : ''].filter(Boolean).join(' · '));

  // —— 看板：先用缓存（主页上预取过的，见 boardCache.js）——卡变大前就按含看板的高度定终点，一次长到位；
  //    打开时缓存超过一分钟或版本不对再取一次，版本变了再取（请求在回调里落，$effect 只发起）——
  let loaded = $state.raw(untrack(() => cachedBoard(G.id)));
  let lastRev = -1;
  $effect(() => {
    const rev = boardRev, gid = G.id;
    untrack(() => {
      if (rev === lastRev || !board) return;
      lastRev = rev;
      loadBoard(board, gid, rev, { maxAge: 60000 }).then((b) => { if (b) loaded = b; }, () => {});
    });
  });
  const plan = $derived(loaded && loaded.plan ? planLines(loaded.plan, 4) : null);
  const decision = $derived.by(() => { const d = loaded && Array.isArray(loaded.decisions) ? loaded.decisions : []; return d.length ? d[d.length - 1] : null; });

  // —— 形变 ——
  let root = $state(), areaEl = $state(), innerEl = $state(), shellEl = $state(), shCv = $state(), inkCv = $state(), rimCv = $state();
  let box = $state({ x: 0, y: 0, w: 0, h: 0, r: CARD.radius });
  let v = $state(0);                 // 弹簧原值（展开到位后会略超出 1 再回来）
  let glint = $state(0);             // 变形速度，归一到 −1..1：边光跟着它偏一点、亮一点（停住是 0）
  let closing = $state(false), settled = $state(false);
  let srcW = $state(0), tw = $state(0);
  let needScroll = $state(false);    // 内容放不下才做成可滚动（中途切成滚动容器，手机上那一块会重栅格化、空白一两帧）
  // 正文在变形途中钉住的高度：按终点定，不跟着每帧变（见文件头）
  let endH = $state(0);
  let src = null, dst = null, vel = 0, gone = false;
  let srcA = null, srcV = 1;         // 收回时：变大那一趟用的起点、开始收回那一刻的进度（见 place）
  let rootX = 0, rootY = 0;          // 详情层左上角在视口里的位置（边光画布、终点对整设备像素用）

  function rectIn(el) {
    const R = root.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - R.left, y: r.top - R.top, w: r.width, h: r.height, r: CARD.radius };
  }
  const lerp = (a, b, k) => a + (b - a) * k;

  const u = $derived(clamp(v));
  // 内容交接（各段的起止是弹簧进度，见 motion.js）：ramp(a → b) 在 a 处是 0、b 处是 1
  const ramp = (x, a, b) => clamp((x - a) / (b - a));
  const cmpOp = $derived(closing ? 1 - ramp(u, MOTION.cmpBack[1], MOTION.cmpBack[0]) : 1 - easeOut(ramp(u, 0, MOTION.cmpOut)));
  const headOp = $derived(closing ? ramp(u, MOTION.headOut[1], MOTION.headOut[0]) : easeOut(ramp(u, MOTION.headIn[0], MOTION.headIn[1])));
  const bodyOp = $derived(closing ? ramp(u, MOTION.bodyOut[1], MOTION.bodyOut[0]) : easeOut(ramp(u, MOTION.bodyIn[0], MOTION.bodyIn[1])));
  const scrimK = $derived((closing ? easeIn : easeOut)(u));
  const scrimA = $derived(dark ? CARD.scrimDark : CARD.scrimLight);

  function place() {
    if (!src || !dst) return;
    // 整张卡的矩形直接跟着弹簧走：宽、高、中心同一个进度，四条边同一条曲线；v 超出 1 的那一点就是到位后的回弹。
    // 回弹在几何里，外壳不挂 transform（一挂 scale，玻璃画布、墨层、正文分到不同的合成层各自取整，顶边会闪出一道直的高光，12-11）。
    // 宽高、位置都留小数：引擎按这里给的准确尺寸画（use:glass 的 size），边是一点点挪过去的。
    // 原来宽高取整、位置留小数：收尾那一段宽高一格一格地变，左右两条边各跳半个像素，边上的高光跟着一明一暗（12-12「高光会抽搐」）
    const s = v;
    // 收回的落点是原块此刻的矩形，和变大时量的起点不一定一样（点下去那一刻块正缩着，量到的小一圈；一叠也可能换过位）：
    // 起点跟着收回的进度从旧的滑到新的——变大途中点收回的那一帧不跳，落到原块上时又正好对齐
    let a = src;
    if (srcA) { const k = clamp(1 - v / srcV); a = { x: lerp(srcA.x, src.x, k), y: lerp(srcA.y, src.y, k), w: lerp(srcA.w, src.w, k), h: lerp(srcA.h, src.h, k), r: src.r }; }
    const w = Math.max(1, lerp(a.w, dst.w, s)), h = Math.max(1, lerp(a.h, dst.h, s));
    const cx = lerp(a.x + a.w / 2, dst.x + dst.w / 2, s), cy = lerp(a.y + a.h / 2, dst.y + dst.h / 2, s);
    const r = Math.min(Math.min(w, h) / 2, lerp(a.r, dst.r, clamp(s)));
    box = { x: cx - w / 2, y: cy - h / 2, w, h, r };
    pin();
  }
  function pin() {
    const d = dstTo || dst;
    if (d && Math.round(d.h) !== endH) endH = Math.round(d.h);
  }

  // 一个循环推两根弹簧，每帧推完当场 flushSync() + glassFlush()：
  //   形变弹簧 v（质量 1，半隐式欧拉，固定 1/240 s 子步，按真实帧间隔走；第一次从静止起步，中途换方向时速度留着）；
  //   终点弹簧：内容中途变了（看板晚到、多了一行、窗口变了）时终点 dst 自己按临界阻尼弹簧挪到新位置，
  //   卡从眼下的形状接着长——不等形变开稳再补一截（原来要等开稳那一下、再走 0.7 秒的第二截，中间停顿两三百毫秒，12-11 维护者录屏）
  const DST = { k: MOTION.dstK, c: 2 * Math.sqrt(MOTION.dstK) };
  let raf = 0, last = 0, driving = false;
  let spring = null;                 // { to, k, c, onStep } 形变弹簧在推时
  let dstTo = null, dstV = null;     // 终点弹簧：目标与四个分量的速度
  function stopAll() {
    cancelAnimationFrame(raf);
    raf = 0; spring = null; dstTo = null; dstV = null;
    if (driving) { driving = false; drive(false); }
  }
  function kick() {
    if (raf) return;
    if (!driving) { driving = true; drive(true); }
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }
  function tick() {
    raf = 0;
    // 一帧最多走 1/30 秒：主线程偶尔卡住时动画放慢一点，而不是跳一截
    const tn = performance.now(), dt = Math.min(1 / 30, (tn - last) / 1000);
    last = tn;
    const n = Math.max(1, Math.round(dt * 240)), hh = dt / n;
    if (spring) {
      const { to, k, c } = spring;
      let x = v;
      for (let i = 0; i < n; i++) { const a = -k * (x - to) - c * vel; vel += a * hh; x += vel * hh; }
      v = x;
    }
    glint = spring ? clamp(vel / MOTION.glintV, -1, 1) : 0;
    if (dstTo && dst) {
      const d = { ...dst };
      let done = true;
      for (const f of ['x', 'y', 'w', 'h']) {
        let x = d[f], u = dstV[f];
        for (let i = 0; i < n; i++) { const a = -DST.k * (x - dstTo[f]) - DST.c * u; u += a * hh; x += u * hh; }
        d[f] = x; dstV[f] = u;
        if (Math.abs(x - dstTo[f]) > 0.25 || Math.abs(u) > 4) done = false;
      }
      if (done) { dst = dstTo; dstTo = null; dstV = null; } else dst = { ...dstTo, x: d.x, y: d.y, w: d.w, h: d.h };
    }
    place();
    if (spring && spring.onStep(v, vel) === false) spring = null;
    // 交还原块的那一帧照样当场提交：这里的 flushSync 会把详情卸掉、原块露出来（卸下时 onMount 的清理调 stopAll），玻璃同一帧画上
    flushSync();
    glassFlush();
    if (!gone && (spring || dstTo)) raf = requestAnimationFrame(tick);
    else stopAll();
  }
  function run(to, { k, c }, onStep) {
    // 速度留着：变大途中点收回，卡带着原来的势头再走一小段、慢下来、再往回——不是当场掉头
    spring = { to, k, c, onStep };
    kick();
  }
  // 这一趟里走得最远的那一样有多少像素（宽、高、中心的位移里最大的）：停没停稳按像素算，不按进度的百分比
  const span = () => (src && dst ? Math.max(1, Math.abs(dst.w - src.w), Math.abs(dst.h - src.h),
    Math.abs(dst.x + dst.w / 2 - src.x - src.w / 2), Math.abs(dst.y + dst.h / 2 - src.y - src.h / 2)) : 1);

  function target() {
    const R = root.getBoundingClientRect(), a = areaEl.getBoundingClientRect();
    const W = R.width;
    const w = Math.min(W - 24, 440);
    tw = w;
    const nat = innerEl ? innerEl.offsetHeight : 400;
    const maxH = Math.max(200, a.height);
    const h = Math.min(nat, maxH);
    needScroll = nat > maxH + 1;
    // 横向：手机上居中；宽屏上就近展开——对着原来那一块的中线，不飞到屏幕中间去
    const cx = wide && src ? src.x + src.w / 2 : W / 2;
    // 终点对到整设备像素（位置四舍五入、宽高只进不舍）：停住时四条边都落在像素上。按 CSS 像素取整不够——
    // 桌面 150% 缩放下奇数个 CSS 像素是半个设备像素，边会糊成两个像素
    rootX = R.left; rootY = R.top;
    const d = Math.min(4, window.devicePixelRatio || 1);
    const snap = (q, o) => Math.round((q + o) * d) / d - o, up = (q) => Math.ceil(q * d - 1e-3) / d;
    return { x: snap(clamp(cx - w / 2, 12, Math.max(12, W - 12 - w)), rootX), y: snap(a.top - R.top + (maxH - h) / 2, rootY), w: up(w), h: up(h), r: CARD.detailRadius };
  }
  // 内容变了（看板取到了、成员回报、多了一行）或窗口变了：终点挪到新的位置。变大途中也接（终点弹簧，见 tick），
  // 卡从眼下的形状接着长，和形变弹簧同一个循环、同一帧提交；收回途中不接（收回落点是原块，跟正文高度无关）
  const near = (a, b) => Math.abs(a.h - b.h) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.w - b.w) < 0.5;
  function retarget() {
    if (closing || gone || !dst || !innerEl || !root) return;
    const to = target();
    if (near(to, dstTo || dst)) return;
    // 正在挪的接着挪（保留速度，又变一次也是连着的）；第一次挪从静止起步
    dstV ||= { x: 0, y: 0, w: 0, h: 0 };
    dstTo = to;
    kick();
  }
  $effect(() => {
    if (!innerEl || !areaEl) return;
    const ro = new ResizeObserver(() => retarget());
    ro.observe(innerEl);
    ro.observe(areaEl);
    return () => ro.disconnect();
  });
  function open() {
    closing = false; settled = false;
    run(1, growSpring(), (x, vv) => {
      // 停稳：离终点不到五分之一个像素、每秒走不到 6 个像素（按这一趟走得最远的那一样算）——定住的那一下看不出跳
      const px = span();
      if (Math.abs(x - 1) * px < 0.2 && Math.abs(vv) * px < 6) {
        v = 1; vel = 0; glint = 0; place(); settled = true;
        if (!blocked && !root?.contains(document.activeElement)) shellEl?.focus({ preventScroll: true });
        // 兜底：开稳这一刻再量一次（内容的变化平时由 ResizeObserver 当场接）
        retarget();
        return false;
      }
    });
  }
  // 点外面收回；刚点开的那一小段不接（双击一块时第二下落在这层上，详情刚开就被收回）
  const openedAt = performance.now();
  function scrimTap() { if (performance.now() - openedAt > 350) close(); }
  function finish() {
    if (gone) return;
    gone = true;
    onclosed?.();
  }

  onMount(() => {
    src = from && from.isConnected ? rectIn(from) : null;
    if (!src || !src.w) { finish(); return; }
    srcW = src.w;
    tw = Math.min(root.getBoundingClientRect().width - 24, 440);
    box = { ...src };
    // 先按详情的宽度排一次，量出正文的自然高度，再起弹簧。
    // 正文那一层的宽度这里先直接写上（Svelte 随后写的是同一个值），当场就能先定出终点：玻璃引擎第一次画这张卡时
    // 就按终点的大小钉好瓦片（capOf），不会第一帧按块的大小建一套纹理、第二帧再按终点重建一套
    if (innerEl?.parentElement) innerEl.parentElement.style.width = tw + 'px';
    if (innerEl && areaEl) { dst = target(); pin(); }
    const raf0 = requestAnimationFrame(() => { dst = target(); place(); open(); });
    const key = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close(); };
    addEventListener('keydown', key);
    return () => { cancelAnimationFrame(raf0); removeEventListener('keydown', key); stopAll(); stage.covered = false; };
  });
  // 开稳了：别的块都被盖住，引擎不用再画它们（收回时先放开）
  $effect(() => { stage.covered = settled && !closing; });

  /** 收回到原来那一块（那一块已经不在了就原地淡掉）；变大途中也能收（从当前值起步） */
  export function close() {
    if (closing || blocked || !dst || gone) return;
    // 终点还在挪的就地停住（收回是从眼下的形状缩回原块）
    dstTo = null; dstV = null;
    const back = from && from.isConnected ? rectIn(from) : null;
    if (!back || !back.w) {
      stopAll();
      closing = true; settled = false;
      const a = root?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: calm() ? 1 : 200, fill: 'forwards' });
      if (a) a.finished.then(finish, finish); else finish();
      return;
    }
    srcA = src; srcV = Math.max(0.001, v);
    src = back;
    closing = true; settled = false;
    run(0, shrinkSpring(), (x, vv) => {
      // 第一次穿过 0（或者已经贴到原块上、不动了）：交还原块
      const px = span();
      if (x <= 0 || (x * px < 0.15 && Math.abs(vv) * px < 4)) { handBack(); return false; }
    });
  }
  function handBack() {
    const el = from;
    finish();
    if (el?.isConnected && root?.contains(document.activeElement)) el.focus?.({ preventScroll: true });
  }

  // 玻璃背后：和遮罩同一进度。起点 = 原来那一块背后的样子（主页上有一叠展开着——不一定是这一叠——各块背后都是那层薄材质：
  // 虚化 + 薄黑 / 薄白，引擎的 fanUnder()；没有展开的就是清楚的壁纸），终点 = 详情的虚化压暗；中间两层各按进度叠。
  // 收回到 v = 0 那一帧和原块逐像素一样，交还时不跳
  const under = () => {
    const f = fanUnder(), k = scrimK;
    const layers = [...(f ? [{ blur: f.blur, a: f.mix }] : []), { blur: CARD.scrimBlur, a: k }];
    const fills = [...(f ? f.fills.map((x) => ({ ...x, a: x.a * (1 - k) })) : []), { color: 'k', a: scrimA * k }];
    return { blur: CARD.scrimBlur, layers, fills, live: !settled };
  };
  // 玻璃瓦片的容量：变形起点、终点、终点正挪向的新位置里最大的那个，再留出回弹的余量（到位后多长出的那一点，按位移的 4% 留）
  //（引擎按它把瓦片钉成固定大小，见 engine 的 padOf）。终点在挪时按新终点一次定好，不随它一点点长——
  // 原来容量只认眼下的终点，第二截每长 16px 就整套重建一次纹理（一截下来新建一百八十张）
  const capOf = () => {
    if (!src || !dst) return null;
    const w = Math.max(src.w, dst.w, dstTo ? dstTo.w : 0), h = Math.max(src.h, dst.h, dstTo ? dstTo.h : 0);
    return { w: Math.ceil(w + 0.04 * Math.abs(dst.w - src.w)) + 1, h: Math.ceil(h + 0.04 * Math.abs(dst.h - src.h)) + 1 };
  };
  // 整张卡的平滑圆角（同玻璃画布画的形状）：玻璃画上之后外壳按它裁一层（--dt-clip，样式里只在 data-glass 时用），
  // 画布、墨层、正文、块原来那层都在里面，边缘只有这一条——变形途中贴着底边、圆角的那一截正文（分隔线、下一节的标题）不会从圆角外面露出来，
  // 几层也不会各裁各的、各自取整。--dt-clip 注册成不继承（tokens.css），每帧改它卡里的子元素不用跟着重算样式
  const clipD = $derived(box.w > 0 && box.h > 0 ? `path('${squirclePath(0, 0, box.w, box.h, Math.min(box.r, box.w / 2, box.h / 2), CARD.smooth)}')` : null);
  // 原生画玻璃时：主页上的字和图标跟着虚化淡掉（--nh-under，样式在 Home）；变形途中通览（.ov）按卡此刻的平滑圆角挖掉一块——
  // 卡的玻璃在 WebView 底下，挡不住卡底下那几块的字。卡开稳了（虚化不透明、通览已淡没）就不挖。每帧在同一次 flushSync 里写
  let homeEl = null, ovEl = null;
  $effect(() => {
    if (!glassState.native || !root) return;
    homeEl = root.closest('.home');
    homeEl?.classList.add('nh-dt');
    return () => {
      homeEl?.classList.remove('nh-dt');
      homeEl?.style.removeProperty('--nh-under');
      if (ovEl) ovEl.style.clipPath = '';
      homeEl = ovEl = null;
    };
  });
  $effect(() => {
    const k = scrimK, b = box;
    if (!glassState.native || !homeEl) return;
    homeEl.style.setProperty('--nh-under', (1 - k).toFixed(3));
    if (!ovEl || !ovEl.isConnected) ovEl = homeEl.querySelector('.ov');
    if (!ovEl) return;
    if (k >= 0.999 || !(b.w > 0 && b.h > 0)) { ovEl.style.clipPath = ''; return; }
    const R = root.getBoundingClientRect(), O = ovEl.getBoundingClientRect();
    const hole = squirclePath(R.left + b.x - O.left, R.top + b.y - O.top, b.w, b.h, Math.min(b.r, b.w / 2, b.h / 2), CARD.smooth);
    ovEl.style.clipPath = `path(evenodd, 'M-9999 -9999H9999V9999H-9999Z ${hole}')`;
  });
  // 投影与墨层两张画布：跟着几何（投影还跟着进度）每帧重画，在同一次 flushSync 里，和卡、玻璃同一帧；
  // 玻璃没画上时不画（外壳自己的 box-shadow 与 DOM 的 .ink 顶上）。明暗一换，材质的数跟着换，两张都重读
  let shadow = null, ink = null;
  $effect(() => {
    const b = box, k = u, tag = dark;
    if (!shCv || !glassState.on || glassState.native) return;
    shadow ||= dropShadow(shCv);
    shadow.draw({ x: b.x, y: b.y, w: b.w, h: b.h, r: b.r, boost: k, cap: capOf(), tag });
  });
  $effect(() => {
    const b = box, tag = dark;
    if (!inkCv || !glassState.on || glassState.native) return;
    ink ||= inkCanvas(inkCv);
    ink.draw({ w: b.w, h: b.h, cap: capOf(), tag });
  });
  // 边光（暗色主页；明亮主页没有）：盖在墨层和内容上面的一圈，跟着几何每帧重画，同一次 flushSync 里。玻璃画没画上都有——
  // 没画上时外壳按普通圆角，边光也按普通圆角画。变形途中光向跟着速度偏一点、整圈亮一点（材质的 glint），停住回到和通知块一样
  let rim = null;
  $effect(() => {
    const b = box, gv = glint, e = materialOf(dark).edge, on = glassState.on;
    if (!rimCv) return;
    rim ||= rimCanvas(rimCv);
    rim.draw({ w: b.w, h: b.h, r: b.r, vx: rootX + b.x, vy: rootY + b.y, cap: capOf(), edge: e,
      smooth: on && shellEl?.dataset.glass === '1' ? CARD.smooth : 0,
      turn: e ? (e.glint.turn * Math.PI / 180) * gv : 0, gain: e ? 1 + e.glint.gain * Math.abs(gv) : 1 });
  });
</script>

{#if P}
  <div class="dt collab-ink i27ink" class:dark class:noglass={!glassState.on} bind:this={root} style:--dt-top={top} style:--dt-bottom={bottom}>
    <!-- 背后的主页：虚化、压暗；点它收回 -->
    <button type="button" class="scrim" style:opacity={scrimK} style:--sd={scrimA} tabindex="-1" aria-label={t('收回详情')} onclick={scrimTap}>
      <canvas class="sbc" use:backdrop={{ blur: CARD.scrimBlur, z: 1000, fill: () => ({ c: 0, a: scrimA }) }} aria-hidden="true"></canvas>
    </button>
    <i class="area" bind:this={areaEl} aria-hidden="true"></i>
    <!-- 外投影（平滑圆角）：跟着外壳的几何走，随变大进度加深（glass/dropShadow.js） -->
    <canvas class="dshc" bind:this={shCv} aria-hidden="true"></canvas>
    <div class="shell" bind:this={shellEl} tabindex="-1" class:settled class:scroll={needScroll} role="dialog" aria-modal="true" aria-label={t('{title}，详情', { title: G.goal || P.title })}
      style:left={box.x + 'px'} style:top={box.y + 'px'} style:width={box.w + 'px'} style:height={box.h + 'px'} style:border-radius={box.r + 'px'} style:--dt-sh={u} style:--dt-clip={clipD}
      use:glass={{ radius: () => box.r, under, morph: true, cap: capOf, size: () => box, clip: false, moving: () => !settled, z: 1001, ink: 'detail', shadow: () => u }}>
      <i class="tint" style:opacity={u} aria-hidden="true"></i>
      <!-- 墨层（同块上的那一张，详情卡上照样盖在玻璃上面）：玻璃画上之后由画布画（glass/inkCanvas.js），DOM 这层只给磨砂退路 -->
      <i class="ink" aria-hidden="true"></i>
      <canvas class="inkc" bind:this={inkCv} aria-hidden="true"></canvas>
      <!-- 边光：盖在墨层和内容上面的一圈高光（glass/rim.js） -->
      <canvas class="rimc" bind:this={rimCv} aria-hidden="true"></canvas>
      {#if cmpOp > 0}
        <!-- 变大 / 收回途中：块原来的样子垫在最上面，淡出 / 淡入 -->
        <div class="cmp" style:width={srcW + 'px'} style:opacity={cmpOp} aria-hidden="true" inert>
          <GoalBlock {view} {G} {now} {dark} ws={fanned ? '' : wsName} n={1} bare quiet />
        </div>
      {/if}
      <div class="full" style:width={tw + 'px'} style:height={(settled || !endH ? box.h : endH) + 'px'} inert={closing}>
        <div class="inner" bind:this={innerEl}>
          <header class="dh" use:longPress={{ disabled: !onblockmenu, onTrigger: (i) => onblockmenu?.(G.id, i) }}>
            <!-- 标志不跟着淡：它和块上的标志在同一个位置、同一个样子，交接时一直在 -->
            <span class="dic"><Mark agent={P.agent} st={P.st} size={38} {segs} {dark} /></span>
            <span class="dtt" style:opacity={headOp}>
              <span class="dgoal">{G.goal || P.title}</span>
              <span class="dsub">{sub}</span>
            </span>
            <button type="button" class="x" style:opacity={headOp} data-lp-ignore aria-label={t('收回详情')} onclick={close}>
              <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.8 3.8l6.4 6.4M10.2 3.8l-6.4 6.4" /></svg>
            </button>
          </header>
          <div class="body" style:opacity={bodyOp} style:transform={bodyOp >= 1 ? null : `translateY(${((1 - bodyOp) * MOTION.bodyRise).toFixed(2)}px)`}>
            {#if head.progress}
              <div class="prog" role="img" aria-label={t('已回报 {n}', { n: head.progress })}>
                <span class="bar">{#each segs as x, i (i)}<i data-tone={tone(x)}></i>{/each}</span>
                <span class="pt">{t('已回报 {n}', { n: head.progress })}</span>
              </div>
            {/if}
            <div class="sec">
              <p class="lbl">{t('分工')}</p>
              <Row s={plannerRow} {now} {dark} {quiet} {onopen} {onmenu} pending={!!pendingSid && pendingSid === P.id} />
              {#each items as it (it.key)}
                {#if it.fold}
                  <!-- 成员多于 8 个时已回报的收成这一行：点开逐个列在它下面 -->
                  <button type="button" class="fold" aria-expanded={it.open} aria-label={t('已回报 {n} 项', { n: it.n })} onclick={() => (unfold = !it.open)}>
                    <span class="fslot"><Mark st="seen" size={22} {dark} /><svg class="fck" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.6 7.4 6 9.7 10.4 4.7" /></svg></span>
                    <span class="ftt">{t('已回报')}</span>
                    <span class="fmeta">{it.n}<svg class="chev" class:shut={!it.open} viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg></span>
                  </button>
                {:else}
                  <Row s={view.sess[it.sid]} cut={cuts.get(it.sid)} {now} {dark} {quiet} {onopen} {onmenu} pending={!!pendingSid && pendingSid === it.sid} />
                {/if}
              {/each}
            </div>
            {#if plan && plan.lines.length}
              <div class="sec">
                <!-- 计划：看板的前几行；整段点开看全文（工作组详情） -->
                <button type="button" class="planb" aria-label={t('计划。查看全文')} onclick={() => onboard?.(G.id)}>
                  <span class="lbl lrow">{t('计划')}<svg class="go" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.8 7.7 6 4.5 9.2" /></svg></span>
                  <span class="plan">
                    {#each plan.lines as ln, i (i)}
                      <span class="pli" class:done={ln.check === true}>
                        <span class="pb" class:dot={ln.check == null} aria-hidden="true">{#if ln.check === true}<svg viewBox="0 0 14 14"><path d="M3.4 7.3 5.9 9.7 10.6 4.6" /></svg>{/if}</span>
                        <span class="plt">{ln.text}</span>
                      </span>
                    {/each}
                    {#if plan.more}<span class="pmore">{t('另有 {n} 行', { n: plan.more })}</span>{/if}
                  </span>
                </button>
              </div>
            {/if}
            {#if decision && decision.text}
              <div class="sec">
                <p class="lbl lrow">{t('最近决定')}{#if decision.at}<span class="lat">{relTime(decision.at)}</span>{/if}</p>
                <p class="dec">{decision.text}</p>
              </div>
            {/if}
          </div>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  /* 盖在主页所有东西之上（账户胶囊是 30），在动效层（FxLayer）与菜单、表单之下 */
  .dt { position: fixed; inset: 0; z-index: 32; font-family: var(--sans); user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  /* 背后的主页：虚化 + 压暗。虚化是一张预先虚化好的壁纸（引擎画），变大 / 收回只动透明度；玻璃画不出来时退回 backdrop-filter */
  .scrim { position: absolute; inset: 0; border: 0; padding: 0; margin: 0; cursor: default; background: none; overflow: hidden; -webkit-tap-highlight-color: transparent; will-change: opacity; }
  .scrim::after { content: ''; position: absolute; inset: 0; background: rgba(0, 0, 0, var(--sd, .169)); }
  .sbc { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .noglass .scrim { -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
  .noglass .sbc { display: none; }
  /* 详情卡能占的范围（只用来量）：左右各 12，上下同通览 */
  .area { position: absolute; left: 12px; right: 12px; top: var(--dt-top, calc(var(--sat, 0px) + 66px)); bottom: var(--dt-bottom, calc(max(10px, var(--sab, 0px)) + 90px));
          visibility: hidden; pointer-events: none; }

  /* 详情卡：同块的材质，变大后再厚一层（tint 随进度显出），投影跟着加深 */
  .shell { position: absolute; overflow: hidden; isolation: isolate; color: var(--i-label); background: var(--nc-bg); contain: layout paint;
           -webkit-backdrop-filter: blur(30px) saturate(1.7); backdrop-filter: blur(30px) saturate(1.7);
           box-shadow: inset 0 .5px 0 var(--pl-rim), 0 0 0 .5px var(--pl-hair), 0 calc(8px + 22px * var(--dt-sh, 0)) calc(26px + 40px * var(--dt-sh, 0)) var(--nc-drop); }
  .shell:focus, .shell:focus-visible { outline: none; }
  /* 玻璃画上了：底、磨砂、加厚层都交给玻璃画布，外投影换成平滑圆角的那张画布（整条全局：data-glass 是脚本加的）。
     外壳不按普通圆角裁（会切掉平滑圆角的对角那一点），整张按平滑圆角路径裁一层（--dt-clip，同玻璃画的形状） */
  :global(.dt > .shell[data-glass='1']) { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; border-radius: 0 !important;
                                          clip-path: var(--dt-clip, none); }
  :global(.dt > .shell[data-glass='1'] > .tint) { display: none; }
  .dshc { position: absolute; left: 0; top: 0; pointer-events: none; display: none; }
  :global(.dt:has(> .shell[data-glass='1']) > .dshc) { display: block; }
  .tint { position: absolute; inset: 0; background: var(--dt-tint); pointer-events: none; }
  .ink { position: absolute; inset: 0; pointer-events: none;
         background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-top, 0)) 0%, rgba(0, 0, 0, var(--ink-knee-al, 0)) var(--ink-knee-l, 85%), rgba(0, 0, 0, var(--ink-bot, 0)) 100%); }
  .inkc { position: absolute; left: 0; top: 0; pointer-events: none; display: none; }
  :global(.dt > .shell[data-glass='1'] > .inkc) { display: block; }
  :global(.dt > .shell[data-glass='1'] > .ink) { display: none; }
  /* 原生画玻璃时：投影、墨层、背后的虚化与压暗都是原生画的 */
  :global(.nhg) .dshc, :global(.nhg) .inkc, :global(.nhg) .sbc, :global(.nhg) .scrim::after { display: none !important; }
  /* 变形途中只改透明度 / 位移的几层各自成层（常驻，不开关），改的时候不用重画 */
  .cmp { position: absolute; left: 0; top: 0; z-index: 2; pointer-events: none; will-change: opacity; }
  .full { position: relative; z-index: 1; overflow: hidden; overscroll-behavior: contain; scrollbar-width: none; }
  .full::-webkit-scrollbar { display: none; }
  .shell.settled.scroll .full { overflow-y: auto; }

  /* 边光画布：在正文与块原来那层上面（位置由 rim.js 写，对到整设备像素）。它画上了（暗色主页）就不要外壳自己那两道 CSS 描边
     （玻璃画不出来时的退路上才有那两道；整条全局：data-on 是脚本加的） */
  .rimc { position: absolute; left: 0; top: 0; z-index: 4; pointer-events: none; display: none; }
  :global(.dt > .shell:not([data-glass='1']):has(> .rimc[data-on='1'])) { box-shadow: 0 calc(8px + 22px * var(--dt-sh, 0)) calc(26px + 40px * var(--dt-sh, 0)) var(--nc-drop); }
  /* 头：和块的头同一个位置（标志 38、左上 13px），目标可以折两行 */
  .dh { position: sticky; top: 0; z-index: 3; display: flex; align-items: flex-start; gap: 12px; padding: 13px 12px 10px 13px; }
  .dic { flex: none; width: 38px; height: 38px; display: grid; place-items: center; margin-top: 1px; }
  .dtt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; will-change: opacity; }
  .dgoal { font-size: 17px; line-height: 22px; font-weight: 650; letter-spacing: -.3px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .dsub { font-size: 13px; line-height: 18px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .x { flex: none; width: 30px; height: 30px; border: 0; padding: 0; border-radius: 50%; display: grid; place-items: center; background: var(--i-fill4); color: var(--i-label2);
       cursor: pointer; -webkit-tap-highlight-color: transparent; transition: transform .45s cubic-bezier(.3, 1.4, .45, 1); will-change: opacity; }
  .x svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
  .x:active { transform: scale(.88); transition-duration: .09s; }
  .x:focus-visible { outline: 2px solid var(--i-label2); outline-offset: 2px; }

  /* 底下留一截给墨层淡出 */
  .body { padding: 0 8px 20px; will-change: opacity, transform; }
  /* 进度：一段 = 一名成员 */
  .prog { display: flex; align-items: center; gap: 10px; margin: 4px 7px 12px 55px; }
  .bar { flex: 1; display: flex; gap: 3px; height: 4px; }
  .bar i { flex: 1; border-radius: 2px; background: var(--c-in); transition: background-color .5s linear, opacity .5s linear; }
  .bar i[data-tone='out'] { background: var(--c-run); opacity: .45; animation: dt-breathe 2.6s ease-in-out infinite; }
  .bar i[data-tone='need'] { background: var(--c-need); }
  .bar i[data-tone='err'] { background: var(--c-err); }
  .pt { flex: none; font-size: 12.5px; line-height: 16px; color: var(--i-label2); font-variant-numeric: tabular-nums; }

  .sec { padding: 8px 0 4px; border-top: .5px solid var(--line); }
  .sec:first-child { border-top: 0; }
  .lbl { margin: 2px 10px 4px; font-size: 12px; line-height: 16px; font-weight: 600; color: var(--i-label3); letter-spacing: .02em; }
  .lrow { display: flex; align-items: center; gap: 6px; }
  .lat { margin-left: auto; font-weight: 400; letter-spacing: 0; font-variant-numeric: tabular-nums; }
  .go { flex: none; width: 12px; height: 12px; margin-left: auto; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; opacity: .8; }

  /* 「已回报 n」：尺寸与已回报成员的单行一致（见 Row 的 .compact） */
  .fold { position: relative; width: 100%; min-width: 0; display: flex; align-items: center; gap: 11px; min-height: 34px; padding: 6px 12px 6px 10px;
          border: 0; border-radius: 16px; background: none; color: var(--i-label2); font: inherit; text-align: left; cursor: pointer;
          -webkit-tap-highlight-color: transparent; touch-action: manipulation; transition: transform .5s cubic-bezier(.3, 1.4, .45, 1); }
  .fold:active { transform: scale(.985); transition-duration: .09s; }
  .fold:focus-visible { outline: 2px solid var(--i-label2); outline-offset: -2px; }
  @media (hover: hover) and (pointer: fine) { .fold:hover { background: var(--i-fill4); } }
  .fslot { position: relative; flex: none; width: 28px; height: 28px; display: grid; place-items: center; }
  .fck { position: absolute; width: 12px; height: 12px; fill: none; stroke: var(--i-label3); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .ftt { flex: 1; min-width: 0; font-size: 13.5px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fmeta { flex: none; display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; min-width: 34px;
           font-size: 12px; line-height: 16px; color: var(--i-label3); font-variant-numeric: tabular-nums; }
  .chev { flex: none; width: 12px; height: 12px; transition: transform .3s cubic-bezier(.3, 1.3, .5, 1); }
  .chev.shut { transform: rotate(-90deg); }

  /* 计划：整段是一个按钮 */
  .planb { display: block; width: 100%; margin: 0; padding: 0 0 4px; border: 0; border-radius: 14px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer;
           -webkit-tap-highlight-color: transparent; transition: transform .5s cubic-bezier(.3, 1.4, .45, 1), background-color .2s linear; }
  .planb:active { transform: scale(.985); background: var(--i-fill4); transition-duration: .09s, .1s; }
  .planb:focus-visible { outline: 2px solid var(--i-label2); outline-offset: -2px; }
  @media (hover: hover) and (pointer: fine) { .planb:hover { background: var(--i-fill4); } }
  .planb .lbl { padding-top: 2px; }
  .plan { display: flex; flex-direction: column; gap: 7px; padding: 0 10px 4px; }
  .pli { display: flex; align-items: flex-start; gap: 9px; font-size: 13.5px; line-height: 19px; color: var(--i-label); }
  .pli.done { color: var(--i-label3); }
  .plt { min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .pb { flex: none; width: 15px; height: 15px; margin-top: 2px; border-radius: 50%; box-shadow: inset 0 0 0 1.2px var(--c-seen); display: grid; place-items: center; }
  .pb.dot { box-shadow: none; }
  .pb.dot::before { content: ''; width: 4px; height: 4px; border-radius: 50%; background: var(--i-label3); }
  .done .pb { box-shadow: none; background: var(--c-in); }
  .pb svg { width: 11px; height: 11px; fill: none; stroke: var(--dt-check, #fff); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .pmore { padding-left: 24px; font-size: 12.5px; line-height: 16px; color: var(--i-label3); }
  .dec { margin: 0 10px 6px; font-size: 13.5px; line-height: 19px; color: var(--i-label2); display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }

  @keyframes dt-breathe { 50% { opacity: .22; } }
  @media (prefers-reduced-motion: reduce) { .bar i[data-tone='out'] { animation: none; } }
</style>
