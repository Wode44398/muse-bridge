// 月尘的桥拱此刻画在屏幕的哪里：在主页上按住桥拱调天色（lib/archSky.svelte.js）靠它认手指有没有落在拱上、落在拱的几分处。
// 纯函数，没有依赖。
//
// 取景抄自 public/wallpaper/moondust.js 的 camFor（安卓原生版 nh/MoonDust.java 是同一套数），不去问壁纸页：
// 手机 App 里月尘由原生画，那时根本没有壁纸页可问。moondustArch.test.js 拿壁纸页的源码逐档宽高比对过，那边改了取景这边会红。
// 视差和镜头自己的游走不算进来：镜头始终对准拱脚圆心，拱在画面上只挪几个像素，落在命中的余量里。
const RM = 9.3, HW = 1.15;          // 拱圈中线半径、半厚（米），同着色器里的 RM / HW
const END = 0.06;                   // 两头各留一小段：手指到不了拱脚正下方也能调到全亮 / 全黑（手机上拱脚离屏幕边只有十来像素）
const N = 64;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** 底片镜头：宽高比 → 位置、朝向、视野（同 moondust.js 的 camFor） */
export function camFor(aspect) {
  const fovY = lerp(30, 50, sstep(1.25, 0.5, aspect)) * Math.PI / 180;
  const tanY = Math.tan(fovY / 2), tanX = tanY * aspect;
  const R = RM + HW;
  let D = R / (lerp(0.56, 0.50, sstep(0.6, 1.2, aspect)) * tanY);
  D = Math.max(D, R / (lerp(0.94, 0.84, sstep(0.6, 1.2, aspect)) * tanX));
  const camH = 0.031 * D;
  const yaw = lerp(0.05, 0.085, sstep(0.6, 1.3, aspect));
  const pos = [-Math.tan(yaw) * D, camH, D];
  const horiz = Math.hypot(pos[0], pos[2]);
  const yc = lerp(0.50, 0.535, sstep(0.6, 1.3, aspect));
  const angAim = Math.atan2(-camH, horiz) - Math.atan((1 - 2 * yc) * tanY);
  const fwd = norm([-pos[0], 0, -pos[2]]);
  const aim = [pos[0] + fwd[0] * horiz, camH + Math.tan(angAim) * horiz, pos[2] + fwd[2] * horiz];
  return { tanX, tanY, D, pos, aim };
}

/**
 * 一块 w × h（CSS 像素）的画面里，桥拱中线的折线和半厚。
 * @returns {{ pts: [number, number][], half: number }} pts 从左拱脚到右拱脚；half 是拱圈画出来的半厚（像素）
 */
export function archOn(w, h) {
  const C = camFor(w / h);
  const f = norm(sub(C.aim, C.pos)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
  const at = (x, y) => {
    const d = sub([x, y, 0], C.pos), z = dot(d, f);
    return [(dot(d, r) / z / C.tanX * 0.5 + 0.5) * w, (0.5 - dot(d, u) / z / C.tanY * 0.5) * h];
  };
  const pts = [];
  for (let i = 0; i <= N; i++) { const a = Math.PI * (1 - i / N); pts.push(at(RM * Math.cos(a), RM * Math.sin(a))); }
  const top = at(0, RM + HW), low = at(0, RM - HW);
  return { pts, half: Math.hypot(top[0] - low[0], top[1] - low[1]) / 2 };
}

/**
 * 屏幕上一点离桥拱最近处。
 * @returns {{ sky: number, dist: number, tx: number, ty: number }}
 *   sky：那一处对应的天色，0 = 左拱脚（全亮）… 1 = 右拱脚（全黑）；手指滑到拱脚以下就停在那一头。
 *   dist：离中线多少像素；tx / ty：那一处沿拱往右走的方向（单位向量）
 */
export function nearArch(arch, x, y) {
  const P = arch.pts;
  let best = { dist: Infinity, u: 0, tx: 1, ty: 0 };
  for (let i = 0; i < P.length - 1; i++) {
    const [ax, ay] = P[i], ex = P[i + 1][0] - ax, ey = P[i + 1][1] - ay, len = Math.hypot(ex, ey);
    const k = clamp(((x - ax) * ex + (y - ay) * ey) / (len * len), 0, 1);
    const dist = Math.hypot(x - ax - ex * k, y - ay - ey * k);
    if (dist < best.dist) best = { dist, u: (i + k) / (P.length - 1), tx: ex / len, ty: ey / len };
  }
  return { sky: clamp((best.u - END) / (1 - 2 * END), 0, 1), dist: best.dist, tx: best.tx, ty: best.ty };
}
