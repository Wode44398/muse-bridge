// 弹簧（质量 1）：刚度 k、阻尼 c、初速 v0（以「整段位移 = 1」为单位每秒）。
// 数值积分出 0→1 的位移曲线，给三处用：
//   ease(t)   t∈[0,1] → 位移（可过冲），Svelte 过渡与 WAAPI 关键帧都用它
//   css       CSS linear() 缓动串（WAAPI / CSS 过渡直接用，跟手的 FLIP 换位靠它）
//   dur       收敛时长（毫秒）：位移与速度都进到阈值以内
// 苹果的 response / dampingFraction 换算：k = (2π / response)²，c = 4π·ζ / response（见 fromApple）。
const cache = new Map();

export function spring(k, c, v0 = 0) {
  const key = `${k}|${c}|${v0}`;
  if (cache.has(key)) return cache.get(key);
  const dt = 1 / 1000;
  let x = 0, v = v0, t = 0, still = 0;
  const xs = [0];
  // 积分到收敛（最多 4 秒）
  while (t < 4) {
    const a = k * (1 - x) - c * v;
    v += a * dt; x += v * dt; t += dt;
    xs.push(x);
    if (Math.abs(1 - x) < 0.0015 && Math.abs(v) < 0.02) { if (++still > 30) break; } else still = 0;
  }
  const n = xs.length - 1;
  const dur = Math.max(80, Math.round(n));        // 1 步 = 1ms
  const ease = (u) => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    const f = u * n, i = Math.floor(f), r = f - i;
    return xs[i] + (xs[Math.min(n, i + 1)] - xs[i]) * r;
  };
  // CSS linear()：取 48 个点，够平滑；末点钉在 1
  const pts = [];
  const N = 48;
  for (let i = 0; i <= N; i++) pts.push((i === N ? 1 : ease(i / N)).toFixed(4));
  const css = `linear(${pts.join(', ')})`;
  const out = { k, c, v0, dur, ease, css };
  cache.set(key, out);
  return out;
}

/** 苹果的 response（秒）+ dampingFraction → { k, c }（质量 1） */
export function fromApple(response, damping) {
  const w = (2 * Math.PI) / response;
  return { k: w * w, c: 2 * damping * w };
}
/** 刚度 + 阻尼 → 阻尼比 ζ（界面上显示用） */
export const zetaOf = (k, c) => c / (2 * Math.sqrt(k));
