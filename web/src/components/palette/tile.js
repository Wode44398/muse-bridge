// 面板的一块玻璃（Svelte action）。
//   real = true（人在主页）：交给协作通览的玻璃引擎——折射壁纸、暗色盖墨、打边光（components/collab/glass）。
//   real = false（人在分页里）：网页拿不到页面自己的像素，玻璃画不出来；底是样式里那层 CSS 磨砂，这里只挂同一套边光。
// 在哪一种由面板呼出的那一刻定，开着的时候不换：动画途中换材质会闪一下。
import { glass } from '../collab/glass/engine.svelte.js';
import { staticRim } from '../collab/glass/rim.js';
import { materialOf, PALETTE_CARD } from '../collab/glass/materials.js';

const plain = new Set();

/** 分页里的那几块：位置停稳后再对一次边光（它按亚像素位置画，块在动的时候不追着重画）。 */
export function settleTiles() { for (const s of plain) { s(); s(); } }

export function tile(node, o) {
  if (o.real) return glass(node, o.glass);
  const rim = staticRim(node);
  let dark = !!o.dark;
  const sync = () => {
    const w = node.offsetWidth, h = node.offsetHeight;
    if (!w || !h || !node.isConnected) return;
    const b = node.getBoundingClientRect();
    rim.sync({ left: b.left, top: b.top, w, h, r: Math.min(PALETTE_CARD.radius, w / 2, h / 2), smooth: 0, edge: materialOf(dark).edge, tag: dark ? 'd' : 'l' });
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
  ro?.observe(node);
  sync();
  plain.add(sync);
  return {
    update(n) { dark = !!n.dark; sync(); },
    destroy() { plain.delete(sync); ro?.disconnect(); rim.destroy(); },
  };
}
