// 面板的唯一驱动：一个 rAF 循环推所有会动的东西（开合、高度、选中底、范围滑块、条目进场、回执）。
// 面板上没有任何 CSS 过渡或关键帧去动 transform / opacity / 尺寸——那些走合成线程，主线程一忙就和这里撕开。
//   · 弹簧按固定小步（1/240 s）积分：帧间隔忽长忽短时轨迹不变。
//   · 起点记「触发的那一刻」（performance.now()），不是第一次回调：卡顿时新起的动画不会整体晚一拍。
//   · 全部停稳后循环自己停；系统开了「减少动态效果」时一步到位。
const STEP = 1 / 240;

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeOut = (t) => 1 - (1 - t) ** 3;
export const easeIn = (t) => t * t * t;
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** 0→1 的一段：t 落在 [a, b] 里时从 0 走到 1 */
export const span = (t, a, b) => clamp((t - a) / (b - a));

let reducedMotion = false;
try { reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* 没有 matchMedia */ }
export const reduced = () => reducedMotion;

export class Spring {
  constructor(x = 0, k = 300, zeta = 1) { this.x = x; this.v = 0; this.to = x; this.set(k, zeta); }
  set(k, zeta) { this.k = k; this.c = 2 * zeta * Math.sqrt(k); return this; }
  snap(x) { this.x = this.to = x; this.v = 0; }
  get idle() { return Math.abs(this.x - this.to) < (this.eps || 0.01) && Math.abs(this.v) < (this.eps || 0.01) * 10; }
  step(dt) {
    if (reducedMotion) { this.x = this.to; this.v = 0; return; }
    for (let left = dt; left > 1e-9; left -= STEP) {
      const h = Math.min(STEP, left);
      this.v += (-this.k * (this.x - this.to) - this.c * this.v) * h;
      this.x += this.v * h;
    }
    if (this.idle) { this.x = this.to; this.v = 0; }
  }
}

/** 定时长的一段（0→1），用于退场、条目进场这类不需要物理的 */
export class Tween {
  constructor() { this.t0 = 0; this.dur = 0; this.p = 1; this.live = false; }
  start(dur, now = performance.now()) { this.t0 = now; this.dur = dur; this.p = reducedMotion || dur <= 0 ? 1 : 0; this.live = this.p < 1; }
  at(now) { if (!this.live) return this.p; this.p = clamp((now - this.t0) / this.dur); if (this.p >= 1) this.live = false; return this.p; }
  end() { this.p = 1; this.live = false; }
}

/** keep()：没有弹簧在动也接着跑（手指还按着）；next：排下一帧（回取消函数），不给就是 requestAnimationFrame——
 *  手机 WebView 不出帧的那段时间要有定时器顶上，见 components/collab/glass/frame.js */
export function createDrive(render, { onStart, onStop, keep, next } = {}) {
  const springs = new Set(), tweens = new Set();
  const ask = next || ((f) => { const id = requestAnimationFrame(f); return () => cancelAnimationFrame(id); });
  let raf = null, last = 0, hold = 0;
  function frame(at) {
    raf = null;
    const t = at ?? performance.now();
    let dt = (t - last) / 1000;
    if (!(dt > 0) || dt > 0.25) dt = 1 / 60;       // 起点离谱（标签页挂起过）时按一帧算
    dt = Math.min(dt, 0.064);
    last = t;
    let alive = false;
    for (const s of springs) { s.step(dt); if (!s.idle) alive = true; }
    for (const w of tweens) { w.at(t); if (w.live) alive = true; }
    render(t);
    if (alive || hold > 0 || keep?.()) { if (hold > 0) hold -= 1; raf ??= ask(frame); }
    else if (!raf) onStop?.();
  }
  return {
    spring(x, k, zeta, eps) { const s = new Spring(x, k, zeta); if (eps) s.eps = eps; springs.add(s); return s; },
    tween() { const w = new Tween(); tweens.add(w); return w; },
    drop(w) { tweens.delete(w); springs.delete(w); },
    /** 有东西要动了：记下此刻、叫醒循环。extra = 停稳后再多画几帧（等布局、等贴图） */
    wake(extra = 0) {
      hold = Math.max(hold, extra);
      if (raf) return;
      onStart?.();
      last = performance.now();
      raf = ask(frame);
    },
    /** 立刻按当前值画一遍（不推进时间）：复位、准备步骤用 */
    flush() { render(performance.now()); },
    get busy() { return !!raf; },
    stop() { if (raf) { raf(); raf = null; onStop?.(); } },
  };
}
