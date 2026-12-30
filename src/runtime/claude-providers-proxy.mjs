// 自定义 API 的本机代理（注册表见 claude-providers.mjs，改写规则见 claude-providers-transform.mjs）。
//
// CLI 的 ANTHROPIC_BASE_URL 指到这里：http://127.0.0.1:<端口>/<随机键>/p/<服务 id>/<档位 id>[.f|.u]/<模型 id 编码>（.f = Fast、.u = Ultrafast，见下面 handle 的档位段）
// 路径里带着「这一轮用哪个服务、哪个模型、哪一档思考」——它们本来就进停放复用签名（换了就冷起），
// 放进地址里就不用另设旁路。每个请求现读注册表：改参数、换 Key、换地址都立即对下一个请求生效。
//
//   /v1/messages              改写参数 → Anthropic 协议原样流式转发；OpenAI / Gemini 原生协议整体翻译（含流式；Gemini 的见 claude-providers-gemini.mjs）
//   /v1/messages/count_tokens Anthropic 协议转发，失败或别的协议就粗估
//   /v1/models                回本服务配置的模型
//
// 只在还没开始往回写时重试（429 / 5xx / 网络错）；CLI 断开就掐掉上游请求，别在后台继续烧钱。
// 上游的 404 / 401 / 403 / 非 JSON 的 4xx 一律改写成 400 + 人话（见 upstreamError；非 JSON 的 429 / 5xx 只换人话、状态码照旧）：
// CLI 对 404 只会说「所选模型有问题」、对 401 走「登录失效」，跟第三方的真实原因（地址或协议不对、Key 不对）对不上。
// 只监听 127.0.0.1；路径第一段是按 owner 派生的令牌（HMAC(进程随机键, owner)）——代理据此认出这是谁的注册表：
// 成员的 CLI 看得到自己 env 里的令牌，但拼不出主机或别的成员的，借不到别人的 Key。起来后常驻到进程退出。
// 成员（普通用户自带 Key）的服务只许连公网：每次发请求前查地址、直连时连接那一刻再查一遍（public-net.mjs）。
//
// 设置页用的几件（不经 CLI，直接按同一套规则打）：fetchRemoteModels 拉模型列表（附能力猜测）、testProvider 测试连接、
// detectProtocol 一键识别协议与地址、probeModel 真打几次探测一个模型的能力。
import http from 'node:http';
import { randomBytes, createHmac, createHash } from 'node:crypto';
import { Agent } from 'undici';
import { HOST_OWNER, isMemberOwner, providerProxyForced, getProvider, findProvider, providerKey, resolveCustomModel, resolveSubagentModel, customModelId, customClosedReason, customSupportsFast, customSpeeds, fastCapableProvider, fastProbe, recordFastProbe } from './claude-providers.mjs';
import { assertPublicUrl, publicDispatcher } from './public-net.mjs';
import { boxed, doorUrl, registerDoor } from './member-box.mjs';
import { isLentKey, lentKey, ownerKey, parseOwnerKey } from './principal.mjs';
import { lentBlock, sharedHeld } from './member-accounts/lease.mjs';
import { noteLentTokens } from './member-accounts/meter.mjs';
import { cutMeter } from './claude-usage-cut.mjs';
import { noteSource } from './member-accounts/sources.mjs';
import { applyModelMiddleware, hasModelMiddleware } from './model-services.mjs';
import { speedModelId, speedSeg, speedOfSeg } from './speed-tier.mjs';
import { KEEPALIVE, withWarm, fetchReconnect, textWithin } from './upstream-conn.mjs';
import { emitBridgeEvent } from '../plugins/events.mjs';
import { ensurePublicKnown } from './model-public-catalog.mjs';
import { isAutoModel, resolveAuto, applyAutoTarget } from './model-ratings.mjs';
import { checkSubagentTarget } from './subagent-target.mjs';
import { envModels, isEnvModel } from './claude-model-env.mjs';
import { applyParams, pickTarget, keepsBetas, isOfficial, stripBillingHeader, toOpenAI, openAIReasoning, OpenAIStream, fromOpenAI, estimateTokens, estimateInputTokens } from './claude-providers-transform.mjs';
import { officialChat } from './model-hub/official-direct.mjs';
import { toGemini, fromGemini, GeminiStream, wantsSearch } from './claude-providers-gemini.mjs';
import {
  claudeSearchPolicy, unifiedSearch, extractClaudeWebSearchQuery, buildAnthropicSearchMessage, buildAnthropicSearchSse,
} from './model-hub/search/index.mjs';
// 型号知识 / 报错解读 / 检测与探测的判读和 dimensio 的自定义服务共用（src/model-knowledge/）
import { guessModel, routeOf, isOffTier, siblingBaseUrls, anthropicUrl, openaiUrl, geminiUrl, parseModelList, modelIdOf, labelOf, modelsUrlCandidates } from '../model-knowledge/knowledge.mjs';
import { vendorText, classifyProbe as classify, pickDetect, parseLimit, parseEffortList, looksNotChat, looksBilling, mentionsModel, endpointHint, protocolName, RED_PNG } from '../model-knowledge/diagnose.mjs';
export { parseLimit, parseEffortList };

// 关不掉思考的型号：标了「不发参数也会思考」，或档位表里压根没有关闭档（GPT-6、Grok、Muse 这类必须思考的）——
// 推理 token 算在输出上限里，只给 64 会整段被推理吃光、回一个空回复
// 翻译回 Anthropic 口径的用量（input 不含缓存读写）→ 日志条目：inTok 是输入总量，缓存读写另报
const logUsage = (u) => {
  const r = (u && u.cache_read_input_tokens) || 0, w = (u && u.cache_creation_input_tokens) || 0;
  return { inTok: ((u && u.input_tokens) || 0) + r + w, outTok: (u && u.output_tokens) || 0, ...(r ? { cacheRead: r } : {}), ...(w ? { cacheWrite: w } : {}) };
};
const thinksAnyway = (m) => !!m && (m.alwaysThinks || (Array.isArray(m.efforts) && m.efforts.length > 0 && !m.efforts.some((t) => isOffTier(t.id))));
const DIRECT = withWarm(new Agent({ ...KEEPALIVE, connect: { timeout: 30_000 } }));   // 「不走出站代理」的服务用它直连
const RETRY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);
const DROP_RES = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length']);

let server = null, origin = '', secret = null, starting = null;
const tokens = new Map();   // 路径令牌 → owner
// CLI 的环境变量里除主模型以外的型号（服务 id → 型号名）：没点名的子 agent、它们的后台小请求带的是这些，不是谁点的名。
// 主模型不记：它靠 mainId 认；记下来的话，停用以后别的会话再点它也会被放过去
const issued = new Map();
/** owner 的路径令牌（同一进程里固定）。 */
function tokenFor(owner) {
  owner = owner || HOST_OWNER;
  secret ||= randomBytes(32);
  const t = createHmac('sha256', secret).update(owner).digest('hex').slice(0, 32);
  tokens.set(t, owner);
  return t;
}
/** 官方订阅会话的上游代理（claude-upstream.mjs）用同一套令牌认出路径里带的是谁的注册表；不认识回 null。 */
export const providerRouteToken = (owner) => tokenFor(owner);
export const ownerOfRouteToken = (t) => tokens.get(t) || null;
// 日志、fast 退避按（owner, 服务 id）分开——服务 id 只在一个 owner 的注册表里唯一
const slot = (p) => (p.owner || HOST_OWNER) + '|' + p.id;

// —— 最近请求日志（每个服务 50 条，给设置页「最近请求」看）——
const logs = new Map();

// —— fast mode（只对 customSupportsFast 的官方 API 型号；档位段带 .f 后缀才发）——
// fast 的额度与普通额度分开算（dimensio 2026-10-14 实测：维护者 org 的 fast 额度是每分钟 0 input token，真对话一律 429）。
// 撞上 fast 自己的拒绝就当场按普通速度重发，这个服务 15 分钟内不再试 fast，并通知正在跑的轮在对话里说一声。
export const FAST_MODE_BETA = 'fast-mode-2026-02-01';
export const FAST_COOLDOWN_MS = 15 * 60_000;
const fastCooldown = new Map();   // 服务 id → 退避到期时间
const fastListeners = new Set();
export const fastCooling = (pid, owner) => (fastCooldown.get((owner || HOST_OWNER) + '|' + pid) || 0) > Date.now();
/** 订阅「fast 被拒、已退回普通速度」：cb({ pid, owner, cooldownMs, reason })。回退订函数。 */
export function onFastFallback(cb) { fastListeners.add(cb); return () => fastListeners.delete(cb); }
// 429 正文「…rate limit of N fast mode input tokens per minute…」；没开通 / 不认 speed 的 400 / 403 也带 fast 或 speed 字样
const fastRefused = (status, text) => (status === 429 || status === 400 || status === 403) && /fast[ _-]?mode|\bspeed\b/i.test(text || '');
export function _resetFastForTests() { fastCooldown.clear(); fastListeners.clear(); }

// —— fast 支持自动识别：官方地址上的每个启用对话模型真打一次带 speed 的 1 token 请求 ——
// 200 = 支持；429 且正文说 fast 额度 = 支持（只是这会儿额度不够，运行时有回退）；400 说型号不支持 speed = 不支持；
// 别的（Key 错、网络错、5xx）不下结论，10 分钟后再试。结论变了就通知订阅方（路由据此推总线、模型菜单的开关跟着出现 / 消失）。
const SPEED_UNSUPPORTED = /does not support the [`'"]?speed|speed[`'"]? (?:parameter )?is not supported/i;
const probeInflight = new Set();
const probeRetryAt = new Map();   // 型号 id → 不下结论后的下次可试时间
const probeListeners = new Set();
export function onFastProbeChange(cb) { probeListeners.add(cb); return () => probeListeners.delete(cb); }
function noteProbe(id, ok) { if (recordFastProbe(id, ok)) for (const cb of probeListeners) { try { cb({ model: id, fast: ok }); } catch {} } }
/** 官方 API 服务里还没探过（或过期）的启用对话模型逐个探一次；回本次新下结论的个数。 */
export async function ensureFastProbes(provider) {
  if (!fastCapableProvider(provider) || !provider.enabled) return 0;
  const key = providerKey(provider.id, provider.owner);
  if (!key) return 0;
  let n = 0;
  for (const m of provider.models) {
    if (!m.enabled || m.kind !== 'chat' || fastProbe(m.id) !== null || probeInflight.has(m.id) || (probeRetryAt.get(m.id) || 0) > Date.now()) continue;
    probeInflight.add(m.id);
    try {
      const up = await upstreamFetch({ ...provider, retries: 0, timeoutSec: 20 }, anthropicUrl(provider.baseUrl, '/v1/messages'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'anthropic-beta': FAST_MODE_BETA, ...customHeaders(provider), ...authHeaders(provider, key) },
        body: JSON.stringify({ model: m.id, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }], speed: 'fast' }),
      });
      const text = await up.text().catch(() => '');
      // 200 还要看应答里实际跑的速度：Opus 4.6 带 speed 照样 200，但按标准速度跑（usage.speed 是 standard）
      const ranFast = () => { try { const sp = JSON.parse(text)?.usage?.speed; return sp === undefined || sp === 'fast'; } catch { return true; } };
      const verdict = up.ok ? ranFast() : up.status === 429 && /fast[ _-]?mode/i.test(text) ? true : up.status === 400 && SPEED_UNSUPPORTED.test(text) ? false : null;
      if (verdict === null) probeRetryAt.set(m.id, Date.now() + 10 * 60_000);
      else { noteProbe(m.id, verdict); n++; }
    } catch { probeRetryAt.set(m.id, Date.now() + 10 * 60_000); }
    finally { probeInflight.delete(m.id); }
  }
  return n;
}
export function _resetFastProbeStateForTests() { probeInflight.clear(); probeRetryAt.clear(); probeListeners.clear(); }
function note(p, entry) {
  const k = slot(p);
  const a = logs.get(k) || [];
  a.unshift({ at: Date.now(), ...entry });
  // 插件订阅的 model.request 事件（测试连接不发）
  if (!entry.test) emitBridgeEvent('model.request', { provider: p.id, providerName: p.name, plugin: p.plugin?.id || '', owner: p.owner || '', ...entry });
  if (a.length > 50) a.length = 50;
  logs.set(k, a);
}
export function providerLog(pid, owner) { return logs.get((owner || HOST_OWNER) + '|' + pid) || []; }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function authHeaders(provider, key) {
  if (!key || provider.authStyle === 'none') return {};
  return provider.authStyle === 'bearer' ? { authorization: 'Bearer ' + key } : provider.authStyle === 'goog' ? { 'x-goog-api-key': key } : { 'x-api-key': key };
}
// 发给插件提供的服务的请求带上「谁在调」（12-04，本机模型插件据此记请求来源）；别的服务不带
const agentHeader = (provider) => (provider.plugin ? { 'x-bridge-agent': 'claude' } : {});
// 会话亲和（12-09，自部署引擎的前缀缓存）：CLI 每个请求都带 x-claude-code-session-id，子 agent / 工作流 agent 另带
// x-claude-code-agent-id。按「会话 + agent」给上游一个稳定的 x-session-id：Basalt / llama.cpp 一类按会话把请求钉回它自己的槽，
// 不再按最长公共前缀选槽——几十个 agent 共用同一段系统提示时，新 agent 会顶掉正在跑工具的 agent 的槽，回来就整段重读
// （实测 10 分钟 178 个请求命中 6.9%）。只发哈希，不发原始会话 id；官方端点不带。
// 不加 x-session-conversations:1：同一个 agent 也会发标题 / 摘要这类旁支请求，钉成一个槽反而互相顶。
export function sessionHeader(req, provider) {
  if (isOfficial(provider)) return {};
  const sid = String((req && req.headers && req.headers['x-claude-code-session-id']) || '');
  if (!sid) return {};
  const agent = String(req.headers['x-claude-code-agent-id'] || '');
  return { 'x-session-id': 'cc-' + createHash('sha256').update(sid + '|' + agent).digest('hex').slice(0, 24) };
}
export function customHeaders(provider) {
  const h = {};
  for (const x of provider.headers || []) h[x.name.toLowerCase()] = x.value;
  return h;
}

/**
 * 发一次上游请求（带超时、可选直连、有限重试）。返回 fetch Response；失败抛带 status 的错。
 * agy 的外接模型（modules/agy/server/byok/）也用它和上面两个取头的函数：同一套重试、超时与出站规则。
 * 超时只管到「响应头回来」：流式回答可以跑很久。
 */
export async function upstreamFetch(provider, url, init, signal) {
  const tries = 1 + (provider.retries ?? 2);
  // 成员的服务：地址得是公网；直连时用连接那一刻再查地址的 dispatcher，走出站代理时 DNS 在代理那边，只能靠这道先查
  // viaGateway：成员自己那份模型中心的服务，这里连的是本机网关，真正的上游由网关那头查（model-hub/pool.mjs publicOnly）
  const member = isMemberOwner(provider.owner) && !provider.viaGateway;
  if (member) await assertPublicUrl(url);
  // 部署方强制走出站代理（providerProxyForced）时，存档里早先关掉的也照走代理
  const direct = provider.compat?.useProxy === false && !providerProxyForced();
  const viaProxy = !direct && !!(process.env.HTTPS_PROXY || process.env.https_proxy);
  const dispatcher = member ? (viaProxy ? null : publicDispatcher()) : direct ? DIRECT : null;
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error('timeout')), (provider.timeoutSec || 600) * 1000);
    try {
      let res = await fetchReconnect(url, { ...init, signal: ac.signal, redirect: 'manual', ...(dispatcher ? { dispatcher } : {}) });
      // 429 里混着「余额不足」（智谱 1113、OpenAI insufficient_quota）：重试没用，直接交回去改写成人话
      if (res.status === 429) {
        const text = await textWithin(res);
        clearTimeout(timer);
        res = new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
        if (looksBilling(429, text)) return res;
      }
      clearTimeout(timer);
      if (RETRY_STATUS.has(res.status) && i < tries - 1) {
        const ra = parseFloat(res.headers.get('retry-after') || '');
        await res.body?.cancel?.().catch(() => {});
        await sleep(Number.isFinite(ra) ? Math.min(ra * 1000, 20_000) : 800 * 2 ** i);
        continue;
      }
      return res;
    } catch (e) {
      clearTimeout(timer);
      if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
      lastErr = ac.signal.aborted ? Object.assign(new Error(`${provider.timeoutSec || 600} 秒内无响应`), { status: 504 }) : e;
      if (i < tries - 1) { await sleep(800 * 2 ** i); continue; }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  const msg = (lastErr && lastErr.cause && lastErr.cause.code) || (lastErr && lastErr.message) || String(lastErr);
  throw Object.assign(new Error('无法连接模型服务：' + msg), { status: lastErr && lastErr.status || 502 });
}

function sendJson(res, status, obj) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}
const apiError = (message, type = 'api_error') => ({ type: 'error', error: { type, message } });

/**
 * 成员用管理员共享的服务出错时给他的话：去掉地址（完整网址、主机名）和「去设置里改」那半句——他看不到也改不了，
 * 换成「请联系管理员」。管理员自己的日志（note）照记原话。
 */
// 抹掉服务的主机名（带端口的、不带端口的，DNS / 连接报错里两种都会出现）
function scrubHost(provider, text) {
  let u = null;
  try { u = new URL(provider.baseUrl); } catch {}
  let s = String(text || '');
  if (u) for (const h of [u.host, u.hostname]) if (h) s = s.split(h).join('…');
  return s;
}
export function lentMessage(provider, message) {
  let m = String(message || '');
  m = m.replace(/(?:POST\s+)?https?:\/\/[^\s，。；、）)」"']+/g, '…');
  m = scrubHost(provider, m);
  m = m.replace(/[^。]*「检测连接」[^。]*。?/g, '').replace(/请在「设置 › 模型中心 › [^」]*」中[^。]*。?/g, '');
  m = m.trim().replace(/[。，；\s]+$/, '');
  return `${m || '服务异常'}。此服务由管理员共享并维护，请联系管理员。`;
}

/**
 * 上游没成功 → 给 CLI / 设置页的错误。回 { status, type, message }；回 null = 原样转发（普通 JSON 的 4xx / 429 / 5xx：
 * CLI 自己会按 429、5xx 重试，4xx 的厂商原文它会照实显示）。非 JSON 的 429 / 5xx 只换成人话、状态码照旧，CLI 照样重试、
 * 错误卡照样分得出「限流了」。
 * 人话不以「模型服务「名字」」开头：聊天错误卡的标题已经带了服务名（claude.mjs customErrorCard），英文界面按整句模式
 * 翻译时两段都以它开头会互相吞（i18n/en/claude-providers.js 里的模式键）。
 */
// model：这次请求的型号 id——聚合站的下架 / 没权限报错常常只念型号名、不带「model」字样（OpenRouter：「No endpoints found for <型号>」），
// 不带它会被误判成「接口地址不对」。
export function upstreamError(provider, url, status, text, model = '') {
  const v = vendorText(text);
  // 模型中心发布的服务：地址是本机网关（带随机键），既不是用户填的、也不该出现在报错里，改不了的地方也别指过去
  const hub = !!provider.plugin || !!provider.viaGateway;
  const where = hub ? '上游' : `POST ${url}`;
  const fix = `请在「设置 › 模型中心 › ${provider.name}」中`;
  // 余额不足（含披着 429 的）：改成 400，CLI 不再按限流反复重试，错误卡上也说得清
  if (looksBilling(status, text)) return { status: 400, type: 'invalid_request_error', message: `API Key 余额不足或额度已用尽（${status}）${v.msg ? '：' + v.msg : ''}。请到服务商处充值后重试。` };
  if (status === 404 && !(v.json && mentionsModel(v.msg, model))) {
    const kind = protocolName(provider.protocol);
    const hint = endpointHint(provider.protocol, provider.baseUrl);
    return { status: 400, type: 'invalid_request_error', message: `接口地址错误：${where} 返回 404，此地址不是 ${kind} 接口。${hint}${fix}修改地址，或点击「检测连接」自动识别。` };
  }
  if (status === 404) return { status: 400, type: 'invalid_request_error', message: `未找到该模型（404）：${v.msg}` };
  if (status === 401 || status === 403) return { status: 400, type: 'invalid_request_error', message: `API Key 被拒绝（${status}）${v.msg ? '：' + v.msg : ''}。${fix}检查 Key 与鉴权方式。` };
  if (!v.json) {
    const keep = status >= 500 || status === 429;
    return { status: keep ? status : 400, type: status === 429 ? 'rate_limit_error' : status >= 500 ? 'api_error' : 'invalid_request_error', message: `上游返回 ${status}（非 JSON，${where}）：${v.msg || '空'}` };
  }
  return null;
}

// 流式透传时顺手从 SSE 里抠用量（message_start 的 input、message_delta 的 output）
function sseUsageTap(onUsage, onModel, meter) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      meter?.line(line);
      if (!line.startsWith('data:') || line.indexOf('usage') < 0) continue;
      try {
        const d = JSON.parse(line.slice(5));
        const u = (d.message && d.message.usage) || d.usage;
        if (u) onUsage(u);
        if (d.message?.model) onModel?.(String(d.message.model));
      } catch {}
    }
    if (buf.length > 1 << 20) buf = '';
  };
}

async function handle(req, res) {
  const url = req.url || '';
  // 档位段：档位 id（小写字母数字与 _ -，最长 24）或 '-'（没选），后缀是这一轮的速度档：.f = Fast、.u = Ultrafast（12-12），没有 = Standard
  const m = /^\/([0-9a-f]{32})\/p\/(p-[0-9a-f]{6,12})\/([a-z0-9_-]{1,24})(\.[fu])?\/([^/]+)(\/.*)$/.exec(url);
  const owner = m && tokens.get(m[1]);
  if (!owner) { res.writeHead(404); res.end(); return; }
  const [, , pid, effortSeg, speedSegment, modelEnc, rest] = m;
  const speedWant = speedOfSeg(speedSegment);
  const sub = rest.split('?')[0];
  let effort = effortSeg === '-' ? '' : effortSeg;
  let mainId = '';
  try { mainId = decodeURIComponent(modelEnc); } catch {}
  const resolved = resolveCustomModel(customModelId(pid, mainId), owner);
  // 成员也能用管理员共享的服务（findProvider）：拿到的是管理员那份对象，下面按它的 owner 取 Key、记日志
  let provider = resolved ? resolved.provider : findProvider(pid, owner);
  if (!provider) { sendJson(res, 400, apiError(customClosedReason(customModelId(pid, mainId), owner) || '此模型服务已被删除', 'invalid_request_error')); return; }
  if (!resolved) { sendJson(res, 400, apiError(`模型「${mainId}」不存在或已停用，请在「设置 › 模型中心 › ${provider.name}」中检查`, 'invalid_request_error')); return; }
  let model = resolved.model;

  const chunks = [];
  try { for await (const c of req) chunks.push(c); } catch { return; }
  const raw = Buffer.concat(chunks).toString('utf8');
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });

  if (req.method === 'GET' && /^\/v1\/models\/?$/.test(sub)) {
    sendJson(res, 200, { data: provider.models.filter((x) => x.enabled).map((x) => ({ type: 'model', id: x.id, display_name: x.label, created_at: new Date(provider.createdAt).toISOString() })), has_more: false });
    return;
  }
  if (req.method !== 'POST' || !/^\/v1\/messages(\/count_tokens)?\/?$/.test(sub)) {
    sendJson(res, 404, apiError('bridge 自定义 API 代理不支持 ' + req.method + ' ' + sub, 'not_found_error'));
    return;
  }
  let body;
  try { body = JSON.parse(raw); } catch { sendJson(res, 400, apiError('请求体不是 JSON', 'invalid_request_error')); return; }
  // 工作流 agent({ model:'auto:hard' })：按性价比阶梯换成这一档首选的模型与档位（model-ratings.mjs），再走下面的跨服务选路
  if (isAutoModel(body.model)) {
    const t = resolveAuto(body.model, owner, { official: false });
    if (!t) { sendJson(res, 400, apiError(`「${body.model}」这一档没有可用的模型（「设置 › 模型中心」中启用的模型均无评分）`, 'invalid_request_error')); return; }
    body = applyAutoTarget(body, t);
  }
  // 点名的型号用不了就当场报错：mapModel 认不出名字会退回主模型，那是给后台小任务准备的，不能替点错名的子 agent 花主模型的钱
  const want = checkSubagentTarget(body.model, {
    owner, provider, mainId: model.id,
    background: !req.headers['x-claude-code-agent-id'] || isEnvModel(body.model, issued.get(provider.id) || new Set(), owner === HOST_OWNER),
  });
  const counting = /count_tokens/.test(sub);
  if (!want.ok) {
    // 算 token 那几次不记：CLI 点错一次名会连着算好几遍，把真实记录挤出去；正文那次照记
    if (!counting) note(provider, { model: String(body.model).slice(0, 120), effort: '', stream: !!body.stream, status: 400, ms: 0, error: want.message });
    sendJson(res, 400, apiError(want.message, 'invalid_request_error'));
    return;
  }
  if (want.name !== body.model) body = { ...body, model: want.name };
  // 子 agent 选模型 / 选档（transform 的 pickTarget）：写了别的服务里的模型名就整个换成那个服务（Key、协议、地址、日志跟着走）
  const pick = pickTarget(body, provider, model, effort, (name) => resolveSubagentModel(name, owner));
  provider = pick.provider; model = pick.model; effort = pick.effort;
  body = { ...body, model: model.id };
  if (!isOfficial(provider)) body = stripBillingHeader(body);
  // 成员在用管理员共享的服务：进沙箱的要有对话正在跑（同 claude-upstream 的代签），不然终端里拼得出地址就能白用
  const lentTo = isMemberOwner(owner) && (provider.owner || HOST_OWNER) !== owner ? boxed(parseOwnerKey(owner)?.id) : '';
  if (lentTo && !sharedHeld(lentTo)) { sendJson(res, 403, apiError('只有正在运行的对话可以使用服务器的模型服务', 'permission_error')); return; }
  const over = lentTo && !counting ? lentBlock(lentTo) : null;
  if (over) { sendJson(res, 403, apiError(`${over.title}：${over.message}`, 'permission_error')); return; }
  const apiKey = providerKey(provider.id, provider.owner);
  // 用量来源台账：这个会话里这个型号花的是谁的（子 agent 派到第三方时和主线程可能不是一边）
  const session = String(req.headers['x-claude-code-session-id'] || '');
  const noteModel = (name) => { if (session && name && isMemberOwner(owner)) noteSource(owner, { agent: 'claude', sid: session, model: name, side: (provider.owner || HOST_OWNER) === owner ? 'own' : 'shared', ref: provider.id }); };
  if (!counting) noteModel(model.id);
  // 日志照记；花的是服主的、又进了沙箱的，再按这个请求的 token 入账（主对话、子 agent 都从这里过）
  const book = (rec, used = rec) => { note(provider, rec); if (lentTo) noteLentTokens({ member: lentTo, sid: session, tokens: (used.inTok || 0) + (used.outTok || 0) }); };
  let sofar = null;   // 半路断开时已经用掉的

  // count_tokens：Anthropic 协议试着转发，失败 / OpenAI 协议粗估（CLI 只拿它算上下文占用）
  if (counting) {
    if (provider.protocol === 'anthropic') {
      try {
        const { body: b } = applyParams({ ...body, max_tokens: body.max_tokens || 1 }, provider, model, effort);
        delete b.max_tokens; delete b.stream; delete b.temperature; delete b.top_p; delete b.top_k; delete b.stop_sequences;
        const up = await upstreamFetch({ ...provider, retries: 0, timeoutSec: 20 }, anthropicUrl(provider.baseUrl, '/v1/messages/count_tokens'), {
          method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(keepsBetas(provider) && req.headers['anthropic-beta'] ? { 'anthropic-beta': req.headers['anthropic-beta'] } : {}), ...customHeaders(provider), ...authHeaders(provider, apiKey) }, body: JSON.stringify(b),
        }, ac.signal);
        if (up.ok) { sendJson(res, 200, await up.json()); return; }
      } catch {}
    }
    sendJson(res, 200, { input_tokens: estimateTokens(body) });
    return;
  }

  const t0 = Date.now();
  // 统一搜索接管（模型中心 › 搜索资源）：拦截 CLI 原生 WebSearch 子请求（web_search_20250305），按统一搜索链执行并合成 Anthropic SSE/JSON。
  if (wantsSearch(body)) {
    const callerKind = isMemberOwner(owner) ? 'user' : 'admin';
    const sp = claudeSearchPolicy({ isCustom: true, callerKind });
    if (sp.active && sp.mode === 'proxy') {
      const upstreamNative = sp.preferUpstream && (
        provider.protocol === 'gemini'
        || (provider.protocol === 'anthropic' && (isOfficial(provider) || /api\.deepseek\.com/i.test(String(provider.baseUrl || ''))))
      );
      if (!upstreamNative) {
        const query = extractClaudeWebSearchQuery(body);
        const sr = await unifiedSearch(query, { agent: 'claude', route: sp.route, callerKind, signal: ac.signal });
        if (ac.signal.aborted) {
          note(provider, { model: model.id, effort: effort || '', stream: !!body.stream, status: 499, ms: Date.now() - t0, error: '客户端中止' });
          return;
        }
        const logSearch = { model: model.id, effort: effort || '', stream: !!body.stream };
        if (!body.stream) {
          const msg = buildAnthropicSearchMessage(sr, model.id);
          book({ ...logSearch, status: 200, ms: Date.now() - t0, ...logUsage(msg.usage) });
          sendJson(res, 200, msg);
          return;
        }
        const { sse, usage } = buildAnthropicSearchSse(sr, model.id);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.end(sse);
        book({ ...logSearch, status: 200, ms: Date.now() - t0, firstMs: Date.now() - t0, ...logUsage(usage) });
        return;
      }
    }
  }
  const { body: applied, model: target, effort: eff } = applyParams(body, provider, model, effort);
  // 插件的模型请求中间件（ctx.models.middleware）：按服务参数改写完、发上游之前
  const out = hasModelMiddleware() ? await applyModelMiddleware({ provider, model: target, owner, body: applied }) : applied;
  // fast：开关开着（路径 .f；官方 Anthropic 只有 Fast 一档，.u 也按 Fast）、型号支持（换成了别的型号——如后台小任务映射到 Haiku——
  // 就不发，带了必 400）、不在退避期
  const wantFast = speedWant !== 'standard' && !pick.routed && provider.protocol === 'anthropic' && customSupportsFast(provider, target);
  const fast = wantFast && !fastCooling(provider.id, provider.owner);
  // OpenAI 协议的速度档（模型中心的官方 OpenAI 服务，12-12）：型号名拼成 <型号>@fast / @ultrafast 发给网关，网关去后缀、带 service_tier。
  // 只在目标型号的 speeds 里真有这一档时拼；子 agent / 后台小任务换到别的型号（pick.routed）不拼
  const oaiSpeed = speedWant !== 'standard' && !pick.routed && provider.protocol === 'openai' && customSpeeds(provider, target).includes(speedWant) ? speedWant : '';
  const logBase = { model: target.id, effort: eff || '', stream: !!out.stream, ...(wantFast ? { fast } : {}), ...(oaiSpeed ? { speed: oaiSpeed } : {}) };
  // 成员在用管理员共享的服务（子 agent 也可能换到别的共享服务上，所以现算）：给他的错误不带地址
  const lent = () => (provider.owner || HOST_OWNER) !== owner;
  const fail = (status, message, type) => {
    note(provider, { ...logBase, status, ms: Date.now() - t0, error: String(message).slice(0, 300) });
    sendJson(res, status, apiError(lent() ? lentMessage(provider, message) : message, type || (status === 429 ? 'rate_limit_error' : status >= 500 ? 'api_error' : 'invalid_request_error')));
  };

  try {
    if (provider.protocol === 'anthropic') {
      const headers = { 'content-type': 'application/json', 'anthropic-version': req.headers['anthropic-version'] || '2023-06-01', ...customHeaders(provider), ...authHeaders(provider, apiKey), ...agentHeader(provider), ...sessionHeader(req, provider) };
      if (keepsBetas(provider) && req.headers['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
      const upUrl = anthropicUrl(provider.baseUrl, '/v1/messages');
      // speed 离了 beta 头也是 400
      const send = (withFast, prov) => upstreamFetch(prov, upUrl, withFast
        ? { method: 'POST', headers: { ...headers, 'anthropic-beta': [headers['anthropic-beta'], FAST_MODE_BETA].filter(Boolean).join(',') }, body: JSON.stringify({ ...out, speed: 'fast' }) }
        : { method: 'POST', headers, body: JSON.stringify(out) }, ac.signal);
      let up = null, useFast = fast;
      if (fast) {
        // 带 fast 先只打一次（不走通用的 429 重试，不然 fast 限流会一直「被限流，N 秒后重试」不出字）
        const first = await send(true, { ...provider, retries: 0 });
        if (first.ok) up = first;
        else {
          const text = await first.text().catch(() => '');
          // 型号根本不认 speed（实测表 / 旧探测过时了）：记成不支持，菜单里的开关随之消失
          if (first.status === 400 && SPEED_UNSUPPORTED.test(text)) noteProbe(target.id, false);
          if (fastRefused(first.status, text)) {
            fastCooldown.set(slot(provider), Date.now() + FAST_COOLDOWN_MS);
            note(provider, { ...logBase, status: first.status, ms: Date.now() - t0, error: ('fast 被拒，已改用普通速度：' + vendorText(text).msg).slice(0, 300) });
            for (const cb of fastListeners) { try { cb({ pid: provider.id, owner: provider.owner || HOST_OWNER, cooldownMs: FAST_COOLDOWN_MS, status: first.status }); } catch {} }
            useFast = false;
            logBase.fast = false;
          }
          // 别的失败（5xx / 普通限流）：带着 fast 走正常重试
        }
      }
      if (!up) up = await send(useFast, provider);
      if (!up.ok) {
        const text = await up.text().catch(() => '');
        const mapped = upstreamError(provider, upUrl, up.status, text, target.id);
        if (mapped) { fail(mapped.status, mapped.message, mapped.type); return; }
        note(provider, { ...logBase, status: up.status, ms: Date.now() - t0, error: text.slice(0, 300) });
        const h = {}; up.headers.forEach((v, k) => { if (!DROP_RES.has(k)) h[k] = v; });
        // 厂商原文照转（CLI 按状态码重试）；共享服务的把主机名抹掉
        res.writeHead(up.status, h); res.end(lent() ? scrubHost(provider, text) : text);
        return;
      }
      const h = {}; up.headers.forEach((v, k) => { if (!DROP_RES.has(k)) h[k] = v; });
      res.writeHead(up.status, h);
      const usage = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
      const meter = lentTo ? cutMeter() : null;
      sofar = () => ({ inTok: usage.in, outTok: meter ? meter.output(usage.out) : usage.out });
      let firstMs = 0, whole = '';
      const tap = sseUsageTap((u) => {
        if (u.input_tokens != null && (u.input_tokens || u.cache_read_input_tokens || u.cache_creation_input_tokens)) {
          usage.in = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          usage.cacheRead = u.cache_read_input_tokens || 0; usage.cacheWrite = u.cache_creation_input_tokens || 0;
        }
        if (u.output_tokens) usage.out = u.output_tokens;
      }, noteModel, meter);   // 会话记录里写的是上游回的型号名，可能和请求的不一样
      const dec = new TextDecoder();
      if (up.body) {
        for await (const c of up.body) {
          if (!firstMs) firstMs = Date.now() - t0;
          if (out.stream) tap(dec.decode(c, { stream: true }));
          else if (lentTo && whole.length < 4 << 20) whole += dec.decode(c, { stream: true });
          // 对面断开了就不再读：不然等一个不会来的 drain，上游连接也一直占着
          if (!res.write(c) && !res.destroyed) await new Promise((r) => { const go = () => { res.off('drain', go); res.off('close', go); r(); }; res.once('drain', go); res.once('close', go); });
          if (res.destroyed) throw Object.assign(new Error('aborted'), { aborted: true });
        }
      }
      res.end();
      const rec = { ...logBase, status: up.status, ms: Date.now() - t0, firstMs, inTok: usage.in, outTok: usage.out, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
      // 非流式：用量在整段 JSON 里，日志不细抠，入账要
      if (whole) { let u = null; try { u = JSON.parse(whole).usage; } catch {} book(rec, logUsage(u)); } else book(rec);
      return;
    }

    // —— OpenAI / Gemini 协议：整体翻译 ——
    const gem = provider.protocol === 'gemini';
    let upBody, upUrl;
    if (gem) {
      // 档位、额外请求体里的 gemini 子对象都在 toGemini 里落
      upBody = toGemini(out, provider, target, eff);
      upUrl = geminiUrl(provider.baseUrl, target.id, !!out.stream);    } else {
      upBody = openAIReasoning(toOpenAI(out, provider, target), target, eff);
      if (oaiSpeed) upBody.model = speedModelId(upBody.model || target.id, oaiSpeed);
      // 额外请求体在 Anthropic 形状上合并过了；OpenAI 专属字段（如 reasoning、provider）也该能写进来——
      // 约定：额外请求体里的 openai 子对象原样并进翻译后的请求。
      const extraOai = out.openai && typeof out.openai === 'object' ? out.openai : null;
      if (extraOai) Object.assign(upBody, extraOai);
      upUrl = openaiUrl(provider.baseUrl, '/chat/completions');
    }
    const headers = { 'content-type': 'application/json', ...customHeaders(provider), ...authHeaders(provider, apiKey), ...agentHeader(provider), ...sessionHeader(req, provider) };
    const up = gem
      ? await upstreamFetch(provider, upUrl, { method: 'POST', headers, body: JSON.stringify(upBody) }, ac.signal)
      : await officialChat(provider, upBody, headers, (sub, init) => upstreamFetch(provider, openaiUrl(provider.baseUrl, sub), init, ac.signal), ac.signal);
    if (!up.ok) {
      const text = await up.text().catch(() => '');
      const mapped = upstreamError(provider, upUrl, up.status, text, target.id);
      if (mapped) { fail(mapped.status, mapped.message, mapped.type); return; }
      fail(up.status, `上游返回 ${up.status}：${vendorText(text).msg}`);
      return;
    }
    if (!out.stream) {
      const j = await up.json();
      const msg = gem ? fromGemini(j, target.id, { search: wantsSearch(out) }) : fromOpenAI(j, target.id);
      book({ ...logBase, status: 200, ms: Date.now() - t0, ...logUsage(msg.usage) });
      sendJson(res, 200, msg);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    // 输入粗估只进 message_start，让 CLI 在回复进行中就有 token 数（见 OpenAIStream#start）
    const inputEstimate = estimateInputTokens(out);
    const tr = gem ? new GeminiStream(target.id, { search: wantsSearch(out), inputEstimate }) : new OpenAIStream(target.id, { inputEstimate });
    // 用量在最后一块里，半路断开时多半还没到：输入用粗估，输出按收到的正文估。
    // 上游一个字没给就断开或报错的，当它没有受理，输入不收；是会话自己停下的照收
    const meter = lentTo ? cutMeter() : null;
    sofar = (stopped) => {
      const u = logUsage(tr.usage), outTok = meter ? meter.output(u.outTok) : u.outTok;
      return { inTok: u.inTok || (outTok || stopped ? inputEstimate : 0), outTok };
    };
    const dec = new TextDecoder();
    let buf = '', firstMs = 0;
    const flush = (line) => {
      // 上游的 SSE 注释行（本机模型插件加载 / 排队时每 5 秒一行）：给 CLI 补 message_start + 发 ping 保活（OpenAIStream.keepalive）
      if (line.startsWith(':')) { const k = tr.keepalive(); if (k) res.write(k); return; }
      if (!line.startsWith('data:')) return;
      const d = line.slice(5).trim();
      if (!d || d === '[DONE]') return;
      let j; try { j = JSON.parse(d); } catch { return; }
      if (!firstMs) firstMs = Date.now() - t0;   // 首字按第一块真数据算，不算保活注释
      // 上游说不下去了：按断流收尾（下面的 catch），不能再补一个正常结束、记成成功
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const s = tr.push(j);
      if (!s) return;
      if (meter) for (const l of s.split('\n')) meter.line(l);
      res.write(s);
    };
    for await (const c of readUntil(up.body, ac.signal)) {
      buf += dec.decode(c, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); flush(line); }
    }
    if (buf.trim()) flush(buf.trim());
    res.end(tr.end());
    book({ ...logBase, status: 200, ms: Date.now() - t0, firstMs, ...logUsage(tr.usage) });
  } catch (e) {
    const stopped = !!(e && e.aborted) || ac.signal.aborted;
    if (lentTo && sofar) { const u = sofar(stopped); noteLentTokens({ member: lentTo, sid: session, tokens: u.inTok + u.outTok }); }
    if (stopped) { note(provider, { ...logBase, status: 499, ms: Date.now() - t0, error: '客户端中止' }); return; }
    if (res.headersSent) {
      const why = (e && e.message) || String(e);
      try { res.write(new OpenAIStream(target.id).error(lent() ? lentMessage(provider, why) : why)); res.end(); } catch {}
      note(provider, { ...logBase, status: 502, ms: Date.now() - t0, error: String((e && e.message) || e).slice(0, 300) });
      return;
    }
    fail((e && e.status) || 502, (e && e.message) || String(e), 'api_error');
  }
}

/** 读上游的正文；对面断开（signal）就马上关掉它并抛 aborted，不等下一块来：不然它在后台一直说完，继续耗额度。 */
async function* readUntil(body, signal) {
  const rd = body.getReader(), stop = () => { rd.cancel().catch(() => {}); };
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const { value, done } = await rd.read();
      if (signal.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
      if (done) return;
      yield value;
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

async function start() {
  const srv = http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error('[claude-providers] request failed:', (e && e.message) || e); sendJson(res, 502, apiError('Bridge 自定义 API 代理异常')); });
  });
  srv.requestTimeout = 0;
  srv.keepAliveTimeout = 65_000;
  await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  srv.unref();
  server = srv;
  origin = `http://127.0.0.1:${srv.address().port}`;
  console.log(`[claude-providers] proxy listening on 127.0.0.1:${srv.address().port}`);
}

// 进沙箱的成员连不到这个端口，从门进来：是谁由门上的令牌认，地址里只剩「哪个服务、哪一档、哪个模型」
// /lent 开头的是管理员代他发起的轮，只解析得到管理员共享的服务
registerDoor('providers', (req, res, { id, rest }) => {
  const lent = rest.startsWith('/lent/'), owner = ownerKey('user', id);
  req.url = '/' + tokenFor(lent ? lentKey(owner) : owner) + (lent ? rest.slice(5) : rest);
  return handle(req, res);
});
async function engineBase(owner) {
  const id = owner && owner !== HOST_OWNER ? boxed(parseOwnerKey(owner)?.id) : '';
  return id ? doorUrl(id, 'providers', isLentKey(owner) ? '/lent' : '') : providersProxyBase(owner);
}

/** 代理就绪后这个 owner 的根地址（第一次调用时起服务；不传 owner = 主机管理员）。 */
export async function providersProxyBase(owner) {
  if (!origin) {
    if (!server && !starting) starting = start().finally(() => { starting = null; });
    await starting;
  }
  return `${origin}/${tokenFor(owner)}`;
}

/**
 * 给 CLI 子进程的环境变量：在 base（claudeEngineEnv 的结果或 process.env 副本）上改。
 * 去掉订阅 OAuth token（绝不能发给第三方）、指向本机代理、把后台小任务 / 子 agent 的模型别名映射到本服务。
 * effort = 这一轮的档位 id（'' = 没选，代理按模型默认档）；fast = 开 fast mode（调用方已按 customSupportsFast 门控）。
 * speed = 这一轮的速度档（'standard' | 'fast' | 'ultrafast'，调用方已按 customSpeeds 算成生效档）；给了就以它为准，fast 只是老写法。
 * fast 由代理自己加 speed 与 beta 头：CLI 的 fast 判定要拿 env 里的 Key 去官方查组织额度，而这里给它的只是占位 Key，永远点不亮。
 */
// owner = 这一轮是谁的（会话属主）。代理令牌必须按它算、不能按 provider.owner：成员用管理员共享的服务时 provider 是管理员那份，
// 按 provider.owner 算就把管理员的令牌塞进成员 CLI 的环境变量里，成员能拿它摸到管理员没共享的服务。按成员算的令牌，
// 代理那边只解析得到他自己的 + 管理员共享的（findProvider）。不传 = provider.owner（老调用方）。
export async function providerEngineEnv(base, { provider, model, effort, fast = false, speed = '', owner }) {
  const root = await engineBase(owner || provider.owner);
  const env = { ...base };
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', '_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) delete env[k];
  env.ANTHROPIC_BASE_URL = `${root}/p/${provider.id}/${effort || '-'}${speedSeg(speed || (fast ? 'fast' : 'standard'))}/${encodeURIComponent(model.id)}`;
  env.ANTHROPIC_API_KEY = 'bridge-local-proxy';   // 代理不认它，真 Key 只在代理里
  env.ANTHROPIC_DEFAULT_OPUS_MODEL = model.id;
  env.ANTHROPIC_DEFAULT_SONNET_MODEL = model.id;
  const small = provider.fastModel && provider.models.some((m) => m.id === provider.fastModel && m.enabled && m.kind !== 'other') ? provider.fastModel : model.id;
  env.ANTHROPIC_DEFAULT_HAIKU_MODEL = small;
  env.ANTHROPIC_SMALL_FAST_MODEL = small;
  env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(model.maxOutput || 32000);
  // CLI 不认识第三方型号时按默认窗口算（settings.autoCompactWindow 也会被它夹回去）——只有这个变量能告诉它真实窗口
  //（实测 200000 → 1048576）。没填窗口的按 200K 注：2.1.323 起认不出的型号默认窗口从 200K 改成 1M，不注的话
  // 小窗口模型迟迟不压缩，塞满后每一轮都失败；200K 也是用量面板与压缩点对没填窗口的型号的口径（ctx-usage.mjs customCompactPlan）。
  env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(model.contextWindow > 0 ? model.contextWindow : 200_000);
  // 重试只留一处旋钮：代理按「服务 › 失败重试」重试（认 Retry-After），CLI 自己只补 1 次——
  // 以前两边叠加（CLI 默认 10 次 × 代理 3 次），上游持续 503 时要干等好几分钟才报错。
  env.CLAUDE_CODE_MAX_RETRIES = '1';
  env.API_TIMEOUT_MS = String(((provider.timeoutSec || 600) + 30) * 1000);
  // 本机模型（插件标了 local）：加载 / 排队期间上游只发保活注释，CLI 的流空闲看门狗只靠合成心跳撑约 300 秒 + 空闲上限，
  // 默认 300 秒的空闲上限不够等大模型加载，按服务的超时放宽（CLI 字节层看门狗也跟它走、自己夹到 ≤1800 秒）
  // 别的模型不动它（部署方自己在环境里设的照旧生效）
  if (model.local === true) env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = String(Math.min(1800, Math.max(300, provider.timeoutSec || 600)) * 1000);
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  if (!provider.compat?.promptCaching) env.DISABLE_PROMPT_CACHING = '1'; else delete env.DISABLE_PROMPT_CACHING;
  // 提示缓存 TTL：CLI 没设时「订阅号 1 小时、API Key 5 分钟」——主对话每轮带 ~10 万 token 的系统提示+工具定义，
  // 隔 5 分钟没说话就整段重算，首字从 <1s 退到 5–10s（这就是自定义 API 比订阅「慢半拍」的主因）。
  // 官方端点照订阅给 1 小时（1h 写入按 2× 计价、读仍 0.1×）；第三方不一定认 cache_control.ttl，不动。
  if (provider.compat?.promptCaching && isOfficial(provider)) env.CLAUDE_CODE_PROMPT_CACHE_TTL = '1h'; else delete env.CLAUDE_CODE_PROMPT_CACHE_TTL;
  for (const k of ['NO_PROXY', 'no_proxy']) if (!/(^|,)\s*127\.0\.0\.1\s*(,|$)/.test(env[k] || '')) env[k] = (env[k] ? env[k] + ',' : '') + '127.0.0.1';
  const names = issued.get(provider.id) || new Set();
  for (const name of envModels(env)) if (name !== model.id) names.add(name);
  issued.set(provider.id, names);
  return env;
}

// —— 设置页用：拉模型列表、测试连接、识别协议、探测模型（不经 CLI，直接按同一套规则打）——

const keyOf = (draft) => (typeof draft.apiKey === 'string' && draft.apiKey ? draft.apiKey : (draft.id ? providerKey(draft.id, draft.owner) : ''));
const quick = (p, timeoutSec = 20) => ({ ...p, retries: 0, timeoutSec });

async function getModelsAt(p, url, headers) {
  const up = await upstreamFetch(p, url, { method: 'GET', headers });
  const text = await up.text().catch(() => '');
  if (!up.ok) return { ok: false, status: up.status, text };
  let j; try { j = JSON.parse(text); } catch { return { ok: false, status: up.status, text: '模型列表不是有效的 JSON' }; }
  const list = parseModelList(j);
  return list ? { ok: true, list, url } : { ok: false, status: up.status, text: '无法识别模型列表格式' };
}

/**
 * 拉端点的模型列表，每项附能力猜测（src/model-knowledge：接口元数据 → 内置型号表 → 名字）。
 * draft = 编辑中还没保存的配置（可带 apiKey；不带就用已存的 Key）。
 * Anthropic 协议的端点下常常没有 /v1/models（小米、DeepSeek 的 …/anthropic）：404 后再去同站的 OpenAI 兼容地址拉。
 */
export async function fetchRemoteModels(draft) {
  const key = keyOf(draft);
  const p = quick(draft);
  const isA = p.protocol === 'anthropic';
  const base = String(p.baseUrl || '').replace(/\/+$/, '');
  // 主地址 + 备选地址（…/anthropic → …/v1、…/models、根下的 /v1/models；Gemini 只有 …/models?pageSize=1000；共用模块 modelsUrlCandidates）
  const [primary, ...alts] = modelsUrlCandidates(p.protocol === 'gemini' ? 'gemini' : isA ? 'anthropic' : 'openai', base);
  const headers = { ...(isA ? { 'anthropic-version': '2023-06-01' } : {}), ...customHeaders(p), ...authHeaders(p, key) };
  let r = await getModelsAt(p, primary, headers);
  if (!r.ok && (r.status === 404 || r.status === 405 || !r.status || /JSON|格式/.test(r.text))) {
    // 备选地址两种鉴权头都带上（各家 /models 认的不一样）
    const both = key && p.authStyle !== 'none' ? { 'x-api-key': key, authorization: 'Bearer ' + key } : {};
    for (const u of alts) {
      try { const a = await getModelsAt(p, u, { ...customHeaders(p), ...both }); if (a.ok) { r = a; break; } } catch {}
    }
  }
  if (r.ok) await ensurePublicKnown(r.list.map(modelIdOf).filter(Boolean));   // 型号表不认识的新模型：先去公开目录拉一次
  if (!r.ok) throw Object.assign(new Error(`拉取模型列表失败（${r.status || '网络错误'}）：${vendorText(r.text).msg}`), { status: 502 });
  return r.list.map((x) => {
    const id = modelIdOf(x);
    if (!id) return null;
    // Gemini 的列表连向量、生图一起给，带着能做什么：不能 generateContent 的不列
    if (x && Array.isArray(x.supportedGenerationMethods) && !x.supportedGenerationMethods.includes('generateContent')) return null;
    return { id, label: labelOf(x, id), ...guessModel(id, { protocol: p.protocol, api: x, route: routeOf(p.baseUrl) }) };
  }).filter(Boolean).slice(0, 1000);
}

/** 手动添加的型号（没有接口元数据）：只按内置型号表与名字猜。 */
export function guessModels(ids, protocol) {
  return (Array.isArray(ids) ? ids : []).slice(0, 50).map((id) => String(id || '').trim()).filter(Boolean).map((id) => ({ id, label: id, ...guessModel(id, { protocol }) }));
}

// 按 Anthropic 形状发一次（OpenAI 协议翻译过去），回 { status, ok, json, text, ms, msg, effort }（msg = 转回的 Anthropic message，
// effort = 实际发出去的档位 id）。opts.tier：档位 id（'' = 没选，按模型默认档）；opts.maxTokens：原样写进请求（探测输出上限时
// 绕过模型上限）；opts.oaiPatch：并进 OpenAI 请求；opts.keepPolicy：照服务 / 模型的「思考：始终开 / 始终关」改写档位——
// 只有「测试连接」要（测的就是真实发出去的样子）；探测逐档试时不能被策略改写，不然测的不是那一档。
async function callOnce(provider, model, key, { messages, maxTokens = 256, tier = '', oaiPatch = null, timeoutSec = 30, keepPolicy = false }) {
  const m = keepPolicy ? model : { ...model, params: { ...(model.params || {}), thinking: null } };
  const prov = keepPolicy ? { ...provider, models: [m] } : { ...provider, params: { ...(provider.params || {}), thinking: 'auto' }, models: [m] };
  const { body, effort } = applyParams({ model: m.id, max_tokens: 64, stream: false, messages }, prov, m, tier);
  body.max_tokens = maxTokens;
  if (body.thinking && body.thinking.budget_tokens && body.thinking.budget_tokens >= maxTokens) body.max_tokens = body.thinking.budget_tokens + 256;
  const t0 = Date.now();
  let url, init, oai = null;
  if (provider.protocol === 'gemini') {
    url = geminiUrl(provider.baseUrl, m.id, false);
    init = { method: 'POST', headers: { 'content-type': 'application/json', ...customHeaders(provider), ...authHeaders(provider, key) }, body: JSON.stringify(toGemini({ ...body, stream: false }, prov, m, effort)) };
  } else if (provider.protocol === 'openai') {
    oai = openAIReasoning(toOpenAI({ ...body, stream: false }, prov, m), m, effort);
    if (body.openai && typeof body.openai === 'object') Object.assign(oai, body.openai);
    if (oaiPatch) Object.assign(oai, oaiPatch);
    url = openaiUrl(provider.baseUrl, '/chat/completions');
    init = { headers: { 'content-type': 'application/json', ...customHeaders(provider), ...authHeaders(provider, key) } };
  } else {
    url = anthropicUrl(provider.baseUrl, '/v1/messages');
    init = { method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...customHeaders(provider), ...authHeaders(provider, key) }, body: JSON.stringify(body) };
  }
  const q = quick(provider, timeoutSec);
  const up = oai ? await officialChat(provider, oai, init.headers, (sub, i) => upstreamFetch(q, openaiUrl(provider.baseUrl, sub), i)) : await upstreamFetch(q, url, init);
  const text = await up.text().catch(() => '');
  let json = null; try { json = JSON.parse(text); } catch {}
  let msg = null;
  if (up.ok && json) msg = provider.protocol === 'openai' ? fromOpenAI(json, m.id) : provider.protocol === 'gemini' ? fromGemini(json, m.id) : json;
  return { status: up.status, ok: up.ok && !!json, json, text, url, ms: Date.now() - t0, msg, effort };
}
const replyOf = (msg) => ((msg && msg.content) || []).filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim();
const thoughtOf = (msg) => ((msg && msg.content) || []).some((b) => b && (b.type === 'thinking' || b.type === 'redacted_thinking'));

/**
 * 测试连接：用这份配置发一条极短的请求，回延迟、回复、用量或错误。
 * { id } = 已存的服务；{ draft } = 编辑中还没保存的（可带 apiKey，不带用已存的 Key）。思考和真实对话没选档位时一样：
 * 模型默认档（没默认就不发），再按服务 / 模型的「思考：始终开 / 始终关」改写。
 */
export async function testProvider({ id, owner, draft, model: modelId } = {}) {
  const provider = draft || getProvider(id, owner);
  if (!provider) throw Object.assign(new Error('未找到该模型服务'), { status: 404 });
  const chat = provider.models.filter((m) => m.kind !== 'other');
  const model = provider.models.find((m) => m.id === (modelId || provider.defaultModel)) || chat[0] || provider.models[0];
  if (!model) throw Object.assign(new Error('请先添加至少一个模型'), { status: 400 });
  const key = keyOf(provider);
  const pid = provider.id || '';
  const t0 = Date.now();
  // 失败也记进「最近请求」（只记已存的服务），设置页的状态点和日志才说得清是哪一次坏的
  const failed = (status, error, effort = '') => { if (pid) note(provider, { model: model.id, effort, stream: false, status: status || 502, ms: Date.now() - t0, error: String(error).slice(0, 300), test: true }); return { ok: false, status, ms: Date.now() - t0, model: model.id, error }; };
  try {
    const r = await callOnce(provider, { ...model, enabled: true }, key, { messages: [{ role: 'user', content: '只回复两个字母：OK' }], maxTokens: thinksAnyway(model) ? 1024 : 64, tier: '', keepPolicy: true, timeoutSec: Math.min(provider.timeoutSec || 600, 120) });
    if (!r.ok) {
      const mapped = upstreamError(provider, r.url, r.status, r.text, model.id);
      return failed(r.status, mapped ? mapped.message : r.text.slice(0, 800), r.effort || '');
    }
    const msg = r.msg;
    const res = { ok: true, status: 200, ms: Date.now() - t0, model: model.id, reply: replyOf(msg).slice(0, 200), thinking: thoughtOf(msg), usage: msg.usage || null };
    if (pid) note(provider, { model: model.id, effort: r.effort || '', stream: false, status: 200, ms: res.ms, ...logUsage(msg.usage), test: true });
    return res;
  } catch (e) {
    return failed((e && e.status) || 0, (e && e.message) || String(e));
  }
}

// —— 一键识别协议与地址 ——
// 在给定地址和它的兄弟地址（…/v1 ⇄ …/anthropic、根下的 /v1 与 /anthropic）上，各用两种协议发一条 max_tokens=1 的请求，
// 看哪个组合真通。分类（共用模块 classifyProbe）：ok 通了 / model 接口在但模型名不对 / auth 接口在但 Key 被拒 /
// missing 404 这里没有接口 / error 其它；推荐规则同 pickDetect（dimensio 的「检测连接」同一套）。

export async function detectProtocol(draft) {
  const key = keyOf(draft);
  let modelId = (draft.models || []).find((m) => m.enabled !== false && m.kind !== 'other')?.id || '';
  if (!modelId) {
    try { const list = await fetchRemoteModels(draft); modelId = (list.find((m) => m.kind === 'chat') || list[0] || {}).id || ''; } catch {}
  }
  const probeModel = modelId || 'test';
  const bases = siblingBaseUrls(draft.baseUrl).slice(0, 5);
  const tries = [];
  for (const b of bases) for (const protocol of ['anthropic', 'openai']) tries.push({ protocol, baseUrl: b });
  // Gemini 原生接口：Google 的地址（…/v1beta）或者当前就选的 Gemini，才多试这一种
  const trimSlash = (s) => String(s || '').replace(/\/+$/, '');
  const googleish = (b) => { try { return /(^|\.)googleapis\.com$/.test(new URL(b).hostname) || /\/v1beta$/.test(b); } catch { return false; } };
  for (const b of bases) if (draft.protocol === 'gemini' ? trimSlash(b) === trimSlash(draft.baseUrl) : googleish(b) && !/\/openai$/.test(b)) tries.push({ protocol: 'gemini', baseUrl: b });
  const results = await Promise.all(tries.map(async (t) => {
    const authStyle = draft.authStyle === 'none' ? 'none' : t.protocol === draft.protocol ? draft.authStyle : t.protocol === 'openai' ? 'bearer' : t.protocol === 'gemini' ? 'goog' : 'x-api-key';
    const p = quick({ ...draft, ...t, authStyle }, 15);
    const isA = t.protocol === 'anthropic';
    const gem = t.protocol === 'gemini';
    const url = gem ? geminiUrl(t.baseUrl, probeModel, false) : isA ? anthropicUrl(t.baseUrl, '/v1/messages') : openaiUrl(t.baseUrl, '/chat/completions');
    const body = gem ? { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 1 } } : { model: probeModel, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] };
    const headers = { 'content-type': 'application/json', ...(isA ? { 'anthropic-version': '2023-06-01' } : {}), ...customHeaders(p), ...authHeaders(p, key) };
    const t0 = Date.now();
    try {
      const up = await upstreamFetch(p, url, { method: 'POST', headers, body: JSON.stringify(body) });
      const text = await up.text().catch(() => '');
      return { ...t, authStyle, url, status: up.status, result: classify(up.status, text), message: vendorText(text).msg.slice(0, 200), ms: Date.now() - t0 };
    } catch (e) {
      return { ...t, authStyle, url, status: 0, result: 'network', message: String((e && e.message) || e).slice(0, 200), ms: Date.now() - t0 };
    }
  }));
  return { model: modelId, results, ...pickDetect(results, draft) };
}

// —— 探测一个模型的能力（真打几次，只给管理员；花费很小：都是一两句话的请求）——
// 32×32 红图、输出上限 / 可选档位的报文解读在共用模块（RED_PNG、parseLimit、parseEffortList、looksNotChat）

export async function probeModel(draft, model) {
  const key = keyOf(draft);
  const m = { ...model, enabled: true };
  const plain = { ...m, efforts: [], effortDefault: '' };   // 不发任何思考参数
  const out = { model: m.id, notes: [] };
  const say = (s) => out.notes.push(s);
  const run = (fn) => fn().catch((e) => ({ status: 0, ok: false, text: String((e && e.message) || e), json: null }));
  const [text, limit, vision] = await Promise.all([
    run(() => callOnce(draft, plain, key, { messages: [{ role: 'user', content: '1+1 等于几？只回答数字。' }], maxTokens: 2048 })),
    run(() => callOnce(draft, plain, key, { messages: [{ role: 'user', content: 'hi' }], maxTokens: 10_000_000 })),
    run(() => callOnce(draft, { ...plain, vision: true }, key, { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: RED_PNG } }, { type: 'text', text: '这张图是什么颜色？只回答颜色。' }] }], maxTokens: 2048 })),
  ]);
  // 对话：普通问题就 400 的（语音识别 / 合成要专门的输入）判成非对话模型
  if (text.ok) {
    out.kind = 'chat';
    out.thinksByDefault = thoughtOf(text.msg);
    say(out.thinksByDefault ? '未传思考参数时默认思考' : '未传思考参数时不思考');
  } else {
    const v = vendorText(text.text).msg;
    if (looksNotChat(text.status, text.text)) { out.kind = 'other'; say('普通对话请求被拒绝：' + v.slice(0, 120)); }
    else { out.error = upstreamError(draft, text.url || '', text.status, text.text)?.message || `HTTP ${text.status}：${v.slice(0, 200)}`; return out; }
  }
  // 输出上限：报错里读出范围（不扣费）；没报错说明上限 ≥ 请求值，读不出
  if (!limit.ok) { const n = parseLimit(limit.text); if (n) { out.maxOutput = n; say(`输出上限 ${n}`); } }
  else say('无法读取输出上限（端点未校验）');
  // 视觉
  if (vision.ok) { const r = replyOf(vision.msg); out.vision = /红|red/i.test(r); say(out.vision ? '支持图片输入' : `图片识别错误（${r.slice(0, 20)}）`); }
  else if (vision.status === 400) { out.vision = false; say('不支持图片输入'); }
  if (out.kind === 'other') return out;
  // 档位：逐个试，400 = 端点不认这一档的值
  const tiers = (m.efforts || []).filter((t) => t.value !== null && t.value !== undefined).slice(0, 8);
  out.tiers = await Promise.all(tiers.map(async (t) => {
    const r = await run(() => callOnce(draft, m, key, { messages: [{ role: 'user', content: '1+1 等于几？只回答数字。' }], maxTokens: 2048, tier: t.id }));
    return { id: t.id, ok: !!r.ok, status: r.status, thinking: r.ok ? thoughtOf(r.msg) : null, error: r.ok ? '' : vendorText(r.text).msg.slice(0, 160) };
  }));
  // OpenAI 端点：乱填 reasoning_effort，从报错里读出它认的档位
  if (draft.protocol === 'openai') {
    const r = await run(() => callOnce(draft, plain, key, { messages: [{ role: 'user', content: 'hi' }], maxTokens: 16, oaiPatch: { reasoning_effort: 'zzz-bridge-probe' } }));
    const ids = !r.ok ? parseEffortList(r.text) : null;
    if (ids) { out.effortIds = ids; say('reasoning_effort 可选：' + ids.join(' / ')); }
  }
  return out;
}
