// 工作流聚合出字速度的「剧本」：给定每个 agent 什么时候在出字（排程见 workflow-sim.mjs），算出每个 agent 在任意一段时间里该吐
// 多少 token，使宿主照真实逻辑从转录算出的卡片读数（runtime/tok-rate.mjs workflowRate：最近 12 秒窗口里均摊的输出）落在目标曲线上。
//
// 目标曲线 D(t) = mean × (1 + jitter·g(t)) × s(n)：
//   · g(t) 是几段不同周期的正弦叠加（周期 4–18 秒、相位按 agent 表散列），平滑、不是每帧白噪声；
//   · s(n) = (n/(n+k)) / (cap/(cap+k))：在出字的 agent 少时总吞吐亚线性下降（推理服务并发少时单路更快）；n 取前后 0.5 秒的平均。
// 卡片读数是 12 秒滑动平均，直接按 D 出字会被抹平、而且落后。这里反推：要让 [t-W, t] 的平均正好是 D(t)，
// 累计输出 C(t) = C(t-W) + W·D(t)（开头 t<W 时窗口从 0 算：C(t) = t·D(t)）；出字速率 R = C'，不许为负。
// 在出字的 agent 平分 R：每个 agent 一段时间里的输出 = ∫ R/n dt（Q 的差）。

const WIN_MS = 12_000;   // 同 runtime/tok-rate.mjs WIN_MS
// 宿主读转录有滞后（每个 agent 至少隔 1.5 秒读一次、第一条回复前没有速度可外推），读数比实际出字低一截；实测稳态约低 12%，
// 出字时按这个系数补上，卡片读数才落在 mean 附近
const READ_LAG_GAIN = 1.12;

function hash01(s, n) {
  let h = 2166136261;
  const x = s + ':' + n;
  for (let i = 0; i < x.length; i++) { h ^= x.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * plan：排好的 agent（runAt / endAt / stalls[{s,e}]）；span：工作流全程（片子里的毫秒）；
 * rate：{ mean, jitter, k }；cap：并发上限（没有就取同时在跑的最大数）；seed：散列用的字符串。
 * 回 { share(t1, t2) → 一个在出字的 agent 在 [t1,t2] 里的输出 token，curve(t) → 目标读数 }。
 */
export function makeRateModel(plan, span, { mean, jitter = 0.08, k = 12 }, { cap = 0, seed = '' } = {}) {
  const dt = Math.max(20, Math.ceil(span / 20_000));
  const N = Math.max(2, Math.ceil(span / dt) + 2);
  // 在出字的 agent 数：开跑到结束，扣掉卡住窗口
  const diff = new Float64Array(N + 1);
  const add = (from, to, v) => {
    const i0 = Math.max(0, Math.ceil(from / dt)), i1 = Math.min(N, Math.ceil(to / dt));
    if (i1 > i0) { diff[i0] += v; diff[i1] -= v; }
  };
  for (const a of plan) {
    add(a.runAt, a.endAt, 1);
    for (const st of a.stalls || []) add(Math.max(a.runAt, st.s), Math.min(a.endAt, st.e), -1);
  }
  const n = new Float64Array(N);
  let acc = 0, peak = 0;
  for (let i = 0; i < N; i++) { acc += diff[i]; n[i] = Math.max(0, Math.round(acc)); if (n[i] > peak) peak = n[i]; }
  const c = cap > 0 ? cap : Math.max(1, peak);
  // n 的 1 秒平均（饱和度用它，免得一个 agent 进出就让目标曲线跳一下）
  const half = Math.max(1, Math.round(500 / dt));
  const ns = new Float64Array(N);
  { let sum = 0, cnt = 0;
    for (let i = 0; i < Math.min(N, half); i++) { sum += n[i]; cnt++; }
    for (let i = 0; i < N; i++) {
      const add2 = i + half; if (add2 < N) { sum += n[add2]; cnt++; }
      const rem = i - half - 1; if (rem >= 0) { sum -= n[rem]; cnt--; }
      ns[i] = cnt ? sum / cnt : 0;
    } }
  const sat = (x) => (x <= 0 ? 0 : (x / (x + k)) / (c / (c + k)));
  // 平滑抖动：三段正弦，周期与相位由 seed 定
  const waves = [[4300, 0.42], [9100, 0.34], [17_900, 0.24]].map(([p, w], j) => ({ p: p * (0.85 + 0.3 * hash01(seed, j)), w, ph: 2 * Math.PI * hash01(seed, j + 10) }));
  const g = (t) => waves.reduce((sum, x) => sum + x.w * Math.sin((2 * Math.PI * t) / x.p + x.ph), 0);
  const D = (i) => (n[i] > 0 ? mean * (1 + jitter * g(i * dt)) * sat(ns[i]) : 0);
  const Dw = (i) => D(i) * READ_LAG_GAIN;
  // 反推累计输出（token），保证不减
  const W = Math.round(WIN_MS / dt);
  const C = new Float64Array(N);
  for (let i = 1; i < N; i++) {
    const want = i < W ? (i * dt * Dw(i)) / 1000 : C[i - W] + (WIN_MS * Dw(i)) / 1000;
    C[i] = n[i] > 0 ? Math.max(C[i - 1], want) : C[i - 1];
  }
  // 每个在出字的 agent 的累计份额
  const Q = new Float64Array(N);
  for (let i = 1; i < N; i++) Q[i] = Q[i - 1] + (n[i] > 0 ? (C[i] - C[i - 1]) / n[i] : 0);
  const at = (arr, t) => {
    const x = Math.max(0, Math.min(N - 1, t / dt));
    const i = Math.floor(x), f = x - i;
    return i + 1 < N ? arr[i] * (1 - f) + arr[i + 1] * f : arr[i];
  };
  return {
    share: (t1, t2) => Math.max(0, at(Q, t2) - at(Q, t1)),
    curve: (t) => D(Math.max(0, Math.min(N - 1, Math.round(t / dt)))),
  };
}
