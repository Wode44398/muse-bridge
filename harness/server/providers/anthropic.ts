import { randomBytes } from "node:crypto";
import type { Block, Msg, Turn } from "../agent/turn.ts";
import type { StreamEvent, StopReason } from "../agent/events.ts";
import type { AdapterConfig, Capabilities, ProviderAdapter } from "./types.ts";
import { readSSE } from "./sse.ts";
import { httpErrorEvent, streamErrorEvent } from "./classify.ts";
import { observeWire } from "./wire-fingerprint.ts";
import { fetchReconnect } from "../net-proxy.ts";
import { guardedExit } from "../endpoint-guard.ts";
import { modelLimits, modelSupportsFast, modelSupportsImages, providerMediaBudget } from "../catalog.ts";
import { applyCustomThinking } from "../custom-tiers.ts";
import { applyCustomParams } from "../custom-params.ts";
import { MK } from "../model-knowledge.ts";
import type { CustomWire } from "./types.ts";

export const FAST_MODE_BETA = "fast-mode-2026-02-01";
// fast 自己的限流（429 正文：「…rate limit of N fast mode input tokens per minute…」）之后多久不再试 fast。
// 全进程共享：额度是按 org 算的，一个会话撞上了，别的会话、子 agent 再试也是白撞。
export const FAST_COOLDOWN_MS = 15 * 60_000;
const FAST_LIMIT_RE = /fast mode/i;
const FAST_REFUSED_RE = /fast[ _-]?mode|\bspeed\b/i;
let fastCooldownUntil = 0;
// 测试用：清掉退避
export function resetFastCooldown(): void {
  fastCooldownUntil = 0;
}

// 以 cache_control 为由拒过请求的自定义服务（服务 id）：本进程里不再给它们打缓存标记。全进程共享——同一个服务的别的会话再撞也是白撞
const cacheRejected = new Set<string>();
const CACHE_REFUSED_RE = /cache_control/i;
// 测试用
export function resetCacheRejections(): void {
  cacheRejected.clear();
}

const DEFAULTS = {
  contextWindow: 200_000,
  maxOutputTokens: 8_192,
  baseUrl: "https://api.anthropic.com",
};

// U3：工具参数生成进度的上报间隔（活动行「生成参数 · N 字」；太密了只是白占带宽）
export const TOOL_PROGRESS_EVERY_MS = 1_500;

// Legacy manual-thinking budgets — ONLY for models that still accept
// thinking:{type:"enabled",budget_tokens} (Haiku 4.5 and earlier). Adaptive
// models (Opus 4.8/4.7, Sonnet 4.6) 400 on budget_tokens; they use effort instead.
const THINKING_BUDGET: Record<string, number> = { low: 4_000, medium: 8_000, high: 12_000 };

// Adaptive-thinking models: thinking:{type:"adaptive"} + output_config.effort.
// Haiku 4.5 and earlier use the legacy budget_tokens path; Haiku 5.5+ is adaptive
// (CLI 2.1.293 catalog: adaptive_thinking + rejects_disabled_thinking, effort default medium).
function isAdaptive(model: string): boolean {
  return /claude-(opus-4-[78]|sonnet-4-6|sonnet-5|opus-4-6|haiku-([5-9]|\d{2}))/i.test(model) ||
    // future-proof: any opus/sonnet at 4.7+ is adaptive；Fable / Mythos 全系思考恒开（budget_tokens、disabled 都 400）。
    (/claude-(opus|sonnet|fable|mythos)/i.test(model) && !/haiku/i.test(model));
}

// 前缀检查（preserved thinking）：思考块只对产出它时的 system / tools / 之前的消息有效，改了其中任何一处再回放就是
// 400「Invalid `signature` in `thinking` block. The block is bound to a different conversation」，原样重试没用。
// Fable 5.2 / Mythos 5.2、Opus 5.6 / Sonnet 5.6 起对所有账号强制（5.1、Opus 5.5 只对 2026-08-31 之后建的账号）。dimensio 的历史不是只追加的
// ——压缩、工具延迟加载、专章按需注入都会动前缀——所以对这些型号带 beta 头，让 API 丢掉对不上的思考块继续跑
//（丢的块不计费，那一轮少了之前的推理）。只给强制检查的型号开：给别的型号带上等于主动加入检查，原本不丢的块也会丢。
export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";
export function enforcesPrefixCheck(model: string): boolean {
  return /claude-(fable|mythos)-(5-([2-9]|\d{2})|[6-9]|\d{2})(?![\d.])/i.test(model) ||
    /claude-(opus|sonnet)-(5-([6-9]|\d{2})|[6-9]|\d{2})(?![\d.])/i.test(model);
}

// The unified ladder uses Anthropic's own effort names, so they pass through 1:1
// (xhigh = Claude Code's "Extra"). 以前把 max 发成 xhigh：真 max 永远发不出去，Sonnet 4.6 没有 xhigh 必 400。
// 每个型号有哪几档由 catalog 决定（Sonnet 4.6 没有 xhigh），effort-contract.test.ts 对照官方表。
const EFFORT_MAP: Record<string, string> = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

export function createAnthropicAdapter(cfg: AdapterConfig): ProviderAdapter {
  // R1（#1）：按型号读目录里的上限（与 OpenAI 兼容适配器同一条路）。以前一律 200k / 8192，
  // Opus 5.5 一轮最多写 8192 token 就被截断；目录外的自定义 id 才落到下面的扁平默认值。
  const limits = modelLimits(cfg.provider, cfg.model);
  const custom = cfg.custom;
  const capabilities: Capabilities = {
    contextWindow: cfg.contextWindow ?? limits.ctx ?? DEFAULTS.contextWindow,
    maxOutputTokens: cfg.maxOutputTokens ?? limits.maxOut ?? DEFAULTS.maxOutputTokens,
    thinking: cfg.thinking ?? true,
    image: modelSupportsImages(cfg.provider, cfg.model),
    // No video input on the Messages API — video falls back to sampled frames.
    video: false,
    // 自定义服务按服务上的「提示缓存」；开着却被上游以 cache_control 为由拒过的服务，本进程里不再发（见下面 stream 里的退路）
    cache: custom ? custom.promptCaching && !cacheRejected.has(cfg.provider) : true,
    parallelToolCalls: true,
    compactAt: limits.compactAt,
    mediaBudget: providerMediaBudget(cfg.provider, cfg.model),
  };
  const baseUrl = (cfg.baseUrl ?? DEFAULTS.baseUrl).replace(/\/$/, "");
  // 上游是不是官方 Anthropic：直连看地址；经 bridge 模型中心网关的卡地址是 127.0.0.1，看卡上带的上游主机
  const official = hostOf(baseUrl) === "api.anthropic.com" || custom?.upstreamHost === "api.anthropic.com";
  // 提示缓存 TTL：默认 5 分钟——主对话每轮带几万到十几万 token 的系统提示 + 工具定义 + 历史，用户隔 5 分钟没说话就整段重算。
  // 主会话（cfg.cacheTtl）走官方端点时给 1 小时（写入 2× 计价、读仍按命中价；对齐 bridge 里 Claude 的官方 API 服务）；
  // 子 agent 一轮里请求间隔只有几秒，5 分钟够用、不多付写入费；第三方兼容端点不一定认 ttl，不动。
  // 四个断点用同一个 TTL——官方要求长 TTL 的断点排在短的前面，统一了就不会撞。
  let cacheMark: CacheMark | null = !capabilities.cache
    ? null
    : cfg.cacheTtl === "1h" && official
      ? { type: "ephemeral", ttl: "1h" }
      : { type: "ephemeral" };
  // 空闲压缩按它倒推时机（只有 1 小时这一档值得赶：5 分钟的缓存，用户停一停就过期，压了也白压）。
  // 第三方兼容端点打了标记也不一定真缓存（有的只是忽略这个字段）：先不报时长，等响应里真出现缓存读写的 token 再报，
  // 免得没有缓存的线路也按 5 分钟赶着空闲压缩、误报「缓存冷了」
  const ttlOnSight = Boolean(custom) && !official;
  if (cacheMark && !ttlOnSight) capabilities.cacheTtlMs = cacheMark.ttl === "1h" ? 3_600_000 : 300_000;
  // 第三方端点头一回报出缓存读写：缓存确实在起作用，补上时长（已经有时长的不动）
  const sawCache = (read: number, write: number) => {
    if (ttlOnSight && cacheMark && capabilities.cacheTtlMs === undefined && (read > 0 || write > 0)) capabilities.cacheTtlMs = 300_000;
  };
  // 地址带不带 /v1 都行（以前写死 `${base}/v1/messages`，以 /v1 结尾的自定义地址会拼出 /v1/v1）
  const url = MK.anthropicUrl(baseUrl, "/v1/messages");

  return {
    id: cfg.provider === "anthropic" || !custom ? "anthropic" : cfg.provider,
    model: cfg.model,
    capabilities,
    async *stream(turn: Turn, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      let body = encode(turn, cfg.model, capabilities, cacheMark, custom);
      // fast mode：开关开着、型号支持、且不在退避期才发（不支持的型号带 speed 必 400）。speed 参数离了 beta 头也是 400。
      // 想要的是 Fast 或 Ultrafast 都按 Fast 发（官方 Claude 只有 Fast 一档，speed-tier.ts 的往下就近）
      const want = cfg.speed?.() ?? "standard";
      const fast = want !== "standard" && modelSupportsFast(cfg.provider, cfg.model) && Date.now() >= fastCooldownUntil;
      // 前缀检查兜底（见 enforcesPrefixCheck）：只对官方端点开，第三方兼容端点不认这个字段
      const bindDrop = enforcesPrefixCheck(cfg.model) && official;
      const betas = (withFast: boolean) => [withFast ? FAST_MODE_BETA : "", bindDrop ? THINKING_BINDING_BETA : ""].filter(Boolean).join(",");
      const send = (withFast: boolean) => {
        const payload: Record<string, unknown> = withFast ? { ...body, speed: "fast" } : { ...body };
        if (bindDrop) {
          const th = payload.thinking && typeof payload.thinking === "object" ? (payload.thinking as Record<string, unknown>) : { type: "adaptive" };
          payload.thinking = { ...th, block_binding: { prefix_mismatch_behavior: "drop_block" } };
        }
        observeWire(turn, "anthropic", payload);
        return fetchReconnect(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            // 自定义服务：鉴权方式（x-api-key / Bearer / 无）和自定义请求头按服务设置
            ...(custom ? custom.headers : { "x-api-key": cfg.apiKey }),
            ...(betas(withFast) ? { "anthropic-beta": betas(withFast) } : {}),
          },
          body: JSON.stringify(payload),
          signal,
          ...(custom?.noRedirect ? { redirect: "error" as const, ...guardedExit() } : {}),
        });
      };
      const errCtx = custom ? { url, name: custom.name, protocol: "anthropic" as const, model: cfg.model } : undefined;
      let sentFast = fast;
      let res = await send(fast);
      // fast mode 的额度与普通额度分开算（2026-10-14 实测：维护者这个 org 的 fast 额度是每分钟 0 input token，
      // 只有十来个 token 的小请求偶尔放过，真对话一律 429）。撞上 fast 自己的 429 就当场按普通速度重发，
      // 之后一段时间不再试 fast，并在对话里说一声——不让它掉进通用的限流重试，一直「被限流，N 秒后重试」不出字。
      // 型号的 fast 被下线 / 账号没开通时是 400 / 403（正文带 fast mode 或 speed 字样）：同样退回普通速度，别让整轮失败。
      if (fast && (res.status === 429 || res.status === 400 || res.status === 403)) {
        const raw = await safeText(res);
        if (res.status === 429 ? FAST_LIMIT_RE.test(raw) : FAST_REFUSED_RE.test(raw)) {
          fastCooldownUntil = Date.now() + FAST_COOLDOWN_MS;
          yield { e: "notice", code: "fast_fallback", cooldownMs: FAST_COOLDOWN_MS };
          sentFast = false;
          res = await send(false);
        } else {
          yield httpErrorEvent(res, raw, errCtx);
          return;
        }
      }

      // 第三方 Anthropic 兼容端点默认也打缓存标记（多数认或忽略）；不认、以 cache_control 为由 400 的，去掉标记当场重发，
      // 这个服务在本进程里之后都不再发（不让整轮因为一个可有可无的字段失败）
      if (res.status === 400 && custom && cacheMark) {
        const raw = await safeText(res);
        if (!CACHE_REFUSED_RE.test(raw)) {
          yield httpErrorEvent(res, raw, errCtx);
          return;
        }
        cacheRejected.add(cfg.provider);
        cacheMark = null;
        capabilities.cache = false;
        // Claude 型号不带标记就不缓存；别家（DeepSeek、Kimi……）自己自动缓存，时长照旧
        if (MK.vendorOf(cfg.model) === "anthropic") delete capabilities.cacheTtlMs;
        body = encode(turn, cfg.model, capabilities, null, custom);
        res = await send(sentFast);
      }

      if (!res.ok || !res.body) {
        const raw = await safeText(res);
        yield httpErrorEvent(res, raw, errCtx); // R7：按业务码 / 话术 / 状态码 / 响应头分类（自定义服务另认地址 / 协议不对、非对话模型）
        return;
      }

      // Per-content-block accumulation state, keyed by block index.
      const blocks = new Map<
        number,
        { type: string; toolId?: string; toolName?: string; jsonBuf: string; reportedAt?: number }
      >();
      let inputTokens = 0;
      let outputTokens = 0;
      // Q4：缓存读 / 写分开记（两者之和加未缓存部分 = inputTokens）。
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let stopReason: StopReason = "end";
      // R17（K18）：兜底 id 全局唯一（见 openai.ts 同处；Anthropic 实际总会给 toolu_ id）
      const idNonce = randomBytes(4).toString("hex");

      for await (const msg of readSSE(res, signal)) {
        if (!msg.data || msg.data === "[DONE]") continue;
        let ev: any;
        try {
          ev = JSON.parse(msg.data);
        } catch {
          continue;
        }

        switch (ev.type) {
          case "message_start": {
            // Sum cached + uncached: downstream treats inputTokens as the
            // measured prompt size (lastContextTokens calibration); with
            // message caching on, input_tokens alone is just the new suffix.
            const u = ev.message?.usage ?? {};
            cacheReadTokens = u.cache_read_input_tokens ?? 0;
            cacheWriteTokens = u.cache_creation_input_tokens ?? 0;
            inputTokens = (u.input_tokens ?? 0) + cacheReadTokens + cacheWriteTokens;
            break;
          }

          case "content_block_start": {
            const cb = ev.content_block;
            blocks.set(ev.index, {
              type: cb.type,
              toolId: cb.id,
              toolName: cb.name,
              jsonBuf: "",
              reportedAt: Date.now(),
            });
            // U3：一知道工具名就报，参数可能还要写好几分钟
            if (cb.type === "tool_use") yield { e: "tool_call_begin", id: cb.id ?? `call_${idNonce}_${ev.index}`, name: cb.name ?? "unknown", chars: 0 };
            // redacted_thinking 整块在 start 里给齐（没有 delta），原样留着回传
            else if (cb.type === "redacted_thinking" && typeof cb.data === "string") yield { e: "thinking_delta", text: "", redacted: cb.data, index: ev.index };
            break;
          }

          case "content_block_delta": {
            const st = blocks.get(ev.index);
            const d = ev.delta;
            if (d.type === "text_delta") {
              yield { e: "text_delta", text: d.text };
            } else if (d.type === "thinking_delta") {
              yield { e: "thinking_delta", text: d.thinking, index: ev.index };
            } else if (d.type === "signature_delta" && st) {
              // 签名跟着它那一块走（带下标）：一轮里有几块思考，就回传几块、各带各的签名
              yield { e: "thinking_delta", text: "", signature: d.signature, index: ev.index };
            } else if (d.type === "input_json_delta" && st) {
              st.jsonBuf += d.partial_json;
              // U3：参数写了多少字，节流上报（活动行「生成参数 · N 字」）
              if (Date.now() - (st.reportedAt ?? 0) >= TOOL_PROGRESS_EVERY_MS) {
                st.reportedAt = Date.now();
                yield { e: "tool_call_begin", id: st.toolId ?? `call_${idNonce}_${ev.index}`, name: st.toolName ?? "unknown", chars: st.jsonBuf.length };
              }
            }
            break;
          }

          case "content_block_stop": {
            const st = blocks.get(ev.index);
            if (st && st.type === "tool_use") {
              let args: Record<string, unknown> = {};
              let argsError: string | undefined;
              try {
                args = st.jsonBuf ? JSON.parse(st.jsonBuf) : {};
              } catch (err) {
                // Don't swallow into {} — the loop feeds this back to the model.
                argsError = (err as Error).message;
              }
              yield {
                e: "tool_call",
                id: st.toolId ?? `call_${idNonce}_${ev.index}`,
                name: st.toolName ?? "unknown",
                args,
                ...(argsError ? { argsError, argsRaw: st.jsonBuf.slice(0, 2000) } : {}),
              };
            }
            break;
          }

          case "message_delta":
            if (ev.usage?.output_tokens != null) outputTokens = ev.usage.output_tokens;
            if (ev.delta?.stop_reason) stopReason = mapStop(ev.delta.stop_reason);
            break;

          case "message_stop":
            sawCache(cacheReadTokens, cacheWriteTokens);
            yield { e: "usage", inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
            yield { e: "turn_done", stopReason };
            return;

          case "error": {
            // In-stream overloaded/rate-limit/api errors are transient (retriable);
            // R7：分类器还认得超窗、欠费这些（先压缩再试 / 重试没用）。
            yield streamErrorEvent(ev.error?.type ?? "stream_error", ev.error);
            return;
          }
        }
      }

      // Stream ended without an explicit message_stop.
      sawCache(cacheReadTokens, cacheWriteTokens);
      yield { e: "usage", inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
      yield { e: "turn_done", stopReason };
    },
  };
}

function mapStop(reason: string): StopReason {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "length";
    case "refusal":
      return "refusal";
    default:
      return "end";
  }
}

// ── Encode neutral Turn -> Anthropic Messages request body ───────────────────

type CacheMark = { type: "ephemeral"; ttl?: "1h" };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function encode(turn: Turn, model: string, caps: Capabilities, cacheMark: CacheMark | null, custom?: CustomWire) {
  const level = turn.budget.thinking ?? "off";
  const thinkingOn = caps.thinking && level !== "off";
  // 自定义服务不按型号名猜 adaptive / budget（小米 /anthropic 不发参数照样思考，只认 thinking.type=disabled）：按型号的档位表发
  const adaptive = !custom && isAdaptive(model);
  // Legacy budget only matters for non-adaptive (Haiku) models.
  const budgetTokens = thinkingOn && !adaptive && !custom ? (THINKING_BUDGET[level] ?? 12_000) : 0;
  // With legacy thinking on, max_tokens must exceed the thinking budget.
  const maxTokens = Math.max(
    turn.budget.maxOutputTokens,
    budgetTokens ? budgetTokens + 1024 : 0,
  );

  const system = encodeSystem(turn, cacheMark);
  const tools = encodeTools(turn, cacheMark);

  // 会话中途从别家换过来：别家的空消息（只剩思考）编码后是空 content，Anthropic 直接 400——跳过
  // 不验签的第三方 Anthropic 兼容端点（自定义服务上的非 Claude 型号）：没有签名的思考照样回放——小米 /anthropic 的签名恒为空，
  // 丢了等于每轮都把思考上下文扔掉。Claude 型号不管经官方还是中转，上游都验签，照旧丢。
  // DeepSeek 另要求思考模式下带 tool_use 的轮必须有 thinking 块（缺了 400），没有的补一个空块（实测开 / 关思考都收）。
  // 只对型号表认识、且实测过不验签的家族这么做（小米、DeepSeek、Kimi）；表里没有的型号（可能是别名不带 claude 的 Claude 中转）照旧丢。
  const dsEntry = MK.tableEntry(model);
  const lenient = Boolean(custom) && ["mimo", "deepseek", "kimi"].includes(dsEntry?.think ?? "");
  const padEmpty = lenient && dsEntry?.think === "deepseek" && dsEntry.replay === true;
  const messages = normalizeToolIds(turn.messages)
    .map((m) => encodeMsg(m, lenient, padEmpty))
    .filter((m) => m.content.length > 0);
  if (cacheMark) markMessageCache(messages, cacheMark);

  let body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    messages,
    stream: true,
  };
  if (system) body.system = system;
  if (tools.length) body.tools = tools;
  if (custom) {
    body = applyCustomThinking(body, custom.model, level, { protocol: "anthropic", cap: caps.maxOutputTokens });
    // 模型中心里给这个型号设的调用参数（温度、停止序列、额外请求体…）：最后写，用户说了算
    body = applyCustomParams(body, custom.model?.params, "anthropic", caps.maxOutputTokens);
  } else if (adaptive) {
    // Opus 4.7+/Sonnet 4.6: adaptive thinking + effort. budget_tokens would 400.
    // Even at "off" we keep adaptive on (the model self-gates) but pin effort low.
    body.thinking = { type: "adaptive" };
    body.output_config = { effort: EFFORT_MAP[level] ?? "low" };
  } else if (thinkingOn) {
    // Haiku 4.5 and earlier: manual budget.
    body.thinking = { type: "enabled", budget_tokens: budgetTokens };
  }
  if (turn.hints?.providerExtras) Object.assign(body, turn.hints.providerExtras);
  return body;
}

function encodeSystem(turn: Turn, cache: CacheMark | null) {
  if (typeof turn.system === "string") {
    if (!turn.system) return undefined;
    const block: any = { type: "text", text: turn.system };
    if (cache) block.cache_control = { ...cache };
    return [block];
  }
  const arr = turn.system
    .filter((b) => b.t === "text")
    .map((b) => ({ type: "text", text: (b as { text: string }).text }) as any);
  if (cache && arr.length) arr[arr.length - 1].cache_control = { ...cache };
  return arr.length ? arr : undefined;
}

function encodeTools(turn: Turn, cache: CacheMark | null) {
  const tools = turn.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  })) as any[];
  // Cache the large static tool prefix (system + tools) with one breakpoint.
  if (cache && tools.length) tools[tools.length - 1].cache_control = { ...cache };
  return tools;
}

// Sliding cache breakpoints on the last two messages. The transcript is a
// monotonically growing prefix, so the older mark reproduces the breakpoint the
// previous request wrote (guaranteed hit) and the newer one extends the cache
// for the next turn. With the system + tools marks this uses all 4 allowed slots.
function markMessageCache(messages: any[], cache: CacheMark) {
  let marked = 0;
  for (let i = messages.length - 1; i >= 0 && marked < 2; i--) {
    const content = messages[i].content;
    if (!Array.isArray(content) || content.length === 0) continue;
    const last = content[content.length - 1];
    // thinking blocks cannot carry cache_control; fall back to an earlier message.
    if (last.type === "thinking" || last.type === "redacted_thinking") continue;
    last.cache_control = { ...cache };
    marked++;
  }
}

function encodeMsg(m: Msg, lenient = false, padEmpty = false) {
  const content = m.content.map((b) => encodeBlock(b, lenient)).filter(Boolean);
  if (padEmpty && m.role === "assistant" && content.some((b: any) => b.type === "tool_use") && !content.some((b: any) => b.type === "thinking" || b.type === "redacted_thinking")) {
    content.unshift({ type: "thinking", thinking: "", signature: "" });
  }
  return { role: m.role, content };
}

// Anthropic 的 tool_use id 只认 [a-zA-Z0-9_-] 且整个请求里不能重复；会话中途从别家换过来时，转录里是别家的 id
// （Kimi 是 "functions.Bash:0"，而且每轮都从 0 数，同一个 id 反复出现）。按出现顺序重新编号、结果跟着最近一次同名调用走。
// 映射只取决于转录本身，所以每次请求一模一样，不破坏前缀缓存。全是合规 id（一直在 Claude 上跑的会话）时原样返回。
const TOOL_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export function normalizeToolIds(messages: Msg[]): Msg[] {
  const seen = new Set<string>();
  const current = new Map<string, string>();
  let n = 0;
  let changed = false;
  const out = messages.map((m) => {
    let touched = false;
    const content = m.content.map((b) => {
      if (b.t === "tool_call") {
        let id = b.id;
        if (!TOOL_ID_RE.test(id) || seen.has(id)) {
          do id = `toolu_h${n++}_${b.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40)}`; while (seen.has(id));
        }
        seen.add(id);
        current.set(b.id, id);
        if (id === b.id) return b;
        touched = true;
        return { ...b, id };
      }
      if (b.t === "tool_result") {
        const id = current.get(b.id);
        if (!id || id === b.id) return b;
        touched = true;
        return { ...b, id };
      }
      return b;
    });
    if (!touched) return m;
    changed = true;
    return { ...m, content };
  });
  return changed ? out : messages;
}

function encodeBlock(b: Block, lenient = false): any {
  switch (b.t) {
    case "text":
      // 空文本块 Anthropic 拒收（别家可能留下 content 为空串的回答）
      return b.text ? { type: "text", text: b.text } : null;
    case "thinking":
      // redacted_thinking 只有验签的上游（Claude）认得；不验签的第三方型号不认这个块，丢掉
      if (b.redacted !== undefined) return lenient ? null : { type: "redacted_thinking", data: b.redacted };
      // 没有签名的思考来自别家（会话中途换过来的）：Anthropic 验签必拒，丢掉——别家的思考对 Claude 本来也不回放。
      // 不验签的第三方端点（lenient）照发，签名给空串。思考原文为空（display 默认 omitted）而有签名的照样回传。
      if (b.signature) return { type: "thinking", thinking: b.text, signature: b.signature };
      return lenient && b.text ? { type: "thinking", thinking: b.text, signature: "" } : null;
    case "image":
      return { type: "image", source: imageSource(b) };
    case "tool_call":
      return { type: "tool_use", id: b.id, name: b.name, input: b.args };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: b.id,
        is_error: !b.ok,
        content: b.content.map((x) => encodeBlock(x)).filter(Boolean),
      };
  }
}

function imageSource(b: { mime: string; data?: string; url?: string }) {
  if (b.url) return { type: "url", url: b.url };
  return { type: "base64", media_type: b.mime, data: b.data ?? "" };
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return `<no body> (status ${res.status})`;
  }
}
