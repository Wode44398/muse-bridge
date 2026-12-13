// 工作区卡片的逐帧物理：每张卡的位置和大小各是一根弹簧（质量 1，[刚度, 阻尼比]），不是给状态切换配一个时长。
// 目标一变就从当前位置、带着当前速度接着走——随时能被打断，连续换位也接得上。
// 位置一律接近临界阻尼（ζ 0.8–0.9），不做欠阻尼的晃（同工作空间拖放那套参数）。
//
// 坐标：卡片在卡片区里按【右上角】定位（rx = 卡片右缘到卡片区右缘的距离，y = 到顶的距离）。
// 工作区贴着这一行的右缘，变宽是往左长——按右缘记位置，工作区宽度怎么变，卡片在屏幕上都不跟着跳。
//
// 两种摆法：
//   动着的时候用 transform（只动合成层）；停稳后换成 right / top（卡片上不能常驻 transform：
//   它会让卡里 position:fixed 的菜单、浮层改按卡片定位）。
// 卡片内容不逐帧重排：大小在变的那几百毫秒里，把内容区钉在「新旧里较大的那个尺寸」上、由卡片外框裁切，
//   停稳后才放开——终端（重排要通知后端改行列数）、浏览器（远端视口）一次过渡最多重排两回。
// 页面在后台（rAF 不跑）或系统开了「减少动态效果」时不演，直接到位。

export const SP = {
  reflow: [260, 0.86],   // 别的卡让位 / 补位：约 290ms 落定，不过冲
  land: [420, 0.86],     // 松手落进格子：约 230ms，带着松手速度
  pad: [520, 0.82],      // 落点垫：比卡片先到（先占位，卡片再让）
  carry: [520, 0.82],    // 拎起来收成小块
  lead: [8100, 0.8],     // 拎着的那张追手指：1000px/s 时落后约 18px，急停冲过约 1.5%
  tilt: [324, 0.82],     // 顺着横向速度倾一点，最多 ±4°，绕自身中心
  dockOut: [340, 0.9],   // 工作区变宽：比卡片稍快，先把地方腾出来
  dockIn: [200, 0.92],   // 工作区收窄：比卡片稍慢，等卡片先撤走
  max: [300, 0.88],      // 放大 / 还原
  fade: [900, 1],        // 透明度
  pop: [460, 0.78],      // 新开的卡长出来（缩放带一点回弹）
};

export function spr(o, p, v, target, k, z, dt) {
  const a = -k * (o[p] - target) - 2 * z * Math.sqrt(k) * o[v];
  o[v] += a * dt;
  o[p] += o[v] * dt;
}
const near = (a, b, e = 0.25) => Math.abs(a - b) < e;
const px = (n) => `${Math.round(n * 10) / 10}px`;

export function createEngine() {
  const cards = new Map();
  const steps = new Set(), frames = new Set();
  const mk = (el) => ({
    el, body: null, placed: false, mode: 'rest', moving: false, busy: false, wait: 0,
    rx: 0, y: 0, w: 0, h: 0, vrx: 0, vy: 0, vw: 0, vh: 0, trx: 0, ty: 0, tw: 0, th: 0,
    r: 0, vr: 0, tr: 0, s: 1, vs: 0, ts: 1, o: 1, vo: 0, to: 1,
    k: SP.reflow[0], z: SP.reflow[1], pin: null, bx: 0, by: 0, onRest: null, popT: 0,
  });
  const pad = mk(null);
  pad.o = pad.to = 0; pad.k = SP.pad[0]; pad.z = SP.pad[1];
  const dock = { el: null, on: false, w: 0, vw: 0, tw: 0, slow: 0 };
  const E = { onRest: null };
  let raf = 0, running = false, last = 0, hold = false, dead = false, watch = 0, painted = 0, born = 0;

  const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  const instant = () => reduced() || (typeof document !== 'undefined' && document.hidden);
  // 调试用慢放：控制台里设 window.__wbSlow = 4（按模拟时间走）
  const slow = () => { try { const n = +window.__wbSlow; return n > 0 ? n : 1; } catch { return 1; } };

  // —— 内容区钉住 / 放开 ——
  function pin(c, tw, th) {
    const b = c.body;
    if (!b) return;
    if (!c.pin) {
      const bw = b.offsetWidth, bh = b.offsetHeight;
      if (!bw || !bh) return;
      c.bx = c.el.offsetWidth - bw; c.by = c.el.offsetHeight - bh;
      c.pin = { w: bw, h: bh };
    }
    const w = Math.max(c.pin.w, Math.round(tw - c.bx)), h = Math.max(c.pin.h, Math.round(th - c.by));
    c.pin = { w, h };
    b.style.flex = 'none'; b.style.width = `${w}px`; b.style.height = `${h}px`;
  }
  function unpin(c) {
    if (!c.pin || !c.body) { c.pin = null; return; }
    c.pin = null;
    c.body.style.flex = ''; c.body.style.width = ''; c.body.style.height = '';
  }

  const posBusy = (c) => c.wait > 0 || !(near(c.rx, c.trx) && near(c.y, c.ty) && near(c.w, c.tw) && near(c.h, c.th)
    && Math.abs(c.vrx) < 4 && Math.abs(c.vy) < 4 && Math.abs(c.vw) < 4 && Math.abs(c.vh) < 4);
  const fxBusy = (c) => !near(c.r, c.tr, 0.02) || Math.abs(c.vr) > 0.5 || !near(c.s, c.ts, 0.001) || Math.abs(c.vs) > 0.01;

  function paint(c) {
    const st = c.el.style;
    const carry = c.mode === 'carry';
    const pb = carry || posBusy(c), fb = fxBusy(c), ob = !near(c.o, c.to, 0.004);
    if (!pb) { c.rx = c.trx; c.y = c.ty; c.w = c.tw; c.h = c.th; c.vrx = c.vy = c.vw = c.vh = 0; }
    if (!fb) { c.r = c.tr; c.s = c.ts; c.vr = c.vs = 0; }
    if (!ob) { c.o = c.to; c.vo = 0; }
    if (pb || fb || c.r !== 0 || c.s !== 1) {
      const rot = Math.abs(c.r) > 0.005 ? ` rotate(${c.r.toFixed(3)}deg)` : '';
      const sc = Math.abs(c.s - 1) > 0.0005 ? ` scale(${c.s.toFixed(4)})` : '';
      st.right = '0px'; st.top = '0px';
      st.transform = `translate3d(${(-c.rx).toFixed(2)}px,${c.y.toFixed(2)}px,0)${rot}${sc}`;
      if (!c.moving) { c.moving = true; c.el.classList.add('wb-moving'); }
    } else {
      st.transform = ''; st.right = px(c.rx); st.top = px(c.y);
      if (c.moving) { c.moving = false; c.el.classList.remove('wb-moving'); }
    }
    st.width = px(c.w); st.height = px(c.h);
    st.opacity = c.o > 0.996 ? '' : Math.max(0, c.o).toFixed(3);
    const busy = pb || fb || ob;
    if (c.busy && !busy) {
      unpin(c);
      const f = c.onRest;
      c.onRest = null;
      if (f) f();
    }
    c.busy = busy;
    return busy;
  }
  function paintPad() {
    if (!pad.el) return false;
    const pb = posBusy(pad), ob = !near(pad.o, pad.to, 0.004);
    if (!pb) { pad.rx = pad.trx; pad.y = pad.ty; pad.w = pad.tw; pad.h = pad.th; pad.vrx = pad.vy = pad.vw = pad.vh = 0; }
    if (!ob) { pad.o = pad.to; pad.vo = 0; }
    const st = pad.el.style;
    st.transform = `translate3d(${(-pad.rx).toFixed(2)}px,${pad.y.toFixed(2)}px,0)`;
    st.width = px(pad.w); st.height = px(pad.h);
    st.opacity = Math.max(0, pad.o).toFixed(3);
    return pb || ob;
  }
  function paintDock() {
    if (!dock.on || !dock.el) return false;
    const mv = !near(dock.w, dock.tw) || Math.abs(dock.vw) > 4;
    if (!mv) { dock.w = dock.tw; dock.vw = 0; }
    dock.el.style.width = px(dock.w);
    return mv;
  }

  function stepBody(c, h) {
    if (c.wait > 0) { c.wait -= h; return; }
    if (c.mode !== 'carry') { spr(c, 'rx', 'vrx', c.trx, c.k, c.z, h); spr(c, 'y', 'vy', c.ty, c.k, c.z, h); }
    spr(c, 'w', 'vw', c.tw, c.k, c.z, h); spr(c, 'h', 'vh', c.th, c.k, c.z, h);
  }
  function step(h) {
    for (const c of cards.values()) {
      if (!c.placed) continue;
      stepBody(c, h);
      spr(c, 'r', 'vr', c.tr, SP.tilt[0], SP.tilt[1], h);
      spr(c, 's', 'vs', c.ts, SP.pop[0], SP.pop[1], h);
      spr(c, 'o', 'vo', c.to, SP.fade[0], SP.fade[1], h);
    }
    if (pad.el) { stepBody(pad, h); spr(pad, 'o', 'vo', pad.to, SP.fade[0], SP.fade[1], h); }
    if (dock.on) { const sp = dock.tw >= dock.w ? SP.dockOut : SP.dockIn; spr(dock, 'w', 'vw', dock.tw, sp[0], sp[1], h); }
    for (const fn of steps) fn(h);
  }
  function render() {
    let busy = false;
    for (const c of cards.values()) if (c.placed && paint(c)) busy = true;
    if (paintPad()) busy = true;
    if (paintDock()) busy = true;
    painted++;
    return busy;
  }
  function done() {
    running = false;
    if (E.onRest) E.onRest();
  }
  function frame(now) {
    raf = 0;
    if (dead) return;
    const raw = now - last;
    last = now;
    // 对话列跟着工作区变宽要逐帧重排：真掉帧了（连着两帧超过 40ms）就一步到位，只让卡片接着滑
    if (dock.on && !near(dock.w, dock.tw)) { if (raw > 40 && ++dock.slow >= 2) { dock.w = dock.tw; dock.vw = 0; } else if (raw <= 40) dock.slow = 0; } else dock.slow = 0;
    const sim = Math.min(Math.max(raw, 1), 40) / 1000 / slow();
    const n = Math.max(1, Math.ceil(sim / (1 / 240)));
    for (let i = 0; i < n; i++) step(sim / n);
    for (const fn of frames) fn(now);
    const busy = render();
    if (busy || hold) kick();
    else done();
  }
  // 全部直接到位（后台页、减少动态效果、rAF 迟迟不来）
  function settle() {
    for (const c of cards.values()) {
      if (!c.placed) continue;
      c.wait = 0;
      if (c.mode !== 'carry') { c.rx = c.trx; c.y = c.ty; c.vrx = c.vy = 0; }
      c.w = c.tw; c.h = c.th; c.vw = c.vh = 0;
      c.r = c.tr; c.s = c.ts; c.o = c.to; c.vr = c.vs = c.vo = 0;
    }
    Object.assign(pad, { wait: 0, rx: pad.trx, y: pad.ty, w: pad.tw, h: pad.th, vrx: 0, vy: 0, vw: 0, vh: 0, o: pad.to, vo: 0 });
    dock.w = dock.tw; dock.vw = 0;
    render();
    if (hold) return;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    done();
  }
  function kick() {
    if (dead) return;
    if (instant() && !hold) { settle(); return; }
    if (!raf) {
      if (!running) { last = performance.now(); running = true; }
      raf = requestAnimationFrame(frame);
    }
    if (!watch) {
      const mark = painted;
      watch = setTimeout(() => {
        watch = 0;
        if (dead || !running) return;
        if (painted === mark && !hold) settle();   // 400ms 一帧都没画：页面被遮住了，别把卡片晾在半路
        else kick();
      }, 400);
    }
  }

  Object.assign(E, {
    SP,
    get: (id) => cards.get(id) || null,
    has: (id) => cards.has(id),
    idle: () => !running,
    dockW: () => (dock.on ? dock.tw : 0),
    // 工作区刚展开（第一张卡挂上来还不到 320ms）：这时挂上来的卡跟着整个工作区一起入场，不单独「长出来」
    fresh: () => performance.now() - born < 320,
    // 一张卡挂上来 / 卸掉
    add(id, el) {
      if (!cards.size) born = performance.now();
      const c = mk(el);
      c.body = el.querySelector(':scope > .wb-card-body');
      cards.set(id, c);
      return c;
    },
    remove(id, el) {
      const c = cards.get(id);
      if (!c || (el && c.el !== el)) return;
      clearTimeout(c.popT);
      cards.delete(id);
    },
    // 把矩形 { rx, y, w, h } 设成目标。mode：'spring'（默认）/ 'snap'（直接到位：手直接推着的、窗口大小变了）
    aim(id, r, opt = {}) {
      const c = cards.get(id);
      if (!c || !r) return;
      const was = c.busy || posBusy(c);
      c.trx = r.rx; c.ty = r.y; c.tw = r.w; c.th = r.h;
      if (!c.placed || opt.mode === 'snap' || instant()) {
        c.placed = true; c.wait = 0;
        if (c.mode !== 'carry') { c.rx = r.rx; c.y = r.y; c.vrx = c.vy = 0; }
        c.w = r.w; c.h = r.h; c.vw = c.vh = 0;
        if (c.mode !== 'carry') unpin(c);
        // 位置到位了，透明度 / 缩放可能还在半路：pop() 在卡片还没落座时把它压到透明，计时器那一帧又因为
        // 没落座被跳过——这里不接着跑的话，卡片会停在 opacity 0 直到下一次别的动画
        if (paint(c)) kick();
        if (opt.onRest) opt.onRest();
        return;
      }
      if (opt.sp) { c.k = opt.sp[0]; c.z = opt.sp[1]; }
      if (opt.wait && !was) c.wait = opt.wait;
      if (c.mode !== 'carry' && (!near(c.w, r.w, 0.5) || !near(c.h, r.h, 0.5) || c.pin)) pin(c, r.w, r.h);
      if (opt.onRest !== undefined) c.onRest = opt.onRest;
      c.busy = true;
      kick();
    },
    // 新开的卡：晚一拍、带一点回弹地长出来
    pop(id, delay = 70) {
      const c = cards.get(id);
      if (!c || instant()) return;
      c.o = 0; c.to = 0; c.s = 0.94; c.ts = 0.94; c.vo = c.vs = 0;
      if (c.placed) paint(c);
      clearTimeout(c.popT);
      c.popT = setTimeout(() => { c.to = 1; c.ts = 1; c.busy = true; kick(); }, delay * slow());
      c.busy = true;
    },
    // 拎起来：收成 w × h 的一小块，位置之后由 place() 每帧给
    carry(id, w, h) {
      const c = cards.get(id);
      if (!c) return;
      c.mode = 'carry'; c.wait = 0; c.onRest = null;
      pin(c, c.w, c.h);
      c.tw = w; c.th = h; c.k = SP.carry[0]; c.z = SP.carry[1];
      c.busy = true;
      kick();
    },
    place(id, rx, y, vrx, vy) {
      const c = cards.get(id);
      if (c) { c.rx = rx; c.y = y; c.vrx = vrx; c.vy = vy; }
    },
    tilt(id, deg) { const c = cards.get(id); if (c) c.tr = deg; },
    // 放下：带着手上的速度落进格子
    release(id, r, opt = {}) {
      const c = cards.get(id);
      if (!c) return;
      c.mode = 'rest'; c.tr = 0;
      if (opt.vrx != null) c.vrx = opt.vrx;
      if (opt.vy != null) c.vy = opt.vy;
      E.aim(id, r, { sp: opt.sp || SP.land, onRest: opt.onRest });
    },
    carrying: (id) => cards.get(id)?.mode === 'carry',
    // 落点垫
    padEl(el) { pad.el = el; if (el) paintPad(); },
    padAim(r, opt = {}) {
      pad.trx = r.rx; pad.ty = r.y; pad.tw = r.w; pad.th = r.h;
      if (opt.snap || instant()) Object.assign(pad, { rx: r.rx, y: r.y, w: r.w, h: r.h, vrx: 0, vy: 0, vw: 0, vh: 0 });
      pad.to = 1;
      kick();
    },
    padHide() { pad.to = 0; if (pad.el) kick(); },
    // 工作区自己的宽度（外壳自己管宽度时）。w = null：交还给样式表（放大铺满、宽度归宿主管）
    setDock(el, w, mode) {
      if (w == null) {
        if (dock.on && dock.el) dock.el.style.width = '';
        dock.on = false; dock.el = el || null;
        return;
      }
      dock.el = el; dock.tw = w;
      if (!dock.on || mode === 'snap' || instant()) { dock.on = true; dock.w = w; dock.vw = 0; el.style.width = px(w); return; }
      kick();
    },
    onStep(fn) { steps.add(fn); return () => steps.delete(fn); },
    onFrame(fn) { frames.add(fn); return () => frames.delete(fn); },
    // 拖动期间即使没东西在动也一直跑（「停够了才算」这类判断要按帧过）
    setHold(on) { hold = !!on; if (hold) kick(); },
    kick,
    settle,
    destroy() {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(watch);
      for (const c of cards.values()) clearTimeout(c.popT);
      cards.clear(); steps.clear(); frames.clear();
    },
  });
  return E;
}
