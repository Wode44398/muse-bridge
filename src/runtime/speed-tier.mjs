// 速度档（Standard / Fast / Ultrafast）的服务端规则：和前端 web/src/lib/speedTier.js 同一套口径，服务端自己一份（不 import 前端文件）。
//
// 记住的是「想要的档」（settings.speed，老的 fast: true 当作 'fast'），发出去的是这个型号上实际生效的档：
//   · 型号的 speeds（模型中心随型号规格带来：['fast'] / ['fast', 'ultrafast']，只官方 OpenAI 的服务有）里没有想要的档 → 往下就近；
//   · 型号没有速度档 → Standard（不发），记住的档不清。
// 官方 Claude（订阅号的 fast mode）与官方 Anthropic 自定义服务只有 Fast 一档：想要 Ultrafast 时按 Fast。
// 发给模型中心网关的写法：型号名后面拼 @fast / @ultrafast（speedModelId），网关去掉后缀、带 service_tier（runtime/model-hub/pro-mode.mjs）。

export const SPEED_TIERS = ['standard', 'fast', 'ultrafast'];

/** 请求 / 偏好里的速度档规整成三个值之一；没给 speed 时老的 fast: true 当作 'fast'。 */
export function normSpeed(v, legacyFast = false) {
  return SPEED_TIERS.includes(v) ? v : legacyFast === true ? 'fast' : 'standard';
}

/** 想要的档在这个型号上实际是哪档：speeds = 型号能选的非 Standard 档（[] / ['fast'] / ['fast','ultrafast']）。 */
export function effectiveSpeed(want, speeds) {
  const s = Array.isArray(speeds) ? speeds : [];
  if (!s.length) return 'standard';
  for (let i = SPEED_TIERS.indexOf(want); i > 0; i--) if (s.includes(SPEED_TIERS[i])) return SPEED_TIERS[i];
  return 'standard';
}

/** 发给模型中心网关的型号名：档是 Fast / Ultrafast 就拼后缀，否则原样。 */
export function speedModelId(id, tier) {
  return tier === 'fast' || tier === 'ultrafast' ? `${id}@${tier}` : id;
}

/** 本机代理路径里档位段的后缀：'' / '.f'（Fast）/ '.u'（Ultrafast）；反过来 speedOfSeg。 */
export const speedSeg = (tier) => (tier === 'ultrafast' ? '.u' : tier === 'fast' ? '.f' : '');
export const speedOfSeg = (seg) => (seg === '.u' ? 'ultrafast' : seg === '.f' ? 'fast' : 'standard');
