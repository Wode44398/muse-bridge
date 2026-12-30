// OpenAI 官方的 Pro 推理模式（2026-12-11 逐个真打）：Pro 不是单独的型号，是 Responses 接口上的 reasoning.mode = 'pro'
//（可选 standard / pro）。官方没有 gpt-6.2-astra-pro 这个型号名（404），Chat Completions 也不认 reasoning 字段。
// 支持的：gpt-5.6-* 与 gpt-6* 全系（astra / sol / terra / luna 及 -healthcare）；不支持的：gpt-5.5 及以前、chat-latest
//（报「reasoning.mode is not supported with this model」）；带日期的快照官方 404。Pro 下档位 low 到 max。
// 例外：gpt-6.3-astra（2026-12-11 新出，官方真打）不支持 Pro，报同一句「not supported」——新型号不一定都有 Pro，见 NO_PRO_RE。
// 所以「支持不支持」以探测为准（2026-12-15）：目录里 5.6 起的候选型号由 registry 逐个零花费探测（probe.mjs 的 probeProMode），
// 结论记在目录条目的 pro = { at, ok } 上；没探过的才按名字规则猜（proGuess，含 NO_PRO_RE）。
// 必须思考的型号 Pro 下 none / minimal 是 400；能关思考的（6 Luna、5.6 Sol）Pro 下 none 也收。
//「哪个型号支持」可以零花费探测：Responses 发 reasoning: { mode: 'pro', effort: 'none' }、max_output_tokens 16——
// 不支持回 400 且 param = 'reasoning.mode'（这条校验排在档位校验前面），必须思考的支持型号回 400 且 param = 'reasoning.effort'，
// 能关思考的支持型号回 200（花 16 个输出 token 以内）。
//
// 模型中心照 OpenRouter 的叫法给它一个型号名：<本体>-pro（gpt-6.2-astra-pro），目录里派生出来、像普通型号一样分配去向。
// 网关在官方 OpenAI 的服务上认出这个名字：
//   · Responses 请求（Codex 原样透传）：型号换回本体，reasoning.mode = 'pro'；
//   · Chat Completions 请求（Claude 的本机代理、dimensio、Antigravity）：翻成 Responses 发出去再翻回来（复用订阅通道那套翻译）。
// 顺带：Chat Completions 不认 reasoning_effort = 'max'（只到 xhigh），Responses 认——普通型号选了 Max 档也走这条翻译。
// 带函数工具的请求同理：5.4 起 Chat Completions 上工具与推理不能同时用，见 toolsNeedResponses 一段。
// 速度档（Fast / Ultrafast）也在这里：型号名带 @fast / @ultrafast 后缀，见下面 speedTiersOf 一段。
import { isOpenAIOfficialHost } from './advanced.mjs';
import { readSse } from './responses/sse.mjs';
import { chatToResponses } from './chatgpt/chat-in.mjs';
import { ChatFromResponses, isTerminalEvent } from './chatgpt/chat-out.mjs';
import { rememberReasoning, recallReasoning } from './chatgpt/reasoning-cache.mjs';

export const PRO_SUFFIX = '-pro';
const DATED_RE = /-20\d{2}-[01]\d-[0-3]\d$/;
const FAMILY_RE = /^gpt-(\d+)(?:\.(\d+))?-[a-z]/;
// 名字符合规则、但官方实测不支持 Pro 的型号（含它的 -healthcare 一类后缀版本）。只在还没探测过时兜底用
const NO_PRO_RE = /^gpt-6\.3-astra(?:$|-)/;

/** 名字像不像「可能有 Pro」的型号：5.6 起带系列名的，快照、已经是 -pro 的不算（探测候选也是这些）。 */
export function proShape(id) {
  const s = String(id || '').toLowerCase();
  if (DATED_RE.test(s) || s.endsWith(PRO_SUFFIX)) return false;
  const m = FAMILY_RE.exec(s);
  if (!m) return false;
  const major = Number(m[1]), minor = Number(m[2] || 0);
  return major > 5 || (major === 5 && minor >= 6);
}
/** 没探测过时按名字猜：proShape 且不在 NO_PRO_RE 里。 */
export function proGuess(id) { return proShape(id) && !NO_PRO_RE.test(String(id || '').toLowerCase()); }
/**
 * 这个（官方 OpenAI 上的）型号能不能开 Pro 推理模式。entry = 它的目录条目：探测过（entry.pro）就照探测结论，没探过按名字猜。
 */
export function proCapable(id, entry = null) {
  if (!proShape(id)) return false;
  const p = entry && entry.pro;
  return p && typeof p.ok === 'boolean' ? p.ok : proGuess(id);
}
/** 目录里该探 Pro 的条目：文本、不是派生的、名字形状对。 */
export function proProbeCandidates(models) {
  return (Array.isArray(models) ? models : []).filter((m) => m && m.kind === 'text' && m.source !== 'variant' && proShape(m.id));
}
/** <本体>-pro → 本体；不是这种名字回 ''（只看名字形状，不管支不支持、不管服务；真能不能开看 proVariantOf）。 */
export function proBaseOf(id) {
  const s = String(id || '');
  if (!s.toLowerCase().endsWith(PRO_SUFFIX)) return '';
  const base = s.slice(0, -PRO_SUFFIX.length);
  return proShape(base) ? base : '';
}

// —— 速度档（service_tier，2026-12-11 官方真打）——
// Fast：service_tier = 'fast'（旧名 priority），Responses 与 Chat 都收；GPT-5 起的文本型号都收（5.5 回显 priority，新型号回显 fast）。
// Ultrafast：service_tier = 'ultrafast'，只有 Responses 收（Chat 回「Invalid service_tier argument」），只有下面四个型号；
//   6.3 Astra、6 Luna 不支持。和 Pro 模式、max 档能叠加。
// agent 选了速度档时，把它拼在型号名后面发给网关：<型号>@fast / <型号>@ultrafast（只在官方 OpenAI 的服务上、型号的 speeds 里有这一档时拼）。
// 网关认出后缀、去掉它、带上 service_tier；Ultrafast 的 Chat 请求翻成 Responses 发。型号列表里不出现这些名字。
export const SPEED_TIERS = ['fast', 'ultrafast'];
const ULTRAFAST = new Set(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol']);
const NOT_TEXT_RE = /(?:^|-)(?:image|audio|realtime|transcribe|tts|search|live|embedding|moderation)(?:-|$)|chat-latest/;
/** 官方 OpenAI 上这个型号能选的速度档：[] / ['fast'] / ['fast', 'ultrafast']（Pro 派生型号跟本体）。 */
export function speedTiersOf(id) {
  const s = String(id || '').toLowerCase();
  const base = proBaseOf(s) || s;
  const m = /^gpt-(\d+)(?:\.\d+)?(?:-|$)/.exec(base);
  if (!m || Number(m[1]) < 5 || NOT_TEXT_RE.test(base)) return [];
  return ULTRAFAST.has(base) ? ['fast', 'ultrafast'] : ['fast'];
}
const SPEED_RE = /^(.+)@(fast|ultrafast)$/;
/** '<型号>@fast' → { model: '<型号>', tier: 'fast' }；没有后缀 → { model, tier: '' }。 */
export function splitSpeed(model) {
  const m = SPEED_RE.exec(String(model || ''));
  return m ? { model: m[1], tier: m[2] } : { model: String(model || ''), tier: '' };
}

// 所有启用线路的主机都满足 ok
function everyHost(s, ok) {
  const on = (Array.isArray(s.lines) ? s.lines : []).filter((l) => l && l.enabled !== false);
  const urls = on.length ? on.map((l) => l.baseUrl || s.baseUrl) : [s.baseUrl];
  return urls.every((u) => { try { return ok(new URL(u).hostname.toLowerCase()); } catch { return false; } });
}
/** 服务的所有启用线路都打到官方 OpenAI（含 Azure OpenAI）。s = 注册表里的服务记录。 */
export function isOfficialOpenAI(s) {
  return s?.kind === 'openai' && everyHost(s, isOpenAIOfficialHost);
}

// —— 带函数工具的 Chat 请求 ——
// GPT-5.4 起，Chat Completions 上函数工具不能和推理同时用（没写强度 = 型号默认，多半也在推理），会回 400；Responses 可以。
// 直接改道只在 api.openai.com 上做：Azure 的资源不一定开了 Responses，部署名也看不出是哪个型号，先打 Chat、被拒了再重发。
// 强度是 none 的也留在 Chat：哪些型号连 none 都不行没有规律，同样靠被拒后重发。
const VERSION_RE = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/;
const AUDIO_IN_RE = /^gpt-6\.3-astra(?:$|-)/;   // Responses 上能听音频的型号
const bare = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
function toolsNeedResponses(id) {
  const m = VERSION_RE.exec(id);
  if (!m || NOT_TEXT_RE.test(id)) return false;
  const major = Number(m[1]), minor = Number(m[2] || 0);
  return major > 5 || (major === 5 && minor >= 4);
}
// 工具全是函数工具才改道：自定义工具与老式 functions 翻不过去，改道等于悄悄少给工具
const functionTools = (req) => Array.isArray(req.tools) && req.tools.length > 0 && !req.functions
  && req.tools.every((t) => t && t.type === 'function' && t.function?.name);
const effortOf = (req) => bare(req.reasoning_effort) || bare(req.reasoning?.effort);
const hasAudio = (req) => req.messages.some((m) => m && m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p?.type === 'input_audio'));
const saysUseResponses = (text) => /requires?\s+(the\s+)?Responses/i.test(text)
  || (/function tools|tool call/i.test(text) && /reasoning_effort|\/v1\/responses|Responses API/i.test(text));

// 只有 Chat Completions 收的采样参数，和它们的默认值（写了默认值等于没写）
const SAMPLING = { temperature: 1, top_p: 1, n: 1, presence_penalty: 0, frequency_penalty: 0, logprobs: false, top_logprobs: 0, stop: null, seed: null, logit_bias: null };
const sampled = (req) => Object.entries(SAMPLING).some(([k, d]) => req[k] !== undefined && req[k] !== null && req[k] !== d && !(typeof req[k] === 'object' && !Object.keys(req[k]).length));
const saysNoSampling = (text) => /unsupported|not supported|does not support/i.test(text) && Object.keys(SAMPLING).some((k) => new RegExp(`\\b${k}\\b`).test(text));

/**
 * 目录里给能开 Pro 的文本型号各派生一条 <本体>-pro，紧跟在本体后面（source 'variant'，variantOf = 本体）。
 * 上游自己列了同名型号的（以后官方真出了 -pro 型号）不派生。只在内存里加，写目录时会被去掉（catalog.mjs）。
 */
export function withProVariants(models) {
  const have = new Set(models.map((m) => m.id));
  const out = [];
  for (const m of models) {
    out.push(m);
    if (m.kind !== 'text' || m.source === 'variant' || !proCapable(m.id, m)) continue;
    const id = m.id + PRO_SUFFIX;
    if (have.has(id)) continue;
    out.push({
      id, label: m.label && m.label !== m.id ? `${m.label} Pro` : id, kind: 'text', vendor: m.vendor || '',
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}), ...(m.maxOutput ? { maxOutput: m.maxOutput } : {}),
      ...(typeof m.vision === 'boolean' ? { vision: m.vision } : {}),
      source: 'variant', variantOf: m.id,
    });
  }
  return out;
}

/**
 * 请求里的型号是不是这个服务上的 Pro 派生型号 → 本体型号；不是回 ''。
 * 目录由服务记录带着（service.catalog()，registry.mjs 交给网关时挂上）。目录里有这个名字：派生条目 → 本体，上游真型号 → ''。目录里没有（目录读不出、还没识别）：按名字找本体，本体探测过不支持就不改写。
 */
export function proVariantOf(service, model) {
  let models = [];
  try { models = service.catalog?.() || []; } catch {}
  const hit = models.find((m) => m.id === model);
  if (hit) return hit.source === 'variant' ? hit.variantOf || '' : '';
  const base = proBaseOf(model);
  if (!base) return '';
  return proCapable(base, models.find((m) => m.id === base)) ? base : '';
}

// Pro 下 none / minimal 是 400：落到最低的 low（选了 Pro 就是要它想）
const proEffort = (e) => (e === 'none' || e === 'minimal' || e === 'off' ? 'low' : e);
function asPro(reasoning, base) {
  const r = reasoning && typeof reasoning === 'object' ? { ...reasoning } : {};
  r.mode = 'pro';
  if (r.effort) r.effort = proEffort(r.effort);
  return { model: base, reasoning: r };
}

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const errJson = (status, message, code = 'server_error') => json(status, { error: { message, type: 'upstream_error', code } });
const parseEv = ({ data }) => {
  if (!data || data === '[DONE]') return null;
  try { const j = JSON.parse(data); return j && typeof j === 'object' && typeof j.type === 'string' ? j : null; } catch { return null; }
};

// 被拒的请求体能改一下再发一次：回放的加密推理不认（换过 Key / 过期）→ 不回放；组织没验证、不给推理摘要 → 不要摘要
function fixFor(text, tried) {
  if (!tried.has('noReplay') && /encrypted_content|reasoning item|could not be verified|invalid_encrypted/i.test(text)) return 'noReplay';
  if (!tried.has('noSummary') && /summar/i.test(text) && /verif|organization|not supported/i.test(text)) return 'noSummary';
  return '';
}

// 进程内记住试出来的结论，免得同一个服务的每一步都先撞一次 400。成员的服务 id 只在他自己那份里唯一，要用 poolId。
// 一小时后重新试：用户开通 Responses、完成组织验证之后，不重启也能用上
const serviceKey = (service) => service.poolId || service.id;
const remembered = (ttlMs = 3600_000, max = 500) => {
  const m = new Map();
  return {
    get: (k) => { const x = m.get(k); if (x && Date.now() - x.at > ttlMs) { m.delete(k); return undefined; } return x?.v; },
    drop: (k) => m.delete(k),
    set: (k, v) => { if (m.size >= max) m.clear(); m.set(k, { v, at: Date.now() }); },
  };
};
const noSummaryAt = remembered();   // 服务（组织没验证）或 服务|型号（型号不给）→ true
const toolRoute = remembered();     // 服务|型号|强度（none / on / unset）→ 'responses'；服务|型号 → 'chat'（那边没有 Responses）

// 两个接口都收、翻译时没带的字段（订阅通道不收，所以不放进 chatToResponses）。stop、seed、temperature 这些 Responses 没有或推理型号不收
const CARRIED = ['service_tier', 'metadata', 'safety_identifier', 'user', 'prompt_cache_retention', 'prompt_cache_options'];
// 官方 API 的音频部件是 data URL，和订阅通道的形状不同；wav / mp3 自带格式信息，不写 format（那边的 format 是对象）
// 已经是 data URL 或网址的原样放：再套一层前缀就是坏的
const audioUrlPart = (p) => (p?.type !== 'input_audio' ? p
  : { type: 'input_audio', audio_url: /^(data:|https?:)/i.test(p.input_audio.data) ? p.input_audio.data : `data:audio/${p.input_audio.format === 'mp3' ? 'mpeg' : p.input_audio.format || 'wav'};base64,${p.input_audio.data}` });

/**
 * Chat Completions 请求 → 翻成 Responses 打上游 → 翻回 Chat Completions（流式或整段）。
 * base 为空 = 普通型号（Max 档、Ultrafast、带函数工具）；search = 地址参数，默认不带（重发给 Azure 时要留着 api-version）。
 */
async function chatViaResponses(pool, args, chat, base, tier = '', search = '') {
  const { service } = args;
  const scope = `${serviceKey(service)}/api`;
  const model = bare(base || chat.model), audio = AUDIO_IN_RE.test(model);
  const build = (tried) => {
    // 系统提示放第一条 developer 消息：新型号不把顶层 instructions 算进可复用的缓存前缀
    const b = chatToResponses(chat, { recall: tried.has('noReplay') ? null : (q) => recallReasoning(scope, q), systemIn: 'developer', audio });
    if (audio) for (const it of b.input) if (it.role === 'user') it.content = it.content.map(audioUrlPart);
    for (const k of CARRIED) if (chat[k] !== undefined && chat[k] !== null) b[k] = chat[k];
    // 订阅通道不收输出上限，API 收：照 agent 给的上限发（Claude 的代理发 max_completion_tokens，别家可能是 max_tokens）
    const max = Number(chat.max_completion_tokens ?? chat.max_tokens);
    if (Number.isFinite(max) && max > 0) b.max_output_tokens = Math.round(max);
    if (base) Object.assign(b, asPro(b.reasoning, base));
    if (tier) b.service_tier = tier;
    if (tried.has('noSummary') && b.reasoning) delete b.reasoning.summary;
    return b;
  };
  const headers = { ...args.headers, 'content-type': 'application/json', accept: 'text/event-stream' };
  const orgKey = serviceKey(service), modelKey = `${orgKey}|${model}`;
  const tried = new Set(noSummaryAt.get(orgKey) || noSummaryAt.get(modelKey) ? ['noSummary'] : []);
  let res;
  for (let round = 0; round < 3; round++) {
    res = await pool({ ...args, rest: '/responses', search, headers, body: Buffer.from(JSON.stringify(build(tried))) });
    if (res.ok || res.status !== 400) break;
    const text = await res.text().catch(() => '');
    const fix = fixFor(text, tried);
    if (!fix) return new Response(text, { status: 400, headers: { 'content-type': 'application/json' } });
    tried.add(fix);
    if (fix === 'noSummary') noSummaryAt.set(/verif|organization/i.test(text) ? orgKey : modelKey, true);
  }
  if (!res.ok) return res;   // OpenAI 的错误形状，Chat 客户端照样认得
  if (!res.body) return errJson(502, 'OpenAI 没有回任何内容');
  const tr = new ChatFromResponses({
    model: chat.model, includeUsage: chat.stream_options?.include_usage !== false, name: 'OpenAI',
    onDone: (x) => rememberReasoning(scope, x),
  });
  const iterate = async function* () {
    for await (const raw of readSse(res.body, args.signal)) {
      const ev = parseEv(raw);
      if (ev) yield ev;
    }
  };
  if (chat.stream !== true) {
    for await (const ev of iterate()) { tr.push(ev); if (tr.done) break; }
    if (tr.error) return errJson(502, tr.error.message, tr.error.code);
    if (!tr.done) return errJson(502, 'OpenAI 的回复流没说完就断了');
    return json(200, tr.message());
  }
  const enc = new TextEncoder();
  const it = iterate();
  const stream = new ReadableStream({
    async start(ctrl) {
      const write = (o) => ctrl.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
      try {
        for await (const ev of it) { for (const c of tr.push(ev)) write(c); if (tr.done || isTerminalEvent(ev)) break; }
        if (!tr.done) for (const c of tr.cut()) write(c);
      } catch (e) {
        if (!tr.done) write({ error: { message: `OpenAI 的回复流断了：${String(e?.message || e).slice(0, 160)}`, type: 'upstream_error', code: 'server_error' } });
      } finally {
        await it.return?.().catch(() => {});
        try { ctrl.enqueue(enc.encode('data: [DONE]\n\n')); ctrl.close(); } catch {}
      }
    },
    cancel() { it.return?.().catch(() => {}); },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}

/**
 * 带函数工具、留在 Chat 的请求：被上游以「工具要走 Responses」拒绝时改道重发一次，并记住这个服务上的这个型号。send = 照原样打 Chat。
 * tuned = 只因为带着采样参数才留在 Chat 的：上游说不收那些参数时也改道（不带它们），不能因为先来 Chat 就用不了。
 */
async function chatThenResponses(pool, args, req, tier, send, tuned = false) {
  const effort = effortOf(req), key = `${serviceKey(args.service)}|${bare(req.model)}`, how = `${key}|${!effort ? 'unset' : effort === 'none' ? 'none' : 'on'}`;
  const again = () => chatViaResponses(pool, args, req, '', tier, args.search);
  if (toolRoute.get(how) === 'responses') {
    const res = await again();
    if (res.status !== 404) return res;
    toolRoute.drop(how);   // 线路换过、那边没有 Responses：回到 Chat
  }
  const first = await send();
  if (first.status !== 400) return first;
  const text = await first.text().catch(() => '');
  const original = () => {
    const headers = new Headers(first.headers);
    for (const k of ['content-encoding', 'content-length', 'transfer-encoding']) headers.delete(k);   // 正文已经解开读过
    return new Response(text, { status: first.status, statusText: first.statusText, headers });
  };
  if (!(saysUseResponses(text) || (tuned && saysNoSampling(text))) || toolRoute.get(key) === 'chat') return original();
  const res = await again();
  if (res.status === 404) { toolRoute.set(key, 'chat'); return original(); }
  if (res.ok) toolRoute.set(how, 'responses');
  return res;
}

/**
 * 包住 OpenAI 协议服务的池化上游处理器：只管官方 OpenAI 的服务，别的原样交给池。
 * 改道 Responses 的 Chat 请求：Pro 派生型号、Max 档、Ultrafast，以及 api.openai.com 上带函数工具又要推理的；
 * 其余带函数工具的（Azure、不推理的、没写强度又调了采样参数的）先打 Chat，被拒了再改道重发一次。
 */
export function withOfficialOpenAI(pool) {
  return async function handleOfficialOpenAI(args) {
    const { service, proto, rest, method, body } = args;
    if (proto !== 'openai' || method !== 'POST' || !isOfficialOpenAI(service)) return pool(args);
    const path = String(rest || '').replace(/\/+$/, '');
    if (path !== '/chat/completions' && path !== '/responses') return pool(args);
    let req;
    try { req = JSON.parse(Buffer.from(body || []).toString('utf8') || '{}'); } catch { return pool(args); }
    if (!req || typeof req !== 'object') return pool(args);
    // 速度档后缀：去掉它，记下要带的 service_tier
    const sp = splitSpeed(req.model);
    if (sp.tier) req = { ...req, model: sp.model };
    const tier = sp.tier;
    const send = (obj) => pool({ ...args, body: Buffer.from(JSON.stringify(obj)) });
    const base = proVariantOf(service, req.model);
    if (path === '/responses') {
      if (!base && !tier) return pool(args);
      return send({ ...req, ...(base ? asPro(req.reasoning, base) : {}), ...(tier ? { service_tier: tier } : {}) });
    }
    if (!Array.isArray(req.messages)) return tier ? send(req) : pool(args);
    const model = bare(req.model), effort = effortOf(req), tools = functionTools(req);
    const mute = hasAudio(req) && !AUDIO_IN_RE.test(bare(base) || model);   // 改道后听不到音频
    const clash = tools && effort !== 'none' && toolsNeedResponses(model) && everyHost(service, (h) => h === 'api.openai.com');
    // 没写强度时有的型号默认不推理，Chat 收得下；Responses 又没有这些参数，直接改道等于悄悄丢掉用户的设置
    const tuned = clash && !effort && sampled(req);
    const direct = base || effort === 'max' || tier === 'ultrafast' || (clash && !tuned);
    if (direct) return mute ? errJson(400, '此模型不支持音频输入', 'invalid_request_error') : chatViaResponses(pool, args, req, base, tier);
    const asChat = () => (tier ? send({ ...req, service_tier: tier }) : pool(args));
    return tools && !mute ? chatThenResponses(pool, args, req, tier, asChat, tuned) : asChat();
  };
}
