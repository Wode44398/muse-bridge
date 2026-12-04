// agy 侧栏的回主页键：bridge 的标「月桥」，用 agy 的失重语言来演。
// 几何照 scripts/brand/mark.cjs 的比例画在 20 网格、显示 26px（触屏 28px）：拱 R5、两端离水 14°、拱的笔画 1.35 格（≈ 字标竖笔），
// 水面与倒影 0.85 格（≈ 旁边 Material 300 图标的线宽），倒影平时 0.48、自上而下再淡到五分之一。
// 动作：悬停 / 键盘聚焦＝拱离水浮起并失重浮沉（倒影随高度淡到一成，否则拱、水面、倒影三层等距像一张笑脸）；
// 按下＝落回水面、压扁、水面一伸、倒影合拢成整圆；松手蓄力弹回。弹簧同 springs.js，档位取 motion.js 的 M3 Expressive。
// 设计稿：bridge build/bridge前端设计/agy-sidebar-head-demo（「回主页键 · 月桥」那张卡）。
import { Spring, stepAll } from './springs.js';
import { SPRING, reducedMotion } from './motion.js';

export const BM = { cx: 10, wy: 10, R: 5, arch: 1.35, half: 7.4, line: 0.85, refl: 0.85, gap: 14, lift: 1.9, bob: 0.24, squash: 0.84, base: 0.48 };
/** 整枚标（连倒影）的最低点在 20 网格里的 y：对齐字标基线用 */
export const BM_FOOT = (BM.wy + BM.R + BM.refl / 2) / 20;

const BOB_T = 2.8; // 浮沉一周（秒）
const f = (n) => n.toFixed(3);
const about = (dy, sy) => `translate(0 ${f(dy)}) translate(${BM.cx} ${BM.wy}) scale(1 ${sy.toFixed(4)}) translate(${-BM.cx} ${-BM.wy})`;

/** 把一组值写到标上。y：拱离水的高度（倒影镜像往下）；s：竖向压扁（以水面为轴）；moon：倒影合拢 0→1；ws：水面横向伸缩 */
export function applyBridge(el, { y = 0, s = 1, moon = 0, ws = 1 }) {
  const { arch, refl, reflPath, water } = el;
  arch.setAttribute('transform', about(-y, s));
  refl.setAttribute('transform', about(y, s));
  const m = Math.max(0, Math.min(1, moon));
  const gap = BM.gap * (1 - m);
  reflPath.setAttribute('stroke-dasharray', `${(180 - 2 * gap).toFixed(2)} 400`);
  reflPath.setAttribute('stroke-dashoffset', f(-gap));
  const far = Math.max(0, Math.min(1, y / BM.lift));
  refl.setAttribute('opacity', f((BM.base + (1 - BM.base) * m) * (1 - 0.78 * far)));
  water.setAttribute('transform', `translate(${BM.cx} ${BM.wy}) scale(${ws.toFixed(4)} 1) translate(${-BM.cx} ${-BM.wy})`);
}

function model() {
  const m = {
    lift: new Spring(0, ...SPRING.spatial),
    sq: new Spring(1, ...SPRING.fastSpatial),
    moon: new Spring(0, ...SPRING.effects),
    amp: new Spring(0, 90, 1), // 浮沉幅度：慢慢淡入淡出，不跳
    ws: new Spring(1, ...SPRING.fastSpatial),
    t: 0, prs: false,
  };
  const all = [m.lift, m.sq, m.moon, m.amp, m.ws];
  m.set = (hov, prs) => {
    const wasPrs = m.prs;
    m.prs = prs;
    if (prs) {
      m.lift.tune(...SPRING.fastSpatial).to(0); m.sq.tune(...SPRING.fastSpatial).to(BM.squash);
      m.moon.to(1); m.amp.to(0);
      if (!wasPrs) m.ws.kick(1.3);
    } else if (hov) {
      // 刚松手：蓄着的力弹回半空，阻尼放低带一点过冲
      m.lift.tune(...(wasPrs ? [800, 0.5] : SPRING.spatial)).to(BM.lift); m.sq.tune(800, 0.45).to(1);
      m.moon.to(0); m.amp.to(1);
    } else {
      m.lift.tune(...SPRING.spatial).to(0); m.sq.tune(...SPRING.fastSpatial).to(1);
      m.moon.to(0); m.amp.to(0);
    }
  };
  m.step = (dt) => { stepAll(all, dt); m.t += Math.min(dt, 1 / 30); };
  m.vals = () => ({ y: m.lift.x + BM.bob * Math.max(0, m.amp.x) * Math.sin((m.t / BOB_T) * Math.PI * 2), s: m.sq.x, moon: m.moon.x, ws: m.ws.x });
  m.idle = () => all.every((s) => s.settled()) && m.amp.x < 0.002;
  m.snap = () => { for (const s of all) { s.x = s.target; s.v = 0; } m.amp.x = 0; };
  return m;
}

/**
 * 挂到宿主按钮上：鼠标悬停 / 键盘聚焦 = 浮起；按下 = 落水成月。只在有弹簧没停时跑 rAF，停稳即停。
 * el：{ arch, refl, reflPath, water } 四个节点。返回解绑函数。
 */
export function armBridge(host, el) {
  const m = model();
  let raf = 0, last = 0, hov = false, prs = false;
  applyBridge(el, m.vals());
  const loop = (now) => {
    const dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    m.step(dt);
    applyBridge(el, m.vals());
    if (m.idle()) { raf = 0; last = 0; } else raf = requestAnimationFrame(loop);
  };
  const kick = () => {
    m.set(hov, prs);
    if (reducedMotion()) { m.snap(); applyBridge(el, m.vals()); return; }
    if (!raf) { last = 0; raf = requestAnimationFrame(loop); }
  };
  const on = {
    pointerenter: (e) => { if (e.pointerType === 'mouse') { hov = true; kick(); } },
    pointerleave: () => { hov = false; prs = false; kick(); },
    pointerdown: (e) => { if (e.button === 0 || e.pointerType !== 'mouse') { prs = true; kick(); } },
    pointerup: () => { if (prs) { prs = false; kick(); } },
    pointercancel: () => { if (prs) { prs = false; kick(); } },
    focus: () => { if (host.matches(':focus-visible')) { hov = true; kick(); } },
    blur: () => { hov = false; prs = false; kick(); },
  };
  for (const [k, fn] of Object.entries(on)) host.addEventListener(k, fn);
  return () => {
    for (const [k, fn] of Object.entries(on)) host.removeEventListener(k, fn);
    if (raf) cancelAnimationFrame(raf);
  };
}
