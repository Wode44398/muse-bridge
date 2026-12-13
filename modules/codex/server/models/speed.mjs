// Codex 分页的速度档（Standard / Fast / Ultrafast）在服务端的规则。前端那份是 web/src/lib/speedTier.js，两边语义一致。
//
// 记法：null = Standard（不带速度档），'fast'，'ultrafast'。老写法照收：'priority'（App Server / 旧前端的 Fast）当 'fast'，
// 'default' / 'standard' 当 Standard。线程元数据与 session 事件里记的一律是这里的规整值（生效的档）。
//
// 两条通道各自落地：
//   · ChatGPT 号池：订阅只给 Fast，App Server 的 turn/start 认 serviceTier 'priority'——生效档是 fast 就给 priority；
//   · 模型中心：App Server 不认 ultrafast，统一走型号名后缀：交给 App Server 的型号写成「<标签>/<型号>@<档>」
//     （hub/catalog.mjs 给这些名字登记了隐藏别名条目），内部接口（hub/router.mjs）把它换成「<型号>@<档>」转给网关，
//     网关（src/runtime/model-hub/pro-mode.mjs）去掉后缀、带上 service_tier。

export const SPEEDS = ['fast', 'ultrafast'];
const SUFFIX_RE = /^(.+)@(fast|ultrafast)$/;

/** 任意写法 → null | 'fast' | 'ultrafast'。 */
export function normSpeed(v) {
  if (v === 'fast' || v === 'priority') return 'fast';
  if (v === 'ultrafast') return 'ultrafast';
  return null;
}

/** 型号规格里的 speeds 规整成 ['fast'] / ['fast','ultrafast'] / []（只认这两个值、按固定顺序）。 */
export function cleanSpeeds(list) {
  const s = Array.isArray(list) ? list : [];
  return SPEEDS.filter((x) => s.includes(x));
}

/** 想要的档在这个型号上实际生效的档（往下就近；型号没有速度档 → null）。 */
export function effectiveSpeed(want, speeds) {
  const w = normSpeed(want);
  const s = cleanSpeeds(speeds);
  if (!w || !s.length) return null;
  if (s.includes(w)) return w;
  for (let i = SPEEDS.indexOf(w); i >= 0; i--) if (s.includes(SPEEDS[i])) return SPEEDS[i];
  return null;
}

/** 型号名拼上速度后缀（Standard 不拼）。 */
export const speedSlug = (name, tier) => (normSpeed(tier) ? `${name}@${normSpeed(tier)}` : String(name || ''));

/** 「…@fast」→ { model: '…', tier: 'fast' }；没有后缀 → { model, tier: null }。 */
export function splitSpeedSlug(name) {
  const m = SUFFIX_RE.exec(String(name || ''));
  return m ? { model: m[1], tier: m[2] } : { model: String(name || ''), tier: null };
}
