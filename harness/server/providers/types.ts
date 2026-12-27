import type { Turn } from "../agent/turn.ts";
import type { StreamEvent } from "../agent/events.ts";
import type { Tier } from "../model-knowledge.ts";
import type { CustomParams } from "../custom-params.ts";
import type { SpeedTier } from "../speed-tier.ts";

export type BuiltinProviderId = "anthropic" | "openai" | "qwen" | "zhipu" | "kimi" | "mimo" | "gemini";
// custom-<hex>：用户在「模型服务」里自己加的第三方接口（OpenAI / Anthropic / Gemini 协议，server/custom-providers.ts）
export type ProviderId = BuiltinProviderId | `custom-${string}`;

export interface Capabilities {
  contextWindow: number;
  maxOutputTokens: number;
  thinking: boolean;
  image: boolean;
  // Whether the model ingests a video file itself. When false, video is sampled
  // into frames and sent as images instead.
  video: boolean;
  // Native audio input; absent means unsupported.
  audio?: boolean;
  cache: boolean;
  parallelToolCalls: boolean;
  // R11：按成本压缩的触发线（token）。目录按型号配；不配时窗口 ≥ 512K 的模型默认 256K（见 agent/context.ts）。
  compactAt?: number;
  // R12：一次请求里历史图片的额度（目录按 provider 配）；不给就用默认 20 张 / 24 MB。
  // maxImageBytes：单张图的上限（解码后的字节），发请求前把超的压到这以内（agent/state.ts fitImagesToLimit）
  mediaBudget?: { maxImages: number; maxBytes: number; keepRecent?: number; maxImageBytes?: number };
  // 提示缓存这次能活多久（毫秒；空闲压缩按它倒推时机）。不给 = 不知道 / 没缓存
  cacheTtlMs?: number;
  // 本机模型插件的型号（ModelSpec.local，registry.ts 填）：连不上立刻报「路由连不上」、503 按加载中等（agent/loop.ts）
  local?: boolean;
}

export interface AdapterConfig {
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl?: string;
  // Optional overrides (context window / max output vary per model).
  contextWindow?: number;
  maxOutputTokens?: number;
  thinking?: boolean;
  // 速度档（想要的档），每次请求现读（全局粘性设置，菜单一换下一次请求就按新的发）。适配器按这个型号能选的档算生效档
  //（speed-tier.ts effectiveSpeed）：Anthropic 发 speed:"fast" + beta 头，OpenAI 协议把 @fast / @ultrafast 拼在型号名后面；型号没有就不发。
  speed?: () => SpeedTier;
  // 提示缓存 TTL：主会话传 "1h"（官方端点才生效，见 anthropic.ts）；不传＝默认 5 分钟（子 agent）
  cacheTtl?: "1h";
  // 自定义服务（registry 现读注册表填）：鉴权与自定义头、型号的档位表等。有它时适配器不走按内置厂商 id / 型号名的分支。
  custom?: CustomWire;
  // 宿主模型中心接管的自带厂商（registry 从 plugin-providers.json 的 builtins 填）：服务的兼容项、这个型号的档位表与调用参数。
  // 适配器照旧按厂商 id 走；同一个服务托管的别家型号与手动设置靠它
  host?: HostWire;
  // 这是子 agent 的调用（subagent.ts 填）：插件提供的服务据此多带 x-bridge-role: sub（registry.ts），插件按它记账 / 排队
  role?: "sub";
}

export interface HostWire {
  replayReasoning?: boolean;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  upstreamHost?: string;
  model?: {
    thinking: string;
    efforts: Tier[];
    effortField: string;
    effortDefault: string;
    alwaysThinks: boolean;
  };
  params?: CustomParams; // 模型中心的高级调用配置
}

// 自定义服务发请求要的东西（custom-providers.ts 的记录摘出来的，适配器不直接依赖注册表）
export interface CustomWire {
  name: string; // 服务名（报错人话里用：「去模型服务 › 名字」）
  protocol: "openai" | "anthropic" | "gemini";
  headers: Record<string, string>; // 鉴权 + 自定义请求头，替换适配器默认的鉴权头
  maxTokensField: "max_tokens" | "max_completion_tokens";
  promptCaching: boolean;
  replayReasoning?: boolean; // 没有 = 服务没声明（自动）；false = 明确关掉
  // 请求实际发到的上游主机（模型中心的卡带它；自己填地址的服务是地址里的主机名）
  upstreamHost?: string;
  noRedirect?: boolean; // 成员自己加的服务：不跟随重定向（公网地址 302 到内网一样能绕过地址把关，见 endpoint-guard.ts）
  // 这个型号的思考写法（档位表，形状同 src/model-knowledge）；注册表里没这个型号时没有，什么思考参数都不发
  model?: {
    thinking: string;
    efforts: Tier[];
    effortField: string;
    effortDefault: string;
    alwaysThinks: boolean;
    maxOutput: number;
    // 模型中心的高级调用配置（custom-params.ts）：只有在 bridge 模型中心设过的型号才有
    params?: CustomParams;
  };
}

export interface ProviderAdapter {
  id: ProviderId;
  model: string;
  capabilities: Capabilities;
  own?: boolean; // 成员实例：带的是他自己填的 Key（用量账本据此记来源）
  // Encode the neutral turn to the provider wire format, call the API, and
  // translate the provider's stream back into neutral StreamEvents.
  stream(turn: Turn, signal?: AbortSignal): AsyncIterable<StreamEvent>;
}
