// 实时液态玻璃 SDF 融球渲染器（严格复用正式版 MorphGlass + KIT.medium + Figma 官方 decor）：
//   · 底层直接驱动 lib/liquid/glass.js 的 MorphGlass（KIT.medium L0/L1 填充 + feGaussianBlur +
//     feDisplacementMap 逐像素折射弯曲；WebKit / Firefox 上是同形状的磨砂版 frost.js），并挂载官方 CSS decor 层（plus-lighter 方向性高光环 +
//     INNER_SHADOW），落定后与全站 MorphMenu 材质完全一致；
//   · 顶层 2D Canvas（willReadFrequently: true，避开 Chromium GPU 加速画布 display:none 后
//     putImageData 漏提交问题）不铺浑浊灰底、不画粗白边，只在运动 / 吞吸期间绘制极细光学 Fresnel
//     高光线与 drop 局部溶色（模拟实心胶囊融化进透明玻璃），停稳后自动隐藏（0 额外像素）。
import { LIQUID, FROST, cssShadow, smin } from '../../../lib/liquid/glass.js';
import { newMorph } from '../../../lib/liquid/frost.js';
import { KIT } from '../../../lib/liquid/kit.js';
import { clamp } from '../../../lib/liquid/core.js';

const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// 高效圆角矩形 SDF（零闭包分配）
export function rrSdf(px, py, x, y, w, h, r) {
  const ww = Math.max(w, 1e-4);
  const hh = Math.max(h, 1e-4);
  const rr = Math.min(Math.max(r, 0), ww * 0.5, hh * 0.5);
  const qx = Math.abs(px - (x + ww * 0.5)) - (ww * 0.5 - rr);
  const qy = Math.abs(py - (y + hh * 0.5)) - (hh * 0.5 - rr);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
}

// 复用浮点场缓冲，动画期间零 GC
let distBuf = null;
let neckBuf = null;

export class LiquidMorphRenderer {
  constructor(hostEl, glassEl, rimCanvas, shadowEl, beforeDecorEl, dark = true) {
    this.hostEl = hostEl;
    this.glassEl = glassEl;
    this.canvas = rimCanvas;
    this.shadowEl = shadowEl;
    this.beforeDecorEl = beforeDecorEl;
    this.ctx = rimCanvas?.getContext('2d', { willReadFrequently: true }) || null;
    this.dark = !!dark;
    this.morph = null;
    this.img = null;
    this.visible = false;
    this.cw = 0;
    this.ch = 0;
    this.shQ = '';
    this.lastMorphKey = '';
    this.build();
  }

  build() {
    this.morph?.destroy();
    this.morph = null;
    this.lastMorphKey = '';
    const layers = KIT.medium(this.dark, 272, 280);
    const sh = layers[0]?.effects?.find((e) => e.type === 'DROP_SHADOW' && e.blend === 'NORMAL');
    if (this.shadowEl) {
      this.shadowEl.style.boxShadow = sh ? cssShadow(sh) : (this.dark ? '0 16px 40px rgba(0,0,0,.46)' : '0 14px 36px rgba(0,0,0,.16)');
    }
    if (!(LIQUID || FROST) || !this.glassEl || !this.hostEl) return;
    this.morph = newMorph({ layers, dark: this.dark, fastDpr: 0.5 });
    this.morph.mount(this.hostEl, this.beforeDecorEl);
    for (const d of this.morph.decor) d.el.style.zIndex = '7';
    this.morph.setDecorVisible(false);
    this.morph.attach(this.glassEl);
  }

  setDark(dark) {
    const next = !!dark;
    if (next === this.dark) return;
    this.dark = next;
    this.build();
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.lastMorphKey = '';
    if (this.glassEl) this.glassEl.style.display = 'none';
    if (this.canvas) this.canvas.style.display = 'none';
    if (this.shadowEl) this.shadowEl.style.display = 'none';
    this.morph?.setDecorVisible(false);
  }

  render(cfg) {
    const {
      box,
      body = null,
      ghost = null,
      kGhost = 0,
      drop = null,
      kDrop = 0,
      pigment = null,
      decorAlpha = 0,
      rimAlpha = 1,
      shadowAlpha = 0,
      stretchTf = null,
      center = null,
      flatTop = null,
      flatBottom = null,
      dprScale = 1.15,
      skipRim = false,
      extra = null,
    } = cfg;

    const [bx, by, bw, bh] = box;
    const anyShape = !!(body || ghost || drop || extra);
    if (!anyShape || bw <= 1 || bh <= 1) {
      this.hide();
      return;
    }

    if (!this.visible) {
      this.visible = true;
      if (this.glassEl) this.glassEl.style.display = '';
      if (this.shadowEl) this.shadowEl.style.display = '';
      this.morph?.setDecorVisible(true);
    }

    const hasFT = flatTop != null;
    const hasFB = flatBottom != null;

    const evalSdf = (x, y) => {
      let d = Infinity;
      if (body) d = rrSdf(x, y, body.x, body.y, body.w, body.h, body.r);
      if (ghost) {
        const dg = rrSdf(x, y, ghost.x, ghost.y, ghost.w, ghost.h, ghost.r);
        d = d === Infinity ? dg : (kGhost > 0.05 ? smin(d, dg, kGhost) : Math.min(d, dg));
      }
      if (drop) {
        const dd = rrSdf(x, y, drop.x, drop.y, drop.w, drop.h, drop.r);
        d = d === Infinity ? dd : (kDrop > 0.05 ? smin(d, dd, kDrop) : Math.min(d, dd));
      }
      if (hasFT) d = Math.max(d, flatTop - y);
      if (hasFB) d = Math.max(d, y - flatBottom);
      if (extra) {
        const de = rrSdf(x, y, extra.x, extra.y, extra.w, extra.h, extra.r);
        if (de < d) d = de;
      }
      return d;
    };

    const tfStr = (ex, ey) => (stretchTf ? stretchTf(ex, ey) : '');

    // 1. 底层实时 SVG 折射玻璃（MorphGlass）
    const cx = center ? center[0] : (body ? body.x + body.w * 0.5 : bx + bw * 0.5);
    const cy = center ? center[1] : (body ? body.y + body.h * 0.5 : by + bh * 0.5);

    if (this.morph) {
      const mKey = [
        bx, by, bw, bh,
        body ? `${body.x.toFixed(1)},${body.y.toFixed(1)},${body.w.toFixed(1)},${body.h.toFixed(1)},${body.r.toFixed(1)}` : '',
        ghost ? `${ghost.x.toFixed(1)},${ghost.y.toFixed(1)},${ghost.w.toFixed(1)},${ghost.h.toFixed(1)}` : '',
        kGhost.toFixed(1),
        drop ? `${drop.x.toFixed(1)},${drop.y.toFixed(1)},${drop.w.toFixed(1)},${drop.h.toFixed(1)}` : '',
        kDrop.toFixed(1),
        extra ? `${extra.x.toFixed(1)},${extra.y.toFixed(1)},${extra.w.toFixed(1)},${extra.h.toFixed(1)}` : '',
      ].join('|');
      if (mKey !== this.lastMorphKey) {
        this.lastMorphKey = mKey;
        this.morph.frame(box, evalSdf, [cx, cy], { body, clip: hasFT || hasFB ? [flatTop ?? -1e5, flatBottom ?? 1e5] : null });
      }
      Object.assign(this.glassEl.style, {
        left: bx + 'px',
        top: by + 'px',
        width: bw + 'px',
        height: bh + 'px',
        transformOrigin: '0 0',
        transform: tfStr(bx, by),
        borderRadius: '',
        background: '',
        opacity: '1',
      });
      if (body && decorAlpha > 0.004) {
        this.morph.placeDecor(body.x, body.y, body.w, body.h, body.r, stretchTf, clamp(decorAlpha, 0, 1));
      } else {
        for (const d of this.morph.decor) { d.el.style.visibility = 'hidden'; d.el.style.opacity = '0'; }
      }
    } else if (body && this.glassEl) {
      // 连背景滤镜都没有的浏览器：一块半透的底
      Object.assign(this.glassEl.style, {
        left: body.x + 'px',
        top: body.y + 'px',
        width: body.w + 'px',
        height: body.h + 'px',
        borderRadius: body.r + 'px',
        backdropFilter: 'blur(20px) saturate(1.7)',
        webkitBackdropFilter: 'blur(20px) saturate(1.7)',
        background: this.dark ? 'rgba(32, 31, 29, 0.76)' : 'rgba(250, 248, 243, 0.82)',
        transformOrigin: '0 0',
        transform: tfStr(body.x, body.y),
        opacity: '1',
      });
    }

    // 2. 官方柔影层（16px 阶梯取整 + scale，避免逐帧重光栅模糊）
    if (this.shadowEl) {
      if (body && shadowAlpha > 0.004 && body.w > 8 && body.h > 8) {
        const qw = Math.max(16, Math.ceil(body.w / 16) * 16);
        const qh = Math.max(16, Math.ceil(body.h / 16) * 16);
        const qr = Math.round(body.r / 4) * 4;
        const qk = `${qw}x${qh}x${qr}`;
        const ss = this.shadowEl.style;
        if (this.shQ !== qk) {
          this.shQ = qk;
          ss.width = qw + 'px';
          ss.height = qh + 'px';
          ss.borderRadius = qr + 'px';
        }
        ss.display = '';
        ss.left = body.x.toFixed(2) + 'px';
        ss.top = body.y.toFixed(2) + 'px';
        ss.transformOrigin = '0 0';
        const baseTf = tfStr(body.x, body.y);
        ss.transform = `${baseTf ? baseTf + ' ' : ''}scale(${(body.w / qw).toFixed(5)}, ${(body.h / qh).toFixed(5)})`;
        ss.opacity = clamp(shadowAlpha, 0, 1).toFixed(3);
      } else {
        this.shadowEl.style.display = 'none';
      }
    }

    // 3. 轻量光学边缘与水滴溶色 Canvas（停稳且无溶色时直接隐藏）
    const needPigment = !!(pigment && pigment.alpha > 0.008 && drop);
    const needRim = !skipRim && (rimAlpha > 0.015 || needPigment) && !!this.morph && !!this.ctx;
    if (!needRim) {
      if (this.canvas) this.canvas.style.display = 'none';
      return;
    }

    this.canvas.style.display = '';
    Object.assign(this.canvas.style, {
      left: bx + 'px',
      top: by + 'px',
      width: bw + 'px',
      height: bh + 'px',
      transformOrigin: '0 0',
      transform: tfStr(bx, by),
      opacity: '1',
    });

    const D = Math.min(window.devicePixelRatio || 1, dprScale);
    const W = Math.max(2, Math.round(bw * D));
    const H = Math.max(2, Math.round(bh * D));
    if (this.cw !== W || this.ch !== H) {
      this.cw = W;
      this.ch = H;
      this.canvas.width = W;
      this.canvas.height = H;
      this.img = this.ctx.createImageData(W, H);
    }
    const N = W * H;
    if (!distBuf || distBuf.length < N) {
      distBuf = new Float32Array(N);
      neckBuf = new Float32Array(N);
    }
    const S = distBuf;
    const NK = neckBuf;
    const invD = 1 / D;
    const hasKG = !!(body && ghost && kGhost > 0.2);
    const hasKD = !!((body || ghost) && drop && kDrop > 0.2);

    for (let j = 0; j < H; j++) {
      const py = by + (j + 0.5) * invD;
      const row = j * W;
      for (let i = 0; i < W; i++) {
        const px = bx + (i + 0.5) * invD;
        let d = body ? rrSdf(px, py, body.x, body.y, body.w, body.h, body.r) : Infinity;
        let nk = 0;
        if (ghost) {
          const dg = rrSdf(px, py, ghost.x, ghost.y, ghost.w, ghost.h, ghost.r);
          if (d === Infinity) {
            d = dg;
          } else if (hasKG) {
            const diff = Math.abs(d - dg);
            if (diff < kGhost) {
              const e = kGhost - diff;
              d = Math.min(d, dg) - (e * e * 0.25) / kGhost;
              nk = Math.max(nk, (e / kGhost) * (e / kGhost));
            } else d = Math.min(d, dg);
          } else d = Math.min(d, dg);
        }
        if (drop) {
          const dd = rrSdf(px, py, drop.x, drop.y, drop.w, drop.h, drop.r);
          if (d === Infinity) {
            d = dd;
          } else if (hasKD) {
            const diff = Math.abs(d - dd);
            if (diff < kDrop) {
              const e = kDrop - diff;
              d = Math.min(d, dd) - (e * e * 0.25) / kDrop;
              nk = Math.max(nk, (e / kDrop) * (e / kDrop));
            } else d = Math.min(d, dd);
          } else d = Math.min(d, dd);
        }
        if (hasFT) {
          const dt = flatTop - py;
          if (dt > d) { d = dt; nk *= 0.2; }
        }
        if (hasFB) {
          const db = py - flatBottom;
          if (db > d) { d = db; nk *= 0.2; }
        }
        if (extra) {
          const de = rrSdf(px, py, extra.x, extra.y, extra.w, extra.h, extra.r);
          if (de < d) { d = de; nk = 0; }
        }
        S[row + i] = d;
        NK[row + i] = nk;
      }
    }

    const pxData = this.img.data;
    const dark = this.dark;
    const aa = 0.78 * invD;
    const rimW = dark ? 1.35 : 1.5;
    const rimMax = (dark ? 0.30 : 0.62) * clamp(rimAlpha, 0, 1);
    const hr = 255, hg = dark ? 251 : 255, hb = dark ? 245 : 255;

    const pA = needPigment ? clamp(pigment.alpha, 0, 1) : 0;
    const pr = pigment?.r ?? (dark ? 235 : 29);
    const pg = pigment?.g ?? (dark ? 229 : 27);
    const pb = pigment?.b ?? (dark ? 216 : 24);
    const pSpread = pigment?.spread ?? 16;

    for (let j = 0; j < H; j++) {
      const py = by + (j + 0.5) * invD;
      const row = j * W;
      for (let i = 0; i < W; i++) {
        const o = row + i;
        const d = S[o];
        const q = o * 4;

        if (d > aa) {
          if (!dark && rimAlpha > 0.05 && d < 1.0) {
            pxData[q] = 44;
            pxData[q + 1] = 38;
            pxData[q + 2] = 28;
            pxData[q + 3] = Math.round((1 - d) * 0.11 * rimAlpha * 255);
          } else {
            pxData[q] = 0;
            pxData[q + 1] = 0;
            pxData[q + 2] = 0;
            pxData[q + 3] = 0;
          }
          continue;
        }

        const nk = NK[o];
        if (d <= -rimW - 4 && nk < 0.04 && !needPigment) {
          pxData[q] = 0;
          pxData[q + 1] = 0;
          pxData[q + 2] = 0;
          pxData[q + 3] = 0;
          continue;
        }

        const cov = clamp((aa - d) / (2 * aa), 0, 1);
        let r = 0, g = 0, bl = 0, al = 0;

        let pCov = 0;
        if (needPigment) {
          const px = bx + (i + 0.5) * invD;
          const dd = rrSdf(px, py, drop.x, drop.y, drop.w, drop.h, drop.r);
          if (dd < pSpread) {
            let mask = 1 - smoothstep(-6, pSpread, dd);
            if (body) {
              const db = rrSdf(px, py, body.x, body.y, body.w, body.h, body.r);
              const dilute = smoothstep(-26, 6, db);
              mask *= 0.22 + 0.78 * dilute;
            }
            pCov = mask * pA;
            if (pCov > 0.002) {
              r = pr; g = pg; bl = pb; al = pCov;
            }
          }
        }

        if (rimMax > 0.005 && d > -rimW) {
          const gx = (i < W - 1 ? S[o + 1] : d) - (i > 0 ? S[o - 1] : d);
          const gy = (j < H - 1 ? S[o + W] : d) - (j > 0 ? S[o - W] : d);
          const gl = Math.hypot(gx, gy) || 1;
          const ny = gy / gl;
          const edge = Math.pow(clamp(1 - Math.abs(d + 0.4) / rimW, 0, 1), 1.65);
          const topL = smoothstep(0.15, 1, -ny);
          const botL = smoothstep(0.25, 1, ny) * 0.52;
          const sideL = (1 - Math.abs(ny)) * 0.16;
          const dirW = (topL + botL + sideL + nk * 0.55) * (1 - pCov * (dark ? 0.6 : 0.92));
          const ra = clamp(edge * dirW * rimMax, 0, dark ? 0.42 : 0.76);
          if (ra > 0.002) {
            const outA = ra + al * (1 - ra);
            r = (hr * ra + r * al * (1 - ra)) / outA;
            g = (hg * ra + g * al * (1 - ra)) / outA;
            bl = (hb * ra + bl * al * (1 - ra)) / outA;
            al = outA;
          }
        } else if (rimMax > 0.005 && nk > 0.05 && d > -9) {
          const ga = nk * (dark ? 0.085 : 0.12) * clamp(rimAlpha, 0, 1) * (1 - pCov * 0.8);
          if (ga > 0.002) {
            const outA = ga + al * (1 - ga);
            r = (hr * ga + r * al * (1 - ga)) / outA;
            g = (hg * ga + g * al * (1 - ga)) / outA;
            bl = (hb * ga + bl * al * (1 - ga)) / outA;
            al = outA;
          }
        }

        if (al <= 0.001) {
          pxData[q] = 0;
          pxData[q + 1] = 0;
          pxData[q + 2] = 0;
          pxData[q + 3] = 0;
        } else {
          pxData[q] = clamp(Math.round(r), 0, 255);
          pxData[q + 1] = clamp(Math.round(g), 0, 255);
          pxData[q + 2] = clamp(Math.round(bl), 0, 255);
          pxData[q + 3] = clamp(Math.round(al * cov * 255), 0, 255);
        }
      }
    }

    this.ctx.putImageData(this.img, 0, 0);
  }

  destroy() {
    this.morph?.destroy();
    this.morph = null;
    this.img = null;
  }
}
