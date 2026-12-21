// 通知弹窗与底部提示胶囊共用的真液态玻璃材质层：
//   1. 通知卡、展开工具条与底部提示胶囊全部复用 ./glass.js 的 Material（Figma GLASS 实时 DOM 光学折射，
//      精确 userSpaceOnUse 像素滤镜，内置安卓原生壁纸背景闸门，绝无越界黑斑）；
//   2. 相同几何与材质参数的滤镜池化共享，动画期间保持滤镜尺寸不变（零重建、零闪烁）；
//   3. 复用 collab/glass/rim.js 的 drawRim 绘制 2D 亚像素抗锯齿定向边光，画布按上限尺寸一次性分配，
//      动画途中不改 canvas 尺寸，并随弹簧速度实时偏转高光（glint）。
import { LIQUID, Material } from './glass.js';
import { drawRim } from '../../components/collab/glass/rim.js';
import { INK_DARK } from '../../components/collab/glass/materials.js';

export { LIQUID };

export const NOTICE_GLASS = Object.freeze({
  preset: 'ink',
  inkStrength: 0.72,
  frost: 8,
  refraction: 0.78,
  dispersion: 0.16,
  rimIntensity: 0.44,
});

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

// 暗色墨玻璃 / 亮色水润玻璃两套边光配置（暗色沿用主页协作块 INK_DARK.edge 几何与色温）
export function edgeSpec(dark, preset = NOTICE_GLASS.preset, intensity = NOTICE_GLASS.rimIntensity) {
  const k = clamp(intensity, 0, 1);
  if (k <= 0.005) return null;
  if (dark) {
    const clearBoost = preset === 'clear' ? 1.25 : 1;
    return {
      ...INK_DARK.edge,
      peak: clamp(k * clearBoost, 0, 0.92),
      base: clamp(0.065 + k * 0.075, 0, 0.24),
      back: clamp(k * 0.44 * clearBoost, 0, 0.45),
      glow: preset === 'clear' ? [4.2, 0.3] : [3.2, 0.24],
    };
  }
  return {
    color: [255, 255, 255],
    from: -108,
    peak: clamp(0.58 + k * 0.4, 0, 0.98),
    base: clamp(0.18 + k * 0.14, 0, 0.44),
    back: clamp(0.24 + k * 0.24, 0, 0.56),
    wrap: 0.06,
    core: 1.35,
    glow: [3.6, 0.3],
    glint: { turn: 14, gain: 0.26 },
  };
}

// 暗色墨玻璃 / 亮色水润玻璃渐变覆盖层（盖在折射层上、内容下；纯 normal 混合，兼容原生壁纸透明底）
export function inkOverlayCss(dark, preset = NOTICE_GLASS.preset, inkStrength = NOTICE_GLASS.inkStrength) {
  const s = clamp(inkStrength, 0, 1);
  if (dark) {
    if (preset === 'clear') {
      const top = (0.28 + s * 0.14).toFixed(3);
      const mid = (0.14 + s * 0.1).toFixed(3);
      const bot = (0.04 + s * 0.04).toFixed(3);
      return `linear-gradient(180deg, rgba(16, 16, 19, ${top}) 0%, rgba(16, 16, 19, ${mid}) 66%, rgba(20, 20, 24, ${bot}) 100%)`;
    }
    const top = (0.48 + s * 0.38).toFixed(3);
    const knee = (0.28 + s * 0.32).toFixed(3);
    const bot = (0.06 + s * 0.1).toFixed(3);
    return `linear-gradient(180deg, rgba(11, 11, 13, ${top}) 0%, rgba(14, 14, 16, ${knee}) 68%, rgba(18, 18, 20, ${bot}) 100%)`;
  }
  const top = (preset === 'clear' ? 0.52 : 0.66 + s * 0.14).toFixed(3);
  const mid = (preset === 'clear' ? 0.40 : 0.54 + s * 0.12).toFixed(3);
  const bot = (preset === 'clear' ? 0.30 : 0.42 + s * 0.10).toFixed(3);
  return `linear-gradient(180deg, rgba(255, 254, 251, ${top}) 0%, rgba(252, 250, 246, ${mid}) 65%, rgba(248, 246, 241, ${bot}) 100%)`;
}

// 统一的 Figma GLASS 折射滤镜池
const matPool = new Map();

function acquireCardMaterial({ w, h, r, dark, frost, refraction, dispersion }) {
  const W = Math.max(40, Math.round(w / 2) * 2);
  const H = Math.max(24, Math.round(h / 2) * 2);
  const R = Math.min(Math.round(r), Math.floor(Math.min(W, H) / 2));
  const f = +Number(frost).toFixed(1);
  const rf = +Number(refraction).toFixed(2);
  const dp = +Number(dispersion).toFixed(2);
  const key = `${W}|${H}|${R}|${dark ? 1 : 0}|${f}|${rf}|${dp}`;
  let entry = matPool.get(key);
  if (entry) {
    entry.refs += 1;
    return { id: entry.mat.id, release: () => releaseMat(key) };
  }
  const depth = Math.min(28, Math.max(9, Math.round(H * 0.34)));
  const mat = new Material({
    dark,
    fieldDpr: 0.75,
    dynamicDepth: false,
    layers: [
      {
        name: 'Glass Effect',
        x: 0,
        y: 0,
        w: W,
        h: H,
        r: R,
        fills: [],
        effects: [
          {
            type: 'GLASS',
            frost: f,
            refraction: rf,
            depth,
            dispersion: dp,
            lightAngle: 0,
            lightIntensity: dark ? 0 : 0.14,
            splay: dark ? 0.42 : 0.25,
          },
        ],
      },
    ],
  });
  entry = { mat, refs: 1 };
  matPool.set(key, entry);
  if (matPool.size > 32) {
    for (const [k, v] of matPool) {
      if (v.refs <= 0 && k !== key) {
        v.mat.destroy();
        matPool.delete(k);
        if (matPool.size <= 20) break;
      }
    }
  }
  return { id: mat.id, release: () => releaseMat(key) };
}

function releaseMat(key) {
  const e = matPool.get(key);
  if (!e) return;
  e.refs = Math.max(0, e.refs - 1);
}

/** Svelte action：为通知卡 / 工具条 / Toast 胶囊挂上真实的 Figma GLASS 实时 DOM 折射滤镜。 */
export function glassRefract(node, opts) {
  let handle = null;
  let lastKey = '';
  const apply = (o) => {
    if (!LIQUID || !o || !(o.w > 10 && o.h > 10)) {
      const blur = Math.max(6, (o?.frost ?? NOTICE_GLASS.frost) * 1.6).toFixed(1);
      node.style.backdropFilter = node.style.webkitBackdropFilter = `blur(${blur}px) saturate(1.55)`;
      return;
    }
    const W = Math.max(40, Math.round(o.w / 2) * 2);
    const H = Math.max(24, Math.round(o.h / 2) * 2);
    const R = Math.min(Math.round(o.r), Math.floor(Math.min(W, H) / 2));
    const f = +Number(o.frost ?? NOTICE_GLASS.frost).toFixed(1);
    const rf = +Number(o.refraction ?? NOTICE_GLASS.refraction).toFixed(2);
    const dp = +Number(o.dispersion ?? NOTICE_GLASS.dispersion).toFixed(2);
    const k = `${W}|${H}|${R}|${o.dark ? 1 : 0}|${f}|${rf}|${dp}`;
    if (k === lastKey) return;
    lastKey = k;
    handle?.release();
    handle = acquireCardMaterial({ w: W, h: H, r: R, dark: !!o.dark, frost: f, refraction: rf, dispersion: dp });
    const val = `url(#${handle.id})`;
    node.style.backdropFilter = val;
    node.style.webkitBackdropFilter = val;
  };
  apply(opts);
  return {
    update: apply,
    destroy() { handle?.release(); handle = null; },
  };
}

/** 固定容量 2D 边光画布（零动画期间 resize，亚像素抗锯齿 + 速度偏转 glint）。 */
export function createFixedRimPainter(canvas, maxW, maxH) {
  const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  const pw = Math.ceil((maxW + 2) * dpr);
  const ph = Math.ceil((maxH + 2) * dpr);
  canvas.width = pw;
  canvas.height = ph;
  canvas.style.width = (pw / dpr) + 'px';
  canvas.style.height = (ph / dpr) + 'px';
  const g = canvas.getContext('2d');
  let lastKey = '';

  return {
    draw({ w, h, r, dark, preset = NOTICE_GLASS.preset, rimIntensity = NOTICE_GLASS.rimIntensity, turn = 0, gain = 1 }) {
      const edge = edgeSpec(dark, preset, rimIntensity);
      const kk = `${w.toFixed(1)}|${h.toFixed(1)}|${r.toFixed(1)}|${dark ? 1 : 0}|${preset}|${(rimIntensity || 0).toFixed(2)}|${turn.toFixed(3)}|${gain.toFixed(3)}`;
      if (kk === lastKey) return;
      lastKey = kk;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, pw, ph);
      if (!edge || !(w > 2 && h > 2)) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawRim(g, { x: 0, y: 0, w, h, r: Math.min(r, w / 2, h / 2), smooth: 0, edge, px: dpr, turn, gain });
    },
    clear() {
      lastKey = '';
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, pw, ph);
    },
  };
}
