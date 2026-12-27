// 此设备到各条线路的延迟：真的访问一次（hello 验签），取两次里快的那次，头一次多半带着建立连接的时间。
// 没测到不等于线路断了（https 页面打不开 http 地址、跨域被拦），只当没有这个数，通断以服务器记的为准。
import { verifyOrigin } from '../../lib/server.js';
import { mixedContent } from '../../lib/publicLinesView.js';

let got = $state.raw(/** @type {Record<string, { ms: number, at: number }>} */ ({}));
const going = new Set();
async function once(origin) {
  const t0 = performance.now();
  return (await verifyOrigin(origin, 4000)) ? Math.max(1, Math.round(performance.now() - t0)) : null;
}
/** @param {string} origin @returns {number | null} */
export const msOf = (origin) => got[origin]?.ms ?? null;
/** 各测一遍，正在测的不叠 @param {string[]} origins */
export const measure = (origins) => Promise.all(origins.filter((o) => o && !going.has(o) && !mixedContent(location.protocol, o)).map(async (o) => {
  going.add(o);
  try {
    const a = await once(o), b = a === null ? null : await once(o), ms = b === null ? a : Math.min(/** @type {number} */ (a), b);
    const { [o]: _old, ...rest } = got;
    got = ms === null ? rest : { ...rest, [o]: { ms, at: Date.now() } };
  } finally { going.delete(o); }
}));
