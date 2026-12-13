// 拖卡片时「往哪拖 = 什么意思」的判定（纯函数，不碰 DOM；外壳 Workbench 在拖动中每帧问它）。
//
// 由外到内三层，越往外推越管全局：
//   ① 工作区的四条边（含边外面：左边那片对话、顶上那条带）→ 占一整列 / 一整行（通栏）
//   ② 另一张卡的四条边带 → 和它并排 / 叠在它上下（只把它那一格一分为二）
//   ③ 另一张卡的正中 → 同一叠 / 同一排里是排序（过半就换位）；别处的卡是互换（形状不动、只换住户）
//
// 判定用的那张「地图」是拿起卡片那一刻的排布（rects / box），整个拖动过程不变：屏幕上同一个位置永远是同一个意思。
// 别的卡实时让位只是把结果演给人看，不反过来改变瞄的目标——一把拖到早就看好的位置，途中掠过别的区、
// 预览怎么变，落点的含义都不会跟着变。
//
// 起手就压着的边带不算（抓着标题往下拖只是排序，不会被当成「并排」；横着拖到旁边那张卡上是互换，不会被当成「叠在它上面」）：
// 要朝那条边再走 ARM，或者指针离开过那条带再回来（是特意过来的）才算。卡的边带按一个方向的范围判：
// 左右带看横坐标、上下带看纵坐标——标题行都在卡的顶上，只看是否落在带的矩形里的话这条保护等于没有。
// 放不下的摆法不给，但会说出是哪一种放不下（block），外壳据此在边上说明原因。
import { remove, insertBeside, insertRoot, rootHint, siblings, swap, skey } from './tiles.js';

// 拖动的手感参数（px、px/s、ms）：起拖门槛、朝边再走多远才算、多快算「还在路上」、换过预览后多大的抖动不算、
// 贴窗口右缘停多久、多快算「甩」、甩的时候往前推多久
// SLOP 12-13 由 5 提到 8：点标题时鼠标手抖一下就起拖，松手后卡片重挂、列表滚动位置丢了（维护者：收紧一点点，别难拖）
export const TUNE = { SLOP: 8, ARM: 28, FAST: 900, GUARD: 10, DWELL: 200, FLICK: 1100, FLICK_T: 0.2 };
const EDGES = ['left', 'right', 'top', 'bottom'];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 工作区四条边带的厚度
export const bands = (box) => ({ ex: clamp(box.w * 0.11, 36, 64), ey: clamp(box.h * 0.045, 24, 36) });

// tree = 起手时摆着的树；id = 拖着的那张；rects = 各卡此刻的矩形；box = 卡片区；p0 = 按下的那一点（同一坐标系）
// fits(tree) = 这种摆法放不放得下；lack(tree) = 放不下时差多少（原样带进 block）
export function createIntent({ tree, id, rects, box, p0, fits = () => true, lack = () => null }) {
  const T0 = tree, key0 = skey(T0), R = remove(T0, id);
  const b = bands(box);
  const stay = { kind: 'stay', tree: T0, key: key0 };
  const zones = {};
  // 起手就压着哪条边带：那条先不算
  const arm = { left: !(p0.x < box.x + b.ex), right: !(p0.x > box.x + box.w - b.ex), top: !(p0.y < box.y + b.ey), bottom: !(p0.y > box.y + box.h - b.ey) };

  function finish(t, kind, meta) {
    if (!t || !fits(t)) return null;
    const key = skey(t);
    if (key === key0) return stay;
    return { kind, tree: t, key, ...meta };
  }
  const rootTree = (edge) => insertRoot(R, id, edge, rootHint(T0, id));
  // 贴窗口右缘那条边要停一下才算（往右拖出窗口必经这里）
  const rootCand = (edge) => finish(rootTree(edge), 'root', { edge, dwell: edge === 'right' });

  // 四条边能不能放（放得下、且不等于原样）；放不下的记下差多少
  const edges = {}, tight = {};
  for (const e of EDGES) {
    const c = R ? rootCand(e) : null;
    edges[e] = !!c && c.kind !== 'stay';
    tight[e] = R && !c ? lack(rootTree(e)) : null;
  }

  // 一张卡上有哪些区。地图不变，所以每张卡只算一次。
  function cardZones(t) {
    if (zones[t]) return zones[t];
    const r = rects[t], sib = siblings(T0, id, t);
    const mk = (side) => finish(insertBeside(R, id, t, side, sib), 'beside', { t, side });
    const z = { r, sib, sw: clamp(r.w * 0.26, 44, 140), vh: Math.max(36, r.h * 0.3), left: mk('left'), right: mk('right'), top: mk('top'), bottom: mk('bottom'), center: null };
    if (!sib) z.center = finish(swap(T0, id, t), 'swap', { t });
    // 起手那一点压没压在这条带的范围里：没压着的一开始就算
    z.armed = bandHit(z, p0);
    for (const k in z.armed) z.armed[k] = !z.armed[k];
    return (zones[t] = z);
  }
  // 这一点落在哪几条带的范围里（左右带看横坐标、上下带看纵坐标）
  function bandHit(z, q) {
    const r = z.r;
    return {
      left: q.x >= r.x && q.x <= r.x + z.sw, right: q.x >= r.x + r.w - z.sw && q.x <= r.x + r.w,
      top: q.y >= r.y && q.y <= r.y + z.vh, bottom: q.y >= r.y + r.h - z.vh && q.y <= r.y + r.h,
    };
  }
  // 这条边带此刻算不算：起手没压着它、或指针离开过它的范围再回来（特意过来的）、或朝这条边又走了 ARM
  function liveSides(z, p) {
    const a = z.armed;
    return {
      left: a.left || p0.x - p.x >= TUNE.ARM, right: a.right || p.x - p0.x >= TUNE.ARM,
      top: a.top || p0.y - p.y >= TUNE.ARM, bottom: a.bottom || p.y - p0.y >= TUNE.ARM,
    };
  }

  // 指针在 p：回 { cand, block }。cand 恒有（没别的意思就是 stay）；block = 压着一个此刻放不下的区。
  // flick = 这是按松手速度往前推出来的落点：边带不用再「朝它走一段」。
  function at(p, { flick = false } = {}) {
    let block = null;
    if (!R) return { cand: stay, block };   // 只开着这一张：没什么可排的
    // ① 工作区的四条边（边外面也算）
    const inB = { left: p.x < box.x + b.ex, right: p.x > box.x + box.w - b.ex, top: p.y < box.y + b.ey, bottom: p.y > box.y + box.h - b.ey };
    const travel = { left: p0.x - p.x, right: p.x - p0.x, top: p0.y - p.y, bottom: p.y - p0.y };
    for (const e of EDGES) {
      if (!inB[e]) arm[e] = true;
      else if (!arm[e] && travel[e] >= TUNE.ARM) arm[e] = true;
    }
    for (const e of EDGES) {
      if (!inB[e] || !(arm[e] || flick)) continue;
      const c = rootCand(e);
      if (c) return { cand: c, block };
      if (!block) block = { kind: 'root', edge: e, lack: tight[e] };
    }
    // ② ③ 最近的那一格（落在自己原来的格子里 = 放回原位）
    let best = '', bd = Infinity;
    for (const k in rects) {
      const r = rects[k];
      const dist = Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
      if (dist < bd) { bd = dist; best = k; }
    }
    if (!best || best === id) return { cand: stay, block };
    const z = cardZones(best), r = z.r;
    const q = { x: clamp(p.x, r.x, r.x + r.w), y: clamp(p.y, r.y, r.y + r.h) };
    // 指针此刻不在哪条带的范围里，那条带从此就算（再回来是特意的）
    const hit = bandHit(z, p);
    for (const k in hit) if (!hit[k]) z.armed[k] = true;
    const live = liveSides(z, p);
    const inBand = [['left', (q.x - r.x) / z.sw], ['right', (r.x + r.w - q.x) / z.sw], ['top', (q.y - r.y) / z.vh], ['bottom', (r.y + r.h - q.y) / z.vh]]
      .filter((e) => e[1] < 1 && live[e[0]]).sort((a, c) => a[1] - c[1]);
    if (inBand.length && !z[inBand[0][0]] && !block) {
      const side = inBand[0][0];
      block = { kind: 'beside', side, t: best, lack: lack(insertBeside(R, id, best, side, z.sib)) };
    }
    const near = inBand.filter((e) => z[e[0]]);
    if (near.length) return { cand: z[near[0][0]], block };
    if (z.sib) {
      // 同一叠 / 同一排里的卡：过半就换位（普通列表排序的手感）
      const side = z.sib.axis === 'row' ? (q.x < r.x + r.w / 2 ? 'left' : 'right') : (q.y < r.y + r.h / 2 ? 'top' : 'bottom');
      return { cand: z[side] || stay, block };
    }
    return { cand: z.center || stay, block };
  }

  return { id, T0, R, key0, stay, edges, tight, arm, box, bands: b, at, cardZones, liveSides };
}

export const blockKey = (b) => (b ? `${b.kind}:${b.edge || b.side}:${b.t || ''}` : '');
