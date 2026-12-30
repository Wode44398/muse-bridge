// 把翻好的 Anthropic 请求发给外接模型的服务，回来的不管哪种协议都统一成 Anthropic 的流式事件。
//
// 改写与翻译全用 Claude 代理那一套（applyParams → Anthropic 原样 / toOpenAI / toGemini，流式结果经 OpenAIStream / GeminiStream
// 翻回 Anthropic 事件），重试、超时、出站规则用它的 upstreamFetch：同一个服务在 Claude、agy 里行为一致，
// 模型中心「调用配置」「兼容项」改了两边一起生效。模型中心的服务地址是本机网关，Key 与换线路在网关那头。
import { applyParams, toOpenAI, openAIReasoning, OpenAIStream } from '@bridge/core/runtime/claude-providers-transform.mjs';
import { toGemini, GeminiStream } from '@bridge/core/runtime/claude-providers-gemini.mjs';
import { upstreamFetch, upstreamError, authHeaders, customHeaders } from '@bridge/core/runtime/claude-providers-proxy.mjs';
import { officialChat } from '@bridge/core/runtime/model-hub/official-direct.mjs';
import { applyModelMiddleware, hasModelMiddleware } from '@bridge/core/runtime/model-services.mjs';
import { anthropicUrl, openaiUrl, geminiUrl } from '@bridge/core/model-knowledge/knowledge.mjs';
import { vendorText } from '@bridge/core/model-knowledge/diagnose.mjs';

/** 一段 SSE 文本里的 data JSON（[DONE] 与解析不了的跳过）。 */
function* dataOf(text) {
  for (const line of String(text || '').split('\n')) {
    const l = line.replace(/\r$/, '');
    if (!l.startsWith('data:')) continue;
    const d = l.slice(5).trim();
    if (!d || d === '[DONE]') continue;
    try { yield JSON.parse(d); } catch {}
  }
}

/** 上游的流式正文 → 一行一行的 SSE（跨块拼接）。 */
async function* linesOf(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const c of body) {
    buf += dec.decode(c, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      yield buf.slice(0, i);
      buf = buf.slice(i + 1);
    }
  }
  buf += dec.decode();
  if (buf.trim()) yield buf;
}

async function* anthropicEvents(up) {
  for await (const line of linesOf(up.body)) yield* dataOf(line);
}

// OpenAI / Gemini 协议：每个 data 交给 Claude 代理的流翻译，吐出来的 Anthropic SSE 再拆成事件
async function* translatedEvents(up, tr) {
  for await (const line of linesOf(up.body)) {
    for (const j of dataOf(line)) {
      if (j && j.error) { yield* dataOf(tr.error(j.error.message || JSON.stringify(j.error))); continue; }
      yield* dataOf(tr.push(j));
    }
  }
  yield* dataOf(tr.end());
}

// 速度档（catalog.mjs 的别名）：发往网关的型号名后面拼 @fast / @ultrafast，网关（src/runtime/model-hub/pro-mode.mjs）
// 去掉后缀、带上 service_tier。只在这个模型真有这一档时拼（别名过期了就按 Standard 发，不让网关收到它不认的名字）
export function speedWireModel(modelId, speed, entry) {
  return speed && Array.isArray(entry?.speeds) && entry.speeds.includes(speed) ? `${modelId}@${speed}` : modelId;
}

/**
 * 发出去。entry：catalog.mjs 的外接模型；tier：这次的档位（'' = 模型的默认档）；speed：速度档（'' = Standard）；
 * body：request.mjs 翻好的 Anthropic 请求。
 * 回 { ok: true, events（Anthropic 流式事件的异步迭代）, model（实际模型）} 或 { ok: false, status, message（人话）}。
 * 调用方断开（signal）时抛 { aborted: true }。
 */
export async function openUpstream({ entry, tier = '', speed = '', body, signal }) {
  const { provider, model, apiKey } = entry;
  const { body: applied, model: target, effort } = applyParams({ ...body, model: model.id }, provider, model, tier);
  const out = hasModelMiddleware() ? await applyModelMiddleware({ provider, model: target, owner: 'agy', body: applied }) : applied;
  out.stream = true;

  let url, upBody, kind;
  // 发给插件提供的服务时带上「谁在调」（本机模型插件据此记请求来源，同 Claude 代理的 x-bridge-agent: claude）
  const headers = { 'content-type': 'application/json', ...customHeaders(provider), ...(provider.plugin ? { 'x-bridge-agent': 'agy' } : {}), ...authHeaders(provider, apiKey) };
  if (provider.protocol === 'anthropic') {
    kind = 'anthropic';
    url = anthropicUrl(provider.baseUrl, '/v1/messages');
    headers['anthropic-version'] = '2023-06-01';
    upBody = out;
  } else if (provider.protocol === 'gemini') {
    kind = 'gemini';
    url = geminiUrl(provider.baseUrl, target.id, true);
    upBody = toGemini(out, provider, target, effort);
  } else {
    kind = 'openai';
    url = openaiUrl(provider.baseUrl, '/chat/completions');
    upBody = openAIReasoning(toOpenAI(out, provider, target), target, effort);
    // 额外请求体里的 openai 子对象原样并进翻译后的请求（与 Claude 代理同一约定）
    if (out.openai && typeof out.openai === 'object') Object.assign(upBody, out.openai);
  }
  // 速度档只有官方 OpenAI 的服务给（Gemini 协议的型号名在地址里，不会走到这里）
  if (kind !== 'gemini') upBody.model = speedWireModel(upBody.model, speed, entry);

  let up;
  try {
    up = kind === 'openai'
      ? await officialChat(provider, upBody, headers, (sub, init) => upstreamFetch(provider, openaiUrl(provider.baseUrl, sub), init, signal), signal)
      : await upstreamFetch(provider, url, { method: 'POST', headers, body: JSON.stringify(upBody) }, signal);
  } catch (e) {
    if (e?.aborted) throw e;
    return { ok: false, status: e?.status || 502, message: String(e?.message || e) };
  }
  if (!up.ok) {
    const text = await up.text().catch(() => '');
    const mapped = upstreamError(provider, url, up.status, text, target.id);
    if (mapped) return { ok: false, status: mapped.status, message: mapped.message };
    return { ok: false, status: up.status, message: `上游返回 ${up.status}：${vendorText(text).msg || '（空）'}` };
  }
  const events = kind === 'anthropic' ? anthropicEvents(up)
    : translatedEvents(up, kind === 'gemini' ? new GeminiStream(target.id) : new OpenAIStream(target.id));
  return { ok: true, events, model: target, effort, kind };
}
