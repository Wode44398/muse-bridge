// 桌宠的精灵：把素材包（visuals/modules/clawd-sprites.js）里的片段解成逐帧的格子，画到画布上。
import { clamp } from './util.js';

export class Sprites {
  constructor(pack) {
    this.pack = pack; this.cache = new Map(); this.lifts = new Map(); this.exts = new Map();
    let l = 0, u = 0, d = 0;
    for (const c of Object.values(pack.clips)) { l = Math.max(l, c.ax, c.w - c.ax); u = Math.max(u, c.ay); d = Math.max(d, c.h - c.ay); }
    this.ext = { l: l + 1, u: u + 3, d };              // 画布要留的余量（格）：左右对称，方便镜像
    this.gaze = {}; for (const g of pack.gaze) this.gaze[g.dx + ',' + g.dy] = g.f;
  }
  clip(name) { const c = this.pack.clips[name]; if (!c) throw new Error('no such clip: ' + name); return c; }
  frames(name) {
    let fr = this.cache.get(name);
    if (fr) return fr;
    const c = this.clip(name), n = c.w * c.h, dec = (ch) => (ch === 46 ? 255 : ch <= 57 ? ch - 48 : ch - 87);
    let cur = new Uint8Array(n);
    for (let i = 0; i < n; i++) cur[i] = dec(c.base.charCodeAt(i));
    fr = [cur];
    for (const d of c.d) {
      if (d) { cur = cur.slice(); for (const tok of d.split(',')) { const k = tok.length - 1; cur[parseInt(tok.slice(0, k), 36)] = dec(tok.charCodeAt(k)); } }
      fr.push(cur);
    }
    this.cache.set(name, fr);
    return fr;
  }
  // 这一帧里他离地多少格（跳起来的帧是画在半空的；自己控制轨迹时要把这段抵掉）
  lift(name, f) {
    const key = name + ':' + f; let v = this.lifts.get(key);
    if (v !== undefined) return v;
    const c = this.clip(name), fr = this.frames(name)[f]; let low = -1;
    for (let i = fr.length - 1; i >= 0; i--) if (fr[i] !== 255) { low = Math.floor(i / c.w); break; }
    v = low < 0 ? 0 : Math.max(0, c.ay - 1 - low);
    this.lifts.set(key, v); return v;
  }
  // 这一帧画出来占的格子范围，相对落脚点：{ l, r, t, b }（r、b 不含）
  extent(name, f) {
    const key = name + ':' + f; let e = this.exts.get(key);
    if (e) return e;
    const c = this.clip(name), fr = this.frames(name)[f]; let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    for (let i = 0; i < fr.length; i++) if (fr[i] !== 255) { const x = (i % c.w) - c.ax, y = Math.floor(i / c.w) - c.ay; l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); b = Math.max(b, y + 1); }
    e = { l, r, t, b }; this.exts.set(key, e); return e;
  }
  // 从一帧里抠出一件道具：他身上那三种颜色不要，只要 rows（相对落脚点的行，含两头）里的。
  // 回 { x0, y0, w, h, px }：x0, y0 = 道具左上角相对落脚点的格；px = [[x, y, 颜色]]（相对道具左上角）
  prop(name, f, rows) {
    const c = this.clip(name), fr = this.frames(name)[f], got = []; let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    for (let i = 0; i < fr.length; i++) {
      const v = fr[i], x = (i % c.w) - c.ax, y = Math.floor(i / c.w) - c.ay;
      if (v === 255 || v < 3 || y < rows[0] || y > rows[1]) continue;
      got.push([x, y, c.pal[v]]); l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); b = Math.max(b, y + 1);
    }
    return { x0: l, y0: t, w: r - l, h: b - t, px: got.map(([x, y, col]) => [x - l, y - t, col]) };
  }
  // 画一帧。ox, oy = 落脚点在画布里的像素；s = 每格几个像素（整数）
  // o.sq：像素画的挤压和拉伸——正数 = 压扁几格（从身子中段抽掉几行，上半身跟着落下来），负数 = 踮脚几格（腿多画几行，整个人被顶上去）
  draw(ctx, name, f, ox, oy, s, o) {
    const c = this.clip(name), fr = this.frames(name)[f], w = c.w, pal = c.pal, flip = o && o.flip, dy = (o && o.dy) || 0, sq = (o && o.sq) || 0;
    const cut = c.ay - 6, leg = c.ay - 2;              // 抽掉的是眼睛和手下面、腿上面那几行；多画的是腿上的一行
    const row = (y, at) => {
      const Y = oy + (at - c.ay + dy) * s; let x = 0;
      while (x < w) {
        const v = fr[y * w + x];
        if (v === 255) { x++; continue; }
        let e = x + 1; while (e < w && fr[y * w + e] === v) e++;
        ctx.fillStyle = pal[v];
        ctx.fillRect(flip ? ox + (c.ax - e) * s : ox + (x - c.ax) * s, Y, (e - x) * s, s);
        x = e;
      }
    };
    for (let y = 0; y < c.h; y++) {
      if (sq > 0) { if (y > cut - sq && y <= cut) continue; row(y, y <= cut - sq ? y + sq : y); }
      else if (sq < 0) { row(y, y <= leg ? y + sq : y); if (y === leg) for (let k = 1; k <= -sq; k++) row(y, y + sq + k); }
      else row(y, y);
    }
  }
  // 小图：34 格宽的取景框，尽量对准这一帧的动作；所有小图里他一样大、脚踩同一条线
  thumb(name, f, s) {
    const c = this.clip(name), fr = this.frames(name)[f], VW = 34, VH = 30;
    let x0 = c.w, x1 = 0, top = c.ay;
    for (let i = 0; i < fr.length; i++) if (fr[i] !== 255) { const x = i % c.w, y = Math.floor(i / c.w); if (y >= c.ay - VH) { if (x < x0) x0 = x; if (x + 1 > x1) x1 = x + 1; if (y < top) top = y; } }
    let cx = (x0 + x1) / 2;                                               // 动作的水平中心
    cx = clamp(Math.round(cx), c.ax + 9 - VW / 2, c.ax - 9 + VW / 2);     // 但身体得留在框里（最多切掉远侧三格）
    const under = c.h - c.ay, rows = clamp(c.ay - top + 1, 19, VH) + under;      // 头顶没东西就不留白：最矮 19 行，最高 30 行
    const cv = document.createElement('canvas'); cv.width = VW * s; cv.height = rows * s;
    this.draw(cv.getContext('2d'), name, f, (VW / 2 - cx + c.ax) * s, (rows - under) * s, s);
    return cv;
  }
}
