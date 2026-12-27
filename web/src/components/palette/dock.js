// 主页的 Dock 变成搜索框（手机面板 PullPanel、电脑面板 Palette 共用）：Dock 藏起来，上面的图标照着克隆一份，由面板推着沉下去。
import { iconAt } from '../../lib/palette/pull.js';

/** 克隆进 host。rect：Dock 此刻多大。返回 { place(h), paint(d), ... }；没有 Dock 时回 null */
export function cloneDock(dockEl, host, rect) {
  host?.replaceChildren();
  const src = dockEl && [...dockEl.children].find((n) => n.tagName !== 'CANVAS' && n.tagName.toLowerCase() !== 'svg' && n.children.length);
  if (!src || !host) return null;
  // 连外面那层一起照抄（只抄壳）：图标的样式认祖先上的类名和变量
  const shell = dockEl.cloneNode(false), row = src.cloneNode(true);
  for (const k of ['data-home-dock', 'data-glass', 'data-jelly', 'role', 'tabindex']) shell.removeAttribute(k);
  shell.classList.remove('lg', 'frost');   // 没有 WebGPU 时 Dock 自己的玻璃与高光：底由面板画
  for (const n of row.querySelectorAll('[data-entry], [data-more]')) { n.removeAttribute('data-entry'); n.removeAttribute('data-more'); }
  Object.assign(shell.style, { width: rect.w + 'px', height: rect.h + 'px', visibility: '', background: 'none', boxShadow: 'none', border: '0', backdropFilter: 'none', webkitBackdropFilter: 'none', pointerEvents: 'none', position: 'relative' });
  row.style.transform = '';
  shell.append(row);
  host.append(shell);
  // 电脑上指针停在哪一枚，那一枚是放大着的（--s）：从放大的样子接着走，沉下去的途中缩回原样
  const icons = [...row.children].map((el) => { el.style.transition = 'none'; return { el, s: parseFloat(el.style.getPropertyValue('--s')) || 1 }; }), n = icons.length;
  let was = -1;
  return {
    /** d：换到哪一步。图标一边沉、一边往放大镜那头靠过去 */
    paint(d) {
      if (d === was) return;
      was = d;
      if (d > 0.9) for (const c of icons) c.s = 1;
      icons.forEach((c, i) => {
        const o = iconAt(d, i, n), k = 1 - o;
        c.el.style.opacity = o.toFixed(3);
        c.el.style.transform = o < 1 ? `translate3d(${(-k * 12).toFixed(2)}px, ${(k * k * 10).toFixed(2)}px, 0) scale(${((c.s + (1 - c.s) * k) * (0.72 + 0.28 * o)).toFixed(4)})` : c.s === 1 ? '' : `scale(${c.s})`;
      });
    },
  };
}
