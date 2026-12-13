// 卡的边光：盖在墨层上面的一圈高光（材质见 materials.js 的 edge；暗色主页才有）。通知块、卡边、「收起」键、详情卡同一套画法。
// 为什么不用玻璃着色器里那一圈（2026-12-12 维护者：「边缘那层细高光看着怪怪的，展开的时候会抽搐」「桌面端锯齿感很明显」）：
//   那一圈贴着最外沿、只有半个像素宽，着色器里不带抗锯齿，又压在墨层底下（上半截看不见，下半截露出一条断续的白线）；
//   变形时卡每帧换尺寸，这条不到一个像素的线一会儿采到一会儿采不到。
// 这里的画法：
//   · 一条细线（约 1.25 个设备像素）+ 里侧一层往里化开的柔光，都是 2D 画布的描边，自带抗锯齿；
//   · 亮度跟着边的朝向走（法线和主光的夹角）：四条直边各是一个亮度，四个角按法线转过的角度渐变——迎光的角最亮，
//     背光一侧有一道弱一些的回光，其余一整圈留一层很淡的底，边不断开；
//   · 线整条画在形状里面（路径往里收半个线宽），不靠外面的裁切来收边；
//   · 画布左上角落在整设备像素上，形状按余下的小数画在里面（canvas 元素会被吸附到整像素，不这样画的话
//     卡挪半个像素、边光和卡的边就差半个像素，一明一暗地闪）。
import { squircleCorners, cornerExtent } from './squircle.js';

const H = Math.PI / 2;
const SEG = 8;   // 一个角的 90° 里渐变取几段
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const dprNow = () => Math.min(4, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
/** v（CSS 像素）超出它左边那个整设备像素多少（CSS 像素，0 ≤ 值 < 1/d） */
const frac = (v, d) => { const s = v * d; return Math.max(0, (s - Math.floor(s + 1e-3)) / d); };

/** 法线朝 phi（弧度，屏幕坐标：0 = 右、π/2 = 下）的那一段边有多亮（不透明度）。turn：光向偏多少（弧度）；gain：整体乘多少 */
export function rimAt(e, phi, turn = 0, gain = 1) {
  const d = Math.cos(phi - ((e.from * Math.PI) / 180 + turn));
  return Math.min(1, (e.base + (e.peak - e.base) * sstep(e.wrap, 1, d) + e.back * sstep(e.wrap, 1, -d)) * gain);
}

/** 往 2D 上下文里画一圈边光。坐标是 CSS 像素（调用方先 setTransform 成每 CSS 像素 px 个画布像素）；
 *  x, y, w, h, r：形状；smooth：圆角平滑度（玻璃没画上、块按普通圆角裁时给 0）；edge：材质；turn / gain：变形时的光向偏转与增益 */
export function drawRim(g, { x = 0, y = 0, w, h, r, smooth = 0, edge, px = 1, turn = 0, gain = 1 }) {
  if (!edge || !(w > 1 && h > 1)) return;
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const core = Math.max(0.5, edge.core / px);
  const [gw, gs] = edge.glow || [0, 0];
  // 柔光：几条越来越宽、越来越淡的线叠出一段往里化开的坡（每条的里沿都带抗锯齿）。不用模糊滤镜——详情卡变形时每帧都要重画
  const n = gw > core && gs > 0 ? Math.max(2, Math.min(4, Math.round(((gw - core) * px) / 1.6))) : 0;
  const fall = (t) => gs * (1 - t) * (1 - t);
  const lines = [[core, 1]];
  for (let i = 0; i < n; i++) lines.push([core + ((gw - core) * (i + 1)) / n, fall(i / n) - fall((i + 1) / n)]);
  // 一圈分成八段：四条直边各是一个纯色的细长方块，四个角各描一段曲线、颜色是绕角心的锥形渐变（法线从这条边的朝向转到下一条边的朝向）。
  // 分界落在整画布像素上（往直边中间取整）：角的那一段平头收在分界上，和直边的方块正好接上、不重叠——
  // 重叠的地方会亮一点，各自抗锯齿的接缝会暗一道
  const up = (v) => Math.ceil(v * px - 1e-3) / px, dn = (v) => Math.floor(v * px + 1e-3) / px;
  const p = cornerExtent(w, h, rr, smooth);
  let x1 = up(x + p), x2 = dn(x + w - p), y1 = up(y + p), y2 = dn(y + h - p);
  if (x1 > x2) x1 = x2 = Math.round((x + w / 2) * px) / px;
  if (y1 > y2) y1 = y2 = Math.round((y + h / 2) * px) / px;
  const [c0, c1, c2] = edge.color;
  const col = (a) => `rgba(${c0},${c1},${c2},${a.toFixed(4)})`;
  const A = (phi) => rimAt(edge, phi, turn, gain);
  const conic = (cx, cy, from) => {
    const gr = g.createConicGradient(from, cx, cy);
    for (let i = 0; i <= SEG; i++) gr.addColorStop(i / (SEG * 4), col(A(from + (i / SEG) * H)));
    gr.addColorStop(1, col(A(from)));
    return gr;
  };
  const cT = col(A(-H)), cR = col(A(0)), cB = col(A(H)), cL = col(A(Math.PI));
  const gTR = conic(x2, y1, -H), gBR = conic(x2, y2, 0), gBL = conic(x1, y2, H), gTL = conic(x1, y1, Math.PI);
  const q3 = (v) => v.toFixed(3);
  g.lineJoin = 'round';
  g.lineCap = 'butt';
  for (const [lw, k] of lines) {
    if (!(k > 0) || !(w > 2 * lw && h > 2 * lw)) continue;
    g.globalAlpha = k;
    // 四条直边：贴着形状的边、往里 lw 宽
    if (x2 > x1) { g.fillStyle = cT; g.fillRect(x1, y, x2 - x1, lw); g.fillStyle = cB; g.fillRect(x1, y + h - lw, x2 - x1, lw); }
    if (y2 > y1) { g.fillStyle = cL; g.fillRect(x, y1, lw, y2 - y1); g.fillStyle = cR; g.fillRect(x + w - lw, y1, lw, y2 - y1); }
    // 四个角：线的中心线是往里收半个线宽的同一种圆角；两头各接一小段直线到分界上
    const i = lw / 2, q = squircleCorners(w - lw, h - lw, Math.max(0.01, rr - i), smooth);
    if (!q) continue;
    const X0 = x + i, Y0 = y + i, X1 = x + w - i, Y1 = y + h - i;
    g.lineWidth = lw;
    g.strokeStyle = gTR; g.stroke(new Path2D(`M${q3(x2)} ${q3(Y0)}L${q3(X1 - q.p)} ${q3(Y0)}${q.tr}L${q3(X1)} ${q3(y1)}`));
    g.strokeStyle = gBR; g.stroke(new Path2D(`M${q3(X1)} ${q3(y2)}L${q3(X1)} ${q3(Y1 - q.p)}${q.br}L${q3(x2)} ${q3(Y1)}`));
    g.strokeStyle = gBL; g.stroke(new Path2D(`M${q3(x1)} ${q3(Y1)}L${q3(X0 + q.p)} ${q3(Y1)}${q.bl}L${q3(X0)} ${q3(y2)}`));
    g.strokeStyle = gTL; g.stroke(new Path2D(`M${q3(X0)} ${q3(y1)}L${q3(X0)} ${q3(Y0 + q.p)}${q.tl}L${q3(x1)} ${q3(Y0)}`));
  }
  g.globalAlpha = 1;
}

// 一张边光画布的公共部分：尺寸只长不缩；左上角对到整设备像素（left / top 写成负的小数），形状画在 (fx, fy)
function surface(canvas) {
  let g = null, dpr = 0, lx = '', ly = '', on = false;
  return {
    /** vx, vy：宿主左上角在视口里的位置（CSS 像素）；cw, ch：画布至少要盖住多大（CSS 像素）。返回 { g, d, fx, fy }（已清空、已设好变换） */
    begin(vx, vy, cw, ch) {
      const d = dprNow();
      const fx = frac(vx, d), fy = frac(vy, d);
      const PW = Math.ceil((cw + 1) * d) + 1, PH = Math.ceil((ch + 1) * d) + 1;
      if (d !== dpr || PW > canvas.width || PH > canvas.height) {
        if (d !== dpr) { canvas.width = 0; canvas.height = 0; dpr = d; }
        canvas.width = Math.max(canvas.width, PW);
        canvas.height = Math.max(canvas.height, PH);
        canvas.style.width = canvas.width / d + 'px';
        canvas.style.height = canvas.height / d + 'px';
        g = null;
      }
      g ||= canvas.getContext('2d');
      const l = (-fx).toFixed(4) + 'px', t = (-fy).toFixed(4) + 'px';
      if (l !== lx) { canvas.style.left = l; lx = l; }
      if (t !== ly) { canvas.style.top = t; ly = t; }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(d, 0, 0, d, 0, 0);
      if (!on) { on = true; canvas.dataset.on = '1'; canvas.style.display = 'block'; }
      return { g, d, fx, fy };
    },
    /** 不画了（明亮主页没有边光）：藏起来，标记去掉——样式里认 data-on 来决定要不要留 CSS 的那两道描边 */
    off() { if (on) { on = false; delete canvas.dataset.on; canvas.style.display = 'none'; } },
  };
}

/** 详情卡的边光画布（每帧按卡此刻的几何重画，和卡、玻璃在同一次提交里）。canvas 绝对定位在外壳里。返回 { draw(geo) } */
export function rimCanvas(canvas) {
  const s = surface(canvas);
  let key = '';
  return {
    /** w, h, r：卡此刻的尺寸与圆角（可以是小数）；vx, vy：外壳左上角在视口里的位置；cap：{ w, h } 卡最大会长到多大；
     *  smooth：圆角平滑度；edge：材质的 edge（没有就不画）；turn / gain：见 drawRim */
    draw({ w, h, r, vx = 0, vy = 0, cap = null, smooth = 0, edge = null, turn = 0, gain = 1 }) {
      if (!edge || !(w > 1 && h > 1)) { s.off(); key = ''; return; }
      const kk = `${w.toFixed(3)}|${h.toFixed(3)}|${r.toFixed(2)}|${vx.toFixed(3)}|${vy.toFixed(3)}|${smooth}|${turn.toFixed(4)}|${gain.toFixed(3)}|${dprNow()}|${edge.from}|${edge.peak}`;
      if (kk === key) return;
      key = kk;
      const { g, d, fx, fy } = s.begin(vx, vy, Math.max(cap?.w || 0, w), Math.max(cap?.h || 0, h));
      drawRim(g, { x: fx, y: fy, w, h, r, smooth, edge, px: d, turn, gain });
    },
  };
}

/** 尺寸不常变的那几样（通知块、卡边、「收起」键）的边光：往 node 里挂一张画布（node 须是定位元素、自成层叠上下文）。
 *  引擎每帧量过几何后调 sync()，尺寸、圆角、明暗、亚像素位置没变就什么都不做。返回 { sync(geo), destroy() } */
export function staticRim(node) {
  const canvas = document.createElement('canvas');
  canvas.className = 'gl-rim';
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', zIndex: '1', display: 'none', pointerEvents: 'none' });
  node.append(canvas);
  const s = surface(canvas);
  let key = '', px = NaN, py = NaN, still = 0;
  return {
    /** left, top：node 左上角在视口里的位置；w, h：布局尺寸；scaled：node 此刻带着缩放（换位、按下）——位置不准，不重对；
     *  r / smooth / edge 同上；tag：别的会让画面变的东西（明暗的版本号） */
    sync({ left, top, w, h, scaled = false, r, smooth = 0, edge = null, tag = '' }) {
      if (!edge || !(w > 1 && h > 1)) { s.off(); key = ''; return; }
      const d = dprNow();
      const base = `${w}|${h}|${r.toFixed(2)}|${smooth}|${d}|${tag}`;
      // 亚像素位置：块在动（换位、滚动中）时不追着重画，停稳两帧再对一次；带着缩放时量到的位置不是布局位置，不拿它来对
      const had = key.startsWith(base + '|');
      const moved = left !== px || top !== py;
      px = left; py = top;
      still = moved ? 0 : still + 1;
      if (had && (scaled || still < 2)) return;
      const ax = scaled ? 0 : left, ay = scaled ? 0 : top;
      const kk = `${base}|${frac(ax, d).toFixed(3)}|${frac(ay, d).toFixed(3)}`;
      if (kk === key) return;
      key = kk;
      const o = s.begin(ax, ay, w, h);
      drawRim(o.g, { x: o.fx, y: o.fy, w, h, r, smooth, edge, px: o.d });
    },
    destroy() { canvas.remove(); },
  };
}
