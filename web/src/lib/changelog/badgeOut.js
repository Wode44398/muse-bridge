// 「新 N 版」和小点看过之后的退场：宽度、透明度、大小一起收（宽度不收的话旁边的字会在最后一帧跳一下）。
// 等页面退回来站稳了再收（delay），人眼才看得见它是在这时候消失的。
import { cubicOut } from 'svelte/easing';

export function badgeOut(node, { delay = 180, duration = 320 } = {}) {
  const w = node.getBoundingClientRect().width;
  const cs = getComputedStyle(node);
  const ml = parseFloat(cs.marginLeft) || 0, mr = parseFloat(cs.marginRight) || 0;
  return {
    delay, duration, easing: cubicOut,
    css: (t) => `overflow:hidden;white-space:nowrap;opacity:${t};max-width:${w * t}px;margin-left:${ml * t}px;margin-right:${mr * t}px;transform:scale(${0.6 + 0.4 * t})`,
  };
}
