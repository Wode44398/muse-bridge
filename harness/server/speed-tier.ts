// 速度档（Standard / Fast / Ultrafast，2026-12-12）。规则与 bridge 前端共用库 web/src/lib/speedTier.js 同一套，服务端自己写一份：
//  · 全局配置记的是「想要的档」（config.speed），每次请求按这个型号能选的档算出「生效的档」（往下就近）：
//    想要 Ultrafast、型号只有 Fast → 按 Fast 发；型号没有速度档 → 什么都不发，记住的档也不清。
//  · 型号能选哪几档：ModelSpec.speeds。模型中心只在官方 OpenAI 的服务上给（['fast'] 或 ['fast','ultrafast']，
//    bridge 的 src/runtime/model-hub/pro-mode.mjs speedTiersOf）；官方 Anthropic 的 fast mode 当成只有 Fast 的一档（fast: true）。
//  · 怎么发：OpenAI 协议（模型中心网关）把档拼在型号名后面 <型号>@fast / <型号>@ultrafast，网关去掉后缀、带 service_tier；
//    Anthropic 照旧 speed:"fast" + beta 头（providers/anthropic.ts）。

export type SpeedTier = "standard" | "fast" | "ultrafast";
export const SPEED_TIERS: readonly SpeedTier[] = ["standard", "fast", "ultrafast"];

const isTier = (v: unknown): v is SpeedTier => typeof v === "string" && (SPEED_TIERS as readonly string[]).includes(v);

/** 记住的档规整成三个值之一；老配置的 fast: true 当作 'fast'。 */
export function normSpeed(v: unknown, legacyFast = false): SpeedTier {
  return isTier(v) ? v : legacyFast ? "fast" : "standard";
}

/** 服务端给的 speeds（只收 fast / ultrafast，去重、按档序排）；坏值丢掉。 */
export function cleanSpeeds(v: unknown): ("fast" | "ultrafast")[] {
  if (!Array.isArray(v)) return [];
  return (["fast", "ultrafast"] as const).filter((t) => v.includes(t));
}

/** 型号能选的档：[]（没有速度档）、['standard','fast']、['standard','fast','ultrafast']。 */
export function tiersOf(speeds: readonly string[] | undefined): SpeedTier[] {
  const s = cleanSpeeds(speeds);
  return s.length ? ["standard", ...s] : [];
}

/** 想要的档在这个型号上实际是哪档（往下就近）。 */
export function effectiveSpeed(want: SpeedTier, speeds: readonly string[] | undefined): SpeedTier {
  const t = tiersOf(speeds);
  if (!t.length) return "standard";
  for (let i = SPEED_TIERS.indexOf(want); i >= 0; i--) if (t.includes(SPEED_TIERS[i])) return SPEED_TIERS[i];
  return "standard";
}

/** 发给模型中心网关的型号名：生效档不是 Standard 就拼后缀。 */
export function speedModelId(id: string, tier: SpeedTier): string {
  return tier === "fast" || tier === "ultrafast" ? `${id}@${tier}` : id;
}
