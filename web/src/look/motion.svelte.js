// 响应式弹簧。积分用 lib/motion.js 的 springStep，和全站同一份；这里多的是：值能直接写进模板、随时改目标都从当前的
// 位置和速度接着走、全页共用一个 rAF（同一帧里大家读同一个时间，图和字不会错开）。
import { DUR, SPRING, reduced, springStep } from '../lib/motion.js';

const live = new Set();
let raf = 0, last = -1;
function tick(now) {
  const dt = last < 0 ? 1 / 60 : Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const s of [...live]) if (!s.step(dt)) live.delete(s);
  raf = live.size ? requestAnimationFrame(tick) : 0;
  if (!raf) last = -1;
}
/** 把一个会 step(dt) 的东西放进这一个循环；step 回假就停 */
export function wake(s) { live.add(s); if (!raf) { last = -1; raf = requestAnimationFrame(tick); } }
export const rest = (s) => live.delete(s);

export class Spring {
  v = $state(0);
  constructor(v = 0, o = SPRING.crisp) { this.v = v; this.to = v; this.vel = 0; this.wait = 0; this.o = o; this.eps = o.eps ?? 0.0006; this.s = { x: v, v: 0 }; }
  /** 改目标。delay 毫秒；o 换一组参数 */
  set(to, { delay = 0, vel, o } = {}) {
    if (o) this.o = o;
    if (vel !== undefined) this.vel = vel;
    this.to = to; this.wait = delay / 1000;
    if (reduced()) { this.jump(to); return; }
    if (Math.abs(to - this.v) < this.eps && Math.abs(this.vel) < this.eps) { this.v = to; return; }
    wake(this);
  }
  jump(v) { rest(this); this.v = this.to = v; this.vel = 0; this.wait = 0; this.at = undefined; }
  /** 跟手：直接写位置，同时记速度，松手时 release() 续着走 */
  drag(v, now) {
    rest(this);
    const dt = Math.max(1, now - (this.at ?? now)) / 1000;
    this.vel = this.at === undefined ? 0 : this.vel * 0.4 + ((v - this.v) / dt) * 0.6;
    this.v = v; this.at = now;
  }
  release(to) { this.at = undefined; this.set(to); }
  step(dt) {
    if (this.wait > 0) { this.wait -= dt; if (this.wait > 0) return true; dt = -this.wait; }
    const s = this.s; s.x = this.v; s.v = this.vel;
    if (dt > 1e-9) springStep(s, this.to, this.o, dt);
    if (Math.abs(s.x - this.to) < this.eps && Math.abs(s.v) < this.eps * 20) { this.v = this.to; this.vel = 0; return false; }
    this.v = s.x; this.vel = s.v; return true;
  }
}
export { SPRING, DUR, reduced };

// 滚到某处。不用浏览器自带的平滑滚动：它走合成线程，会和同时展开的子页错开。途中换目标从当前速度接着走，用户一碰就停。
const rolling = new WeakMap(), ROLL = { stiffness: 190, damping: 27.6 }, TOUCH = ['wheel', 'pointerdown', 'touchstart'];
export function glide(el, to) {
  to = Math.max(0, to);   // 不按此刻的内容高度封顶：展开的确认、子页还在长高，封了就滚不到底
  if (reduced()) { el.scrollTop = to; return; }
  const was = rolling.get(el);
  if (was) { was.to = to; return; }
  const g = { x: el.scrollTop, v: 0, to, step(dt) {
    springStep(g, g.to, ROLL, dt);
    const done = Math.abs(g.x - g.to) < .4 && Math.abs(g.v) < 8;
    el.scrollTop = done ? g.to : g.x;
    if (done) stop();
    return !done;
  } };
  const stop = () => { rolling.delete(el); rest(g); for (const e of TOUCH) el.removeEventListener(e, stop); };
  for (const e of TOUCH) el.addEventListener(e, stop, { passive: true });
  rolling.set(el, g); wake(g);
}

// ── 弹簧只有这些（刚度 / 阻尼）。写新动效先看有没有同样用处的，不要再加新的一组 ──
export const SOFT = { stiffness: 170, damping: 25 };                 // 镜头推近、整座桥换跨度
export const AWAY = { stiffness: 230, damping: 30 };                 // 镜头收回：一帧走的距离不超过一道拱的线宽
export const WATER = { stiffness: 120, damping: 15 };                // 水纹沉下去：到位后轻轻荡一次
export const LAY = { stiffness: 62, damping: 15, eps: .002 };        // 码石头：从拱脚往拱顶，末尾慢下来
export const INK = { stiffness: 90, damping: 18, eps: .002 };        // 墨灌进空心的券；换线路时从此设备跑到服务器
export const UNFOLD = { stiffness: 74, damping: 13.5, eps: .0008 };  // 开扇：甩开，末尾轻轻过一点再回来
export const DROP = { stiffness: 620, damping: 27 };                 // 石头落位：快，落地弹一下
export const NOW = { stiffness: 130, damping: 21 };                  // 松开回看，墨跑回此刻；桥放大到「其他」那一段
export const ZOOM = { stiffness: 90, damping: 19, eps: .0004 };      // 时间换档：按倍数匀速缩放
export const HOLD = { stiffness: 900, damping: 60, eps: .0008 };     // 贴着手指走：回看的游标
export const FOLLOW = { stiffness: 300, damping: 34, eps: .0004 };   // 手指下的那一处：滑桥时放大的位置
export const WALK = { stiffness: 34, damping: 11.5 };                // 游标第一次自己走一趟
export const PUSH = { stiffness: 260, damping: 32 };                 // 手机推入一页
export const PULL = { stiffness: 340, damping: 38 };                 // 返回上一页；保存条、返回钮的升落
export const POP = { stiffness: 380, damping: 36 };                  // 弹层
export const MENU = { stiffness: 420, damping: 36 };                 // 行内下拉、目录
export const SHAPE = { stiffness: 330, damping: 31 };                // 按钮改宽、张开
export const SNAP = { stiffness: 620, damping: 48 };                 // 按钮收起、换字
export const TEXT = { stiffness: 230, damping: 30 };                 // 文字进场（晚 140 ms，上移 7）
export const GONE = { stiffness: 1500, damping: 78 };                // 文字退场：先走
export const lerp = (a, b, k) => a + (b - a) * k;
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
// 读数到终值附近就停住，不跟着水面那一下回荡来回跳；sp.up 记这一次是往上还是往下
export const settled = (sp, live = true) => (!live || Math.abs(sp.v - sp.to) < .012 ? sp.to : sp.up ? Math.min(sp.v, sp.to) : Math.max(sp.v, sp.to));
