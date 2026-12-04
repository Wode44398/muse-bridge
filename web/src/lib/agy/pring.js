// 协作头像外圈那道 M3 不定进度弧（AgyPeerDuo 的 .pring）的合成器版关键帧。
//
// 原来：<svg> 整体 1.6s 匀速转 + <circle> 的 stroke-dasharray / dashoffset 一伸一缩（cubic-bezier(.4,0,.2,1)）。
// 这两样都只能在主线程上逐帧算、逐帧重画（<svg> 根元素上的 transform 动画也没走合成器），
// 只要侧栏里有一个协作会话在跑，整页渲染管线就跟着 240Hz 空转（2026-11-29 实测：渲染进程 25%、GPU 进程 25%）。
//
// 现在拆成三层、全是 transform / opacity，由合成器播：
//   · .pr-spin：整体转到「弧起点」的角度 A(t)（含原来的匀速转与 dashoffset 带来的起点前移）；
//   · 右半 / 左半两个半边裁切框，各装一段 180° 圆弧，在框里各自转：右半框里的那段转到 min(L, 180°)、
//     左半框里的转到 max(L, 180°)（L < 180° 时左段整段不显示）——两半拼起来就是从起点顺时针长 L 的一段弧；
//   · 起点那一端被裁成平口，补一颗半笔宽的圆点当圆头。
// 角度按原来那组关键帧和缓动逐点算出，每圈 160 个采样点 + 弧长恰好跨过 180° 的那两刻（左段在这一刻硬切显隐）。
// 相邻采样点只隔 10ms，线性插值与原曲线的差在 0.1° 以内。
// 左半框往右多伸 0.5px：裁切线落在小数像素上时，弧过 180° 那一下底部会露出一道接缝，让左段跨过中线盖住它（同色）。
// 只伸左边：右段在弧最短时（每圈末尾被截到约 6°）起笔圆头离底部中线不到 3°，右框若也伸过去会漏出一小片。

const C = 2 * Math.PI * 10;   // r=10 的圆周长（viewBox 0 0 24 24）
const N = 160;

function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dsx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    let t = x;
    for (let i = 0; i < 8; i++) { const e = sx(t) - x; const d = dsx(t); if (Math.abs(e) < 1e-7 || Math.abs(d) < 1e-6) break; t -= e / d; }
    let lo = 0, hi = 1;
    if (Math.abs(sx(t) - x) > 1e-6) { t = x; while (hi - lo > 1e-7) { if (sx(t) < x) lo = t; else hi = t; t = (lo + hi) / 2; } }
    return sy(t);
  };
}
const ease = bezier(0.4, 0, 0.2, 1);

// 原关键帧：0% { dasharray 3, offset 0 }  50% { 34, -8 }  100% { 3, -62.2 }，每段各自套缓动
function at(u) {
  let len, off;
  if (u <= 0.5) { const p = ease(u / 0.5); len = 3 + 31 * p; off = -8 * p; }
  else { const p = ease((u - 0.5) / 0.5); len = 34 - 31 * p; off = -8 - 54.2 * p; }
  // 圆的路径从 3 点钟方向起笔（距 12 点 90°），起点沿路径前移 -off；整体再匀速转一圈。
  // 原来的虚线周期是 len + 62.2，比周长 62.83 短一点：每圈最后约 6% 那段，这段弧会顶到路径终点（3 点钟）被截短——照样截。
  const s = -off;
  return { A: 90 + s * 360 / C + 360 * u, L: Math.min(len, C - s) * 360 / C };
}

function crossings() {
  const out = [];
  let prev = at(0).L - 180;
  for (let i = 1; i <= 2000; i++) {
    const u = i / 2000, v = at(u).L - 180;
    if ((prev < 0) !== (v < 0)) {
      let lo = (i - 1) / 2000, hi = u;
      for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if ((at(m).L - 180 < 0) === (prev < 0)) lo = m; else hi = m; }
      out.push((lo + hi) / 2);
    }
    prev = v;
  }
  return out;
}

const f = (n) => (Math.round(n * 100) / 100).toString();
const pct = (u) => (Math.round(u * 1e6) / 1e4) + '%';

export function pringKeyframesCss() {
  const us = new Set();
  for (let i = 0; i <= N; i++) us.add(i / N);
  const cross = crossings();
  for (const c of cross) { us.add(Math.max(0, c - 1e-5)); us.add(Math.min(1, c + 1e-5)); }
  const list = [...us].sort((a, b) => a - b);
  const spin = [], right = [], left = [];
  for (const u of list) {
    const { A, L } = at(u);
    spin.push(`${pct(u)}{transform:rotate(${f(A)}deg)}`);
    right.push(`${pct(u)}{transform:rotate(${f(Math.min(L, 180))}deg)}`);
    left.push(`${pct(u)}{transform:rotate(${f(Math.max(L, 180))}deg);opacity:${L > 180 ? 1 : 0}}`);
  }
  return `@keyframes agy-pr-spin{${spin.join('')}}@keyframes agy-pr-r{${right.join('')}}@keyframes agy-pr-l{${left.join('')}}`;
}

let injected = false;
export function ensurePringKeyframes() {
  if (injected || typeof document === 'undefined') return;
  injected = true;
  const el = document.createElement('style');
  el.id = 'agy-pring-keyframes';
  el.textContent = pringKeyframesCss();
  document.head.appendChild(el);
}

export const _test = { at, crossings, C };
