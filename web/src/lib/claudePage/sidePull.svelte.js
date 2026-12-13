// Claude 页·左缘把手的「跟手拉出侧栏」：按住把手横向拖，侧栏露出的宽度逐帧等于手指走过的距离；
// 松手后用同一个速度接一段弹簧落到全开或全关。手机档（抽屉）和侧列档（常驻列）共用这一份，
// 宿主（ClaudePage）读 live / x 把自己的宽度或位移临时换成跟手值，弹簧落定后交还给原来的类名与过渡。
//
// 开合状态在【松手那一刻】就定下来（setOpen），弹簧只负责把画面送到位：这样松手后别处照常读得到新状态
// （拉列表、侧栏开关的形态），途中又有人改了状态（点了会话收抽屉、折叠屏合上换档）就立刻让路。
import { untrack } from 'svelte';
import { spring, velocityTracker, project } from '../motion.js';
import { pushBackLayer } from '../nav.js';

const SLOP = 3;          // 手指挪过这么多才算拖（之内算轻点）
const FLING = 480;       // px/s：甩得够快就按方向定开合，不看位置
const RUB_MAX = 14;      // 拖过头时把手还能再跟出去多远（侧栏本体不再动）
const BACK_GRACE = 600;  // 松手后这么久之内的系统返回不认——同一下滑动被系统手势也接了去的情况

/**
 * @param {{
 *   width: () => number,          // 侧栏全开的宽度（px）
 *   isOpen: () => boolean,        // 侧栏此刻是否开着
 *   setOpen: (v: boolean) => void,
 *   mode: () => string,           // 形态（抽屉 / 常驻列）；变了就放手
 *   onGrab?: () => void,          // 手指按上把手（宿主趁机把列表备好）
 * }} o
 */
export function createSidePull(o) {
  let x = $state(0);          // 侧栏已露出的宽度；只在 live 期间有意义
  let live = $state(false);   // 画面由这里逐帧驱动（手指按着，或松手后的弹簧还没落定）
  let held = $state(false);   // 手指按着
  let rub = $state(0);        // 拖过头的阻尼位移（只给把手用）
  let sp = null, vt = velocityTracker(), id = null;
  let target = $state(null);  // 松手后正往哪边送（true 开 / false 关）；null = 没在送
  let sx = 0, base = 0, w = 0, raw = 0, moved = false, resume = null;
  let offBack = null, backTimer = 0;

  const clamp = (v) => Math.max(0, Math.min(w, v));
  const stop = () => { sp?.cancel(); sp = null; };
  function done() { stop(); live = false; target = null; rub = 0; }

  function guardBack() {
    clearTimeout(backTimer);
    offBack ??= pushBackLayer(() => {}, { screen: 'claude', name: 'side-pull-guard' });
  }
  function releaseBack() {
    clearTimeout(backTimer);
    backTimer = setTimeout(() => { offBack?.(); offBack = null; }, BACK_GRACE);
  }

  function settle(open, v = 0) {
    stop();
    target = open;
    if (open !== o.isOpen()) {
      try { window.AndroidStore?.hapticTick?.(); } catch {}
      o.setOpen(open);
    }
    const to = open ? w : 0;
    // 不过冲：侧栏是大块面，过冲会把正文挤过头再弹回来
    sp = spring({
      // 落定判得宽一点：最后不到 1px 的长尾不值得让画面多被这里占着一百多毫秒
      from: x, to, velocity: v, stiffness: 380, damping: 40, restDist: 1, restVel: 30,
      onUpdate: (nx) => { x = clamp(nx); },
      onDone: done,
    });
    if (!sp.alive) done();   // 减弱动态效果：spring 当场落定
  }

  function down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // 同一根手指只归把手。注意这里拦不住整页的左缘右滑（预测式返回）：那是挂在外层节点上的原生监听，
    // 比这个委托到根节点的处理器先跑——它那边靠 guard 认 [data-side-pull] 让开（ClaudePage 的 edgeSwipe）。
    e.stopPropagation();
    e.preventDefault();
    stop();
    w = Math.max(1, o.width());
    base = live ? clamp(x) : (o.isOpen() ? w : 0);
    resume = target;   // 打断的是哪一程（轻点一下不拖时接着送完）
    x = base; rub = 0; target = null;
    held = true; live = true; moved = false;
    id = e.pointerId; sx = e.clientX; raw = x;
    vt.reset(); vt.add(x);
    try { e.currentTarget.setPointerCapture(id); } catch {}
    guardBack();
    o.onGrab?.();
  }

  function move(e) {
    if (!held || e.pointerId !== id) return;
    let d = e.clientX - sx;
    if (!moved) {
      if (Math.abs(d) < SLOP) return;
      moved = true;
      sx = e.clientX; d = 0;   // 从这一点起算，越过判定距离时画面不跳
    }
    raw = base + d;
    x = clamp(raw);
    const over = raw - x;
    rub = over ? Math.sign(over) * RUB_MAX * (1 - 1 / (Math.abs(over) / 60 + 1)) : 0;
    vt.add(raw);
  }

  function up(e) {
    if (!held || (e && e.pointerId !== id)) return;
    held = false; rub = 0;
    try { e?.currentTarget?.releasePointerCapture?.(id); } catch {}
    releaseBack();
    if (!moved) {
      // 轻点：被打断的弹簧接着送到位；本来就停着的交给宿主（点穿 / 提示）
      if (x > 0.5 && x < w - 0.5) { settle(resume ?? x > w / 2); return 'settle'; }
      done();
      return e?.type === 'pointerup' ? 'tap' : 'none';
    }
    vt.add(raw);   // 补一个松手时刻的采样：停住再松手时速度应是 0，而不是停住之前那一下的
    const v = vt.get();
    const open = v > FLING ? true : v < -FLING ? false : x + project(v) > w / 2;
    settle(open, v);
    return 'drag';
  }

  // 提示这里能拉：侧栏探出一点再收回去（只在关着时用）
  function nudge(dist = 12) {
    if (live || o.isOpen()) return;
    w = Math.max(1, o.width());
    x = 0; live = true; target = false;
    sp = spring({
      from: 0, to: dist, stiffness: 620, damping: 30, restDist: 0.5, restVel: 6,
      onUpdate: (nx) => { x = clamp(nx); },
      onDone: () => {
        sp = spring({ from: x, to: 0, stiffness: 420, damping: 34, restDist: 0.5, restVel: 4,
          onUpdate: (nx) => { x = clamp(nx); }, onDone: done });
        if (!sp.alive) done();
      },
    });
    if (!sp.alive) done();
  }

  // 弹簧在送的途中开合状态被别处改了，或者换了形态（折叠屏开合）：放手，交还给宿主自己的过渡
  let lastMode;
  $effect(() => {
    const open = o.isOpen(), m = o.mode();
    const swapped = lastMode !== undefined && m !== lastMode;
    lastMode = m;
    untrack(() => {
      if (!live) return;
      if (swapped) { held = false; done(); return; }
      if (!held && target !== null && open !== target) done();
    });
  });
  $effect(() => () => { stop(); clearTimeout(backTimer); offBack?.(); offBack = null; });

  return {
    get x() { return x; },
    get live() { return live; },
    get held() { return held; },
    get rub() { return rub; },
    /** 松手后正往「关」那边送 */
    get closing() { return live && !held && target === false; },
    down, move, up, nudge,
  };
}
