// 一块会动的玻璃的身体：四条边各一根弹簧（位置和尺寸只有这一套量），形变用主页果冻玻璃的 jellyBody。
// 水珠、胶囊、卡片、叠在后面的卡边，都是这四条边在不同位置的样子。
import { Spring, reduced } from '../../lib/palette/drive.js';
import { jellyBody } from '../collab/glass/jelly/body.js';

export const EDGES = ['l', 'r', 't', 'b'];
export const spring = (x, k, z, eps = 0.003) => { const s = new Spring(x, k, z); s.eps = eps; return s; };

/** extra：另外要一起推的弹簧（{ 名字: spring(…) }），挂在返回值上 */
export function blob(extra = {}) {
  const o = {
    l: spring(0, 260, 0.8, 0.05), r: spring(0, 260, 0.8, 0.05), t: spring(0, 300, 0.76, 0.05), b: spring(0, 300, 0.76, 0.05), ...extra,
    j: jellyBody(1), age: 0, q: [], drag: { x: 0, t: 0, b: 0 },
    go(to, k, z) { for (const e of EDGES) if (to[e] != null) { o[e].set(k, z); o[e].to = to[e]; } },
    snap(to) { for (const e of EDGES) if (to[e] != null) o[e].snap(to[e]); },
    /** 按这块自己的时间排后面几步（和弹簧同一只表，掉帧、慢放都不会错开） */
    after(t, fn) { if (reduced()) fn(); else o.q.push({ t: o.age + t, fn }); },
    /** 推一下：给形变加速度 */
    kick(dv) { const v = { ...o.j.v }; for (const k in dv) v[k] += dv[k]; o.j.adopt({ s: { ...o.j.s }, v }); },
    /** 手拖着的那段并进弹簧里 */
    settleDrag() { o.l.x += o.drag.x; o.r.x += o.drag.x; o.t.x += o.drag.t; o.b.x += o.drag.b; o.drag = { x: 0, t: 0, b: 0 }; },
    rect() { return { l: o.l.x + o.drag.x, r: o.r.x + o.drag.x, t: o.t.x + o.drag.t, b: o.b.x + o.drag.b }; },
    /** 推 dt 秒；more：另外几根弹簧。返回还在不在动 */
    step(dt, gain = 1, more = []) {
      let busy = false;
      o.age += dt;
      for (const e of o.q.filter((x) => x.t <= o.age)) { o.q.splice(o.q.indexOf(e), 1); e.fn(); }
      for (const s of [...EDGES.map((e) => o[e]), ...Object.keys(extra).map((k) => o[k]), ...more]) { s.step(dt); if (!s.idle) busy = true; }
      if (!reduced()) { o.j.feel(o.rect(), dt, gain); if (o.j.step(dt)) busy = true; }
      return busy || o.q.length > 0;
    },
    shape() { const q = o.rect(); return o.j.shape({ x: q.l, y: q.t, w: Math.max(8, q.r - q.l), h: Math.max(8, q.b - q.t) }); },
  };
  return o;
}

/** 一个 rAF 循环：step(dt) 返回还要不要下一帧 */
export function loop(step) {
  let raf = 0, last = 0;
  const frame = (t) => {
    raf = 0;
    let dt = (t - last) / 1000; last = t;
    if (!(dt > 0) || dt > 0.25) dt = 1 / 60;          // 标签页挂起过：按一帧算
    if (step(Math.min(dt, 0.064))) raf ||= requestAnimationFrame(frame);
  };
  return {
    wake() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } },
    stop() { cancelAnimationFrame(raf); raf = 0; },
  };
}
