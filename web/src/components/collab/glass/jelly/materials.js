// 果冻玻璃的材质。长度是 CSS 像素；frost / edgeFrost 是高斯 σ。含义见 wgsl.js 里 card 的 uniform 说明。
// 明亮主页＝水晶白：中间一层乳白（背后越暗加得越多）托住字，外圈留清、折射清楚的背景，靠受光边、厚度暗部和贴边的影子立起来。
// 暗色主页＝墨玻璃：墨层四个数与投影沿用 ../materials.js 的 INK_DARK。
import { INK_DARK } from '../materials.js';
import { lodOf } from './renderer.js';

export const CRYSTAL = {
  frost: 9, edgeFrost: 1.7, sat: 1.35, milk: [0.40, 0.66], milkColor: [1, 0.998, 0.992], milkEdge: 0.42,
  band: 19, bend: 25, dispersion: 0.07,
  light: { from: -118, peak: 0.9, base: 0.2, back: 0.42, core: 0.9, soft: 4, softA: 0.32 },
  thick: 0.2, sheen: 0.05, focus: 0.16, magnify: 0.12,
  ink: null,
  shadow: { a: 0.2, y: 9, s: 13, tint: 0.24 }, contact: { a: 0.13, y: 1, s: 1.6 },
};
export const INK = {
  frost: 8, edgeFrost: 2, sat: 1.15, milk: [0, 0], milkColor: [1, 1, 1], milkEdge: 1,
  band: 21, bend: 24, dispersion: 0.06,
  light: { from: -112, peak: 0.46, base: 0.09, back: 0.24, core: 0.6, soft: 3.4, softA: 0.26 },
  thick: 0.1, sheen: 0.012, focus: 0.1, magnify: 0.12,
  ink: { block: [INK_DARK.inkTop, INK_DARK.inkKnee, INK_DARK.inkKneeA, INK_DARK.inkBot], detail: [INK_DARK.inkTop, INK_DARK.inkKneeL, INK_DARK.inkKneeAL, INK_DARK.inkBot] },
  shadow: { a: 0.34, y: 14, s: 17, tint: 0 }, contact: { a: 0.18, y: 1, s: 1.8 },
};
export const jellyMaterial = (light) => (light ? CRYSTAL : INK);
/** 同一块玻璃的「清」档：Dock 这类只托图标、不托字的底座。光从同一边来、边一样亮、一样厚，只是乳白 / 墨少得多，投影轻一点 */
export const clearOf = (m) => ({ ...m, milk: m.milk.map((v) => v * 0.42), milkEdge: 0.7, thick: m.thick * 0.8,
  ink: m.ink && { block: m.ink.block.map((v, i) => (i === 1 ? v : v * 0.4)), detail: m.ink.detail },
  shadow: { ...m.shadow, a: m.shadow.a * 0.7 } });

const lerp = (a, b, k) => a + (b - a) * k;
/** 一块玻璃由材质定的那几项（wgsl.js 的 MATERIAL）。o：{ light 明亮主页, tone 'clear' = 清档，数 0..1 = 清档与托字档之间（账户胶囊长成菜单）， kind 是什么块, shadow 有没有外投影,
 *  grow 详情卡长到哪了 0..1（0 = 和没展开的块同一份材质，收回交还原块时底色不跳）,
 *  near 贴边那道暗线的浓度倍数（投影跟着收一部分）, strength 折射强度 0..1（主页入场时从 0 拉起来）, q 金字塔比例, thin 一个设备像素有多宽（CSS 像素）} */
export function materialVec(o) {
  if (typeof o.tone === 'number') {
    // 两档各算一遍再按比例混：混的是着色器要的那几组数，着色器（网页、原生两份）都不用知道有「之间」这回事
    const k = Math.min(1, Math.max(0, o.tone)), a = materialVec({ ...o, tone: 'clear', kind: 'block' });
    if (k === 0) return a;
    const b = materialVec({ ...o, tone: '' });
    return k === 1 ? b : Object.fromEntries(Object.keys(a).map((n) => [n, a[n].map((v, i) => lerp(v, b[n][i], k))]));
  }
  const m = o.tone === 'clear' ? clearOf(jellyMaterial(o.light)) : jellyMaterial(o.light), g = m.light, S = m.shadow;
  const grow = o.kind === 'detail' ? Math.min(1, Math.max(0, o.grow ?? 1)) : 0;
  const k = 1 + 0.2 * grow, s = o.strength ?? 1;          // 详情卡背后先压暗过一层，同样的乳白看着会发灰：多加一点
  return {
    lens: [m.band, lerp(0, m.bend, s), m.dispersion, lodOf(m.edgeFrost, o.q)],
    body: [lodOf(m.frost, o.q), m.sat, m.milk[0] * k, Math.min(1, m.milk[1] * k)],
    milk: [...m.milkColor, m.milkEdge],
    rim: [(g.from * Math.PI) / 180, g.peak, g.base, g.back],
    rimw: [Math.max(g.core, 1.2 * o.thin), g.soft, g.softA, 0],
    wet: [m.thick, m.sheen, m.focus, m.magnify],
    ink: grow > 0 && grow < 1 ? inkOf(m, 'block').map((v, i) => lerp(v, inkOf(m, 'detail')[i], grow)) : inkOf(m, o.kind === 'detail' && grow === 0 ? 'block' : o.kind),
    shadow: [(o.shadow ? S.a : S.a * 0.5) * (0.5 + 0.5 * (o.near ?? 1)), S.y, S.s, S.tint],
    contact: [m.contact.a * (o.near ?? 1), m.contact.y, m.contact.s, 0],
  };
}
/** 墨层按这一块是什么取：块 / 账户菜单（字排在下半截，墨往下不能化得太开，亮的照片壁纸上才托得住）/ 详情卡 / 卡边（露的是后面那块的底边）/「收起」键（小，整颗取顶部的浓度） */
export function inkOf(m, kind) {
  if (!m.ink) return [0, 0.5, 0, 0];
  const [top, , kneeA, bot] = m.ink.block;
  if (kind === 'detail') return m.ink.detail;
  if (kind === 'menu') return [top, 0.6, Math.max(kneeA, 0.68), Math.max(bot, 0.5)];
  if (kind === 'peek') return [kneeA, 0.5, (kneeA + bot) / 2, bot];
  if (kind === 'less') return [top * 0.85, 0.5, top * 0.85, top * 0.85];
  return m.ink.block;
}
/** 画布四边要比形状多留多少：装得下投影与形变 */
export function padFor(m) {
  const s = m.shadow, reach = Math.ceil(2.3 * s.s) + 10;
  return { l: reach, r: reach, t: Math.max(20, reach - s.y), b: reach + s.y };
}
