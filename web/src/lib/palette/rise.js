// 电脑上的命令面板的几何：Dock 原地变成搜索框，面板从它背后升起来、再和它分开。只算数，写样式在 components/palette/Palette.svelte。
//   d  Dock → 搜索框（和手机上是同一套函数，见 pull.js 的 barAt / iconAt）
//   p  面板升起来多少。它起初就藏在 Dock（搜索框）背后；上沿先走，下沿过一会儿才抬起来，两块就分开了
// 分页里没有 Dock：从搜索框的位置上一颗小水珠长出来，其余一样。
import { PULL, smooth } from './pull.js';
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;

// wide 两栏（结果 + 细看）时多宽 ｜ slim 一栏时 ｜ peek 细看那一栏 ｜ two 窗口多宽起两栏 ｜ bottom 分页里离窗口底边多远（和 Dock 一样高）｜ top 离窗口顶边至少多远
export const RISE = { side: 16, gap: 10, bar: 60, radius: 30, wide: 880, slim: 600, peek: 316, two: 920, bottom: 22, top: 44, max: 520, min: 220, seed: { w: 132, h: 44 } };
/** 弹簧：[周期（秒）, 阻尼比] */
export const RISE_SPRING = { up: [0.6, 0.82], down: [0.48, 0.92], dock: [0.74, 0.82], undock: [0.46, 0.86] };

/** 停稳后两块在哪（视口坐标）。dockBottom：Dock 的底边离窗口底边多远 */
export function places({ vw, vh, dockBottom = RISE.bottom, two = vw >= RISE.two }) {
  const w = Math.min(vw - RISE.side * 2, two ? RISE.wide : RISE.slim), x = Math.round((vw - w) / 2), bottom = vh - dockBottom, y1 = bottom - RISE.bar - RISE.gap;
  const h = Math.round(clamp(y1 - RISE.top, RISE.min, RISE.max));
  return { two, panel: { x, y: y1 - h, w, h }, bar: { x, w, bottom, h: RISE.bar } };
}
/** 没有 Dock 时从哪长出来 */
export function seedOf(bar) { const { w, h } = RISE.seed; return { x: bar.x + (bar.w - w) / 2, y: bar.bottom - (bar.h + h) / 2, w, h, r: h / 2 }; }

// 起初缩在搜索框背后，四边都收进去一点：两块各晃各的，对齐的话会从边上漏出来
const TUCK = { t: 4, b: 16, x: 20 };
/** 两块分开了多少 */
export const partAt = (p) => smooth(0.3, 0.86, p);
/** 面板此刻的样子。z：{ dock }；b：搜索框此刻的样子——面板从不比它宽，分开之前还要窄一点，两边不露出来 */
export function riseAt(p, z, b, panel) {
  const P = Math.max(0, p), k = z.dock, sep = partAt(P), g = smooth(0, 0.62, P);
  const top = lerp(k.y + TUCK.t, panel.y, P), bottom = lerp(k.y + k.h - TUCK.b, panel.y + panel.h, sep);
  const full = lerp(k.w, panel.w, g), w = Math.max(24, Math.min(full, b.w - TUCK.x * (1 - sep))), cx = lerp(k.x + k.w / 2, panel.x + panel.w / 2, g), h = Math.max(24, bottom - top);
  return { x: cx - w / 2, y: bottom - h, w, h, r: Math.min(lerp(k.r, RISE.radius, clamp(P * 2)), h / 2, w / 2), tone: smooth(0, 0.5, P), lift: smooth(0.04, 0.4, P) };
}
/** 面板里的东西整张跟着玻璃的上沿升起来（贴着左沿走），玻璃的边在哪就裁到哪。露出来多少：结果先；细看等放得下它了再出来——
 *  lack：玻璃还差多宽才到位，差得多的时候它会压在结果右边的按钮上 */
export const sheetAt = (p) => smooth(0.1, 0.42, p);
export const peekAt = (p, lack) => smooth(0.3, 0.7, p) * (1 - smooth(8, 34, lack));
/** 背后的虚化与压暗 */
export const dusk = (p) => smooth(0, 0.62, p);
