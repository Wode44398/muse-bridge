// 桌宠身边冒出来的小东西：心、星星、感叹号、问号、汗、音符、灰尘、生气的记号。
// 和他一样是像素画：按拍子走（每秒 12 拍），位置落在格子上；画在他自己那块画布上，所以跟着他走。
// 坐标单位是格，原点在他脚底正中，y 往上是负的（头顶大约在 -16）。
import { rnd } from './util.js';

const rows = (s) => s.split('/');
// f = 一帧一帧的点阵（'1' 上色）；every = 几拍换一帧；loop = 循环播（否则停在最后一帧）
const SHAPES = {
  heart: { c: '#e94544', f: [rows('.1.1./11111/11111/.111./..1..')] },
  heartS: { c: '#e94544', f: [rows('1.1/111/.1.')] },
  star: { c: '#f1c877', every: 2, loop: true, f: [rows('.1./111/.1.'), rows('..1../..1../11111/..1../..1..'), rows('.1./111/.1.'), rows('1')] },
  bang: { c: '#f1c877', f: [rows('11/11/11/11/../11')] },
  ask: { c: '#f1c877', f: [rows('.11./1..1/..1./.1../..../.1..')] },
  sweat: { c: '#8fc1ea', f: [rows('.1./.1./111/111/.1.')] },
  note: { c: '#a9a498', f: [rows('.111/.1.1/.1../11../11..')] },
  dust: { c: '#a9a498', every: 2, f: [rows('11/11'), rows('.1./1.1/.1.'), rows('1.1/.../1.1')] },
  anger: { c: '#e94544', every: 3, loop: true, f: [rows('.1.1./11.11/...../11.11/.1.1.'), rows('1.1/.../1.1')] },
};
const MAX = 24;

export class Fx {
  constructor() { this.list = []; this.ver = 0; }      // ver：画面变没变（引擎据此决定要不要重画）
  get live() { return this.list.length > 0; }
  get orbiting() { return this.list.some((q) => q.orbit); }
  // q：{ x, y, vx, vy, g 每拍往下加多少速度, damp 每拍速度剩几成, life 活几拍 }，或者 orbit：绕着头顶转
  add(k, q) { if (this.list.length < MAX) { this.list.push({ k, x: 0, y: 0, vx: 0, vy: 0, g: 0, damp: 1, life: 10, age: 0, ...q }); this.ver++; } }
  clear() { if (this.list.length) { this.list.length = 0; this.ver++; } }
  tick() {
    if (!this.list.length) return;
    for (const q of this.list) {
      q.age++;
      if (q.orbit) { const o = q.orbit; o.a += o.w; q.x = o.cx + Math.cos(o.a) * o.r; q.y = o.cy + Math.sin(o.a) * o.r * 0.28; }
      else { q.x += q.vx; q.y += q.vy; q.vy = (q.vy + q.g) * q.damp; q.vx *= q.damp; }
    }
    this.list = this.list.filter((q) => q.age < q.life);
    this.ver++;
  }
  // ox, oy = 他脚底正中在画布里的像素；s = 一格几个像素
  draw(ctx, ox, oy, s) {
    for (const q of this.list) {
      const sh = SHAPES[q.k], i = Math.floor(q.age / (sh.every || 1)), bm = sh.f[sh.loop ? i % sh.f.length : Math.min(i, sh.f.length - 1)];
      const x0 = Math.round(q.x) - (bm[0].length >> 1), y0 = Math.round(q.y) - (bm.length >> 1);
      ctx.fillStyle = sh.c;
      for (let y = 0; y < bm.length; y++) for (let x = 0; x < bm[y].length; x++) if (bm[y][x] === '1') ctx.fillRect(ox + (x0 + x) * s, oy + (y0 + y) * s, s, s);
    }
  }

  /* ---- 常用的几样 ---- */
  hearts(n = 1, big = false) { for (let i = 0; i < n; i++) this.add(big || Math.random() < 0.35 ? 'heart' : 'heartS', { x: rnd(-7, 7), y: -18 - i * 2, vx: rnd(-0.25, 0.25), vy: -0.7, life: 11 + i }); }
  stars(ticks = 24, n = 3) { if (this.orbiting) return; for (let i = 0; i < n; i++) this.add('star', { life: ticks, orbit: { cx: 0, cy: -18, r: 10, w: 0.55, a: (i * Math.PI * 2) / n } }); }   // 头顶转圈的星星（晕）
  spark(side = 1) { for (let i = 0; i < 3; i++) this.add('star', { x: side * 11, y: -9, vx: -side * rnd(0.4, 1.2), vy: rnd(-1.2, -0.2), g: 0.18, life: 6 }); }   // 撞了一下：side 那一侧迸出几点
  bang() { this.add('bang', { y: -20, vy: -1.6, damp: 0.5, life: 9 }); }
  ask() { this.add('ask', { x: 1, y: -20, vy: -1.6, damp: 0.5, life: 12 }); }
  sweat(side = 1) { this.add('sweat', { x: side * 10, y: -15, vx: side * 0.6, vy: -0.5, g: 0.22, life: 7 }); }
  notes(n = 1) { for (let i = 0; i < n; i++) this.add('note', { x: rnd(-9, 9), y: -18 - i * 3, vx: rnd(-0.3, 0.3), vy: -0.6, life: 10 }); }
  dust() { for (const side of [-1, 1]) this.add('dust', { x: side * 10, y: -1, vx: side * 1.1, vy: -0.25, damp: 0.7, life: 6 }); }   // 落地时脚边的两团灰
  anger() { this.add('anger', { x: 9, y: -18, life: 12 }); }
}
