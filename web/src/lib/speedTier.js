// 速度档（Standard / Fast / Ultrafast）的共用规则与图形。四个分页（Claude、Codex、dimensio、Antigravity）都读这里；
// dimensio 的前端经相对路径引同一份。样稿：bridge前端设计/未实装/speed-tier-demo（12-12 维护者「图形化、不要解释文字」定稿）。
//
// 型号能选哪几档：服务端随型号目录带下来的 speeds（['fast'] 或 ['fast', 'ultrafast']；模型中心只在官方 OpenAI 的服务上给，
// 见 src/runtime/model-hub/pro-mode.mjs 的 speedTiersOf）。官方 Claude 的 fast mode 也当成只有 Fast 的一档。
// 记住的是「想要的档」，显示与发送的是这个型号上实际生效的档：想要 Ultrafast、换到只有 Fast 的型号就按 Fast；
// 没有速度档的型号控件收起、不发，记住的档不清。
// 发给网关的写法：型号名后面拼 @fast / @ultrafast（speedModelId），网关去掉后缀、带 service_tier。

export const TIER_NAME = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' };
const ORDER = ['standard', 'fast', 'ultrafast'];

/** 记住的档规整成三个值之一；老的 fast: true 当作 'fast'。 */
export function normTier(v, legacyFast = false) {
  return ORDER.includes(v) ? v : legacyFast ? 'fast' : 'standard';
}
/** speeds（服务端给的数组）→ 能选的档：[]、['standard','fast']、['standard','fast','ultrafast']。 */
export function tiersOf(speeds) {
  const s = Array.isArray(speeds) ? speeds : [];
  return s.length ? ['standard', ...ORDER.filter((x) => x !== 'standard' && s.includes(x))] : [];
}
/** 想要的档在这个型号上实际是哪档（往下就近）。 */
export function effectiveTier(want, speeds) {
  const t = tiersOf(speeds);
  if (!t.length) return 'standard';
  if (t.includes(want)) return want;
  for (let i = ORDER.indexOf(want); i >= 0; i--) if (t.includes(ORDER[i])) return ORDER[i];
  return 'standard';
}
/** 发给模型中心网关的型号名：生效档不是 Standard 就拼后缀。 */
export function speedModelId(id, tier) {
  return tier === 'fast' || tier === 'ultrafast' ? `${id}@${tier}` : id;
}

// —— 图形（四页共用一套形状，按各页字色上色）——
//   Standard = 空心闪电；Fast = 实心闪电；Ultrafast = 两枚实心闪电各缩到 0.88、沿斜向错开嵌在一起，前一枚在后一枚上抠出一道缝。
// 界面上只画图形，不写档名和单价；档名只进 aria-label / title。
const BOLT = 'M11.2 2.5L4.8 11h4.6l-.8 6.5L15.2 9h-4.6z';
let n = 0;
export function speedSvg(tier) {
  if (tier === 'standard') {
    return `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${BOLT}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  }
  if (tier === 'fast') return `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${BOLT}" fill="currentColor"/></svg>`;
  const id = 'spd-m' + ++n;
  const back = 'translate(7.4 11.2) scale(.88) translate(-10 -10)', front = 'translate(12.6 8.8) scale(.88) translate(-10 -10)';
  return `<svg viewBox="0 0 20 20" aria-hidden="true"><defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-5" y="-5" width="30" height="30">`
    + `<rect x="-5" y="-5" width="30" height="30" fill="#fff"/><path d="${BOLT}" transform="${front}" fill="#000" stroke="#000" stroke-width="2.2" stroke-linejoin="round"/></mask></defs>`
    + `<g mask="url(#${id})"><path d="${BOLT}" transform="${back}" fill="currentColor"/></g>`
    + `<path d="${BOLT}" transform="${front}" fill="currentColor"/></svg>`;
}
