// 按下态透镜（kit「Knob · Pressed」：Shadow 模糊环 + Glass Effect + Specular Light）——开关、滑块、Tab 指示器共用。
// 静止时就是一枚实心旋钮（CSS 胶囊）；按下进度 p 驱动：玻璃各层 alpha·p、折射带宽·p（8 档预烘）、实心表面 1−p、
// Kyant 的过渡磨砂 blur(8dp·(1−p))。玻璃滤镜在第一次按下时才建（一页几十个开关，静止时零滤镜、零开销）；
// 建它要的 8 档位移图、滤镜图的着色器趁空闲先备好（lib/liquid/warm.js），头一次按下才不掉帧。
// WebKit / Firefox 没有 backdrop-filter: url()（LIQUID === false）：同一颗透镜改在画布上算（bead.js），折射的是控件自己报的那几块颜色（opt.under）。
import { Material, LIQUID, fieldBaker } from './glass.js';
import { KIT } from './kit.js';
import { clamp } from './core.js';
import { warmBake, warmAct } from './warm.js';
import { Bead, beadFieldFor, beadScale, punch } from './bead.js';

// Kyant 的过渡磨砂 blur(8dp·(1−p))：安卓 RenderEffect 半径 → σ = 0.57735·r + 0.5
const androidSigma = (r) => (r > 0 ? .57735 * r + .5 : 0);
// 透镜取样柔化：kit 画板（@3x）里磨砂为 0 的按下透镜边缘比直算更柔，等效背景先过 σ≈0.5pt 模糊（样稿逐像素拟合）
const BASE_BLUR = .5;
// 排练时把按下进度分这么多档扫完：过渡磨砂的 σ 从 5 降到 0.5，每落进一档新的采样数就是一条新管线
const SWEEP = 8;

const el = (tag, cls, parent, style, before) => {
  const e = document.createElement(tag);
  e.className = cls;
  if (style) Object.assign(e.style, style);
  if (before) parent.insertBefore(e, before); else parent.appendChild(e);
  return e;
};

export class PressedLens {
  // host：放透镜的容器（组件帧坐标，自身不能建层叠上下文）；kind：'toggle' | 'slider' | 'indicator'
  // frame：透镜帧尺寸（kit 按下态，静止时由 transform 缩回）；opt：{ solid, surface（CSS 颜色）, dark }
  // opt.z：给透镜的各元素统一 z-index（挂在页面根上、要压过别的层时用）
  // opt.under(put, first)：透镜底下有哪几块纯色圆角矩形，从底到顶逐块 put(元素, x, y, w, h, 圆角, [r, g, b, a])（宿主坐标、0–1）。
  //   只有画布版用：每帧按它们现在的样子算折射，并把这些元素在透镜盖住的地方挖掉；first＝这次按下的头一帧（重读颜色用）。不给就不折射。
  // opt.done()：画布版收起了（松手、换明暗、销毁），under 里临时改过什么在这里还回去
  constructor(host, kind, frame, opt = {}) {
    this.host = host; this.kind = kind; this.frame = frame; this.opt = opt;
    this.surface = opt.surface || '#fff';
    const [fw, fh] = frame;
    this.group = el('div', 'lq-lens', host, { position: 'absolute', left: '0', top: '0', width: fw + 'px', height: fh + 'px', transformOrigin: `${fw / 2}px ${fh / 2}px`, pointerEvents: 'none', willChange: 'transform' });
    if (opt.z != null) this.group.style.zIndex = String(opt.z);
    this.ring = el('div', 'lq-ring', this.group, { position: 'absolute', boxSizing: 'border-box', border: '1px solid #000', opacity: '0' });
    this.solid = el('div', 'lq-solid', this.group, { position: 'absolute', background: this.surface });
    const src = KIT.knobPressed(kind === 'slider' ? 'slider' : 'toggle');
    const fit = (L) => ({ ...L, w: fw + (L.w - src.frame.w), h: fh + (L.h - src.frame.h) });
    const [sh, ge, sp] = src.layers.map(fit);
    // 模糊环：Shadow 帧（INSIDE 1px 黑描边 + LAYER_BLUR 6，σ≈0.4227·6），在玻璃下面、玻璃会采到它
    Object.assign(this.ring.style, { left: sh.x + 'px', top: sh.y + 'px', width: sh.w + 'px', height: sh.h + 'px', borderRadius: Math.min(sh.r, sh.h / 2) + 'px', filter: `blur(${(.4227 * sh.effects[0].radius).toFixed(2)}px)` });
    this.ringOpacity = sh.opacity;
    this.shade = sh;
    Object.assign(this.solid.style, { left: sp.x + 'px', top: sp.y + 'px', width: sp.w + 'px', height: sp.h + 'px', borderRadius: Math.min(sp.r, sp.w / 2, sp.h / 2) + 'px' });
    if (opt.shadow) this.solid.style.boxShadow = opt.shadow;
    if (opt.solid === false) this.solid.style.display = 'none';
    this.layers = [ge, sp];
    this.mat = null; this.glassEl = null;
    this.active = null; this.lastP = -1; this.T = '';
    this.at = null; this.acting = false;
    // 预热：这个尺寸的位移图趁空闲先烘；同款透镜里挑一枚在屏上的，把按下的全过程排练一遍
    if (LIQUID) {
      this.unbake = warmBake(`lens|${kind === 'slider' ? 'slider' : 'toggle'}|${fw}x${fh}`, fieldBaker(this.spec()));
      this.warm = warmAct('lens|' + kind, host, () => this.rehearse());
    } else {
      this.holes = new Set();
      this.unbake = warmBake(`bead|${kind}|${fw}x${fh}|${!!opt.dark}`, () => { this.field(); return false; });
    }
  }
  field() { return beadFieldFor(this.layers, !!this.opt.dark, beadScale(this.layers[0].w, this.layers[0].h)); }
  // 材质规格（真按下与预热共用一份，位移图才对得上同一个缓存键）
  spec() {
    return {
      layers: this.layers.map((L) => ({ ...L })), dark: !!this.opt.dark, dynamicDepth: true,
      // 透镜小、只在按下时挂着：场按设备分辨率烘（1x 的位移图在手机 WebView 上放大后折射带会出方块台阶）
      fieldDpr: 3,
      // 折射取色超采样 6 相位（glass.js Material.build）：不加时折返带把开关轨道的边拉成一排黑梳齿，拖动时还闪。
      // 透镜只有 60×40、只在按下时挂着，多出的 10 个节点开销很小
      aa: 6,
      // 实心表面（kit 静止态旋钮）：放在 Specular 层的形状上，不透明度 = 1 − 按下进度
      extraFills: this.opt.solid === false ? [] : [{ layer: 1, css: this.surface, opacity: 1 }],
    };
  }
  ensure() {
    if (this.mat || !LIQUID) return;
    this.glassEl = el('div', 'lq-glass', this.host, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
    this.mat = new Material(this.spec());
    this.mat.attach(this.glassEl);
    this.mat.mount(this.host);
    if (this.opt.z != null) for (const e of this.mat.els) e.style.zIndex = String(this.opt.z);
    this.mat.setVisible(false);
  }
  setSurface(css) {
    if (css === this.surface) return;
    this.surface = css;
    this.solid.style.background = css;
    this.mat?.setExtraColor(0, css);
  }
  // 排练（warm.js 在空闲时调）：材质各层以 1% 不透明度叠在原样显示的旋钮上，把按下进度从头扫到尾——看不出来，
  // 但滤镜图（磨砂各档采样数、折射、各层混合）都真画过一遍，着色器就此编好。演完把材质拆掉，回到「从没按过」。
  // 扫的时候玻璃跟真按下一样从静止大小长到按下的大小（磨砂半径随缩放走，落在哪一档采样数跟着变），每一档都在宿主的
  // 原位、正中、另一侧各画一帧，正中那帧隔一档错开小半个像素：玻璃贴着合成面边缘还是整个在里面、落在整像素上还是
  // 半道上，取背景用的都不是同一套采样方式——拖着开关 / 指示器走一趟几种都会碰到。
  *rehearse() {
    if (this.mat) return true;            // 已经真按过：该编的早编了
    const at = this.at;
    if (this.active || !at) return false;
    this.ensure();
    const m = this.mat, g = this.glassEl;
    if (!m) return false;
    const [fw, fh] = this.frame, vis = this.group.style.visibility, hw = this.host.clientWidth || fw, xs = [at[0], hw / 2, hw - at[0]];
    this.acting = true;
    try {
      m.setOpacity(.01);
      m.setVisible(true);
      // 模糊环在旋钮组里；没有实心旋钮的指示器静止时整组藏着，排练时一并露出（环自己也只有 1%）
      this.group.style.visibility = 'visible';
      this.ring.style.opacity = '.01';
      for (let i = 0; i <= SWEEP; i++) {
        const q = i / SWEEP;
        m.set({ alpha: [1, 1], depth: q, preBlur: Math.max(androidSigma(8 * (1 - q)), BASE_BLUR), extra: [1 - q] });
        for (let j = 0; j < 3; j++) {
          const x = xs[j] + (j === 1 && i % 2 ? .37 : 0);
          m.transform(`translate(${(x - fw / 2).toFixed(3)}px, ${(at[1] - fh / 2).toFixed(3)}px) scale(${(at[2] + (1 - at[2]) * q).toFixed(5)}, ${(at[3] + (1 - at[3]) * q).toFixed(5)})`, fw / 2, fh / 2);
          yield;
        }
      }
      return true;
    } finally {
      this.acting = false;
      m.destroy(); g.remove();
      if (this.mat === m) { this.mat = null; this.glassEl = null; }
      this.group.style.visibility = vis;
      this.ring.style.opacity = '0';
    }
  }
  // 换主题：材质按新的明暗重建（下次按下时）
  setDark(dark) {
    if (!!dark === !!this.opt.dark) return;
    this.warm?.halt();
    this.opt.dark = !!dark;
    if (this.mat) { this.mat.destroy(); this.glassEl.remove(); this.mat = null; this.glassEl = null; this.active = null; this.lastP = -1; }
    if (this.bead) { this.endBead(); this.bead.destroy(); this.bead = null; this.active = null; this.lastP = -1; }
  }
  destroy() { this.warm?.off(); this.unbake?.(); this.mat?.destroy(); this.endBead(); this.group.remove(); this.glassEl?.remove(); }
  endBead() {
    if (!this.bead?.on) return;
    this.bead.on = false; this.bead.show(false);
    this.fill();
    this.opt.done?.();
  }
  // 挖过洞的元素补回去（keep：这一帧还盖着的那几个）
  fill(keep) { if (this.holes) for (const el of this.holes) if (!keep?.has(el)) { el.style.clipPath = ''; this.holes.delete(el); } }
  // 画布版的一帧。底下的颜色、宽度每帧都可能在变（开关在换色、滑块在长），所以不看按下进度变没变，数对不上才重画
  drawBead(q) {
    const first = !this.bead?.on, [fw, fh] = this.frame, [cx, cy, sx, sy] = this.at, shapes = [], keep = new Set();
    this.bead ||= new Bead(this.group, this.solid, this.layers, !!this.opt.dark);
    if (first) { this.bead.on = true; this.bead.show(true); this.bead.key = ''; }
    const F = this.bead.F, r = Math.min(this.layers[0].r, F.w / 2, F.h / 2), hw = F.w / 2 * sx - .4, hh = F.h / 2 * sy - .4;
    this.opt.under?.((el, x, y, w, h, rr, c) => {
      shapes.push({ x, y, w, h, r: rr, c });
      if (el) { punch(el, w, h, cx - x, cy - y, hw, hh, [Math.min(r * sx, hw), Math.min(r * sy, hh)]); keep.add(el); this.holes.add(el); }
    }, first);
    this.fill(keep);
    const key = q.toFixed(3) + (shapes.length ? [cx, cy, sx, sy].map((v) => v.toFixed(2)).join() + shapes.map((s) => [s.x, s.w, ...s.c].map((v) => v.toFixed(3))).join('|') : '');
    if (key === this.bead.key) return;
    this.bead.key = key;
    const s = this.shade;
    this.bead.paint({ q, frame: [fw, fh], at: this.at, sigma: Math.max(androidSigma(8 * (1 - q)), BASE_BLUR), shapes, ring: { x: s.x, y: s.y, w: s.w, h: s.h, r: s.r, sigma: .4227 * s.effects[0].radius, a: s.opacity } });
  }
  // cx, cy：透镜中心（宿主坐标）；scaleX/Y：相对按下帧的缩放；p：按下进度
  render(cx, cy, scaleX, scaleY, p) {
    const [fw, fh] = this.frame;
    const T = `translate(${(cx - fw / 2).toFixed(3)}px, ${(cy - fh / 2).toFixed(3)}px) scale(${scaleX.toFixed(5)}, ${scaleY.toFixed(5)})`;
    this.at = [cx, cy, scaleX, scaleY];   // 排练要照着摆
    const q = clamp(p, 0, 1), on = q >= 1e-3;
    if (on && this.acting) this.warm.halt();   // 排练途中真动了（键盘、外部改值不经指针事件，warm.js 拦不到）：先收掉排练
    if (on && !this.mat) this.ensure();
    if (T !== this.T) {
      this.T = T;
      this.group.style.transform = T;
      if (this.mat && this.active !== false) this.mat.transform(T, fw / 2, fh / 2);
    }
    if (!LIQUID && on) this.drawBead(q);
    if (Math.abs(q - this.lastP) < 1e-4 && on === this.active) return;
    this.lastP = q;
    this.ring.style.opacity = (this.ringOpacity * q).toFixed(4);
    if (this.mat) this.mat.set({ alpha: [q, q], depth: q, preBlur: Math.max(androidSigma(8 * (1 - q)), BASE_BLUR), extra: [1 - q] });
    else if (!LIQUID) this.solid.style.opacity = on ? (1 - q).toFixed(4) : '';
    // 按下进度为 0：不挂滤镜，实心旋钮露出；没有实心表面的（Tab 指示器）整个隐藏
    if (on !== this.active) {
      this.active = on;
      const solid = this.opt.solid !== false;
      if (this.mat) { this.mat.setVisible(on); if (on) this.mat.transform(T, fw / 2, fh / 2); }
      if (!on) this.endBead();
      this.solid.style.display = solid && (!on || !this.mat) ? '' : 'none';
      this.group.style.visibility = on || solid ? 'visible' : 'hidden';
    }
  }
}
