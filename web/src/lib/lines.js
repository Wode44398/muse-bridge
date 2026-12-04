// 同一台服务器有几条固定公网线路时（主地址 + 备用线路，见服务端 config 的 publicAltOrigins）选哪条。
// 纯函数，lib/server.js 的 raceLines 用；单测 lines.test.js。

// 当前线路是通的：另一条要「明显更快」才换——至少快这么多毫秒、且耗时不到当前的这个比例。
// 两条差不多时不来回跳（每次测的是一次带握手的请求，本身就有抖动）。
export const SWITCH_MIN_GAIN_MS = 150;
export const SWITCH_RATIO = 0.6;

/**
 * @param {string[]} lines  这台服务器的公网线路
 * @param {Record<string, {ok: boolean, ms: number}>} stats  各线路的实测；没测到的当不通
 * @param {string} cur  当前在用的线路
 * @returns {string} 该换到的线路；不用换返回 ''
 */
export function pickLine(lines, stats, cur) {
  let best = '';
  for (const o of lines) {
    const s = stats[o];
    if (s && s.ok && (!best || s.ms < stats[best].ms)) best = o;
  }
  if (!best || best === cur) return '';
  const c = stats[cur];
  if (!c || !c.ok) return best;            // 当前线路不通：有通的就换
  const b = stats[best];
  return (b.ms + SWITCH_MIN_GAIN_MS <= c.ms && b.ms <= c.ms * SWITCH_RATIO) ? best : '';
}

/** 耗时的短写法：86 ms / 1.2 s（设置页显示用）。 */
export function fmtLineMs(ms) {
  const n = Math.max(0, Math.round(+ms || 0));
  return n < 1000 ? n + ' ms' : (n / 1000).toFixed(1) + ' s';
}
