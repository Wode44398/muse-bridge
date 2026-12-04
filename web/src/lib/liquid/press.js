// 液态玻璃按钮的按压手感（Svelte action）＝ Kyant0 LiquidButton.kt + InteractiveHighlight.kt 原参数：
//   按下进度 spring(0.5, 300) → 放大 1 + 4/高；手指拖动时按钮朝手指方向 tanh 跟随（初始斜率 0.05、上限＝短边）、
//   沿拖动方向拉长（最多 4/高）；按住时白 8% 平铺 + 白 15% 径向光斑（半径＝短边 1.5 倍，Plus 混合）。
// 用法：<button use:liquidPress> 或 use:liquidPress={{ glow: false }}。光斑是一个 mix-blend 子元素：按钮自己要是隔离组
//   （isolation: isolate，或本身带 backdrop-filter），Plus 才只加在按钮自己的玻璃上。
// 液滴菜单从按钮长出来时要「渐隐 / 撞一下」：pressOf(node).extra 叠一段额外变换（MorphMenu 经 GlassButton 登记的 triggers 用）。
import { Spring, register, wake, clamp, triggers } from './core.js';
import { warmAct } from './warm.js';

const ctls = new WeakMap();
export const pressOf = (node) => ctls.get(node);

export function liquidPress(node, opt = {}) {
  let o = { glow: true, ...opt };
  let glow = null;
  const ctl = {
    p: new Spring(0, .5, 300), ox: new Spring(0, .5, 300), oy: new Spring(0, .5, 300),
    sx: 0, sy: 0, w: 44, h: 44, extra: '', lastT: null,
    step(dt) { this.p.step(dt); this.ox.step(dt); this.oy.step(dt); },
    isIdle() { return this.p.idle && this.ox.idle && this.oy.idle; },
    render() {
      const w = this.w, h = this.h, p = Math.max(0, this.p.x), minD = Math.min(w, h), maxD = Math.max(w, h);
      const ox = this.ox.x, oy = this.oy.x;
      let t = '';
      if (p > 1e-4 || Math.abs(ox) + Math.abs(oy) > .01) {
        const scale = 1 + 4 / h * p;
        const tx = minD * Math.tanh(.05 * ox / minD), ty = minD * Math.tanh(.05 * oy / minD);
        const ang = Math.atan2(oy, ox), md = 4 / h;
        const sx = scale + md * Math.abs(Math.cos(ang) * ox / maxD) * Math.min(w / h, 1);
        const sy = scale + md * Math.abs(Math.sin(ang) * oy / maxD) * Math.min(h / w, 1);
        t = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      }
      if (this.extra) t = t ? t + ' ' + this.extra : this.extra;
      if (t !== this.lastT) { this.lastT = t; node.style.transform = t; }
      if (glow) {
        if (p > 1e-3) {
          const r = minD * 1.5, px = clamp(this.sx + ox, 0, w), py = clamp(this.sy + oy, 0, h);
          glow.style.background = `radial-gradient(circle at ${px.toFixed(1)}px ${py.toFixed(1)}px, rgba(255,255,255,${(.15 * p).toFixed(3)}) ${(r / 2).toFixed(1)}px, rgba(255,255,255,0) ${r.toFixed(1)}px), rgba(255,255,255,${(.08 * p).toFixed(3)})`;
          glow.style.display = '';
        } else glow.style.display = 'none';
      }
    },
    setExtra(t) { this.extra = t || ''; this.render(); },
  };
  ctls.set(node, ctl);
  function mkGlow() {
    if (glow || !o.glow) return;
    glow = document.createElement('span');
    glow.className = 'lq-glow';
    glow.setAttribute('aria-hidden', 'true');
    Object.assign(glow.style, { position: 'absolute', inset: '0', borderRadius: 'inherit', pointerEvents: 'none', mixBlendMode: 'plus-lighter', display: 'none' });
    node.appendChild(glow);
  }
  mkGlow();
  // 按住期间在 window 上跟踪：手指滑出再抬起（元素收不到 pointerup）也能松开；不抓指针，点击语义照旧
  let press = null;
  function down(e) {
    if (press || node.disabled || o.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const r = node.getBoundingClientRect();
    ctl.w = node.offsetWidth || r.width; ctl.h = node.offsetHeight || r.height;
    ctl.sx = (e.clientX - r.left) * ctl.w / Math.max(1, r.width); ctl.sy = (e.clientY - r.top) * ctl.h / Math.max(1, r.height);
    press = { id: e.pointerId, x: e.clientX, y: e.clientY };
    ctl.p.t = 1; ctl.ox.snap(0); ctl.oy.snap(0); wake(ctl);
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
  }
  function move(e) {
    if (!press || e.pointerId !== press.id) return;
    ctl.ox.snap(e.clientX - press.x); ctl.oy.snap(e.clientY - press.y); wake(ctl);
  }
  function up(e) {
    if (!press || (e && e.pointerId !== press.id)) return;
    press = null; ctl.p.t = 0; ctl.ox.t = 0; ctl.oy.t = 0; wake(ctl);
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    removeEventListener('pointercancel', up, true);
  }
  node.addEventListener('pointerdown', down);
  const off = register(ctl);
  // 排练（lib/liquid/warm.js 在空闲时挑一枚在屏上的按钮来做，圆钮、胶囊各一次——形状不同画法不同）：
  // 按下进度给到 0.4%（放大万分之四、光斑千分之一），再叠 1% 的淡出、照菜单把邻钮融进去的方式缩万分之二，各停一两帧。
  // 看不出来，但头一次按下、头一次被菜单淡掉 / 融掉才会用到的几条管线（缩放后带抗锯齿的合成、径向渐变 + Plus 混合、
  // 带透明度的合成）就此编好。幅度是量出来的：放大到千分之一，胶囊上的字就会在亚像素上晃一下（录屏逐帧比对看得出）；
  // 再小，光斑的透明度舍入成 0，渐变被当成纯色画，编不到那条管线。
  function* rehearse() {
    if (press || !ctl.isIdle() || ctl.extra || node.style.opacity) return false;
    ctl.w = node.offsetWidth || 44; ctl.h = node.offsetHeight || 44;
    ctl.sx = ctl.w / 2; ctl.sy = ctl.h / 2;
    const tg = triggers.get(node);
    try {
      ctl.p.x = .004; ctl.render();
      yield; yield;
      node.style.opacity = '.99';
      yield;
      ctl.p.x = 0; ctl.render();
      yield;
      node.style.opacity = '';
      if (tg?.fuse) { tg.fuse(.99, .99, 'scale(.9998)'); yield; yield; }
      return true;
    } finally {
      node.style.opacity = '';
      tg?.fuse?.(1, 1, '');
      // 被真的按下打断时这里先于按钮自己的按下处理：归零后弹簧从 0 起，和没排练过一样
      if (!press) { ctl.p.x = ctl.p.t; ctl.render(); }
    }
  }
  // first：排在位移图预烘前面——不管点哪枚玻璃钮，头一个用到的就是按压这几条管线
  const warm = warmAct(() => 'press|' + (node.offsetWidth > node.offsetHeight * 1.3 ? 'wide' : 'round'), node, rehearse, { first: true });
  return {
    update(n) { o = { glow: true, ...n }; if (o.glow) mkGlow(); else if (glow) { glow.remove(); glow = null; } },
    destroy() { warm.off(); up(); off(); node.removeEventListener('pointerdown', down); glow?.remove(); ctls.delete(node); },
  };
}
