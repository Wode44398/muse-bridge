// 左缘返回：手指直接拨那一层的弹簧（1＝全在、0＝走了），松手继承速度，过四成或甩出去就返回。
// 用法：<section class="lk-lay" {...edgeBack({ spring: () => l.s, width: () => W, onback })}>…</section>，挂在那一层自己身上。
// 从左边 22px 内起手、先横着拖开才接管；竖着滑照样滚页面（浏览器接走时发 pointercancel），点按照样落到底下那一行
import { clamp } from './motion.svelte.js';
/** 手指挪过几像素才认得出是横是竖（滑块也用它） */
export const SLOP = 6;
const EDGE = 22;
// guard 回假这一次就不接（弹层开着、有没保存的更改，右滑没法停下来问）；onstart 在真的拖动了才叫，光点一下不算；onend(返回没有) 收尾
export function edgeBack({ spring, width, onback, onstart, onend, guard }) {
  let id = null, x0 = 0, y0 = 0, v0 = 1, moved = false;
  const end = (e, keep) => { if (e.pointerId !== id) return; id = null; if (!moved) return; const s = spring(), back = !keep && (s.v < .6 || s.vel < -1.2); s.release(back ? 0 : 1); onend?.(back); if (back) onback?.(); };
  return {
    onpointerdown(e) {
      if (id !== null || e.button > 0 || e.clientX - e.currentTarget.getBoundingClientRect().left > EDGE || e.target.closest?.('input, textarea, [role="slider"]') || guard?.(e) === false) return;
      id = e.pointerId; x0 = e.clientX; y0 = e.clientY; moved = false;
    },
    onpointermove(e) {
      if (e.pointerId !== id) return;
      if (!moved) {
        const dx = e.clientX - x0, dy = Math.abs(e.clientY - y0); if (Math.max(Math.abs(dx), dy) < SLOP) return;
        if (dx < dy) { id = null; return; }   // 往左、往上下的都不是返回
        // 从此刻的位置接着拨：推进来还差一点时起手，不会先跳到头
        const s = spring(); moved = true; x0 = e.clientX; v0 = s.v; s.at = undefined; e.currentTarget.setPointerCapture(e.pointerId); onstart?.();
      }
      spring().drag(clamp(v0 - (e.clientX - x0) / Math.max(1, width())), e.timeStamp);
    },
    onpointerup: (e) => end(e, false), onpointercancel: (e) => end(e, true),
  };
}

// 指着。use:hover={(on) => …}：进来报真，离开报假；元素在指针底下被移除时浏览器不发 pointerleave，这里补报一次假。
// 默认只认鼠标；{ on, touch: true } 连手指按住也算
export function hover(node, param) {
  let fn = null, touch = false, on = false;
  const set = (p) => { fn = typeof p === 'function' ? p : p?.on ?? null; touch = !!p?.touch; }, out = () => { if (on) { on = false; fn?.(false); } }, into = (e) => { if (fn && !on && (touch || e.pointerType === 'mouse')) { on = true; fn(true); } };
  set(param); node.addEventListener('pointerenter', into); node.addEventListener('pointerleave', out);
  return { update: set, destroy() { out(); node.removeEventListener('pointerenter', into); node.removeEventListener('pointerleave', out); } };
}

// 点外面收起的那一下只管收起：pointerdown 里拦得住按下，拦不住随后的 click，底下的开关会被拨动。在 pointerdown 里叫它，吞掉紧跟着的那一次
export function eatClick() {
  const eat = (e) => { e.stopPropagation(); e.preventDefault(); }, once = (e) => { eat(e); drop(); }, hold = (e) => e.preventDefault(), ENDS = ['pointerdown', 'pointercancel', 'keydown'];
  const drop = () => { removeEventListener('click', once, true); removeEventListener('mousedown', hold, true); for (const n of ENDS) removeEventListener(n, drop, true); };
  addEventListener('click', once, true); addEventListener('mousedown', hold, true); for (const n of ENDS) addEventListener(n, drop, true);
}
