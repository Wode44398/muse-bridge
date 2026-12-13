// Codex Responses 代理内搜索循环（模型中心 › 搜索资源 › Codex「代理内循环伪装原生搜索」模式）：
// 非原生模型（Chat Completions / Anthropic Messages 翻译层）不支持 Responses 托管的 web_search 工具。
// 在此模式下，如果 Codex 的请求带了 web_search* 托管工具，我们向翻译后的工具表注入一个内部函数
// _bridge_web_search(query)，拦截模型发出的该工具调用，调用统一搜索引擎并把结果回喂上游（最多 3 轮），
// 最终再把带搜索依据的回答输出给 Codex。

import { applyParams, toOpenAI, openAIReasoning } from '../../claude-providers-transform.mjs';
import { unifiedSearch, formatSearchText } from '../search/index.mjs';

export const PROXY_SEARCH_TOOL = '_bridge_web_search';
const MAX_LOOPS = 3;

export function hasHostedWebSearch(tools) {
  return Array.isArray(tools) && tools.some((t) => t && typeof t.type === 'string' && /^web_search/.test(t.type));
}

export function injectProxySearchTool(aBody) {
  const existing = Array.isArray(aBody.tools) ? aBody.tools : [];
  if (existing.some((t) => t?.name === PROXY_SEARCH_TOOL)) return aBody;
  return {
    ...aBody,
    tools: [
      ...existing,
      {
        name: PROXY_SEARCH_TOOL,
        description: 'Search the live web for current facts, documentation, news, and URLs.',
        input_schema: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search query string.' } },
          required: ['query'],
        },
      },
    ],
  };
}

function extractToolCallsAnthropic(json) {
  const blocks = Array.isArray(json?.content) ? json.content : [];
  return blocks.filter((b) => b && b.type === 'tool_use' && b.name === PROXY_SEARCH_TOOL);
}

function extractToolCallsOpenAI(json) {
  const calls = json?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls)) return [];
  return calls.filter((c) => c?.function?.name === PROXY_SEARCH_TOOL);
}

/**
 * 同步跑最多 MAX_LOOPS 轮内部搜索：若上游调用了 _bridge_web_search，则执行统一搜索并继续对话；
 * 直到上游不再调内部搜索（输出正文或调用真实 Codex 工具），返回最后一轮的 JSON 应答供 ResponsesBuilder 输出。
 */
export async function runCodexProxySearchLoop({
  aBody, provider, protocol, service, upstream, effort, signal, route, callerKind = 'admin',
}) {
  let messages = Array.isArray(aBody.messages) ? [...aBody.messages] : [];
  const baseBody = injectProxySearchTool(aBody);
  const upRest = protocol === 'anthropic' ? '/v1/messages' : '/chat/completions';
  const upHeaders = protocol === 'anthropic'
    ? { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json' };

  let lastJson = null;
  for (let round = 0; round <= MAX_LOOPS; round++) {
    const curBody = { ...baseBody, messages, stream: false };
    const applied = applyParams(curBody, provider, provider.models[0], effort);
    let upBody;
    if (protocol === 'anthropic') {
      upBody = { ...applied.body, stream: false };
    } else {
      const extraOai = applied.body.openai && typeof applied.body.openai === 'object' ? applied.body.openai : null;
      upBody = openAIReasoning(toOpenAI({ ...applied.body, stream: false }, provider, applied.model), applied.model, applied.effort);
      if (extraOai) Object.assign(upBody, extraOai);
      upBody.stream = false;
    }

    const up = await upstream({
      service,
      proto: service.kind === 'vertex' || service.kind === 'plugin' ? 'openai' : service.kind,
      rest: upRest, search: '', method: 'POST', headers: upHeaders,
      body: Buffer.from(JSON.stringify(upBody)), signal, agent: 'codex',
    });
    if (!(up instanceof Response)) return { ok: false, raw: up };
    if (!up.ok) return { ok: false, raw: up };
    const text = await up.text();
    let j;
    try { j = JSON.parse(text); } catch { return { ok: false, error: '上游返回的不是合法 JSON' }; }
    lastJson = j;

    if (round === MAX_LOOPS) break;

    if (protocol === 'anthropic') {
      const calls = extractToolCallsAnthropic(j);
      if (!calls.length) break;
      const results = [];
      for (const c of calls) {
        const q = String(c.input?.query || '').trim();
        const sr = await unifiedSearch(q, { agent: 'codex', route, callerKind, signal });
        results.push({ type: 'tool_result', tool_use_id: c.id, content: formatSearchText(sr) });
      }
      messages.push({ role: 'assistant', content: j.content });
      messages.push({ role: 'user', content: results });
    } else {
      const calls = extractToolCallsOpenAI(j);
      if (!calls.length) break;
      const assistantBlocks = [];
      const msg = j?.choices?.[0]?.message || {};
      if (msg.content) assistantBlocks.push({ type: 'text', text: String(msg.content) });
      const results = [];
      for (const c of calls) {
        let input = {};
        try { input = JSON.parse(c.function?.arguments || '{}'); } catch {}
        const id = c.id || ('call_s_' + Math.random().toString(36).slice(2, 8));
        assistantBlocks.push({ type: 'tool_use', id, name: PROXY_SEARCH_TOOL, input });
        const sr = await unifiedSearch(String(input.query || '').trim(), { agent: 'codex', route, callerKind, signal });
        results.push({ type: 'tool_result', tool_use_id: id, content: formatSearchText(sr) });
      }
      messages.push({ role: 'assistant', content: assistantBlocks });
      messages.push({ role: 'user', content: results });
    }
  }
  return { ok: true, json: lastJson };
}
