// Claude 侧栏：入口行滚到标题行底下时，它的图标留在上面、停进标题行里的座位。这里是纯计算
//（座位怎么排、图标此刻在哪、什么时候放手）；画和量在 components/claude/SideDock.svelte。
//
// 座位有两种：标题行里（字标与侧栏开关之间，贴右）；标题行坐不下时在字标下面另起一排（架子，见下）。
// 路线：图标沿自己那一行往右走，走到座位下方时顺着一段圆弧拐上去、竖直升进座位。直接斜着飞向座位的话，
// 后来的图标会从已经坐好的图标或字标上面压过去。
//
// 走多快由时间决定，不由滚动量决定：行快到标题行时放手，之后自己走完。全绑在滚动量上时，一百多像素的横移只摊到
// 二十来像素的滚动里，看着是瞬移；滚动停在半路，图标也悬在半路。
// 起点是「这一行此刻的位置」（跟着滚动走），进度为 0 时和行里那枚完全重合，所以往回走时一定落回自己那一行。
// 起点不能取放手那一刻的位置：每一行放手时都在同一处，快速甩回顶部时几枚会叠在头一行上再弹开。
// 该不该走只看实际滚到了哪，不按速度预测：滚轮每一格都越滚越慢，预测多了图标会放出去又折回来。

// 座位不够时谁留下：靠前的优先。字标留在原位，所以只收高频的这几枚。
export const DOCK_KEEP = ['chat', 'home', 'temp', 'search'];

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// keys：这一刻侧栏里有的入口，按行的先后；left / right：座位可用的横向范围（图标钮的外框不能越过）。
// 返回 { key: 座位中心的 x }：贴着 right 往左排，行的先后 = 座位的左右。
export function seatPlan(keys, { left, right, size, pitch, max = DOCK_KEEP.length }) {
  const fit = Math.floor((right - left - size) / pitch) + 1;
  const n = Math.max(0, Math.min(max, fit));
  const keep = new Set(DOCK_KEEP.filter((k) => keys.includes(k)).slice(0, n));
  const order = keys.filter((k) => keep.has(k));
  const seats = {};
  order.forEach((k, j) => { seats[k] = right - size / 2 - (order.length - 1 - j) * pitch; });
  return seats;
}

// —— 架子：标题行太窄（折叠屏展开时常驻侧栏右端还坐着侧栏开关、触屏的图标钮又大一号）坐不下几枚时，
// 改到字标下面另起一排，四枚全收。架子就是列表最顶上那一行的位置：贴着标题行的头一行原地不动，
// 后面的行升到这里时图标沿自己那一行滑到右边的空位——竖着的一列收成横着的一排。

// 标题行里至少坐得下这么多枚才坐标题行（侧栏里的入口本来就不到这个数时，以实际有的为准）
export const INLINE_MIN = 3;

// seats：seatPlan 排出来的标题行座位。坐不够数就该用架子。
export function needShelf(keys, seats, min = INLINE_MIN) {
  const have = DOCK_KEEP.filter((k) => keys.includes(k)).length;
  return Object.keys(seats).length < Math.min(min, have);
}

// 架子上的座位：从入口图标那一列（x0 = 图标在行里的中心 x）起向右一枚一格，行的先后 = 左右；right 是钮的外框不能越过的右界。
// 放不下全部时同样按 DOCK_KEEP 的先后留。
export function shelfPlan(keys, { x0, right, size, pitch, max = DOCK_KEEP.length }) {
  const fit = Math.floor((right - x0 - size / 2) / pitch) + 1;
  const n = Math.max(0, Math.min(max, fit));
  const keep = new Set(DOCK_KEEP.filter((k) => keys.includes(k)).slice(0, n));
  const seats = {};
  keys.filter((k) => keep.has(k)).forEach((k, j) => { seats[k] = x0 + j * pitch; });
  return seats;
}

// —— 路线与放手 ——

export const LEAD = 18;       // 图标中心离固定区下沿还有这么多时放手（再晚就被顶上的渐隐带化掉一半了）
export const HYST = 5;        // 往回滚过放手点这么多才放回去：停在放手点上手抖一下不会来回跳
export const MIN_ST = 6;      // 列表至少滚了这么多才放手（贴着标题行的头一行）
export const MOUTH = 8;       // 行已经滚没了才轮到它：从固定区下沿往下这么多的地方出来
const FADE = 30;              // 顶上渐隐带的高度（app.css .scroll-fade-strip-top）

// p：0 在行里，1 在座位上（按路程算，匀速推进 p = 匀速走路）。x0,y0：行里图标中心；cx,cy：座位中心。
// 转弯半径取要升的高度：放回去时几枚同时在路上，是一组套着的弧，互不相交。
export function turnPoint(p, { x0, y0, cx, cy }) {
  const D = Math.max(0, cx - x0), H = Math.max(0, y0 - cy), r = Math.min(D, H);
  const flat = D - r, arc = (Math.PI / 2) * r, up = H - r;
  const s = clamp01(p) * (flat + arc + up);
  if (s <= flat) return { x: x0 + s, y: y0 };
  if (s < flat + arc) { const a = (s - flat) / r; return { x: x0 + flat + r * Math.sin(a), y: y0 - r * (1 - Math.cos(a)) }; }
  return { x: x0 + D, y: y0 - r - (s - flat - arc) };
}

// 放手点（列表滚了多少）。iconY：列表没滚时这一行图标中心的 y；edge：固定区（标题行，或标题行 + 架子）的下沿。
// still：这一枚的座位就是它自己的位置（架子上贴着标题行的头一行）——列表一动就得换手，否则会跟着行滚走。
export function launchAt(iconY, edge, still = false) {
  return still ? 0.5 : Math.max(MIN_ST, iconY - edge - LEAD);
}
export function releaseAt(st0) { return Math.max(0.25, st0 - HYST); }

// 起点：自己那一行此刻的位置；行已经滚没了就从标题行下沿出来（那里正是列表化掉的一条，不压着别的行）。
export function mouthY(live, edge) { return Math.max(edge + MOUTH, live); }

// 绕行：几枚走的是同一条道，后一枚的座位在前一枚右边，得从它底下过去。前一枚还没升稳时，后一枚贴着它外圈（半径 RING）
// 绕过去，只在那一小段略沉几像素；离远了不受影响。ahead：排在它前面、此刻在图标层上的几枚的位置。
export const RING = 24;
export function passUnder(at, ahead) {
  let y = at.y;
  for (const q of ahead) {
    const dx = at.x - q.x;
    if (Math.abs(dx) < RING) y = Math.max(y, q.y + Math.sqrt(RING * RING - dx * dx));
  }
  return { x: at.x, y };
}

// 行里那枚此刻被顶上的渐隐带化掉多少（y：图标中心离固定区下沿多远）。换手时新的一枚从同样的浓淡开始，不会突然亮一下。
const STOPS = [[0, 1], [0.13, 0.85], [0.4, 0.5], [0.7, 0.15], [1, 0]];
export function veil(y, st) {
  const t = clamp01(y / FADE);
  let k = 1;
  if (t < 1) for (let i = 1; i < STOPS.length; i++) if (t <= STOPS[i][0]) {
    const [a, va] = STOPS[i - 1], [b, vb] = STOPS[i];
    k = va + (vb - va) * ((t - a) / (b - a)); break;
  }
  if (t >= 1) k = 0;
  return y <= 0 ? 1 : k * clamp01(st / FADE);
}

// 用时随路程走：标题行那种一百多像素的走满 base，架子上只挪几十像素的快一些，几枚不会挤在一处慢慢蹭。
export function tripMs(base, D, H) { return base * (0.5 + 0.5 * Math.min(1, (D + H) / 200)); }

// 临界阻尼弹簧的精确解：起步、收尾都柔，不过冲；帧间隔忽长忽短轨迹不变；半路改目标从当下的位置和速度接着走。
// ms：走完 99% 用多久。
export function springStep(s, target, dt, ms) {
  const w = 6640 / ms, x = s.p - target, b = s.v + w * x, e = Math.exp(-w * dt);
  s.p = target + (x + b * dt) * e;
  s.v = (b - w * (x + b * dt)) * e;
  if (Math.abs(s.p - target) < 0.001 && Math.abs(s.v) < 0.02) { s.p = target; s.v = 0; }
}

// 图标层这一枚的不透明度：从行里那枚此刻的浓淡接着亮起来。moved：离开那一行多远了（像素）。
// 行已经滚没的要先走开几像素再亮：出口那里正有下面的行滚过来，一出来就亮会和那一行的图标叠在一起。
export function inkAt(moved, live, edge, st) {
  const a = 1 - veil(live - edge, st);
  return a + (1 - a) * clamp01((moved - 8) / 20);
}
