// R7：provider 错误分类。以前只看状态码——429 / 5xx 重试，别的一律不重试。于是出口被拒的 403 报成「key 不对」，
// 欠费的 429 被当成限流傻等十次，超窗的 400 整轮直接失败。现在按「provider 自己的业务码 / 错误类型 → 话术 → 状态码
// → 响应头」的顺序判：给出类别、要不要重试、要不要先压缩再试、一句人话；上游关联头（request-id、cf-ray、server）
// 一并带上，找 provider 客服或查代理日志时对得上号。
// 覆盖的形状：Anthropic（{type:"error", error:{type,message}}）、OpenAI 兼容（{error:{type,code,message}}：OpenAI、
// DeepSeek、Kimi、智谱、通义、MiMo、本机 llama.cpp）、Gemini（{error:{code,status,message}}）、通义原生（{code,message}），
// 以及代理 / CDN 自己回的 HTML 页。

import type { StreamEvent } from "../agent/events.ts";
import { retryAfterMs } from "./sse.ts";
import { MK } from "../model-knowledge.ts";

export type ErrorClass =
  | "auth" // key 无效、过期、没这个模型的权限——provider 自己说的
  | "egress_blocked" // 请求在出口被拒：代理 / CDN / 地区限制，不是 key 的问题
  | "rate_limit" // 这把 key 被限流
  | "upstream_busy" // 上游繁忙 / 过载，和 key 无关
  | "billing" // 欠费、额度用完——等多久都没用
  | "context_overflow" // 超出模型窗口
  | "request_too_large" // 请求体过大（多半是图片或很长的工具结果）
  | "image_too_large" // 单张图超了模型的上限（OpenAI 系「rejects images larger than N bytes」）：压小那张图再发
  | "timeout" // 上游 / 网关超时
  | "server" // 其余 5xx
  | "bad_request" // 其余 4xx：请求本身有问题，重试没用
  | "endpoint" // 自定义服务：地址或协议不对（404 / 405 且不是「找不到模型」）
  | "not_chat" // 自定义服务：选的型号不是对话模型（语音识别 / 合成、向量……）
  | "unknown";

export interface Classified {
  class: ErrorClass;
  retriable: boolean;
  compress: boolean; // 先压缩上下文再试一次
  summary: string; // 一句人话，报给用户
  upstream?: string; // request-id / cf-ray / server
}

const SUMMARY: Record<ErrorClass, string> = {
  auth: "模型服务报告 API Key 无效、已过期或无权使用此模型。请在设置中更换 Key 或切换模型。",
  egress_blocked: "请求在出口处被拒绝，原因可能是代理、CDN 或地区限制，与 API Key 无关。请检查出站代理的出口。",
  rate_limit: "已被限流，稍后将自动重试",
  upstream_busy: "上游繁忙或过载，稍后将自动重试",
  billing: "账户欠费或额度已用尽，重试无效。请充值或切换模型后再试。",
  context_overflow: "上下文超出模型窗口，请压缩后重试",
  request_too_large: "请求体过大（通常由图片或过长的工具结果导致），请压缩后重试",
  image_too_large: "图片超过模型的单张大小上限，将压缩后自动重发",
  timeout: "上游或网关超时，稍后将自动重试",
  server: "模型服务端异常，稍后将自动重试",
  bad_request: "请求被拒绝（参数或模型名称错误），重试无效",
  endpoint: "接口地址或协议错误，请在「模型服务」中点击「检测连接」",
  not_chat: "此型号不是对话模型（例如语音识别、语音合成或向量模型），请更换型号",
  unknown: "未知错误",
};

const RETRIABLE = new Set<ErrorClass>(["rate_limit", "upstream_busy", "timeout", "server"]);
const COMPRESS = new Set<ErrorClass>(["context_overflow", "request_too_large"]);

interface Parsed {
  code: string; // 业务码 / 错误码（字符串化）
  type: string; // 错误类型（Anthropic 的 type、OpenAI 的 type、Gemini 的 status）
  message: string;
  schema: boolean; // 认得出是 provider 自己的错误结构（不是代理 / CDN 的页面）
  html: boolean;
}

function parseError(raw: unknown): Parsed {
  let v: unknown = raw;
  let html = false;
  if (typeof raw === "string") {
    html = /<html|<!doctype html|<body/i.test(raw);
    try {
      v = JSON.parse(raw);
    } catch {
      const text = html ? raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : raw;
      return { code: "", type: "", message: text.slice(0, 500), schema: false, html };
    }
  }
  if (!v || typeof v !== "object") return { code: "", type: "", message: String(v ?? ""), schema: false, html };
  const o = v as Record<string, any>;
  const e = (o.error && typeof o.error === "object" ? o.error : o) as Record<string, any>;
  const str = (x: unknown) => (x === undefined || x === null ? "" : String(x));
  const code = str(e.code ?? o.code ?? e.error_code);
  let type = str(e.type ?? e.status ?? o.status ?? "");
  let message = str(e.message ?? o.message ?? e.msg ?? (typeof o.error === "string" ? o.error : ""));
  // OpenRouter 转发上游报错：外层只有一句「Provider returned error」，真正的原因在 error.metadata.raw（可能又是一层 JSON）。
  // 拼进来，超窗 / 欠费 / 鉴权才分得出来，界面上也才有人话。
  const upstreamRaw = e.metadata && typeof e.metadata === "object" ? (e.metadata as Record<string, unknown>).raw : undefined;
  if (typeof upstreamRaw === "string" && upstreamRaw) {
    let inner = upstreamRaw;
    try {
      const j = JSON.parse(upstreamRaw);
      const ie = j && typeof j === "object" ? (j.error && typeof j.error === "object" ? j.error.message : (j.message ?? j.error)) : undefined;
      if (typeof ie === "string" && ie) inner = ie;
      // 内层的类型也带出来（外层没有时）：Gemini 的每分钟限流正文写着「check your plan and billing details」，
      // 要靠它的 RESOURCE_EXHAUSTED 走专门的规则，不然会被话术判成欠费——不重试，还会叫停整个工作流。
      if (!type && j && typeof j === "object" && j.error && typeof j.error === "object") type = str(j.error.status ?? j.error.type);
    } catch {
      /* 不是 JSON：原文就是原因 */
    }
    message = `${message}：${inner.slice(0, 300)}`;
  }
  const schema = Boolean(code || type || message) && !html;
  return { code, type: type === "error" ? "" : type, message, schema, html };
}

// 各家的超窗话术（英文 + 国内厂商的中文）；llama.cpp 的「request exceeds the available context size」也在内
const OVERFLOW_RE =
  /prompt is too long|context[_ ]length|maximum context|context window|context size|too many tokens|exceeds? the (maximum|max|available)|input token count|(model|context|maximum) token limit|maximum number of tokens|range of input length|上下文(长度)?(超|过)|超出.{0,8}(长度|上限|限制)|(prompt|输入).{0,6}(超长|过长)/i;
const BILLING_RE =
  /insufficient[_ ]?(quota|balance|funds)|exceeded_current_quota|credit balance is too low|billing|arrearage|payment required|余额不足|欠费|额度(已)?(用完|用尽|不足|耗尽)|充值|quota.{0,40}per ?day|per ?day.{0,40}quota/i;
const AUTH_RE =
  /authentication|invalid[_ ]?(api[_ ]?)?key|incorrect api key|api key (not valid|invalid|expired)|unauthenticated|unauthorized|invalid_authentication|permission_error|鉴权|令牌(无效|过期)|密钥(无效|错误|过期)/i;
const EGRESS_RE = /request not allowed|user location is not supported|unsupported_country|unsupported (country|region)|not available in your (country|region)|access denied|forbidden by/i;
const UPSTREAM_BUSY_RE = /overloaded|engine_overloaded|server is busy|upstream|temporarily unavailable|capacity|繁忙|过载|服务(暂时)?不可用/i;
const TIMEOUT_RE = /timed? ?out|timeout|deadline exceeded|超时/i;

// 智谱等以数字业务码表态的：1113 欠费、1261 超长、1302 / 1303 限流、1305 过载
const CODE_CLASS: Record<string, ErrorClass> = {
  "1113": "billing",
  "1261": "context_overflow",
  "1302": "rate_limit",
  "1303": "rate_limit",
  "1305": "upstream_busy",
  arrearage: "billing",
  throttling: "rate_limit",
  "throttling.ratequota": "rate_limit",
  insufficient_quota: "billing",
  context_length_exceeded: "context_overflow",
  rate_limit_exceeded: "rate_limit",
  invalid_api_key: "auth",
};
// Anthropic 的 error.type、Gemini 的 status
const TYPE_CLASS: Record<string, ErrorClass> = {
  overloaded_error: "upstream_busy",
  rate_limit_error: "rate_limit",
  api_error: "server",
  authentication_error: "auth",
  permission_error: "auth",
  billing_error: "billing",
  request_too_large: "request_too_large",
  not_found_error: "bad_request",
  exceeded_current_quota_error: "billing",
  rate_limit_reached_error: "rate_limit",
  engine_overloaded_error: "upstream_busy",
  unauthenticated: "auth",
  permission_denied: "auth",
  unavailable: "upstream_busy",
  deadline_exceeded: "timeout",
  internal: "server",
};

function upstreamOf(headers?: Headers): string | undefined {
  if (!headers) return undefined;
  const parts: string[] = [];
  // DeepSeek 的关联 id 只在 x-ds-trace-id 里，Kimi 订阅端点只有 x-trace-id
  const rid = headers.get("request-id") ?? headers.get("x-request-id") ?? headers.get("x-req-id") ?? headers.get("x-ds-trace-id") ?? headers.get("x-trace-id");
  if (rid) parts.push(`request-id=${rid}`);
  const ray = headers.get("cf-ray");
  if (ray) parts.push(`cf-ray=${ray}`);
  const server = headers.get("server");
  if (server) parts.push(`server=${server}`);
  return parts.length ? parts.join("; ") : undefined;
}

function done(cls: ErrorClass, upstream?: string): Classified {
  return { class: cls, retriable: RETRIABLE.has(cls), compress: COMPRESS.has(cls), summary: SUMMARY[cls], ...(upstream ? { upstream } : {}) };
}

// 单张图太大：OpenAI 系「model "gpt-6-astra" rejects images larger than 1048576 bytes」、Anthropic「image exceeds 5 MB maximum」、
// 「Image size exceeds the limit」之类。整个请求体过大（413 / request_too_large）不算——那个走压缩上下文。
const IMAGE_TOO_LARGE_RE = /\bimages?\b[^.\n]{0,60}?(?:larger than|exceeds?|too large|too big|over the (?:size )?limit)|(?:图片|图像)[^。\n]{0,20}(?:过大|太大|超过|超出)/i;

// 业务码 / 类型 / 话术能定的先定（不看状态码）；定不了返回 null
function bySemantics(p: Parsed): ErrorClass | null {
  const code = p.code.toLowerCase();
  const type = p.type.toLowerCase();
  const text = `${p.code} ${p.type} ${p.message}`;
  if (CODE_CLASS[code]) return CODE_CLASS[code];
  if (IMAGE_TOO_LARGE_RE.test(p.message) && type !== "request_too_large") return "image_too_large";
  // Gemini 的配额用完：按分钟的文案里也写着「check your plan and billing」，只有按天的才算欠费
  // 预付费余额用完也是 RESOURCE_EXHAUSTED（HTTP 402，「Your prepayment credits are depleted」）：等多久都没用
  if (type === "resource_exhausted") return /per ?day|credits? (are |is )?(depleted|exhausted)|prepay/i.test(text) ? "billing" : "rate_limit";
  if (BILLING_RE.test(text)) return "billing"; // 先于类型：Anthropic 的欠费是 invalid_request_error + 话术
  if (TYPE_CLASS[type]) return TYPE_CLASS[type]; // provider 自己的错误类型比话术准（request_too_large 的文案也写着 exceeds the maximum）
  if (OVERFLOW_RE.test(p.message) || code === "context_length_exceeded") return "context_overflow";
  if (type === "failed_precondition" && EGRESS_RE.test(p.message)) return "egress_blocked";
  return null;
}

// 自定义服务的请求现场：报错的人话带上地址、协议、服务名和型号（内置厂商的地址一定对，不传）
export interface ErrorCtx {
  url: string;
  name: string;
  protocol: "openai" | "anthropic" | "gemini";
  model: string;
}
const PROTO_NAME: Record<ErrorCtx["protocol"], string> = { openai: "OpenAI Chat Completions", anthropic: "Anthropic Messages", gemini: "Gemini generateContent" };

// D10：自定义服务的 404 / 405 / 非对话模型 / 鉴权，各说各的人话（以前五种配错全落成「参数或模型名不对」）
function customClassified(status: number, p: Parsed, raw: string, ctx: ErrorCtx, upstream?: string): Classified | null {
  const svc = `「模型服务 › ${ctx.name}」`;
  // 「是不是在说型号」：英文 model、中文「模型 / 型号」、或原文里提到这个型号 ID（国内中转的 404「模型 xxx 不存在」）
  const mentionsModel = p.schema && MK.mentionsModel(p.message, ctx.model);
  if ((status === 404 && !mentionsModel) || status === 405) {
    return { ...done("endpoint", upstream), summary: `接口地址或协议有误：POST ${ctx.url} 返回 ${status}，此地址不是 ${PROTO_NAME[ctx.protocol]} 接口。请在${svc}中点击「检测连接」。` };
  }
  if (status === 404) return { ...done("bad_request", upstream), summary: `未找到型号「${ctx.model}」，请在${svc}中刷新模型或更换型号` };
  // 不收音频 ≠ 不是对话模型：中转不认 input_audio 时型号照样能对话，别引导用户把它关掉
  if (MK.looksNoAudio(status, raw)) return { ...done("bad_request", upstream), summary: `「${ctx.model}」（或此服务）不支持音频输入，请移除音频附件后重新发送，或在${svc}中关闭此型号的「音频」能力` };
  if (MK.looksNotChat(status, raw)) return { ...done("not_chat", upstream), summary: `「${ctx.model}」不是对话模型（例如语音识别、语音合成或向量模型），请更换型号，或在${svc}中将其关闭` };
  return null;
}

export function classifyHttpError(status: number, body: string, headers?: Headers, ctx?: ErrorCtx): Classified {
  const p = parseError(body);
  const upstream = upstreamOf(headers);
  if (ctx) {
    const c = customClassified(status, p, body, ctx, upstream);
    if (c) return c;
    const base = classifyHttpError(status, body, headers);
    if (base.class === "auth") return { ...base, summary: `「${ctx.name}」的 API Key 被拒绝或无权使用此型号，请在「模型服务 › ${ctx.name}」中检查 Key 与鉴权方式` };
    return base;
  }
  const server = headers?.get("server")?.toLowerCase() ?? "";
  const viaCdn = Boolean(headers?.get("cf-ray")) || server.includes("cloudflare");

  if (status === 403) {
    // provider 自己说的鉴权问题才算鉴权；出口 / 地区话术、或者根本不是 provider 的错误结构（代理、CDN 的页面）都算出口被拒
    if (EGRESS_RE.test(p.message)) return done("egress_blocked", upstream);
    if (!p.schema && (p.html || viaCdn || !p.message)) return done("egress_blocked", upstream);
  }
  const semantic = bySemantics(p);
  if (semantic) return done(semantic, upstream);
  if (status === 401) return done("auth", upstream);
  if (status === 402) return done("billing", upstream);
  if (status === 403) return done(AUTH_RE.test(p.message) || p.schema ? "auth" : "egress_blocked", upstream);
  if (status === 413) return done("request_too_large", upstream);
  if (status === 408 || status === 504 || status === 524) return done("timeout", upstream);
  if (status === 429) return done(UPSTREAM_BUSY_RE.test(p.message) ? "upstream_busy" : "rate_limit", upstream);
  if (status === 529 || status === 503 || status === 502) return done("upstream_busy", upstream);
  if (status >= 500) return done(TIMEOUT_RE.test(p.message) ? "timeout" : "server", upstream);
  if (status >= 400) return done(AUTH_RE.test(p.message) ? "auth" : "bad_request", upstream);
  return done("unknown", upstream);
}

// 流里来的错误（HTTP 200 已经回了）：Anthropic 的 error 事件、Gemini 的 error 字段、国内厂商夹在 SSE 块里的 {error:…}
export function classifyStreamError(err: unknown): Classified {
  const p = parseError(err);
  const semantic = bySemantics(p);
  if (semantic) return done(semantic);
  const numeric = Number(p.code);
  if (Number.isFinite(numeric) && numeric >= 400) return classifyHttpError(numeric, JSON.stringify(err));
  if (UPSTREAM_BUSY_RE.test(p.message)) return done("upstream_busy");
  if (TIMEOUT_RE.test(p.message)) return done("timeout");
  return done("unknown");
}

type ErrorEvent = Extract<StreamEvent, { e: "error" }>;

function eventOf(kind: string, c: Classified, raw: unknown, retryAfter?: number): ErrorEvent {
  return {
    e: "error",
    kind,
    retriable: c.retriable,
    raw,
    ...(c.retriable && retryAfter !== undefined ? { retryAfterMs: retryAfter } : {}),
    class: c.class,
    compress: c.compress,
    summary: c.summary,
    ...(c.upstream ? { upstream: c.upstream } : {}),
  };
}

// 适配器用：HTTP 层的错误（状态码不是 2xx）。kind 仍是 http_<状态码>，别处按它认本机模型加载中之类。ctx：自定义服务的请求现场。
export function httpErrorEvent(res: Response, raw: string, ctx?: ErrorCtx): ErrorEvent {
  return eventOf(`http_${res.status}`, classifyHttpError(res.status, raw, res.headers, ctx), raw, retryAfterMs(res));
}

// 适配器用：流里来的错误。kind 沿用各家自己的类型名（没有就 stream_error）。
export function streamErrorEvent(kind: string, err: unknown): ErrorEvent {
  return eventOf(kind, classifyStreamError(err), err);
}

// 端点不收回传的思考字段（火山方舟这类：消息上见到 reasoning_content 就 400；也有端点不认 reasoning_details）。认法：
// 4xx（400 / 422）、错误里点名了 reasoning_content / reasoning_details，且话术是「不认识 / 不允许 / 无效」一类。
// 话术只看错误体里的说明文字（message / msg / detail），不看整段原文：OpenAI 兼容端点的错误外壳几乎都带
// "type":"invalid_request_error"，按原文认会把「缺了 reasoning_content」也认成拒收。说的是「要带上 / 缺了」（DeepSeek、Kimi
// 思考档那种）的不算——那是反过来要回传，关掉回传只会一直 400。
// 适配器据此在这个会话里不再回传、去掉字段重发一次（providers/openai.ts）。
const REPLAY_FIELD_RE = /reasoning[_ ]?(?:content|details)/i;
const REPLAY_REFUSED_RE =
  /unknown|unrecognized|not (?:allowed|permitted|supported|valid|expected)|invalid|unexpected|extra (?:field|input|parameter)s?|forbidden|additional propert|(?:must|should) not (?:be )?(?:present|set|provided|included|sent)|不支持|不合法|非法|无效|未知/i;
const REPLAY_REQUIRED_RE = /\brequired\b|\bmissing\b|\bmust\b(?!\s+not\b)|\bneeds? to be (?:passed|provided|included)\b|缺少|缺失|必须(?!不)|必需|需要(?:传|带|提供)/i;

// 错误体里给人看的说明文字：JSON 里 message / msg / detail（字符串）各层都收；不是 JSON 就用原文
function errorWording(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  const out: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === "string" && (k === "message" || k === "msg" || k === "detail" || k === "error")) out.push(x);
      else walk(x, depth + 1);
    }
  };
  walk(parsed, 0);
  return out.length ? out.join("\n") : typeof parsed === "string" ? parsed : raw;
}

export function rejectsReasoningReplay(status: number, raw: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const text = String(raw ?? "");
  if (!REPLAY_FIELD_RE.test(text)) return false; // 字段名可能只在 loc 一类的位置出现：按原文认
  const wording = errorWording(text);
  return !REPLAY_REQUIRED_RE.test(wording) && REPLAY_REFUSED_RE.test(wording);
}
