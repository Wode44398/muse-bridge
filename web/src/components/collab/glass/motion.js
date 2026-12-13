// 协作通知块的动效参数。一叠展开 / 收起、叠起来的几何、新块进场照开源复刻的源码抄（出处、行号见
// bridge build/bridge前端设计/collab-notify-demo/来源/动效来源.md），别凭印象调；详情卡变大 / 收回是 2026-12-12 重做的：
//   详情卡变大 / 收回   一根弹簧直接推整张卡的矩形（宽、高、位置同一条曲线），从静止起步，到位后多长出约 1.5% 再收回来。
//                       变大：周期约 0.46 秒、阻尼比 0.80——约 0.3 秒到位、0.38 秒回弹到顶、0.6 秒前后停稳；
//                       收回：周期约 0.36 秒、阻尼比 0.88——约 0.25 秒看着已经回去、0.32 秒交还原块，不弹。
//                       （苹果的写法是 response / dampingFraction：k = (2π / response)²，c = 4π·ζ / response，见 spring.js 的 fromApple）
//                       原来照 sdegenaar/liquid_glass_widgets 1.27.0 的 sheet 形变（开 k289 / c25.8，收 k324 / c31）把弹簧再过一道
//                       linearToEaseOut：75 毫秒长到九成、剩下一点爬三百多毫秒，位置另走一条回弹 J 曲线。维护者 12-12 桌面录屏：
//                       「展开动画看着不自然，很生硬，缺物理感，感觉有点傻快，速度曲线太生硬」
//   一叠展开           Kavsoft「Interactive Toasts」（xiaofu666/SwiftUI_Demos c58472b）：所有块同一个 SwiftUI .bouncy 弹簧一起动、不错开
//                       （时长 0.5 s → k = (2π/0.5)² = 157.9；阻尼 17.59 按回弹 0.3 推得，苹果文档没写）
//   一叠收起           同刚度、临界阻尼：.bouncy 收起落到底会往下冲一截再弹回，维护者 12-10 说不要
//   叠起来的几何       oaktreeapps/stacked_notification_cards（be5096c）：后面两张以底边为锚往下露 10 / 20 px、缩到 0.95 / 0.90（写在 SpaceStack 的样式里）
//   新块进场           liquid_glass_widgets 的 toast：500 ms，从自身高度 −100% 滑进，easeOutCubic，前一半时间线性淡入
// 源码里收回交接后原块还会被「撞一下」，维护者 12-10 说收起结束时往下沉那一下不要，没搬。
import { spring } from './spring.js';
import { calm } from '../calm.js';

export const MOTION = {
  fanK: 157.9, fanC: 17.59,
  growK: 186.6, growC: 21.86,
  shrinkK: 304.6, shrinkC: 30.7,
  // 终点弹簧（详情卡变大途中内容变高了，终点自己挪过去）：这个刚度、临界阻尼
  dstK: 289,
  // 内容交接，数都是弹簧进度。变大：块原来的内容先让开（0 → cmpOut），详情的标题跟上（headIn），正文最后（bodyIn）、
  // 一边显出一边从下面 bodyRise 像素升上来——不再是两层同时半透明叠在一起。收回反过来：正文先走（bodyOut）、标题（headOut）、
  // 块的内容回来（cmpBack），各段都是「从…到…」
  cmpOut: 0.3, headIn: [0.12, 0.5], bodyIn: [0.26, 0.78], bodyRise: 14,
  bodyOut: [0.92, 0.55], headOut: [0.8, 0.4], cmpBack: [0.42, 0.1],
  // 边光跟着变形速度动（materials.js 的 edge.glint）：速度到这个数（每秒走过几段全程）算满
  glintV: 6,
  enterMs: 500,
};
// 不演（系统「减少动态效果」或用户关了转场，见 calm.js）：弹簧换成 k1800 / c80（liquid_glass_widgets 的 instant 档），几帧就到
const QUICK = { k: 1800, c: 80 };
export const fanSpring = () => (calm() ? spring(QUICK.k, QUICK.c) : spring(MOTION.fanK, MOTION.fanC));
export const collapseSpring = () => (calm() ? spring(QUICK.k, QUICK.c) : spring(MOTION.fanK, 2 * Math.sqrt(MOTION.fanK)));
export const growSpring = () => (calm() ? QUICK : { k: MOTION.growK, c: MOTION.growC });
export const shrinkSpring = () => (calm() ? QUICK : { k: MOTION.shrinkK, c: MOTION.shrinkC });

export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** 三次贝塞尔缓动（同 CSS cubic-bezier），牛顿迭代 + 二分兜底 */
export function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t, sy = (t) => ((ay * t + by) * t + cy) * t, dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) { const e = sx(t) - x, d = dx(t); if (Math.abs(e) < 1e-6) return sy(t); if (Math.abs(d) < 1e-6) break; t -= e / d; }
    let lo = 0, hi = 1; t = x;
    for (let i = 0; i < 24; i++) { const v = sx(t); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return sy(t);
  };
}
// Flutter Curves（flutter/flutter curves.dart）
export const easeOut = bezier(0, 0, 0.58, 1);
export const easeIn = bezier(0.42, 0, 1, 1);
export const easeOutCubic = bezier(0.215, 0.61, 0.355, 1);
