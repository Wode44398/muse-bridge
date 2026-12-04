// 鼠标在他身边做了什么：凑近、移到他身上、从侧面撞他、从上面敲他、绕着他转圈、在他身上来回蹭、悬在头顶逗他、停在他旁边。
// 纯逻辑：把指针位置一次次喂进来，吐出发生了什么；不碰 DOM，也不管他该怎么反应（那是引擎的事）。
// 单测：node --test web/src/lib/clawdPet/hover.test.js
const TAU = Math.PI * 2;
const wrap = (a) => (a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a);
const FAST = 0.9;           // 多快算「撞」（像素 / 毫秒）：平常把鼠标移过去大约 0.3–0.6，要甩一下才到

export class Hover {
  constructor() { this.nearAt = this.orbitAt = this.besideAt = -1e9; this.reset(); }
  // 鼠标离开页面：忘掉位置（冷却时间留着）
  reset() { this.p = null; this.t = 0; this.inside = false; this.far = true; this.acc = 0; this.accT0 = 0; this.ang = null; this.dir = 0; this.sx = 0; this.revs = []; this.still = null; this.stillAt = 0; this.teases = 0; }

  /**
   * 指针动了。p = { x, y }；b = 他：{ x 身体中线, y 脚底, u 一格几像素 }（和 p 同一个坐标系）；now 毫秒。
   * 回这一下发生的事（多半是空数组）：
   *   { type: 'enter' } / { type: 'leave' }   移到他身上 / 移开
   *   { type: 'near' }                        从远处凑到跟前
   *   { type: 'bump', dir }                   从侧面快速撞上来，dir = 他被往哪边推（1 右，-1 左）
   *   { type: 'bonk' }                        从上面快速敲下来
   *   { type: 'orbit', dir }                  绕着他转了差不多两圈
   *   { type: 'rub' }                         在他身上来回蹭（每多蹭一个来回再报一次）
   */
  move(p, b, now) {
    const out = [], u = b.u, L = b.x - 12 * u, R = b.x + 12 * u, T = b.y - 16 * u, B = b.y + 2;
    const q = this.p, dt = q ? now - this.t : 1e9, fresh = dt > 0 && dt < 140;
    const vx = fresh ? (p.x - q.x) / dt : 0, vy = fresh ? (p.y - q.y) / dt : 0;
    const inside = p.x >= L && p.x <= R && p.y >= T && p.y <= B;
    if (inside !== this.inside) {
      this.inside = inside;
      out.push({ type: inside ? 'enter' : 'leave' });
      if (!inside) { this.revs.length = 0; this.dir = 0; }
      else if (fresh) {
        if (q.y >= T - 4 && q.x < L && vx > FAST) out.push({ type: 'bump', dir: 1 });
        else if (q.y >= T - 4 && q.x > R && vx < -FAST) out.push({ type: 'bump', dir: -1 });
        else if (q.y < T && vy > FAST) out.push({ type: 'bonk' });
      }
    } else if (!inside && fresh && ((q.x < L && p.x > R) || (q.x > R && p.x < L))) {
      // 太快了，两次采样之间直接从这边跨到了那边：穿过身子的话照样算撞
      const y = q.y + ((b.x - q.x) / (p.x - q.x)) * (p.y - q.y);
      if (y >= T && y <= B) out.push({ type: 'bump', dir: p.x > q.x ? 1 : -1 });
    }

    const dx = p.x - b.x, dy = p.y - (b.y - 8 * u), d = Math.hypot(dx, dy);
    if (d > 60 * u) this.far = true;
    else if (this.far && d < 36 * u) { this.far = false; if (now - this.nearAt > 8000) { this.nearAt = now; out.push({ type: 'near' }); } }

    // 绕圈：在他周围一圈里，朝同一个方向一直转
    if (fresh && d > 13 * u && d < 80 * u) {
      const a = Math.atan2(dy, dx);
      if (this.ang != null) {
        const da = wrap(a - this.ang);
        if (this.acc && Math.sign(da) !== Math.sign(this.acc) && Math.abs(da) > 0.08) this.acc = 0;   // 掉头了：重新数
        if (!this.acc) this.accT0 = now;
        this.acc += da;
        if (now - this.accT0 > 4500) this.acc = 0;
        else if (Math.abs(this.acc) >= TAU * 1.75 && now - this.orbitAt > 6000) { out.push({ type: 'orbit', dir: Math.sign(this.acc) }); this.orbitAt = now; this.acc = 0; }
      }
      this.ang = a;
    } else { this.acc = 0; this.ang = null; }

    // 在他身上来回蹭：1.2 秒里掉头三次（每一趟至少 6 像素）
    if (inside && q) {
      const dir = Math.sign(p.x - q.x);
      if (dir && dir !== this.dir) { if (this.dir && Math.abs(q.x - this.sx) >= 6) this.revs.push(now); this.dir = dir; this.sx = q.x; }
      this.revs = this.revs.filter((t) => now - t < 1200);
      if (this.revs.length >= 3) { out.push({ type: 'rub' }); this.revs.shift(); }
    }

    if (!this.still || Math.hypot(p.x - this.still.x, p.y - this.still.y) > 4) { this.still = { x: p.x, y: p.y }; this.stillAt = now; this.teases = 0; }
    this.p = { x: p.x, y: p.y }; this.t = now;
    return out;
  }

  /**
   * 指针停着不动时隔一阵来问一次。回 null 或者：
   *   { type: 'tease', n, h }   悬在他头顶上方不动（h = 离头顶多少像素）。第 n 次；同一个位置最多报三次
   *   { type: 'beside', x }     停在他站的那条线上、离他有点距离的地方好一会儿
   */
  rest(b, now) {
    const p = this.p; if (!p) return null;
    const u = b.u, held = now - this.stillAt, gap = b.y - 16 * u - p.y, dx = p.x - b.x;
    if (Math.abs(dx) < 16 * u && gap > 5 * u && gap < 55 * u) {
      if (this.teases < 3 && held > 900 + this.teases * 1700) { this.teases++; return { type: 'tease', n: this.teases, h: gap }; }
      return null;
    }
    if (p.y > b.y - 14 * u && p.y < b.y + 8 * u && Math.abs(dx) > 20 * u && Math.abs(dx) < 150 * u && held > 3200 && now - this.besideAt > 20000) { this.besideAt = now; return { type: 'beside', x: p.x }; }
    return null;
  }
}
