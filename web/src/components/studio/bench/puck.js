// 选中块（工具栏的纸面滑块）：从它此刻的样子滑到目标下面。先读当前样子、撤掉旧动画、把终值写进 style，
// 再从当前样子动画过去——不用 commitStyles（会把旧终值写回来，方案 §12.8 坑 2）。第一次摆放直接落位。
import { SPRING_SNAP, springEasing } from '../../../modules/studio/motion.js';

export function slidePuck(puck, target, box, { animate = true } = {}) {
  if (!puck || !target || !box) return;
  // 按排版位置量（offset*，不含 transform）：打开时各格还在错开升起的入场动画里（translateY），按屏幕矩形量会把滑块钉在半路，
  // 之后没有尺寸变化就一直低 6px、压进下面的托盘
  let x, y, w, h;
  if (target.offsetParent === box) { x = target.offsetLeft; y = target.offsetTop; w = target.offsetWidth; h = target.offsetHeight; }
  else { const br = box.getBoundingClientRect(), tr = target.getBoundingClientRect(); x = tr.left - br.left + box.scrollLeft; y = tr.top - br.top + box.scrollTop; w = tr.width; h = tr.height; }
  if (!w) return;
  const had = puck.dataset.on === '1';
  let from = null;
  if (had) {
    const run = puck.getAnimations().find((a) => a.playState === 'running');
    const cs = getComputedStyle(puck);
    from = run ? { transform: cs.transform, width: cs.width, height: cs.height }
      : { transform: `translate(${parseFloat(puck.dataset.x) || 0}px, ${parseFloat(puck.dataset.y) || 0}px)`, width: puck.style.width, height: puck.style.height };
  }
  puck.getAnimations().forEach((a) => a.cancel());
  const kf = { transform: `translate(${x}px, ${y}px)`, width: w + 'px', height: h + 'px' };
  Object.assign(puck.style, kf);
  puck.dataset.x = String(x); puck.dataset.y = String(y); puck.dataset.on = '1';
  if (!animate || !from) return;
  puck.animate([from, kf], { duration: SPRING_SNAP.ms + 120, easing: springEasing(SPRING_SNAP) });
}
