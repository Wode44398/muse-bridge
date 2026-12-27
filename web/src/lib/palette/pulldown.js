// 手机上的呼出手势：在主页的空白处（或按住右上的胶囊）往下拉，面板跟着手指长出来。这里只认手势、报数，不碰界面。
//
// 只认从「空白」起手的：按钮、Dock、能上下滚的列表各有各的手势，从它们身上起手的不接；胶囊例外——往下拽它就是拽开面板。
// 贴着屏幕顶边起手的留给系统（通知栏）。
//   arm()        手指落在空白处：先把面板挂好、量好（看不见）。没往下拉就 disarm()
//   start()      认出是在往下拉：从这一刻起面板归手指管
//   move(d)      手指从认出那一刻起又走了多远（往下为正）
//   end(v, cancelled)  放手，v 是手上的速度（像素 / 秒）
const TOP_GUARD = 28, START = 8, SIDE = 14, SLOPE = 1.4;
const BUSY = 'button, a, input, textarea, select, label, [role="button"], [role="toolbar"], [contenteditable], [draggable="true"]';

/** 按在这个元素上起手的手势归它自己（按钮、Dock、能滚的列表）。桥拱调天色（lib/archDrag.js）也用它分辨空白处 */
export function taken(el) {
  if (el.closest?.('[data-home-pill]')) return false;
  for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
    if (n.matches(BUSY)) return true;
    if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return true;
  }
  return false;
}

/** 手上的速度（像素 / 秒）：最近 80 毫秒首尾相除——短促一甩只来得及报两三次，平滑会把它算慢。停了一下才放手的按 0 算。
 *  t 用事件自己的 timeStamp：主线程忙的时候事件会晚处理，按处理的时刻算，一甩就被当成停住了 */
export function speedometer() {
  let q = [];
  return {
    reset(y, t) { q = [[t, y]]; },
    add(y, t) { q.push([t, y]); while (q.length > 2 && t - q[1][0] >= 80) q.shift(); },
    read(t) {
      if (q.length < 2) return 0;
      const [t0, y0] = q[0], [t1, y1] = q[q.length - 1];
      return t - t1 > 90 ? 0 : ((y1 - y0) / Math.max(8, t1 - t0)) * 1000;
    },
  };
}

/** 手指按住的那个元素中途被移出页面（列表重排）时，后面的触摸只发给它自己、冒不到根上：认出手势后直接在它身上再听一份。
 *  move / end 会从两处各收到一次同一个事件，用 once() 包一下。返回撤掉的函数。
 *  每次都包一层新的函数再挂：按住的可能就是根元素自己，挂同一个函数等于没挂，撤的时候却会把根上原来那份撤掉 */
export function stickTo(el, move, end) {
  const go = (e) => move(e), up = (e) => end(e);
  const ON = [['touchmove', go, { passive: false }], ['touchend', up, { passive: true }], ['touchcancel', up, { passive: true }]];
  for (const [k, f, o] of ON) el.addEventListener(k, f, o);
  return () => { for (const [k, f, o] of ON) el.removeEventListener(k, f, o); };
}
export function once(f) { let last = null; return (e) => { if (e === last) return; last = e; f(e); }; }

/** root：主页的根元素；enabled()：此刻能不能呼出。返回拆除函数 */
export function watchPullDown(root, { enabled, arm, disarm, start, move, end }) {
  let from = null, on = false, unstick = null;
  const speed = speedometer();
  const drop = () => { const was = from; from = null; if (was && !on) disarm(); };
  const done = (v, cancelled) => { on = false; from = null; unstick?.(); unstick = null; end(v, cancelled); };
  const down = (e) => {
    // 拉着的时候又落下一根手指：不归它管，照第一根走
    if (on) return;
    if (from) { drop(); return; }
    if (e.touches.length !== 1 || !enabled()) return;
    const p = e.touches[0];
    if (p.clientY < TOP_GUARD || taken(e.target)) return;
    from = { id: p.identifier, x: p.clientX, y: p.clientY, el: e.target };
    speed.reset(p.clientY, e.timeStamp);
    arm();
  };
  const move1 = once((e) => {
    if (!from) return;
    const p = [...e.touches].find((q) => q.identifier === from.id);
    if (!p) return;
    speed.add(p.clientY, e.timeStamp);
    if (!on) {
      const dx = Math.abs(p.clientX - from.x), dy = p.clientY - from.y;
      // 先横着走或往上走的不是这个手势
      if (dy < -START || (dx > SIDE && dx * SLOPE > dy)) { drop(); return; }
      if (dy < START || dy < dx * SLOPE) return;
      on = true;
      from.y = p.clientY;
      unstick = stickTo(from.el, move1, up);
      start();
    }
    // 认出来之后这根手指归面板：浏览器别再拿它去滚动、下拉刷新
    if (e.cancelable) e.preventDefault();
    move(p.clientY - from.y);
  });
  const up = once((e) => {
    if (!from) return;
    if ([...e.touches].some((q) => q.identifier === from.id)) return;
    if (!on) { drop(); return; }
    done(e.type === 'touchcancel' ? 0 : speed.read(e.timeStamp), e.type === 'touchcancel');
  });
  // touchmove 要拦得住，不能是 passive；所以只挂在主页根上，不挂 window——挂 window 的话全站每一次滚动都要先等主线程回话。
  // 主页根上还写了 touch-action: none（Home.svelte）：不写的话浏览器自己起一段滚动，之后 touchmove 每 200 毫秒才给一次，跟不上手
  const opt = { passive: true }, hard = { passive: false };
  const ON = [['touchstart', down, opt], ['touchmove', move1, hard], ['touchend', up, opt], ['touchcancel', up, opt]];
  for (const [k, f, o] of ON) root.addEventListener(k, f, o);
  return () => {
    if (on) done(0, true); else drop();
    for (const [k, f, o] of ON) root.removeEventListener(k, f, o);
  };
}
