// 工作空间（手机 FilesPanel）里的玻璃钮：贴图（wsGlass.css 的 .wg*）+ Kyant 按压手感（lib/liquid/press.js），
// 并照 ios27/GlassButton 那样把「渐隐 / 撞一下 / 融进去」登记给液滴菜单（ios27/MorphMenu）：
//   菜单从这枚钮长出来时它淡出、收回来时被撞一下；旁边的菜单扫到它时，玻璃交给液滴、符号跟着流进去，收起时滴回来。
// 用法：<button class="wg wg-o" use:glassBtn>。玻璃（::before）与符号分开淡靠 --gb-ga / --gb-ia 两个变量（见 wsGlass.css）。
import { triggers } from '../../../lib/liquid/core.js';
import { liquidPress, pressOf } from '../../../lib/liquid/press.js';

export function glassBtn(node, opt) {
  const lp = liquidPress(node, opt);
  triggers.set(node, {
    // hit：接不接点按由菜单明说（收起途中藏着也要接）；不给就按看不看得见
    fade(a, hit = a >= .5) { node.style.opacity = a >= .999 ? '' : a.toFixed(4); node.style.pointerEvents = hit ? '' : 'none'; },
    impact(tf) { pressOf(node)?.setExtra(tf); },
    fuse(ga, ia, tf, hit = ia >= .5) {
      const s = node.style;
      if (ga >= .999) s.removeProperty('--gb-ga'); else s.setProperty('--gb-ga', ga.toFixed(4));
      if (ia >= .999) { s.removeProperty('--gb-ia'); node.classList.remove('wg-ia'); } else { s.setProperty('--gb-ia', ia.toFixed(4)); node.classList.add('wg-ia'); }
      s.pointerEvents = hit ? '' : 'none';
      pressOf(node)?.setExtra(tf);
    },
  });
  return { update(n) { lp.update(n); }, destroy() { triggers.delete(node); lp.destroy(); } };
}

/** 和 btn 同一排、看得见的玻璃件（顶栏的几枚钮，或底栏的搜索框和加号）：菜单展开时可能被扫到 */
export function glassRow(root, btn) {
  if (!root || !btn) return [];
  const top = root.querySelector('.ws-top'), bottom = root.querySelector('.ws-bottom');
  const list = top?.contains(btn) ? top.querySelectorAll('.tb-set .wg') : bottom?.contains(btn) ? bottom.querySelectorAll('.bset > .wg') : [];
  return [...list].filter((e) => { const cs = getComputedStyle(e); return cs.opacity !== '0' && cs.visibility !== 'hidden' && e.offsetWidth > 0; });
}
