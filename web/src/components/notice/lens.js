// 玻璃的边：背后的画面在靠边一圈被透镜拉弯、看得清楚，往里磨匀；深色把光吸暗，亮色调进乳白（milk）。
// 参数与剖面照主页的果冻玻璃（collab/glass/jelly 的 INK、CRYSTAL 与 wgsl.js 的 card），用 SVG 滤镜画：通知卡盖在任意页面上，拿不到主页引擎要的壁纸来源。
// 位移图切成左帽、中段、右帽三片，卡变形时只挪这三片的位置和尺寸，不重画图、不重建滤镜。
const NS = 'http://www.w3.org/2000/svg', S = 2;
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const cache = new Map();

/** 一片位移图：红绿 = 往哪偏多少，蓝 = 边缘清楚的那一份占多少 */
function slice(kind, band, r, REF, CAP) {
  const key = `${kind}|${band}|${r}|${REF}|${CAP}`; if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas'), w = (c.width = kind === 'mid' ? 2 : CAP * S), h = (c.height = REF * S), g = c.getContext('2d', { willReadFrequently: true }), im = g.createImageData(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    // 左帽坐标：离左边 x、离上下边 y；右帽镜像
    const x = kind === 'mid' ? 1e3 : (kind === 'l' ? i + 0.5 : w - i - 0.5) / S, y = (j + 0.5) / S, sy = y < REF / 2 ? -1 : 1, dy = Math.min(y, REF - y);
    let nx = 0, ny = 0, dep;
    if (x < r && dy < r) { const a = r - x, b = r - dy, l = Math.hypot(a, b) || 1; dep = r - l; nx = -a / l; ny = (sy * b) / l; }
    else if (x < dy) { dep = x; nx = -1; } else { dep = dy; ny = sy; }
    if (kind === 'r') nx = -nx;
    const t = 1 - Math.min(1, Math.max(0, dep) / band), f = t * t * t * (0.5 + 0.5 * t * t * t), o = (j * w + i) * 4;
    im.data[o] = 127.5 - nx * f * 127.5; im.data[o + 1] = 127.5 - ny * f * 127.5; im.data[o + 2] = 255 * sstep(0, 0.8, t); im.data[o + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const url = c.toDataURL('image/png'); cache.set(key, url); return url;
}

/** 靠边那一圈：帽宽 CAP（停稳时圆角处要整张画完，往里再留一点）、透镜带宽 band（矮的提示胶囊窄一些） */
const edgeOf = (L, r, ref) => ({ CAP: Math.ceil(r + 6), band: Math.min(L.band, ref * 0.25) });
/** 卡是 w × h 时那一圈多宽：[左右, 上下]，跟着位移图三片的拉伸走。底在这一圈里要跟着薄下去 */
export function edgeRing(L, r, ref) {
  const { CAP, band } = edgeOf(L, r, ref);
  return (w, h) => [band * Math.min(1, w / 2 / CAP), (band * h) / ref];
}

let seq = 0;
/** svg 里建一个滤镜。W × H：挂滤镜的那个元素最大到多大；r / ref：停稳时的圆角与高。返回 { url, place(x, y, w, h) } */
export function lens(svg, W, H, L, r, ref) {
  const { CAP, band } = edgeOf(L, r, ref), bend = L.bend * (band / L.band);
  const id = `nd-lens-${++seq}`, el = (n, a, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p.append(e); return e; };
  svg.replaceChildren();
  const f = el('filter', { id, x: 0, y: 0, width: W, height: H, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, svg);
  const img = (k) => el('feImage', { href: slice(k, band, r, ref, CAP), preserveAspectRatio: 'none', x: 0, y: 0, width: 1, height: 1, result: k }, f);
  const mid = img('mid'), le = img('l'), ri = img('r');
  el('feFlood', { 'flood-color': 'rgb(128,128,0)', result: 'flat' }, f);
  const mg = el('feMerge', { result: 'map' }, f); for (const k of ['flat', 'mid', 'l', 'r']) el('feMergeNode', { in: k }, mg);
  el('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: L.frost, edgeMode: 'duplicate', result: 'body' }, f);
  el('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: L.edgeFrost, edgeMode: 'duplicate', result: 'clear' }, f);
  el('feDisplacementMap', { in: 'clear', in2: 'map', scale: bend * 2, xChannelSelector: 'R', yChannelSelector: 'G', result: 'bent' }, f);
  el('feColorMatrix', { in: 'map', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0', result: 'mask' }, f);
  // 吸光：乘下去，不盖一层颜色上来——黑的地方还是黑的，亮的地方留着颜色。边上薄，透得多。亮色反过来，再按 milk 把暗处抬成乳白
  const dim = (from, k, result, milk) => {
    const s = L.sat, a = (1 - s) * 0.2126 * k, b = (1 - s) * 0.7152 * k, c = (1 - s) * 0.0722 * k, d = s * k;
    el('feColorMatrix', { in: from, type: 'matrix', values: [a + d, b, c, 0, 0, a, b + d, c, 0, 0, a, b, c + d, 0, 0, 0, 0, 0, 1, 0].map((v) => +v.toFixed(4)).join(' '), result: milk ? result + '0' : result }, f);
    if (!milk) return;
    const t = el('feComponentTransfer', { in: result + '0', result }, f);
    for (const c of 'RGB') el('feFunc' + c, { type: 'table', tableValues: milk.join(' ') }, t);
  };
  dim('body', L.pass, 'bodyDim', L.milk); dim('bent', L.edgePass, 'bentDim', L.edgeMilk);
  el('feComposite', { in: 'bentDim', in2: 'mask', operator: 'in', result: 'ring' }, f);
  const m2 = el('feMerge', {}, f); for (const k of ['bodyDim', 'ring']) el('feMergeNode', { in: k }, m2);
  let last = '';
  const set = (e, x, y, w, h) => { e.setAttribute('x', x); e.setAttribute('y', y); e.setAttribute('width', w); e.setAttribute('height', h); };
  return {
    url: `url(#${id})`,
    ring: edgeRing(L, r, ref),
    place(x, y, w, h) {
      const q = (v) => Math.round(v * 4) / 4; x = q(x); y = q(y); w = q(w); h = q(h);
      const key = `${x}|${y}|${w}|${h}`; if (key === last) return; last = key;
      const c = Math.min(CAP, w / 2);
      set(le, x, y, c, h); set(ri, x + w - c, y, c, h); set(mid, x + c - 0.5, y, Math.max(1, w - c * 2 + 1), h);
    },
  };
}
