// 旧本机厂商的接管（2026-12-04）：dimensio 以前内置一家 `local`（本机 llama.cpp 跑 Qwen3.8 27B、Strata 跑三个变体），
// 进程管理、面板、适配器分支都在 dimensio 里。现在整体搬进 bridge 插件「本机模型」：插件登记一个 OpenAI 兼容的模型服务，
// 经 plugin-providers.json 成为一张「插件 · 本机模型」自定义服务卡，记录上带 takeover:"local"，型号带 aliases（旧 id）。
//
// 旧会话、上次的选择、子 agent 定义里存着的 local/<型号> 一律在这里换成那张卡：
//   · 服务 = 带 takeover:"local" 的那条插件服务；
//   · 型号 = 按 id 认，再按 aliases 认（strata-orca → strata-flash-iq3s），都不中就用那张卡的默认型号。
// 没有插件接管（插件没装 / 没开）时原样返回，调用方据 isLegacyLocal 报 LEGACY_LOCAL_MESSAGE。
// 盘上的记录不在这里改：会话在 buildState 里改写 session.cfg，下一次落盘即迁移；其余只在读的时候换。
import { listCustomProviders, type CustomProvider } from "./custom-providers.ts";
import type { ThinkingLevel } from "./agent/turn.ts";

/** 旧的内置本机厂商 id（已删；只在旧数据里出现）。 */
export const LEGACY_LOCAL = "local";

export const LEGACY_LOCAL_MESSAGE = "本机模型已改为插件。请在「设置 › 管理插件（旧版为『扩展 › 功能扩展』）」中安装并启用「本机模型」后重试。";

export const isLegacyLocal = (provider: unknown): boolean => provider === LEGACY_LOCAL;

/** 接替旧本机厂商的那条插件服务；没有 = undefined。 */
export function takeoverProvider(legacy: string = LEGACY_LOCAL): CustomProvider | undefined {
  return listCustomProviders().find((p) => p.takeover === legacy);
}

/** 这张卡里认得这个型号 id 的那一个（id 优先，再看 aliases）；不认得 = undefined。 */
export function modelByIdOrAlias(c: CustomProvider, model: string): string | undefined {
  return c.models.find((m) => m.id === model)?.id ?? c.models.find((m) => m.aliases?.includes(model))?.id;
}

/**
 * 旧的 local/<型号> → 接替它的插件服务 + 型号。不是 local 的原样返回；local 但没有插件接管也原样返回（调用方看 isLegacyLocal 报错）。
 */
export function resolveLegacyProvider<P extends string>(provider: P, model: string): { provider: P | `custom-${string}`; model: string } {
  if (!isLegacyLocal(provider)) return { provider, model };
  const c = takeoverProvider();
  if (!c) return { provider, model };
  return { provider: c.id, model: modelByIdOrAlias(c, model) ?? c.defaultModel };
}

/**
 * 旧本机厂商的档位换到插件型号上：本机模板把 'high' / 'max' 改写成 xhigh（旧会话、保存的选择、子 agent 覆盖里的 high
 * 实际一直是 xhigh），插件型号有 xhigh 就照旧给 xhigh，别按「向下取」悄悄降成 medium。其余原样（调用方再 clamp）。
 */
export function legacyThinking(level: ThinkingLevel, efforts: readonly ThinkingLevel[] | undefined): ThinkingLevel {
  return (level === "high" || level === "max") && efforts?.includes("xhigh") ? "xhigh" : level;
}
