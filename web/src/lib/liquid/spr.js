// 阻尼弹簧（质量 1）：k 刚度，z 阻尼比（1＝临界，<1 会过冲回弹）。按 1/240 秒细分积分：帧率高低、慢放逐帧都是同一条轨迹。
// 任何时刻改目标（to）都从当前位置和速度接着走——中途掉头不跳、不重来。
// 和 core.js 的 Spring 分开：那边是 Kyant0 的 (dampingRatio, stiffness) 原参数且按帧步进，液态皮肤这边要的是可叠冲量（kick）、可换参数的轻量件。
export class Spr {
  constructor(x = 0, k = 300, z = 1, eps = .01) { this.x = x; this.t = x; this.v = 0; this.k = k; this.z = z; this.eps = eps; }
  set(k, z) { this.k = k; this.z = z; return this; }
  to(t) { this.t = t; return this; }
  jump(x) { this.x = this.t = x; this.v = 0; return this; }
  kick(v) { this.v += v; return this; }
  step(dt) {
    if (this.idle) { this.x = this.t; this.v = 0; return; }
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n, w = Math.sqrt(this.k);
    for (let i = 0; i < n; i++) { this.v += (this.k * (this.t - this.x) - 2 * this.z * w * this.v) * h; this.x += this.v * h; }
  }
  get idle() { return Math.abs(this.x - this.t) < this.eps && Math.abs(this.v) < this.eps * 40; }
}
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
