// 协作通知块的动效参数。一叠展开 / 收起、叠起来的几何、新块进场照开源复刻的源码抄（出处、行号见
// bridge build/bridge前端设计/collab-notify-demo/来源/动效来源.md），别凭印象调；详情卡变大 / 收回 2026-12-12 重做过一次、
// 12-13 又重做（维护者：「设计一个不卡顿，更丝滑，更跟手的展开和交互动画」）：
//   详情卡变大 / 收回   一根弹簧直接推整张卡的矩形（宽、高、位置同一条曲线）。12-13 起：
//                       · 放手那一帧就动：卡趁手指按着的那几十毫秒先挂好量好（CollabHome 的 arm），放手时带着一点初速出发（kick）——
//                         原来点了才挂载、隔一帧再从静止起步，放手后两三帧才看得出动（桌面 24–52 毫秒，慢的机器上更久）；
//                       · 变大：周期 0.42 秒、阻尼比 0.86——8 毫秒走 2.6%、约 0.2 秒到九成、到位后多长出不到 0.5% 就落稳（原来 1.5%）；
//                       · 收回：周期 0.34 秒、阻尼比 0.92——约 0.18 秒回到九成，不弹；
//                       · 详情卡可以按着往下拖：上沿跟着手指走（进度 = 1 − 拖的距离 / 全程），放手时按位置与速度决定收回还是弹回去，
//                         手上的速度原样交给弹簧；
//                       · 原地长：卡的底边对着原来那一块的底边往上长（放不下才整体挪），不再飞到屏幕中间。
//                       （苹果的写法是 response / dampingFraction：k = (2π / response)²，c = 4π·ζ / response，见 spring.js 的 fromApple）
//                       更早：照 sdegenaar/liquid_glass_widgets 1.27.0 的 sheet 形变把弹簧再过一道 linearToEaseOut，75 毫秒长到九成、
//                       剩下一点爬三百多毫秒。维护者 12-12：「很生硬，缺物理感，感觉有点傻快」→ 改成从静止起步的一根弹簧（周期 0.46、阻尼比 0.80）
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
  growK: 223.8, growC: 25.73,
  shrinkK: 341.5, shrinkC: 34.0,
  // 放手时带的初速（每秒走过几段全程）：变大 kick、点关闭键 / 点外面收回 kickBack。拖着放手的不加，用手上的速度
  kick: 2.6, kickBack: 2.0,
  // 按下去缩着的那一点（块的 :active 是 scale .975）放手后回到 1：这根弹簧（临界阻尼，约 0.1 秒）。折进卡的几何里，不另挂 transform
  pressK: 520,
  // 拖着收回：竖着挪过 dragStart 像素才算拖（之前是点）；放手时拖过全程的 dragClose、或往下甩得比 dragFlick（像素 / 秒）快就收回；
  // 往上拖是橡皮筋，最多多长出 dragStretch（进度）
  dragStart: 8, dragClose: 0.28, dragFlick: 650, dragStretch: 0.035,
  // 终点弹簧（详情卡变大途中内容变高了，终点自己挪过去）：这个刚度、临界阻尼
  dstK: 289,
  // 内容交接，数都是弹簧进度，变大、收回、拖着走同一套（进度到哪、样子就到哪——拖到一半停住、再往回推都不跳；
  // 原来变大与收回各一套，中途反向的那一帧标题会从全显跳到四分之一）：
  //   cmp    块原来的第二行与右上角的字在这一段里淡出，淡完了详情的标题才显出来（titleIn 从 cmp 的终点起）——
  //          块上的标题放不下时是省略的，详情那份铺得更长、还会折成两行，会压到这几处字上；不一样的字不叠在同一处。
  //          起点不是 0：收回时留最后一小段，字已经和原块一模一样，交还那一帧没有东西可变；
  //   title  标题在这一段里从块上的字号（15）长到详情的字号（17；起点同 cmp，最后一小段字号已经不变）——块的那份和详情的那份同步缩放、开头叠在同一处，
  //          看上去是同一行字在变大，titleIn 这一段里详情那份显出来；
  //   titleOut  详情那份全显之后，块那份在这一段里淡掉（连同它的省略号，不会突然冒出来或消失）；
  //   head   详情的副标题与关闭键；
  //   body   正文一节一节地出来：第 i 节比上一节晚 bodyStep，一边显出一边从下面 bodyRise 像素升上来
  cmp: [0.02, 0.13], title: [0.02, 0.6], titleIn: [0.13, 0.26], titleOut: [0.26, 0.32], head: [0.26, 0.6], body: [0.2, 0.74], bodyStep: 0.07, bodyRise: 12,
  // 边光跟着变形速度动（materials.js 的 edge.glint）：速度到这个数（每秒走过几段全程）算满
  glintV: 6,
  enterMs: 500,
};
// 不演（系统「减少动态效果」或用户关了转场，见 calm.js）：弹簧换成 k1800 / c80（liquid_glass_widgets 的 instant 档），几帧就到
const QUICK = { k: 1800, c: 80 };
// v0：起步时已有的速度（每秒走过几段全程；换位中途被反过来时带上，见 SpaceStack 的 carry）
export const fanSpring = (v0 = 0) => (calm() ? spring(QUICK.k, QUICK.c) : spring(MOTION.fanK, MOTION.fanC, v0));
export const collapseSpring = (v0 = 0) => (calm() ? spring(QUICK.k, QUICK.c) : spring(MOTION.fanK, 2 * Math.sqrt(MOTION.fanK), v0));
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
