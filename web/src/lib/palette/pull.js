// 主页下拉面板的几何与运动。只算数，不碰 DOM：手势在 pulldown.js，写样式在 components/palette/PullPanel.svelte。
//
// 两块玻璃读同一个进度 p：
//   上面那块  p = 0 是右上的账户胶囊，p = 1 是面板。上沿钉住，往左、往下长
//   下面那块  p = 0 是底部的 Dock，   p = 1 是搜索框
// 手指拉着时 p = 拉了多远 / 全程，放手后同一个数交给弹簧、速度接过去。每样东西都只从 p 算，
// 所以停在半路、往回推、放手弹回、途中掉头都没有接缝。
//
// 全程 = 面板要长出来的高度，所以玻璃的下沿和手指一比一。前半段的先后（抽宽、出字、背后虚化）按「长出了多少像素」u 排，
// 不按 p 的百分比排：面板高矮不一，开头那一百来像素的样子和手感都一样。
// 下面那块另有自己的进度 d：手指走到哪它就想去哪（dockAim），由一根慢一拍的弹簧追过去（SPRING.dock）。
// 锁死在手指上的话，手一甩它一百毫秒就换完了，图标像被抽走；它离手指远，慢半拍看不出脱节，只觉得软。
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
/** 差一点点就到 0 的位移当成到了：带小数位移的图层会被重新采样，图标发虚一帧，交还给 Dock 时又变清楚，看得出来 */
export const still = (v) => (Math.abs(v) < 0.16 ? 0 : v);
export const smooth = (e0, e1, v) => { const t = clamp((v - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

// side 离屏幕两边 ｜ gap 两块之间 ｜ head 面板的头（和胶囊同高，名字留在原地）｜ foot 面板底下抓手那一截 ｜ receipt 有回执时再加的一行
// bar 搜索框高 ｜ tools 搜索框上面长出来的那一排（范围 / 分步填参数）｜ keyboard 键盘出来时搜索框离它多远 ｜ max 宽屏上最宽
// short 全程最短多少（面板很矮时开头那几段也得走得完）｜ commit 拉过多少像素松手就算数
// two 屏幕多宽起面板分两列（折叠屏展开、平板）｜ wide 两列时最宽｜ wideBar 那时搜索框最宽：输入一行字用不着和面板一样宽，居中
export const PULL = { side: 12, gap: 10, head: 40, foot: 22, receipt: 34, radius: 30, bar: 56, barRadius: 28, tools: 42, keyboard: 10, max: 460, two: 600, wide: 880, wideBar: 480, min: 128, short: 230, commit: 96 };

/** 弹簧：周期（秒）与阻尼比 */
export const SPRING = { open: [0.44, 0.82], close: [0.32, 0.94], size: [0.36, 0.86], bar: [0.34, 0.84], dock: [0.9, 0.82], undock: [0.5, 0.86] };
export const stiff = (period) => ((2 * Math.PI) / period) ** 2;

// —— 手指 ——
/** 全程多远（像素） */
export const travelOf = (H, pillH = 40) => Math.max(PULL.short, H - pillH);
/** 手指走到 d（从「合着」算起）时的进度。拉过头是橡皮筋：越拉越紧，最多再长出二十来像素 */
export const progressAt = (d, L) => (d <= 0 ? 0 : d <= L ? d / L : 1 + (26 / L) * (1 - Math.exp(-(d - L) / 150)));
/** 手指要从「合着」走多远才是此刻的 p（接住正在动的面板时用） */
export const distanceAt = (p, L) => clamp(p) * L;
/** 放手后落到哪边（0 合 / 1 开）。base：起手时已经长出多少像素；far：这一趟手指又走了多少（往下为正）；v：手上的速度（像素 / 秒）；L：起手那一刻的全程。
 *  甩得快的只看方向。慢的按手上的速度再往前推一小段：离哪头不到 commit 就归哪头，所以从两头起手都要走过 commit 才算数；
 *  中间地带听手往哪边挪（半路接住正在开合的面板时，不会和手反着走），几乎没挪就看过没过半 */
export function lands(base, far, v, L) {
  if (Math.abs(v) > 420) return v > 0 ? 1 : 0;
  const d = far + v * 0.16, u = base + d;
  if (u <= PULL.commit) return 0;
  if (L - u <= PULL.commit) return 1;
  return (Math.abs(d) > 12 ? d > 0 : u > L / 2) ? 1 : 0;
}

// —— 几何 ——
/** 展开后两块在哪。kb：键盘开着；barH：搜索框要多高；natural：面板里的东西一共多高（不含头和脚）。坐标都是视口的 */
export function targets({ vw, vh, top, right, dockGap = 18, kb = false, barH = PULL.bar, natural = 0, foot = PULL.foot }) {
  const two = vw >= PULL.two, room0 = vw - PULL.side * 2, w = Math.min(room0, two ? PULL.wide : PULL.max), bw = Math.min(room0, two ? PULL.wideBar : PULL.max);
  const bottom = vh - (kb ? PULL.keyboard : dockGap);
  // 一列、屏幕又比它宽（手机横过来）：右边和胶囊对齐；两列的居中
  const x = two ? Math.round((vw - w) / 2) : room0 > PULL.max ? Math.round(right - w) : PULL.side;
  const room = Math.max(PULL.min, bottom - barH - PULL.gap - top);
  const want = PULL.head + natural + foot, H = clamp(Math.ceil(want), PULL.min, Math.floor(room));
  return { two, panel: { x, y: top, w, h: H, two }, scroll: want > room + 1, bar: { x: Math.round((vw - bw) / 2), w: bw, bottom, h: barH } };
}

/** 左右抽开要走多少像素：两列的面板要抽的多一倍，走得长一点 */
export const reachOf = (panel) => (panel.two ? 150 : 100);
/** 上面那块此刻的样子。u：长出了多少像素；z：{ pill, panel }；H：面板此刻要多高（内容变了由弹簧推着走） */
export function panelAt(p, u, z, H) {
  const A = smooth(0, reachOf(z.panel), u), a = z.pill, b = z.panel;
  const w = lerp(a.w, b.w, A), right = lerp(a.x + a.w, b.x + b.w, A);
  const h = Math.max(8, lerp(a.h, H, Math.max(0, p)));
  return { x: right - w, y: lerp(a.y, b.y, A), w, h, r: Math.min(lerp(a.r, PULL.radius, smooth(0, 96, u)), w / 2, h / 2), tone: smooth(12, 190, u) };
}
/** Dock 这时候该换到哪一步了（0 还是 Dock，1 是搜索框） */
export const dockAim = (u) => { const x = clamp((u - 6) / 210); return x * (1.35 - 0.35 * x); };   // 手指一动就起步，越往后越缓；慢入由弹簧自己给
/** 下面那块。d：换到哪一步（弹簧推着，会冲过头一点）；z：{ dock }；bar：搜索框此刻的 { x, w, bottom, h } */
export function barAt(d, z, bar) {
  const a = z.dock, D = Math.max(0, d);
  const h = lerp(a.h, bar.h, D), w = lerp(a.w, bar.w, D), bottom = lerp(a.y + a.h, bar.bottom, D);
  return { x: lerp(a.x, bar.x, D), y: bottom - h, w, h, r: Math.min(lerp(a.r, PULL.barRadius, clamp(D)), h / 2), tone: clamp(D) };
}
/** 两块从不相叠：面板的下沿顶到搜索框跟前就越走越紧，最少留 4 像素（搜索框长得比面板让得快、面板占满时还往下拽）。
 *  y：面板的上沿；top：搜索框此刻的上沿。停着的时候间隔足够，原样返回 */
export function keepApart(h, y, top) {
  const room = top - y - PULL.gap, give = PULL.gap - 4;
  return h <= room ? h : room + give * (1 - Math.exp(-(h - room) / give));
}

// —— 里面的东西：都是「长出了多少」的函数 ——
/** 背后的虚化与压暗 */
export const veilAt = (u) => smooth(20, 204, u);
/** 面板里的字最多显出来多少：玻璃左右快抽开了才放它们出来。E：reachOf */
export const gateAt = (u, E = 100) => smooth(0.76 * E, 1.28 * E, u);
/** 面板头上的小标题 */
export const headAt = (u, E = 100) => smooth(0.7 * E, 1.16 * E, u);
/** 字贴着玻璃的左沿走：左沿还差多少到位，它们就先靠右多少（停在哪儿都不会被左沿切掉） */
export const leanAt = (a, panel) => Math.min(panel.two ? 200 : 36, Math.max(0, a.x - panel.x));
/** 边跟着惯性弓起多少（引擎的 flow）：小块收着点，不然收成胶囊的途中四边凹得像枕头 */
export const swayAt = (h) => 0.3 + 0.7 * smooth(50, 200, h);
/** 一行露出来多少：edge 是玻璃下沿此刻在面板里的高度，走过这一行的大半它才显出来 */
export const rowAt = (edge, top, h) => smooth(top + h * 0.55, top + h + 14, edge);
/** 动作卡最顶上的卡头：顶到玻璃的上沿，没有余量留给它走完，所以等上沿离到位只剩一点、越过了字的顶部才显出来 */
export const capAt = (edge, top) => smooth(top - 12, top - 1, edge);
/** 抓手 */
export const gripAt = (u) => smooth(150, 224, u);
// 下面这三样都是 d 的函数
/** Dock 上第 i 枚图标（共 n 枚）还剩多少：右边的先沉下去，最左边的最后，放大镜就在它那儿浮上来 */
export const iconAt = (d, i, n) => 1 - smooth(0, 0.42, d - 0.03 - (n > 1 ? ((n - 1 - i) / (n - 1)) * 0.27 : 0));
export const lensAt = (d) => smooth(0.54, 0.88, d);
export const hintAt = (d) => smooth(0.64, 0.98, d);
