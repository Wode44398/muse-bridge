// 玻璃的边，磨砂版：内核没有 backdrop-filter: url()（iPhone / Safari / Firefox）时用，和 lens.js 同一份参数（material.js 的 lens）。
// 透镜那一圈清楚、颜色鲜，往里磨匀——这个层次用两层磨砂叠出来，只差边上不把背后的画面拉弯：
//   back  整片，只磨一点点，按「边」那一份的明暗
//   haze  盖在它上面，补足「中间」那一份的磨砂和明暗，往边上按透镜的剖面化开
import { throughHold } from './material.js';
import { edgeRing } from './lens.js';

// 透镜把边上的画面往外拉长，看着比单纯磨那么多更糊：磨砂多给一点，字才不会在边上露出半截清楚的笔画
const SMEAR = 1.6;
// 化开的剖面：从外沿往里到带宽的 k 处盖住多少（lens.js 的蒙版 sstep(0, 0.8, 1 − k) 反过来）
const FADE = [0.2, 0.36, 0.52, 0.68, 0.84, 1].map((k) => { const x = Math.min(1, (1 - k) / 0.8); return [k, 1 - x * x * (3 - 2 * x)]; });
const ramp = (dir, w) => `linear-gradient(${dir}, ${FADE.map(([k, a]) => `rgba(0,0,0,${a.toFixed(3)}) ${(k * w).toFixed(1)}px`).join(', ')}, ${[...FADE].reverse().map(([k, a]) => `rgba(0,0,0,${a.toFixed(3)}) calc(100% - ${(k * w).toFixed(1)}px)`).join(', ')})`;

/** m：material.js 的一份；r / ref：停稳时的圆角与高。返回两层的滤镜，和随尺寸变的蒙版 */
export function haze(m, r, ref) {
  const L = throughHold(m.lens), e = L.edgeFrost + SMEAR;
  return {
    ring: edgeRing(m.lens, r, ref),
    back: `blur(${e}px) saturate(${L.sat})${L.milk ? '' : ` brightness(${L.edgePass.toFixed(3)})`}`,
    // 亮色的乳白是一条往下弯的映射（material.js 的 milk），底已经铺掉大半，剩下的用一条过 (1, 1) 的斜线近似，整张最多差 3/255
    over: `blur(${Math.sqrt(L.frost ** 2 - e ** 2).toFixed(2)}px) ${L.milk ? 'brightness(.738) contrast(2.1)' : `brightness(${(L.pass / L.edgePass).toFixed(3)})`}`,
    mask: ([x, y]) => `${ramp('90deg', x)}, ${ramp('180deg', y)}`,
  };
}
