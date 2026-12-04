// Claude 侧栏：入口行滚到标题行底下时，它的图标留在上面、停进标题行里的座位。这里是纯计算
//（座位怎么排、图标此刻在哪）；画和量在 components/claude/SideDock.svelte。
//
// 座位有两种：标题行里（字标与侧栏开关之间，贴右）；标题行坐不下时在字标下面另起一排（架子，见下）。
// 路线：图标先沿着自己那一行横着滑到座位正下方，再跟着这一行升进标题行、到座位线停住。
// 竖直方向一直骑在行上（和滚动 1:1），所以没有「起飞」那一下；横向在行还没进标题行之前走完。
// 直接斜着飞向座位的话，后来的图标一定会从已经坐好的图标或字标上面压过去——只有这种走法途中
// 只经过自己那一行的名字（名字先淡掉）。
//
// 位置只能是滚动量的函数，不能有任何「追赶 / 缓冲」：显示进度一落后于真实滚动，图标就离开了自己那一行。
// 12-04 维护者录屏：快速甩回顶部时三枚图标斜着飞、互相压住，最后叠在「主页」那一格上停了半秒才弹开——
// 当时进度带 70ms 的追赶，而进度趋近 0 时每枚都落向「起步那一刻的位置」，三行的起步位置恰好都是列表顶上第一行。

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

// 一枚图标的行程。iconY：列表没滚时这一行图标中心的 y；seatY：座位线；range：从起步到落座要滚多少。
// 返回 st0（列表滚到多少时起步）和 y0（起步那一刻图标中心的 y）。离座位线不足 range 的行（架子上贴着标题行的头一行）
// 从 0 起步：它一开始就在座位线上或只差一点，升到线就停（dockPoint 里夹住）。
export function dockTrack(iconY, seatY, range) {
  const st0 = Math.max(0, iconY - seatY - range);
  return { st0, y0: iconY - st0 };
}

// st：列表滚了多少；st0：这一行起步时的滚动量（标题行座位 = 行的上沿刚好碰到标题行下沿）；range：从那一刻到落座要再滚多少。
export function dockProgress(st, st0, range) {
  return range > 0 ? clamp01((st - st0) / range) : 0;
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// p 进度下图标中心的位置。x0：图标在行里的中心 x；cx：座位中心 x；y0：p = 0 时图标中心的 y；seatY：座位线（到了就不再往上）。
// 横向在前一半进度里走完（慢起慢停），竖向线性——就是跟着行走。
export function dockPoint(p, { x0, cx, y0, range, seatY = -Infinity }) {
  return { x: x0 + (cx - x0) * easeInOut(clamp01(p / 0.5)), y: Math.max(seatY, y0 - range * p) };
}

// 名字在进度走到这么多时淡完
export const LAB_FADE = 0.22;

// 这一行名字的不透明度：图标要从名字上面滑过去，名字先让开。
export function labelFade(p) {
  return 1 - clamp01(p / LAB_FADE);
}

// 同一条路线换成「列表滚到哪一段时演哪一截」，给滚动驱动动画用（逐点和 dockProgress + dockPoint 一致）。
// 每段 [起, 止] 是列表的滚动量：
//   show：起步那一刻换手（行里那枚隐身、图标层这枚现身，同一个位置）；
//   x：横移，前一半进度里走完（慢起慢停）；
//   y：竖向骑在行上，和滚动 1:1，从 yA 升到座位线 yB 停住（架子上贴着标题行的头一行 yA 就是座位线，不动）；
//   lab：名字淡掉。
// 段长至少半像素：长度为 0 的段在动画里没有中间态，起止会在同一点上跳。
export function dockSpans({ st0, y0, range, seatY }) {
  const yA = Math.max(seatY, y0), seg = (len) => [st0, st0 + Math.max(0.5, len)];
  return { show: seg(0), x: seg(range / 2), y: seg(yA - seatY), yA, yB: seatY, lab: seg(range * LAB_FADE) };
}
