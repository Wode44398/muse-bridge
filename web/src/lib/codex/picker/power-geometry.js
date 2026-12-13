// 强度拉条的分段几何、Persistent 那一格的透镜形状、绕轨粒子——算法与常数照官方 Codex 桌面版的 PowerSlider，
// 这样和官方并排看时位置、手感、粒子轨迹都对得上。没有 DOM，单测见 power-geometry.test.js。

export const ORBIT = 'persistent';
export const SECTION_GAP = 8;

// 段两端到首末档中心的距离：单档那一格本身就是 28px 的圆，多档段两头各留 13px 给滑块
const edge = (len) => (len === 1 ? 14 : 13);

/**
 * 按段排档：lens 是每段的档数（普通档一段，Persistent 单独一段）。
 * 返回每档中心 x、每段左沿与宽度。没有档距（全是单档段）时整体居中。
 */
export function powerLayout(w, lens) {
  const fixed = lens.reduce((s, n) => s + 2 * edge(n) + SECTION_GAP, -SECTION_GAP);
  const intervals = lens.reduce((s, n) => s + n - 1, 0);
  const iw = intervals ? Math.max(0, w - fixed) / intervals : 0;
  let r = intervals ? 0 : (w - fixed) / 2;
  const centers = [];
  const starts = [];
  const widths = [];
  for (const n of lens) {
    const t = r + edge(n);
    starts.push(r);
    widths.push(2 * edge(n) + iw * (n - 1));
    for (let i = 0; i < n; i++) centers.push(t + iw * i);
    r = t + iw * (n - 1) + edge(n) + SECTION_GAP;
  }
  return { centers, starts, widths };
}

/** 往 Persistent 拉：拉过最后一档 distance 才开始计时，退回 retreat 以内就作废；撑满 durationMs 才算锁定。 */
export const PULL = { distance: 80, retreat: 7, durationMs: 1000, unlock: 15, min: 28, edge: 16 };

/**
 * 实际要拉多远：room = 手指从「刚好拉到最后一档」起还能往右走多远（到屏幕右缘）。
 * 宽屏照官方 80px；手机窄屏上最后一档离屏幕边可能只有 50~70px，手指顶到边也拉不满，
 * 这时缩到离屏幕边还留 PULL.edge 处就算拉满，最少 PULL.min（太短一碰就进，撑 1 秒那道门槛还在）。
 */
export function pullDistance(room) {
  if (!Number.isFinite(room)) return PULL.distance;
  return Math.max(PULL.min, Math.min(PULL.distance, room - PULL.edge));
}

/** 拉的程度 p（0..1）→ 滑块朝 ∞ 挪过去多少 px：越往后越紧，拉满也只挪 14.56px。 */
export const pullReach = (p) => 26 * p * (1 - 0.44 * p);

/** 从 Persistent 往左拖、还没脱开时，滑块最多被拽出来的距离（px）。 */
export const RETREAT_GAP = 5.78;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * 透镜：滑块（左边的圆，圆心在 -gap）和 ∞ 那一格（右边的圆，圆心在 0）之间的形状，SVG 坐标以 ∞ 为原点、半径 14。
 * gap ≥ 28 时两圆分开，只画滑块；更近时画成一整块，中间有颈，像水滴融到一起。wobble 让两圆一起鼓一下。
 */
export function lensPath(gap, wobble = 0) {
  const e = Math.max(0, gap);
  const k = clamp01((32 - e) / 12.56) * Math.min(1, e / (32 - 12.56));
  const l = 14 * (1 + 0.12 * k + wobble);
  const i = 14 * (1 - 0.095 * k + wobble);
  const f = (v) => +v.toFixed(3);
  if (e >= 28) return `M${f(-e)} ${f(-l)}a${f(l)} ${f(l)} 0 1 1 0 ${f(2 * l)}a${f(l)} ${f(l)} 0 1 1 0 ${f(-2 * l)}Z`;
  const r = (e / (l + i)) ** 2;
  const a = Math.sqrt(1 - r * r);
  const o = -e + l * r;
  const s = -i * r;
  const d = (s - o) / 2;
  const c = (d * r) / a;
  const dy = (l - i) * a;
  return `M${f(o)} ${f(-l * a)}c${f(d)} ${f(c)} ${f(d)} ${f(dy + c)} ${f(s - o)} ${f(dy)}`
    + `A${f(i)} ${f(i)} 0 1 1 ${f(s)} ${f(i * a)}`
    + `c${f(-d)} ${f(-c)} ${f(-d)} ${f(dy - c)} ${f(o - s)} ${f(dy)}`
    + `A${f(l)} ${f(l)} 0 1 1 ${f(o)} ${f(-l * a)}Z`;
}

/** ∞ 那一格的白圆：两圆快碰上（28..32px）时淡入接住滑块，再近就并进透镜里了。 */
export const capOpacity = (gap) => (gap < 28 ? 0 : clamp01((32 - gap) / 4));

/** 官方的确定性伪随机：同一个 (a, t) 永远同一个 0..1，粒子每次打开都在同样的位置。 */
export function seed(a, t) {
  const r = 43758.5453 * Math.sin((a + 1) * 12.9898 + 78.233 * t);
  return r - Math.floor(r);
}

const DEG = Math.PI / 180;
export const ORBIT_SEEDS = Array.from({ length: 29 }, (_, t) => ({
  x: seed(t, 1),
  y: seed(t, 2),
  phase: 360 * seed(t, 3),
  holdSpeed: 26 + 7 * Math.sin((137.50776 * t + 41) * DEG),
  orbitSpeed: 53 + 18 * Math.sin(75 * t * DEG),
  radius: 0.6 + seed(t, 4),
}));

/**
 * 画一帧绕轨粒子（24px 高的 canvas）。k = 聚拢程度：0 时散在原位，1 时绕着轨道中心转成一圈扁椭圆。
 * ticks 是普通档的位置（0..1），这几颗从档点出发、半径大一点——档点「变成」粒子飞进轨道。
 * sweep 是锁定后的毫秒数（×0.82），一道亮光从 ∞ 往左扫过去，扫到的粒子短暂变大变亮。
 */
export function drawOrbit(ctx, w, ticks, hold, orbit, k, sweep) {
  const B = ORBIT_SEEDS;
  for (let o = 0; o < B.length + ticks.length; o++) {
    const s = B[o % B.length];
    const d = o - B.length;
    const c = d >= 0 ? ticks[d] : undefined;
    const u = c ?? s.x;
    const m = c == null ? orbit * s.orbitSpeed : 180 + orbit * (49 + 3 * d);
    const f = (s.phase + hold * s.holdSpeed + m) * DEG;
    const p = k ** (0.7 + 0.6 * s.x);
    const h = 0.5 + Math.cos(f) * (0.3 + 0.18 * s.x);
    const g = Math.sin(f) * (5 + 5 * s.y);
    const b = Math.max(0, 1 - Math.abs(sweep - (1 - u) * 300 - 50) / 80);
    ctx.globalAlpha = Math.min(1, 3 * k) * (0.4 + 0.4 * s.y + 0.2 * b);
    ctx.beginPath();
    ctx.arc(
      w * (u + (h - u) * p),
      12 + (c == null ? (s.y - 0.5) * 16 * (1 - p) : 0) + g * p,
      (c == null ? s.radius : 1.8) * (1 + b),
      0,
      2 * Math.PI,
    );
    ctx.fill();
  }
}

/**
 * 绕轨粒子的状态推进一帧（ms）。st 由调用方保存：{ k, hold, orbit, speed, since }。
 * join 0..1 = 锁定程度；gap = 滑块离 ∞ 多远；prog = 撑住计时 0..1；fast = 开着速度档。
 * 返回 { sweep, wobble, idle }：idle 表示已经散完、可以停掉循环。
 */
export function stepOrbit(st, now, dt, { join, gap, prog, fast }) {
  const f = clamp01(join);
  const p = clamp01((32 - gap) / 12.56);
  const h = (1 - Math.cos(Math.PI * prog)) / 2;
  const g = Math.max(f, h + (1 - h) * 0.42 * p);
  st.k = g === 0 ? st.k * 0.02 ** (dt / 280) : g + (st.k - g) * Math.exp(-dt / 90);
  st.speed += ((fast ? 1.8 : 1) - st.speed) * Math.min(1, dt / 100);
  const b = (dt / 1000) * st.speed;
  let v = Infinity;
  if (f > 0) {
    st.since ??= now;
    v = now - st.since;
    const t = clamp01((0.82 * v - 620) / 440);
    st.orbit += 0.82 * b * (1 - 0.35 * t);
  } else {
    st.since = null;
    st.hold += b;
  }
  const wobble = v < 162 ? 0.245 * Math.sin((Math.PI * v) / 162) : 0;
  const idle = g === 0 && st.k < 0.02;
  if (idle) st.k = 0;
  return { sweep: 0.82 * v, wobble, idle };
}
