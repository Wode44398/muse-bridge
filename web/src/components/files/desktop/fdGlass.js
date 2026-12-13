// 工作空间 · 桌面版（FilesDesktop）工具栏上的玻璃件和液滴菜单（ios27/MorphMenu）之间的接口，同手机版 files/panel/panelGlass.js：
//   · 菜单从这块玻璃长出来时它淡出、收回来时被「撞一下」（fade / impact）；
//   · 旁边的菜单扫到它时，玻璃交给液滴、符号跟着缩成水滴流进去，收起时从菜单边上滴回来、弹一下（fuse，MorphMenu 的 neighbors）。
// 和手机版不同的一处：符号的淡出不靠给子元素统一写不透明度（.wg-ia）——桌面工具栏的子元素各有自己的不透明度
// （禁用的「后退」是 .28、收着的搜索框输入框是 0），统一覆盖会让它们在融合途中闪出来。这里整件淡到 ia，
// 玻璃再按 ga / ia 相对淡（融合时 ga 恒 ≤ ia），乘出来正好是「玻璃 ga、符号 ia」，子元素原有的透明度都不动。
import { triggers } from '../../../lib/liquid/core.js';
import { pressOf } from '../../../lib/liquid/press.js';

/** Svelte action：<div class="fd-cap wg …" use:fdGlass>。玻璃（::before）的透明度走 --gb-ga（wsGlass.css），分段的轨道是子元素 .fd-segbg，同样继承这个变量 */
export function fdGlass(node) {
  // 被菜单逐帧带着淡 / 缩的那一段，按钮自己的 CSS 过渡停掉（.fd-fz）：不然每帧给的值要再追 0.2 秒，融合和交接都慢半拍。
  // 回到原样后隔两帧才还过渡——不透明度归 1 和过渡恢复落进同一次样式计算，会从旧值再淡一遍
  let fz = false, raf = 0;
  const hold = (on) => {
    cancelAnimationFrame(raf);
    if (on) { if (!fz) { fz = true; node.classList.add('fd-fz'); } return; }
    if (fz) raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => { fz = false; node.classList.remove('fd-fz'); })));
  };
  // 变换：带按压手感的叠在按压的变换上；胶囊、分段这类容器自己没有按压，直接写
  const move = (t) => { const p = pressOf(node); if (p) p.setExtra(t); else node.style.transform = t || ''; };
  triggers.set(node, {
    // hit：接不接点按由菜单明说（收起途中藏着也要接——再点一下原路长回去）；不给就按看不看得见
    fade(a, hit = a >= .5) {
      hold(a < .999);
      node.style.opacity = a >= .999 ? '' : a.toFixed(4);
      node.style.pointerEvents = hit ? '' : 'none';
    },
    impact(t) { move(t); },
    fuse(ga, ia, t, hit = ia >= .5) {
      const s = node.style;
      hold(ga < .999 || ia < .999 || !!t);
      s.opacity = ia >= .999 ? '' : ia.toFixed(4);
      const g = ia > 1e-4 ? Math.min(1, ga / ia) : 0;
      if (g >= .999) s.removeProperty('--gb-ga'); else s.setProperty('--gb-ga', g.toFixed(4));
      s.pointerEvents = hit ? '' : 'none';
      move(t);
    },
  });
  return { destroy() { cancelAnimationFrame(raf); triggers.delete(node); } };
}

/** 按钮所在的那块玻璃：胶囊里的小钮（排序、新建）菜单从整枚胶囊长出来——玻璃是胶囊，不是里面那颗钮 */
export const glassOf = (el) => el?.closest?.('.fd-cap') || el;

/** 和 anchor 同一工具栏、此刻看得见的玻璃件（圆钮、胶囊、搜索、视图分段）：菜单展开时可能被扫到。
 *  MorphMenu 只融「终态菜单盖得到的」那几件，这里不用先筛位置 */
export function glassRow(anchor) {
  const bar = anchor?.closest?.('.fd-bar');
  if (!bar) return [];
  return [...bar.querySelectorAll('.fd-bar-row > :is(.wg, .fd-view)')].filter((e) => {
    if (e === anchor || e.contains(anchor) || !e.offsetWidth) return false;
    const cs = getComputedStyle(e);
    return cs.opacity !== '0' && cs.visibility !== 'hidden';
  });
}
