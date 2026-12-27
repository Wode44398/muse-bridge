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
  //   正文按圆角在外壳上裁一层（--dt-clip）；玻璃（连墨层、边光、投影）是垫在外壳后面的一张画布，尺寸一次定好、每帧只重画；
  //   正文的高度在变形途中钉在终点，淡入与位移在合成器上。
  // 2026-12-13（维护者：「设计一个不卡顿，更丝滑，更跟手的展开和交互动画」），参数与理由见 glass/motion.js：
  //   · 预备（armed）：手指刚按到块上时 CollabHome 就把这张卡挂上来（几乎全透明、不接事件），量好终点、玻璃按动画的尺寸先画一遍；
  //     放手（go）那一帧卡已经在原块的位置上、带着初速出发。没放在这一块上（滑走、长按出菜单）就悄悄卸掉。
  //   · 原地长：终点的底边对着原块的底边，卡往上长；放不下才整体挪。
  //   · 按下去缩着的那一点（块的 :active）折进几何里，放手后约 0.1 秒回到 1，标志的位置从头到尾连着。
  //   · 内容交接只有一套（进度到哪、样子到哪）：标题是同一行字在变大，正文一节一节出来。
  //   · 按着卡往下拖：上沿跟着手指，放手按位置与速度决定收回还是弹回去。
  // 正文：进度条（一段 = 一名成员）｜分工（规划者与各成员，点一行进那条会话、返回时回到详情）｜计划（看板的前几行，点开看全文）｜最近决定。
  // 关：点外面、关闭键、Esc、系统返回（CollabHome 接）。
  // 原生画玻璃时（手机 App 的原生壁纸，glassState.native）：卡的玻璃、墨层、投影与背后的虚化都在 WebView 底下由原生画，
  // 它们盖不住网页这边的东西——主页上的字和图标跟着虚化的进度淡掉（.home 上的 --nh-under），
  // 变形途中通览按卡此刻的形状挖掉一块（卡底下那几块的字不从卡里透出来）。
  import { onMount, flushSync, untrack } from 'svelte';
  import Mark from './Mark.svelte';
  import Row from './Row.svelte';
  import GoalBlock from './GoalBlock.svelte';
  import CtlButton from './CtlButton.svelte';
  import { rimCanvas } from './glass/rim.js';
  import { agentName } from '../../lib/collab/agents.js';
  import { segsOf } from '../../lib/collab/viewCore.js';
  import { splitTitles } from '../../lib/collab/pagesCore.js';
  import { longPress } from '../../lib/longPress.js';
  import { relTime } from '../../lib/format.js';
  import { groupHead, treeItems, planLines } from './shape.js';
  import { calm } from './calm.js';
  import { cachedBoard, loadBoard } from './boardCache.js';
  import { glass, backdrop, drive, glassFlush, fanUnder, stage, glassState, jellyHandoff } from './glass/engine.svelte.js';
  import { CARD, materialOf } from './glass/materials.js';
  import { squirclePath } from './glass/squircle.js';
  import { growSpring, shrinkSpring, MOTION, clamp, easeOut, easeIn } from './glass/motion.js';
  import { nextFrame } from './glass/frame.js';
  import { t, tc } from '../../lib/i18n.js';
  import '../ios27/ink.css';
  import './tokens.css';

  // view / G：视图与这个组；wsName：它所在的工作空间名；from：点的那一块的按钮（从它长出来、收回到它）；
  // fanned：从展开着的一叠里点开的（那时块底不写工作空间名，垫在里面的块原样也不写，交接时才对得上）；
  // wide：宽屏（就近展开，不飞到屏幕中间）；top / bottom：详情卡最高、最低到哪（CSS 长度，同通览）；
  // blocked：上面盖着别的（从详情里点进去的分页、表单、菜单）——这时 Esc 与点外面都不收详情；
  // ctl：这个组此刻的整组操作 { act, busy, run } | null（暂停 / 继续，画在「分工」那一行的右端）；
  // board(组 id) → Promise<{ board: { plan, decisions } }>、boardRev：看板的版本（变了再取）；pendingSid：正在打开的那一行。
  // armed：先挂上预备着（见上），等 go() 才开演；不给 = 挂上就开演（键盘点开、不演动效时）。
  // onopen(s, 按钮)、onmenu(行的键, i)、onblockmenu(组 id, i)、onboard(组 id)：看看板全文、onclosed()。
  let { view, G, wsName = '', now = 0, dark = false, from = null, fanned = false, wide = false, top = null, bottom = null, blocked = false, quiet = false, armed = false,
        ctl = null, board = null, boardRev = 0, pendingSid = '', onopen = null, onmenu = null, onblockmenu = null, onboard = null, onclosed = null } = $props();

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
  const sub = $derived(!P ? '' : [wsName, P.agent ? t('{agent} 规划', { agent: agentName(P.agent) }) : t('待接任'), G.paused ? t('已暂停') : P.t0 ? since(P.t0) : ''].filter(Boolean).join(' · '));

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
  let root = $state(), areaEl = $state(), innerEl = $state(), shellEl = $state(), plateEl = $state(), rimCv = $state();
  let box = $state({ x: 0, y: 0, w: 0, h: 0, r: CARD.radius });
  let v = $state(0);                 // 弹簧原值（展开到位后会略超出 1 再回来）
  let glint = $state(0);             // 变形速度，归一到 −1..1：边光跟着它偏一点、亮一点（停住是 0）
  let closing = $state(false), settled = $state(false);
  let idle = $state(untrack(() => armed));   // 预备着、还没开演
  let press = $state(1);             // 按下去缩着的那一点（1 = 没缩），放手后由弹簧回到 1
  let dragging = $state(false);      // 正被手指拖着
  let srcW = $state(0), tw = $state(0);
  let needScroll = $state(false);    // 内容放不下才做成可滚动（中途切成滚动容器，手机上那一块会重栅格化、空白一两帧）
  // 正文在变形途中钉住的高度：按终点定，不跟着每帧变（见文件头）
  let endH = $state(0);
  let src = null, dst = null, vel = 0, gone = false, started = false, pressV = 0;
  let srcA = null, srcV = 1;         // 收回时：变大那一趟用的起点、开始收回那一刻的进度（见 place）
  let rootX = 0, rootY = 0;          // 详情层左上角在视口里的位置（边光画布、终点对整设备像素用）

  function rectIn(el) {
    const R = root.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - R.left, y: r.top - R.top, w: r.width, h: r.height, r: CARD.radius };
  }
  // 原块不带按压缩放的矩形（缩放以中心为原点：中心照看得见的那个，宽高照布局）与它此刻缩到多少
  function restIn(el) {
    const a = rectIn(el), cs = getComputedStyle(el);
    const w = parseFloat(cs.width) || el.offsetWidth || a.w, h = parseFloat(cs.height) || el.offsetHeight || a.h;
    return { rect: { x: a.x + a.w / 2 - w / 2, y: a.y + a.h / 2 - h / 2, w, h, r: CARD.radius }, k: w > 0 ? clamp(a.w / w, 0.9, 1) : 1 };
  }
  const lerp = (a, b, k) => a + (b - a) * k;

  const u = $derived(clamp(v));
  // 内容交接（各段的起止是弹簧进度，见 motion.js）：ramp(a → b) 在 a 处是 0、b 处是 1
  const ramp = (x, a, b) => clamp((x - a) / (b - a));
  // 一套管变大、收回、拖着走：进度到哪、样子就到哪。
  // 预备着的时候（整层几乎全透明）各样东西都留一丝不透明度（FLOOR）：透明度正好是 0 的层浏览器不画，
  // 要等它头一回显出来的那一帧才光栅化——那就又卡在动画中间了
  const FLOOR = 0.02;
  const fl = (x) => (idle ? Math.max(FLOOR, x) : x);
  const cmpOp = $derived(1 - ramp(u, MOTION.cmp[0], MOTION.cmp[1]));
  const headOp = $derived(fl(easeOut(ramp(u, MOTION.head[0], MOTION.head[1]))));
  // 标题：块上是 15 号字、详情是 17 号字。两份同步缩放（详情那份从 15/17 长到 1，块那份从 1 长到 17/15）、开头叠在同一处，
  // 详情那份等块上别的字退完再显出来——看上去是同一行字在变大，没有两行字错开的重影
  const TT = 15 / 17;
  const titleS = $derived(lerp(TT, 1, easeOut(ramp(u, MOTION.title[0], MOTION.title[1]))));
  // 两份字的基线差 0.7px（字号、行高各不相同）：跟着放大的进度一起挪，两份始终在同一条基线上，叠着时没有重影
  const TITLE_DROP = 0.7;
  const titleY = $derived(TITLE_DROP * clamp((titleS - TT) / (1 - TT)));
  const titleOp = $derived(fl(ramp(u, MOTION.titleIn[0], MOTION.titleIn[1])));
  const oldTitleOp = $derived(1 - ramp(u, MOTION.titleOut[0], MOTION.titleOut[1]));
  // 正文第 i 节（进度条 0、分工 1、计划 2、最近决定 3）：一节比一节晚一点，一边显出一边升上来
  const secP = (i) => easeOut(ramp(u, MOTION.body[0] + i * MOTION.bodyStep, MOTION.body[1] + i * MOTION.bodyStep));
  const secStyle = (i) => { const p = fl(secP(i)); return p >= 1 ? null : `opacity:${p.toFixed(3)};transform:translateY(${((1 - p) * MOTION.bodyRise).toFixed(2)}px)`; };
  // 背后的虚化压暗：拖着走、收回时跟着进度线性退（手指挪多少、退多少），变大时先快后慢
  // 每次换方向（变大途中收回、拖了一点又放回去）从那一刻的浓度接着走：两条曲线直接换，会在换的那一帧跳一下
  let leg = $state.raw({ up: true, v: 0, s: 0 });
  const scrimK = $derived(leg.up
    ? (leg.v < 1 ? leg.s + (1 - leg.s) * easeOut(ramp(u, leg.v, 1)) : 1)
    : (leg.v > 0 ? leg.s * easeIn(clamp(u / leg.v)) : 0));
  const turn = (up) => { leg = { up, v: u, s: scrimK }; };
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
    // 按下去缩着的那一点（press < 1）以卡的中心为原点折进宽高里：放手那一帧卡和缩着的原块一样大，随后一边回到 1 一边长
    const w = Math.max(1, lerp(a.w, dst.w, s) * press), h = Math.max(1, lerp(a.h, dst.h, s) * press);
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
  // raf：排着的下一帧（取消函数；0 = 没排）。经 nextFrame 排，页面不出帧时由定时器顶上——收回走到一半不会停住
  let raf = 0, last = 0, driving = false;
  let spring = null;                 // { to, k, c, onStep } 形变弹簧在推时
  let dstTo = null, dstV = null;     // 终点弹簧：目标与四个分量的速度
  const PRESS = { k: MOTION.pressK, c: 2 * Math.sqrt(MOTION.pressK) };
  let drag = null;                   // 拖着收回：{ id, x0, y0, on, y, vy, t }
  function stopAll() {
    if (raf) raf();
    raf = 0; spring = null; dstTo = null; dstV = null;
    if (driving) { driving = false; drive(false); }
  }
  function kick() {
    if (raf) return;
    if (!driving) { driving = true; drive(true); }
    last = performance.now();
    raf = nextFrame(tick);
  }
  function tick() {
    raf = 0;
    // 一帧最多走 1/30 秒：主线程偶尔卡住时动画放慢一点，而不是跳一截
    const tn = performance.now(), dt = Math.min(1 / 30, (tn - last) / 1000);
    last = tn;
    const n = Math.max(1, Math.round(dt * 240)), hh = dt / n;
    if (drag?.on) {
      // 手指拖着：进度直接照手指的位置（上沿跟着手指走），不过弹簧
      v = dragV(drag.y - drag.y0);
      vel = -drag.vy / travel();
    } else if (spring) {
      const { to, k, c } = spring;
      let x = v;
      for (let i = 0; i < n; i++) { const a = -k * (x - to) - c * vel; vel += a * hh; x += vel * hh; }
      v = x;
    }
    if (press !== 1) {
      let x = press;
      for (let i = 0; i < n; i++) { const a = -PRESS.k * (x - 1) - PRESS.c * pressV; pressV += a * hh; x += pressV * hh; }
      if (Math.abs(x - 1) < 0.0004 && Math.abs(pressV) < 0.02) { x = 1; pressV = 0; }
      press = x;
    }
    glint = spring || drag?.on ? clamp(vel / MOTION.glintV, -1, 1) : 0;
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
    if (!gone && (spring || dstTo || press !== 1 || drag?.on)) raf = nextFrame(tick);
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
    const o = home || src;
    const cx = wide && o ? o.x + o.w / 2 : W / 2;
    // 纵向：原地长——底边对着原来那一块的底边、往上长；放不下（原块靠上、内容又长）才整体挪进能占的范围。
    // 原来总是摆在范围正中：块在屏幕底下时整张卡要飞半屏，上下两条边都在跑
    const aTop = a.top - R.top;
    const y0 = o ? clamp(o.y + o.h - h, aTop, Math.max(aTop, aTop + maxH - h)) : aTop + (maxH - h) / 2;
    // 终点对到整设备像素（位置四舍五入、宽高只进不舍）：停住时四条边都落在像素上。按 CSS 像素取整不够——
    // 桌面 150% 缩放下奇数个 CSS 像素是半个设备像素，边会糊成两个像素
    rootX = R.left; rootY = R.top;
    const d = Math.min(4, window.devicePixelRatio || 1);
    const snap = (q, o) => Math.round((q + o) * d) / d - o, up = (q) => Math.ceil(q * d - 1e-3) / d;
    return { x: snap(clamp(cx - w / 2, 12, Math.max(12, W - 12 - w)), rootX), y: snap(y0, rootY), w: up(w), h: up(h), r: CARD.detailRadius };
  }
  // 内容变了（看板取到了、成员回报、多了一行）或窗口变了：终点挪到新的位置。变大途中也接（终点弹簧，见 tick），
  // 卡从眼下的形状接着长，和形变弹簧同一个循环、同一帧提交；收回途中不接（收回落点是原块，跟正文高度无关）
  const near = (a, b) => Math.abs(a.h - b.h) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.w - b.w) < 0.5;
  function retarget() {
    if (closing || gone || !dst || !innerEl || !root) return;
    const to = target();
    if (near(to, dstTo || dst)) return;
    // 还预备着（没开演）：终点直接换成新的，不用挪
    if (idle) { dst = to; pin(); return; }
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
    turn(true);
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
  let openedAt = performance.now();
  function scrimTap() { if (performance.now() - openedAt > 350) close(); }
  function finish() {
    if (gone) return;
    gone = true;
    onclosed?.();
  }

  let home = null;                   // 原块不带按压缩放的矩形（终点照它定：底边对齐、宽屏对中线）
  /** 开演：从原块此刻的样子（按下去缩着的那一点也算）长出来。预备着的由 CollabHome 在放手那一下调；当场提交第一帧 */
  export function go(commit = true) {
    if (gone || started || !root) return;
    started = true;
    const now = from && from.isConnected ? restIn(from) : null;
    if (now && now.rect.w) { src = home = now.rect; srcW = src.w; press = calm() ? 1 : now.k; pressV = 0; }
    if (!src || !areaEl) { finish(); return; }
    idle = false;
    openedAt = performance.now();
    dst = target(); v = 0; vel = calm() ? 0 : MOTION.kick;
    place();
    open();
    // 手指按出来的那一下形变由这张卡接着晃：看上去是同一块果冻长大了
    if (from) jellyHandoff(from, plateEl);
    // 挂载途中（onMount 里）不能再 flushSync：那一趟自己会提交，玻璃由下一帧的 tick 画
    if (commit) { flushSync(); glassFlush(); }
  }
  onMount(() => {
    const at = from && from.isConnected ? restIn(from) : null;
    src = at ? at.rect : null;
    if (!src || !src.w) { finish(); return; }
    home = src;
    srcW = src.w;
    tw = Math.min(root.getBoundingClientRect().width - 24, 440);
    box = { ...src };
    // 先按详情的宽度排一次，量出正文的自然高度，再起弹簧。
    // 正文那一层的宽度这里先直接写上（Svelte 随后写的是同一个值），当场就能先定出终点：玻璃引擎第一次画这张卡时
    // 就按终点的大小钉好瓦片（capOf），不会第一帧按块的大小建一套纹理、第二帧再按终点重建一套
    if (innerEl?.parentElement) innerEl.parentElement.style.width = tw + 'px';
    if (innerEl && areaEl) { dst = target(); pin(); }
    // 没预备的（键盘点开、不演动效）：挂上就开演
    if (!idle) go(false);
    const key = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !idle) close(); };
    addEventListener('keydown', key);
    return () => { removeEventListener('keydown', key); endDrag(); stopAll(); stage.covered = false; };
  });
  // 开稳了：别的块都被盖住，引擎不用再画它们（收回时先放开）
  $effect(() => { stage.covered = settled && !closing; });

  /** 收回到原来那一块（那一块已经不在了就原地淡掉）；变大途中也能收（从当前值起步）。
   *  flung：拖着放手的——速度已经是手上的，不再另加初速 */
  export function close(flung = false) {
    if (closing || blocked || !dst || gone || idle) return;
    if (drag) endDrag();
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
    srcW = back.w;   // 开着的时候窗口可能变过宽：垫着的那份按原块此刻的宽度排，省略号才落在同一处
    turn(false);
    closing = true; settled = false;
    // 点关闭键 / 点外面：带一点初速出发（已经在往回走的不减）
    if (flung !== true && !calm()) vel = Math.min(vel, -MOTION.kickBack);
    run(0, shrinkSpring(), (x, vv) => {
      // 第一次穿过 0（或者已经贴到原块上、不动了）：交还原块
      const px = span();
      if (x <= 0 || (x * px < 0.15 && Math.abs(vv) * px < 4)) { handBack(); return false; }
    });
  }
  function handBack() {
    const el = from;
    // 只还一小半形状：原块收住时四边轻轻晃一下，位置不动
    if (el?.isConnected) jellyHandoff(plateEl, el, 0.4);
    finish();
    if (el?.isConnected && root?.contains(document.activeElement)) el.focus?.({ preventScroll: true });
  }

  // —— 按着卡往下拖 = 收回，上沿跟着手指 ——
  // 全程 = 上沿从详情的位置走到原块的位置有多远；进度 = 1 − 拖的距离 / 全程（1:1）。往上拖是橡皮筋，只多长出一点。
  // 竖着挪过 dragStart 像素才算拖（之前照常是点：行、关闭键、计划都点得到）；正文放不下要滚动时，只有卡头接拖动，正文照常滚。
  const travel = () => Math.max(80, dst && src ? Math.abs(dst.h - src.h) : 80);
  const dragV = (dy) => (dy >= 0 ? Math.max(-0.02, 1 - dy / travel()) : 1 + MOTION.dragStretch * (1 - Math.exp(dy / 90)));
  function endDrag() {
    if (!drag) return;
    const d = drag;
    drag = null; dragging = false;
    removeEventListener('pointermove', dragMove, true);
    removeEventListener('pointerup', dragUp, true);
    removeEventListener('pointercancel', dragUp, true);
    try { shellEl?.releasePointerCapture(d.id); } catch {}
  }
  function dragDown(e) {
    if (drag || idle || closing || gone || blocked || calm() || e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (v < 0.6) return;                                   // 还没长出来
    if (e.target.closest?.('.x')) return;
    if (needScroll && !e.target.closest?.('.dh')) return;  // 正文要滚动：只有卡头接
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, vy: 0, t: performance.now(), on: false };
    addEventListener('pointermove', dragMove, true);
    addEventListener('pointerup', dragUp, true);
    addEventListener('pointercancel', dragUp, true);
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const tn = performance.now(), dtm = Math.max(1, tn - drag.t);
    if (!drag.on) {
      const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) { endDrag(); return; }
      if (dy < MOTION.dragStart || Math.abs(dy) < Math.abs(dx) * 1.2) return;
      // 起拖：从手指此刻的位置算起（不把起拖前那几像素一下子补上），形变弹簧与终点弹簧就地停住
      drag.on = true; drag.y0 = e.clientY - (1 - clamp(v)) * travel(); drag.y = e.clientY; drag.vy = 0; drag.t = tn;
      spring = null; dstTo = null; dstV = null;
      turn(false);
      settled = false; dragging = true;
      try { shellEl?.setPointerCapture(drag.id); } catch {}
      kick();
      return;
    }
    // 速度：指数平滑（约 60 毫秒的窗）
    const inst = ((e.clientY - drag.y) / dtm) * 1000, a = Math.min(1, dtm / 60);
    drag.vy += (inst - drag.vy) * a;
    drag.y = e.clientY; drag.t = tn;
    kick();
  }
  function dragUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag, was = d.on;
    // 停了一下才放手：速度按零算
    const vy = performance.now() - d.t > 90 ? 0 : d.vy;
    endDrag();
    if (!was) return;
    // 拖过之后这一下不算点（落在行上、计划上都不触发）
    const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', eat, true), 80);
    vel = -vy / travel();
    const gone1 = e.type !== 'pointercancel' && (1 - v > MOTION.dragClose || vy > MOTION.dragFlick) && vy > -200;
    if (gone1) close(true);
    else open();
  }

  // 玻璃画上没有。一般挂上的下一帧就画上了；壁纸迟迟不来（加载失败、动态壁纸还没出帧）就等一小会儿再退回磨砂——
  // 当场就退的话，每次点开都要先闪一帧整屏 backdrop-filter
  let up = $state(false), late = $state(false);
  $effect(() => { if (up) { late = false; return; } const id = setTimeout(() => (late = true), 250); return () => clearTimeout(id); });
  const painted = $derived(glassState.on && (up || !late));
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
    if (!glassState.native || !root || idle) return;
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
    if (!glassState.native || !homeEl || idle) return;
    homeEl.style.setProperty('--nh-under', (1 - k).toFixed(3));
    if (!ovEl || !ovEl.isConnected) ovEl = homeEl.querySelector('.ov');
    if (!ovEl) return;
    if (k >= 0.999 || !(b.w > 0 && b.h > 0)) { ovEl.style.clipPath = ''; return; }
    const R = root.getBoundingClientRect(), O = ovEl.getBoundingClientRect();
    const hole = squirclePath(R.left + b.x - O.left, R.top + b.y - O.top, b.w, b.h, Math.min(b.r, b.w / 2, b.h / 2), CARD.smooth);
    ovEl.style.clipPath = `path(evenodd, 'M-9999 -9999H9999V9999H-9999Z ${hole}')`;
  });
  // 边光（暗色主页；明亮主页没有）：盖在墨层和内容上面的一圈，跟着几何每帧重画，同一次 flushSync 里。玻璃画没画上都有——
  // 没画上时外壳按普通圆角，边光也按普通圆角画。变形途中光向跟着速度偏一点、整圈亮一点（材质的 glint），停住回到和通知块一样
  let rim = null;
  $effect(() => {
    // 玻璃画得出来时边光在玻璃那一步里，这张画布只给磨砂退路
    const b = box, gv = glint, on = painted, e = on ? null : materialOf(dark).edge;
    if (!rimCv) return;
    rim ||= rimCanvas(rimCv);
    rim.draw({ w: b.w, h: b.h, r: b.r, vx: rootX + b.x, vy: rootY + b.y, cap: capOf(), edge: e,
      smooth: 0,
      turn: e ? (e.glint.turn * Math.PI / 180) * gv : 0, gain: e ? 1 + e.glint.gain * Math.abs(gv) : 1 });
  });
</script>

{#if P}
  <div class="dt collab-ink i27ink" class:dark class:idle class:noglass={!painted} bind:this={root} inert={idle} style:--dt-top={top} style:--dt-bottom={bottom}>
    <!-- 背后的主页：虚化、压暗；点它收回 -->
    <button type="button" class="scrim" style:opacity={scrimK} style:--sd={scrimA} tabindex="-1" aria-label={t('关闭详情')} onclick={scrimTap}>
      <canvas class="sbc" use:backdrop={{ blur: CARD.scrimBlur, z: 1000, fill: () => ({ c: 0, a: scrimA }) }} aria-hidden="true"></canvas>
    </button>
    <i class="area" bind:this={areaEl} aria-hidden="true"></i>
    <!-- 玻璃单独垫在外壳后面：折射、墨层、边光、投影在它一张画布里一步画完，画布比卡大一圈（投影、弓起的边），不能放在会裁切的外壳里 -->
    <i class="plate" bind:this={plateEl} style:left={box.x + 'px'} style:top={box.y + 'px'} style:width={box.w + 'px'} style:height={box.h + 'px'}
      use:glass={{ radius: () => box.r, under, morph: true, cap: capOf, size: () => box, moving: () => !settled, z: 1001, ink: 'detail', shadow: () => u, calm, onshown: (v) => (up = v) }} aria-hidden="true"></i>
    <div class="shell" bind:this={shellEl} tabindex="-1" class:settled class:scroll={needScroll} class:glassed={painted} role="dialog" aria-modal="true" aria-label={t('{title}，详情', { title: G.goal || P.title })}
      style:left={box.x + 'px'} style:top={box.y + 'px'} style:width={box.w + 'px'} style:height={box.h + 'px'} style:border-radius={box.r + 'px'} style:--dt-sh={u} style:--dt-clip={clipD}
      onpointerdown={dragDown}>
      <i class="tint" style:opacity={u} aria-hidden="true"></i>
      <!-- 墨层（同块上的那一张，详情卡上照样盖在玻璃上面）：只给磨砂退路 -->
      <i class="ink" aria-hidden="true"></i>
      <!-- 边光：盖在墨层和内容上面的一圈高光（glass/rim.js） -->
      <canvas class="rimc" bind:this={rimCv} aria-hidden="true"></canvas>
      {#if oldTitleOp > 0}
        <!-- 变大 / 收回途中：块原来的样子垫在最上面，淡出 / 淡入（标题与其余的字先后不同，各淡各的，见 motion.js） -->
        <div class="cmp" style:width={srcW + 'px'} style:transform={press < 1 ? `scale(${press.toFixed(4)})` : null} style:--tt-k={(titleS / TT).toFixed(4)} style:--tt-y={titleY.toFixed(3) + 'px'} style:--tt-o={oldTitleOp.toFixed(3)} style:--rest-o={cmpOp.toFixed(3)} aria-hidden="true" inert>
          <GoalBlock {view} {G} {now} {dark} ws={fanned ? '' : wsName} n={1} bare quiet />
        </div>
      {/if}
      <div class="full" style:width={tw + 'px'} style:height={(settled || !endH ? box.h : endH) + 'px'} style:transform={press < 1 ? `scale(${press.toFixed(4)})` : null} inert={closing}>
        <div class="inner" bind:this={innerEl}>
          <header class="dh" use:longPress={{ disabled: !onblockmenu, onTrigger: (i) => onblockmenu?.(G.id, i) }}>
            <!-- 标志不跟着淡：它和块上的标志在同一个位置、同一个样子，交接时一直在 -->
            <span class="dic"><Mark agent={P.agent} st={P.st} size={38} {segs} {dark} /></span>
            <span class="dtt">
              <span class="dgoal" style:opacity={titleOp} style:transform={titleS < 1 ? `translateY(${(titleY - TITLE_DROP).toFixed(3)}px) scale(${titleS.toFixed(4)})` : null}>{G.goal || P.title}</span>
              <span class="dsub" style:opacity={headOp}>{sub}</span>
            </span>
            <button type="button" class="x" style:opacity={headOp} data-lp-ignore aria-label={t('关闭详情')} onclick={close}>
              <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.8 3.8l6.4 6.4M10.2 3.8l-6.4 6.4" /></svg>
            </button>
          </header>
          <div class="body">
            {#if head.progress}
              <div class="prog" style={secStyle(0)} role="img" aria-label={t('已回报 {n}', { n: head.progress })}>
                <span class="bar" class:still={!!G.paused}>{#each segs as x, i (i)}<i data-tone={tone(x)}></i>{/each}</span>
                <span class="pt">{t('已回报 {n}', { n: head.progress })}</span>
              </div>
            {/if}
            <div class="sec" style={secStyle(1)}>
              <div class="lbl lrow sect">{t('分工')}{#if ctl}<CtlButton {ctl} end />{/if}</div>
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
              <div class="sec" style={secStyle(2)}>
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
              <div class="sec" style={secStyle(3)}>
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
  /* 预备着（手指按在块上、还没放手）：整层几乎全透明、不接事件。不用 visibility: hidden——那样不排版也不光栅化，
     放手那一帧才头一回画这张卡里的字和图标，正是要挪走的那一下卡顿 */
  .dt.idle { opacity: .004; pointer-events: none; }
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
  .shell { position: absolute; overflow: hidden; isolation: isolate; color: var(--i-label); background: var(--nc-bg); contain: layout paint; touch-action: none;
           -webkit-backdrop-filter: blur(30px) saturate(1.7); backdrop-filter: blur(30px) saturate(1.7);
           box-shadow: inset 0 .5px 0 var(--pl-rim), 0 0 0 .5px var(--pl-hair), 0 calc(8px + 22px * var(--dt-sh, 0)) calc(26px + 40px * var(--dt-sh, 0)) var(--nc-drop); }
  .shell:focus, .shell:focus-visible { outline: none; }
  /* 玻璃画上了：底、磨砂、加厚层都交给玻璃画布，外投影换成平滑圆角的那张画布（整条全局：data-glass 是脚本加的）。
     外壳不按普通圆角裁（会切掉平滑圆角的对角那一点），整张按平滑圆角路径裁一层（--dt-clip，同玻璃画的形状） */
  .shell.glassed { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; border-radius: 0 !important; clip-path: var(--dt-clip, none); }
  .shell.glassed > .tint, .shell.glassed > .ink { display: none; }
  .plate { position: absolute; isolation: isolate; pointer-events: none; }
  .tint { position: absolute; inset: 0; background: var(--dt-tint); pointer-events: none; }
  .ink { position: absolute; inset: 0; pointer-events: none;
         background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-top, 0)) 0%, rgba(0, 0, 0, var(--ink-knee-al, 0)) var(--ink-knee-l, 85%), rgba(0, 0, 0, var(--ink-bot, 0)) 100%); }
  /* 原生画玻璃时：投影、墨层、背后的虚化与压暗都是原生画的 */
  :global(.nhg) .sbc, :global(.nhg) .scrim::after { display: none !important; }
  /* 变形途中只改透明度 / 位移的几层各自成层（常驻，不开关），改的时候不用重画 */
  .cmp { position: absolute; left: 0; top: 0; z-index: 2; pointer-events: none; will-change: opacity; transform-origin: 0 0; }
  .full { position: relative; z-index: 1; overflow: hidden; overscroll-behavior: contain; scrollbar-width: none; transform-origin: 0 0; }
  .full::-webkit-scrollbar { display: none; }
  /* 正文放不下：正文照常竖着滚，拖着收回只有卡头接（外壳是 touch-action: none，滚动容器自己放开竖向） */
  .shell.settled.scroll .full { overflow-y: auto; touch-action: pan-y; }
  .shell.settled.scroll .dh { touch-action: none; }

  /* 边光画布：在正文与块原来那层上面（位置由 rim.js 写，对到整设备像素）。它画上了（暗色主页）就不要外壳自己那两道 CSS 描边
     （玻璃画不出来时的退路上才有那两道；整条全局：data-on 是脚本加的） */
  .rimc { position: absolute; left: 0; top: 0; z-index: 4; pointer-events: none; display: none; }
  :global(.dt > .shell:not(.glassed):has(> .rimc[data-on='1'])) { box-shadow: 0 calc(8px + 22px * var(--dt-sh, 0)) calc(26px + 40px * var(--dt-sh, 0)) var(--nc-drop); }
  /* 头：和块的头同一个位置——标志 38、离左与上各 16（块高 70、标志居中）；标题第一行的基线对着块上标题的基线
     （块：两行字 44 高、在 70 里居中，标题那行从 13 起；这里 22 的行从 12 起，基线差不到半个像素）。目标可以折两行 */
  .dh { position: sticky; top: 0; z-index: 3; display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px 10px 16px; }
  .dic { flex: none; width: 38px; height: 38px; display: grid; place-items: center; margin-top: 4px; }
  .dtt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  /* 字距按字号和块上那份成比例（-.2px × 17/15）：两份叠着放大时一个字都不错开 */
  .dgoal { font-size: 17px; line-height: 22px; font-weight: 650; letter-spacing: -.227px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
           transform-origin: 0 17px; will-change: opacity, transform; }
  .dsub { font-size: 13px; line-height: 18px; color: var(--i-label3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; will-change: opacity; }
  .x { flex: none; width: 30px; height: 30px; border: 0; padding: 0; border-radius: 50%; display: grid; place-items: center; background: var(--i-fill4); color: var(--i-label2);
       cursor: pointer; -webkit-tap-highlight-color: transparent; transition: transform .45s cubic-bezier(.3, 1.4, .45, 1); will-change: opacity; }
  .x svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
  .x:active { transform: scale(.88); transition-duration: .09s; }
  .x:focus-visible { outline: 2px solid var(--i-label2); outline-offset: 2px; }

  /* 底下留一截给墨层淡出 */
  .body { padding: 0 11px 20px; }
  /* 正文一节一节出来：每节自成一层（常驻），变形途中只改透明度与位移 */
  .body > :global(*) { will-change: opacity, transform; }
  /* 进度：一段 = 一名成员 */
  .prog { display: flex; align-items: center; gap: 10px; margin: 4px 7px 12px 55px; }
  .bar { flex: 1; display: flex; gap: 3px; height: 4px; }
  .bar i { flex: 1; border-radius: 2px; background: var(--c-in); transition: background-color .5s linear, opacity .5s linear; }
  .bar i[data-tone='out'] { background: var(--c-run); opacity: .45; animation: dt-breathe 2.6s ease-in-out infinite; }
  .bar i[data-tone='need'] { background: var(--c-need); }
  .bar i[data-tone='err'] { background: var(--c-err); }
  .bar.still i[data-tone='out'] { animation: none; }
  .pt { flex: none; font-size: 12.5px; line-height: 16px; color: var(--i-label2); font-variant-numeric: tabular-nums; }

  .sec { padding: 8px 0 4px; border-top: .5px solid var(--line); }
  .sec:first-child { border-top: 0; }
  .lbl { margin: 2px 10px 4px; font-size: 12px; line-height: 16px; font-weight: 600; color: var(--i-label3); letter-spacing: .02em; }
  .lrow { display: flex; align-items: center; gap: 6px; }
  .sect { min-height: 26px; }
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
