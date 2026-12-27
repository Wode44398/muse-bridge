// 分页里的一块果冻玻璃：主页那套引擎要拿壁纸来画，分页里背后是网页自己，拿不到像素。
// 这里用通知卡那一种（../notice/slab.js：背景滤镜折射页面，边光、厚度、投影画在一张画布上），材质和主页的是同一套，
// 身体也是同一副弹簧（jelly/body.js）：在动、在变大时四边跟着弓起，按下会陷一点。
import { slab } from '../notice/slab.js';
import { env, meter } from '../notice/env.svelte.js';
import { jellyAttach, jellyStep } from '../collab/glass/jelly/path.js';

/** node：零尺寸、绝对定位的元素，形状以它的左上角为原点；事件由父元素接。o：{ give, flow, calm(), content(), wake() } */
export function pane(node, o) {
  const s = slab(node), it = { node, opts: { touch: 'parent', ...o } }, off = jellyAttach(it, () => o.wake?.());
  let alpha = '';
  return {
    /** w × h：最大会长到多大；r、ref：停稳时的圆角与高 */
    fit(w, h, r, ref) { s.fit(Math.ceil(w), Math.ceil(h), r, Math.round(ref)); },
    /** g：此刻的 { x, y, w, h, r }（相对 node）；org：node 在视口里的位置；driving：正有人推着它。返回身体还在不在晃 */
    draw(g, { dark, org, dt, driving, a = 1, lift = 1 }) {
      s.look({ dark, native: false, still: null, plain: env.plain });
      const more = jellyStep(it, { vx: org.x + g.x, vy: org.y + g.y, w: g.w, h: g.h, kx: 1, ky: 1 }, dt, driving);
      s.draw({ sh: it.jel.shape(g), r: g.r, lift });
      const v = a.toFixed(3);
      if (v !== alpha) { alpha = v; for (const c of node.children) c.style.opacity = v; }   // 写在每一层自己身上：外层带不透明度的话滤镜采不到页面
      if (driving) meter(dt);
      return more;
    },
    destroy() { off(); s.destroy(); },
  };
}
