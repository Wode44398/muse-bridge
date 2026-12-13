// 模型中心 › 搜索资源的各家真实搜索后端实现。
// 支持 16 种来源：
//   专用 API：tavily / bocha / exa / brave / serper / searxng / ddg / custom
//   模型厂商：vertex / zhipu / mimo / kimi / qwen / gemini / deepseek / openai
// 遵循每个搜索源的 useProxy 开关（直连走独立 Agent，出海走全局代理 dispatcher），绝不在报错中回显 API Key。

import { Agent } from 'undici';
import { KEEPALIVE, withWarm } from '../../upstream-conn.mjs';
import { scrubKey, netText } from '../pool.mjs';
import { vertexAccessToken, vertexProject, vertexLocation, vertexHost } from '../vertex.mjs';

const DIRECT = withWarm(new Agent({ ...KEEPALIVE, connect: { timeout: 15_000 } }));
const DDG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEARCH_SYSTEM = 'Search the web for the user query and provide a concise, factual answer in the same language as the query with up-to-date details.';

let fetchImpl = null;
/** 单测替换 fetch 用。 */
export function _setSearchFetchForTests(fn) { fetchImpl = typeof fn === 'function' ? fn : null; }

function doFetch(url, init, { useProxy = true } = {}) {
  const fn = fetchImpl || globalThis.fetch;
  const opts = { ...init };
  if (!useProxy && !fetchImpl) opts.dispatcher = DIRECT;
  return fn(url, opts);
}

function combinedSignal(signal, timeoutMs) {
  const ts = AbortSignal.timeout(Math.max(1500, timeoutMs));
  return signal ? AbortSignal.any([signal, ts]) : ts;
}

function clip(text, maxChars) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!maxChars || s.length <= maxChars) return s;
  return s.slice(0, Math.max(40, maxChars - 1)) + '…';
}

function pushHit(hits, seen, maxResults, maxChars, { url, title, snippet, age }) {
  const u = String(url ?? '').trim();
  if (!u || seen.has(u) || hits.length >= maxResults) return;
  seen.add(u);
  const h = {
    title: clip(title || u, 180) || u,
    url: u,
    snippet: clip(snippet || '', maxChars),
  };
  if (age) h.age = String(age).slice(0, 40);
  hits.push(h);
}

function fail(status, error, { retryable = false, coolMs = 0, coolWhy = '' } = {}) {
  return { ok: false, status: status || 0, error: String(error || '请求失败').slice(0, 260), retryable, coolMs, coolWhy };
}

async function reqJson(url, { method = 'POST', headers = {}, body, timeoutMs, signal, useProxy, key = '' }) {
  let res;
  try {
    res = await doFetch(url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      signal: combinedSignal(signal, timeoutMs),
    }, { useProxy });
  } catch (e) {
    if (signal?.aborted) return fail(499, '已取消', { retryable: false });
    const isTimeout = e?.name === 'TimeoutError' || /timeout/i.test(String(e?.message || ''));
    return fail(isTimeout ? 504 : 0, isTimeout ? '请求超时' : netText(e, key), { retryable: true });
  }
  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    const clean = scrubKey(raw, key).replace(/\s+/g, ' ').slice(0, 200);
    const coolMs = res.status === 401 || res.status === 403 ? 15 * 60_000 : res.status === 402 ? 60 * 60_000 : res.status === 429 ? 60_000 : 0;
    const coolWhy = res.status === 401 ? 'Key 无效' : res.status === 403 ? '被拒绝' : res.status === 402 ? '余额不足' : res.status === 429 ? '触发限流' : '';
    return fail(res.status, `HTTP ${res.status}${clean ? ': ' + clean : ''}`, { retryable: res.status === 429 || res.status >= 500, coolMs, coolWhy });
  }
  try {
    return { ok: true, status: res.status, data: JSON.parse(raw) };
  } catch {
    return fail(502, '响应不是合法 JSON', { retryable: true });
  }
}

// —— HTML 实体解码（DuckDuckGo） ——
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
const stripTags = (s) => decodeEntities(String(s || '').replace(/<[^>]*>/g, ''));
function ddgUrl(href) {
  const raw = href.startsWith('//') ? `https:${href}` : href;
  try { return new URL(raw).searchParams.get('uddg') || raw; } catch { return raw; }
}

/** 根据通用自定义 JSON 形状自动提取搜索命中列表。 */
function extractGenericHits(data, maxResults, maxChars) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.results) ? data.results
    : Array.isArray(data?.items) ? data.items
    : Array.isArray(data?.organic) ? data.organic
    : Array.isArray(data?.search_results) ? data.search_results
    : Array.isArray(data?.search_result) ? data.search_result
    : Array.isArray(data?.webPages?.value) ? data.webPages.value
    : Array.isArray(data?.data?.webPages?.value) ? data.data.webPages.value
    : Array.isArray(data?.data) ? data.data
    : [];
  const hits = [];
  const seen = new Set();
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    pushHit(hits, seen, maxResults, maxChars, {
      url: x.url || x.link || x.uri || x.href,
      title: x.title || x.name || x.media,
      snippet: x.snippet || x.summary || x.content || x.description || x.text || '',
      age: x.age || x.date || x.publishedDate || x.publish_date || x.dateLastCrawled || '',
    });
  }
  const answer = typeof data?.answer === 'string' ? data.answer.trim()
    : typeof data?.summary === 'string' ? data.summary.trim() : '';
  return { hits, answer };
}

/**
 * 执行单次指定搜索源调用（不含外层多源 fallback，支持单源内的 Key 池已由调用方拆开传入）。
 * @returns {Promise<{ ok: true, hits: Array, answer?: string, detail?: string } | { ok: false, status: number, error: string, retryable?: boolean, coolMs?: number, coolWhy?: string }>}
 */
export async function executeBackend({ kind, query, key, baseUrl, hubBaseUrl, mode, authStyle, headers = [], useProxy = true, location = 'global', lang = 'zh', maxResults = 6, maxChars = 600, timeoutMs = 15_000, signal }) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const extraHeaders = {};
  for (const h of headers || []) if (h?.name && h?.value) extraHeaders[h.name] = h.value;

  // 1. Tavily
  if (kind === 'tavily') {
    if (!key) return fail(401, '缺少 Tavily API Key');
    const url = cleanBase || 'https://api.tavily.com/search';
    const r = await reqJson(url, {
      headers: { ...extraHeaders },
      body: {
        api_key: key,
        query,
        search_depth: mode === 'advanced' ? 'advanced' : 'basic',
        max_results: maxResults,
        include_answer: true,
      },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    for (const x of r.data?.results || []) {
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: x?.content, age: x?.published_date });
    }
    const answer = typeof r.data?.answer === 'string' ? r.data.answer.trim() : '';
    if (!hits.length && !answer) return fail(200, '未返回任何结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: mode || 'basic' };
  }

  // 2. Bocha (博查)
  if (kind === 'bocha') {
    if (!key) return fail(401, '缺少博查 API Key');
    const url = cleanBase || 'https://api.bochaai.com/v1/web-search';
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: { query, count: maxResults, summary: mode !== 'raw' },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const code = r.data?.code;
    if (code && code !== 200) return fail(400, r.data?.msg || r.data?.message || `博查返回错误码 ${code}`);
    const pages = r.data?.data?.webPages?.value || r.data?.webPages?.value || [];
    const hits = [], seen = new Set();
    for (const x of pages) {
      pushHit(hits, seen, maxResults, maxChars, {
        url: x?.url, title: x?.name || x?.title, snippet: x?.summary || x?.snippet || '', age: x?.datePublished || x?.dateLastCrawled,
      });
    }
    if (!hits.length) return fail(200, '未返回任何结果', { retryable: true });
    return { ok: true, hits, detail: mode || 'summary' };
  }

  // 3. Exa
  if (kind === 'exa') {
    if (!key) return fail(401, '缺少 Exa API Key');
    const url = cleanBase || 'https://api.exa.ai/search';
    const r = await reqJson(url, {
      headers: { 'x-api-key': key, ...extraHeaders },
      body: {
        query,
        type: ['auto', 'neural', 'keyword'].includes(mode) ? mode : 'auto',
        numResults: maxResults,
        contents: { text: { maxCharacters: Math.max(300, maxChars) } },
      },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    for (const x of r.data?.results || []) {
      const snip = x?.text || (Array.isArray(x?.highlights) ? x.highlights.join(' ') : '') || x?.summary || '';
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: snip, age: x?.publishedDate });
    }
    if (!hits.length) return fail(200, '未返回任何结果', { retryable: true });
    return { ok: true, hits, detail: mode || 'auto' };
  }

  // 4. Brave Search
  if (kind === 'brave') {
    if (!key) return fail(401, '缺少 Brave Search API Key');
    const base = cleanBase || 'https://api.search.brave.com/res/v1/web/search';
    const u = new URL(base);
    u.searchParams.set('q', query);
    u.searchParams.set('count', String(Math.min(20, maxResults)));
    const r = await reqJson(u.toString(), {
      method: 'GET',
      headers: { accept: 'application/json', 'x-subscription-token': key, ...extraHeaders },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    for (const x of r.data?.web?.results || []) {
      const extra = Array.isArray(x?.extra_snippets) ? x.extra_snippets.join(' ') : '';
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: x?.description || extra, age: x?.age || x?.page_age });
    }
    if (!hits.length) return fail(200, '未返回任何结果', { retryable: true });
    return { ok: true, hits };
  }

  // 5. Serper (Google)
  if (kind === 'serper') {
    if (!key) return fail(401, '缺少 Serper API Key');
    const url = mode === 'news'
      ? (cleanBase ? cleanBase.replace(/\/search$/, '/news') : 'https://google.serper.dev/news')
      : (cleanBase || 'https://google.serper.dev/search');
    const r = await reqJson(url, {
      headers: { 'x-api-key': key, ...extraHeaders },
      body: { q: query, num: maxResults, ...(lang === 'zh' ? { hl: 'zh-cn', gl: 'cn' } : { hl: 'en', gl: 'us' }) },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const list = mode === 'news' ? (r.data?.news || []) : (r.data?.organic || []);
    const hits = [], seen = new Set();
    for (const x of list) {
      pushHit(hits, seen, maxResults, maxChars, { url: x?.link || x?.url, title: x?.title, snippet: x?.snippet, age: x?.date });
    }
    const answer = r.data?.answerBox?.answer || r.data?.answerBox?.snippet || '';
    if (!hits.length && !answer) return fail(200, '未返回任何结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer: String(answer).trim() } : {}) };
  }

  // 6. SearXNG
  if (kind === 'searxng') {
    if (!cleanBase) return fail(400, '缺少 SearXNG 地址');
    const endpoint = /\/search$/i.test(cleanBase) ? cleanBase : `${cleanBase}/search`;
    const u = new URL(endpoint);
    u.searchParams.set('q', query);
    u.searchParams.set('format', 'json');
    if (lang === 'zh') u.searchParams.set('language', 'zh-CN');
    const hdrs = { accept: 'application/json', ...extraHeaders };
    if (key && authStyle === 'bearer') hdrs.authorization = `Bearer ${key}`;
    else if (key && authStyle === 'x-api-key') hdrs['x-api-key'] = key;
    const r = await reqJson(u.toString(), { method: 'GET', headers: hdrs, timeoutMs, signal, useProxy, key });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    for (const x of r.data?.results || []) {
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: x?.content || x?.snippet, age: x?.publishedDate });
    }
    if (!hits.length) return fail(200, 'SearXNG 未返回任何结果', { retryable: true });
    return { ok: true, hits };
  }

  // 7. DuckDuckGo HTML
  if (kind === 'ddg') {
    let res;
    try {
      res = await doFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        headers: { 'user-agent': DDG_UA, accept: 'text/html' },
        signal: combinedSignal(signal, Math.min(timeoutMs, 10_000)),
      }, { useProxy });
    } catch (e) {
      if (signal?.aborted) return fail(499, '已取消');
      return fail(0, netText(e, ''), { retryable: true });
    }
    if (!res.ok) return fail(res.status, `HTTP ${res.status}`, { retryable: res.status === 429 || res.status >= 500, coolMs: res.status === 429 ? 60_000 : 0, coolWhy: res.status === 429 ? '限流' : '' });
    const html = await res.text();
    const links = [...html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs)];
    const snips = [...html.matchAll(/class="result__snippet"[^>]*>(.*?)<\/a>/gs)].map((m) => stripTags(m[1]));
    const hits = [], seen = new Set();
    for (let i = 0; i < links.length && hits.length < maxResults; i++) {
      pushHit(hits, seen, maxResults, maxChars, { url: ddgUrl(links[i][1]), title: stripTags(links[i][2]), snippet: snips[i] || '' });
    }
    if (!hits.length) return fail(200, '未解析到结果（可能触发限流或验证码）', { retryable: true, coolMs: 60_000, coolWhy: '触发限流' });
    return { ok: true, hits };
  }

  // 8. Custom HTTP JSON
  if (kind === 'custom') {
    if (!cleanBase) return fail(400, '缺少自定义搜索地址');
    const hdrs = { accept: 'application/json', ...extraHeaders };
    if (key && authStyle === 'bearer') hdrs.authorization = `Bearer ${key}`;
    else if (key && authStyle === 'x-api-key') hdrs['x-api-key'] = key;
    const isGet = mode === 'get' || cleanBase.includes('{query}');
    const targetUrl = isGet
      ? (cleanBase.includes('{query}') ? cleanBase.replace(/\{query\}/g, encodeURIComponent(query)) : `${cleanBase}${cleanBase.includes('?') ? '&' : '?'}q=${encodeURIComponent(query)}&limit=${maxResults}`)
      : cleanBase;
    const r = await reqJson(targetUrl, {
      method: isGet ? 'GET' : 'POST',
      headers: hdrs,
      ...(isGet ? {} : { body: { query, q: query, max_results: maxResults, count: maxResults, lang } }),
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const { hits, answer } = extractGenericHits(r.data, maxResults, maxChars);
    if (!hits.length && !answer) return fail(200, '未从 JSON 中识别到结果列表', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}) };
  }

  // 9. Zhipu (智谱独立 web_search 接口)
  if (kind === 'zhipu') {
    if (!key) return fail(401, '缺少智谱 API Key');
    // 若复用的是对话地址（如 …/api/paas/v4 或 …/api/coding/paas/v4），规范到 web_search 端点
    let url = 'https://open.bigmodel.cn/api/paas/v4/web_search';
    if (cleanBase) {
      if (/\/web_search$/i.test(cleanBase)) url = cleanBase;
      else if (/bigmodel\.cn|z\.ai/i.test(cleanBase)) url = `${new URL(cleanBase).origin}/api/paas/v4/web_search`;
      else url = `${cleanBase}/web_search`;
    }
    const engine = ['search_std', 'search_pro', 'search_pro_sogou', 'search_pro_quark'].includes(mode) ? mode : 'search_std';
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: { search_engine: engine, search_query: query, count: Math.min(20, maxResults) },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) {
      if (/\b1113\b|余额不足|无可用资源包/.test(r.error)) {
        return fail(402, '智谱余额不足（code 1113）', { retryable: false, coolMs: 30 * 60_000, coolWhy: '余额不足' });
      }
      return r;
    }
    const errCode = r.data?.error?.code;
    if (errCode) {
      const msg = r.data?.error?.message || `error ${errCode}`;
      const billing = String(errCode) === '1113' || /余额不足|资源包/.test(msg);
      return fail(billing ? 402 : 400, `智谱错误 (${errCode}): ${msg}`, { retryable: false, coolMs: billing ? 30 * 60_000 : 0, coolWhy: billing ? '余额不足' : '' });
    }
    const hits = [], seen = new Set();
    for (const x of r.data?.search_result || []) {
      const prefix = x?.media ? `${x.media}${x?.publish_date ? ' · ' + x.publish_date : ''} — ` : '';
      pushHit(hits, seen, maxResults, maxChars, { url: x?.link || x?.url, title: x?.title, snippet: `${prefix}${x?.content || ''}`, age: x?.publish_date });
    }
    if (!hits.length) return fail(200, '智谱未返回结果', { retryable: true });
    return { ok: true, hits, detail: engine };
  }

  // 10. Xiaomi MiMo
  if (kind === 'mimo') {
    if (!key) return fail(401, '缺少小米 MiMo API Key');
    if (key.startsWith('tp-')) {
      return fail(400, 'Token Plan (tp-) Key 不支持联网搜索插件，请在搜索源里单独配置按量付费 Key', { retryable: false, coolMs: 30 * 60_000, coolWhy: 'Token Plan 不支持' });
    }
    const base = /xiaomimimo\.com/i.test(cleanBase) ? cleanBase.replace(/\/chat\/completions$/i, '') : 'https://api.xiaomimimo.com/v1';
    const url = /\/v\d+$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
    const model = mode || 'mimo-v2.6-flash';
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: {
        model,
        messages: [{ role: 'system', content: SEARCH_SYSTEM }, { role: 'user', content: query }],
        max_completion_tokens: 1024,
        tools: [{ type: 'web_search', force_search: true, max_keyword: 3, limit: maxResults }],
        tool_choice: 'auto',
      },
      timeoutMs: Math.max(timeoutMs, 20_000), signal, useProxy, key,
    });
    if (!r.ok) {
      if (/webSearchEnabled is false/i.test(r.error)) {
        return fail(400, 'MiMo 控制台尚未开通联网搜索插件', { retryable: false, coolMs: 30 * 60_000, coolWhy: '未开通插件' });
      }
      return r;
    }
    const msg = r.data?.choices?.[0]?.message || {};
    const answer = String(msg.content || '').trim();
    const hits = [], seen = new Set();
    for (const a of msg.annotations || []) {
      const c = a?.url_citation || a;
      pushHit(hits, seen, maxResults, maxChars, { url: c?.url, title: c?.title, snippet: c?.summary || c?.site_name || '' });
    }
    if (!hits.length && !answer) return fail(200, 'MiMo 未返回结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: model };
  }

  // 11. Kimi for Coding
  if (kind === 'kimi') {
    if (!key) return fail(401, '缺少 Kimi API Key');
    let url = 'https://api.kimi.com/coding/v1/search';
    const srcBase = cleanBase || String(hubBaseUrl || '').replace(/\/+$/, '');
    if (/api\.kimi\.com\/coding/i.test(srcBase)) {
      url = /\/search$/i.test(srcBase) ? srcBase : `${srcBase.replace(/\/v1$/i, '')}/v1/search`;
    }
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: { text_query: query, limit: maxResults, enable_page_crawling: false, timeout_seconds: Math.min(20, Math.max(5, Math.floor(timeoutMs / 1000))) },
      timeoutMs, signal, useProxy, key,
    });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    for (const x of r.data?.search_results || []) {
      const when = x?.date ? `${x.date} · ` : '';
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: `${when}${x?.snippet || ''}`, age: x?.date });
    }
    if (!hits.length) return fail(200, 'Kimi 未返回结果', { retryable: true });
    return { ok: true, hits };
  }

  // 12. Qwen DashScope
  if (kind === 'qwen') {
    if (!key) return fail(401, '缺少通义 DashScope API Key');
    let origin = 'https://dashscope.aliyuncs.com';
    try { if (cleanBase && /dashscope/i.test(cleanBase)) origin = new URL(cleanBase).origin; } catch {}
    const url = `${origin}/api/v1/services/aigc/text-generation/generation`;
    const strategy = mode === 'max' ? 'max' : 'turbo';
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: {
        model: 'qwen-plus',
        input: { messages: [{ role: 'system', content: SEARCH_SYSTEM }, { role: 'user', content: query }] },
        parameters: {
          result_format: 'message',
          enable_search: true,
          search_options: { forced_search: true, enable_source: true, search_strategy: strategy },
        },
      },
      timeoutMs: Math.max(timeoutMs, 20_000), signal, useProxy, key,
    });
    if (!r.ok) return r;
    const out = r.data?.output || {};
    const answer = String(out?.choices?.[0]?.message?.content || '').trim();
    const hits = [], seen = new Set();
    for (const x of out?.search_info?.search_results || []) {
      pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: x?.site_name || '' });
    }
    if (!hits.length && !answer) return fail(200, '通义未返回结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: strategy };
  }

  // 13 & 14. Vertex AI / Gemini API (Google Search Grounding)
  if (kind === 'vertex' || kind === 'gemini') {
    const model = mode || (kind === 'vertex' ? 'gemini-3.5-flash' : 'gemini-2.5-flash');
    let url, hdrs;
    if (kind === 'vertex') {
      const proj = vertexProject();
      if (!proj) return fail(400, '尚未配置 Vertex 项目与凭据');
      let token;
      try { token = await vertexAccessToken(); } catch (e) { return fail(401, e?.message || '拿不到 Vertex 访问令牌'); }
      const loc = location || vertexLocation() || 'global';
      url = `${vertexHost(loc)}/v1/projects/${encodeURIComponent(proj)}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
      hdrs = { authorization: `Bearer ${token}` };
    } else {
      if (!key) return fail(401, '缺少 Gemini API Key');
      const base = cleanBase || 'https://generativelanguage.googleapis.com/v1beta';
      const root = /\/v1beta$/i.test(base) ? base : `${base}/v1beta`;
      url = `${root}/models/${encodeURIComponent(model)}:generateContent`;
      hdrs = { 'x-goog-api-key': key, ...extraHeaders };
    }
    const r = await reqJson(url, {
      headers: hdrs,
      body: {
        systemInstruction: { parts: [{ text: SEARCH_SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: query }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: { maxOutputTokens: 1024 },
      },
      timeoutMs: Math.max(timeoutMs, 20_000), signal, useProxy, key,
    });
    if (!r.ok) return r;
    const cand = r.data?.candidates?.[0] || {};
    const answer = (cand?.content?.parts || []).filter((p) => p && !p.thought && typeof p.text === 'string').map((p) => p.text).join('').trim();
    const hits = [], seen = new Set();
    for (const c of cand?.groundingMetadata?.groundingChunks || []) {
      const w = c?.web;
      if (w?.uri) pushHit(hits, seen, maxResults, maxChars, { url: w.uri, title: w.title || w.uri, snippet: '' });
    }
    if (!hits.length && !answer) return fail(200, 'Google Grounding 未返回结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: model };
  }

  // 15. DeepSeek Anthropic web_search
  if (kind === 'deepseek') {
    if (!key) return fail(401, '缺少 DeepSeek API Key');
    let url = 'https://api.deepseek.com/anthropic/v1/messages';
    try { if (cleanBase) url = /\/messages$/i.test(cleanBase) ? cleanBase : `${new URL(cleanBase).origin}/anthropic/v1/messages`; } catch {}
    const model = mode || 'deepseek-chat';
    const r = await reqJson(url, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', ...extraHeaders },
      body: {
        model,
        max_tokens: 1024,
        system: SEARCH_SYSTEM,
        messages: [{ role: 'user', content: query }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }],
      },
      timeoutMs: Math.max(timeoutMs, 20_000), signal, useProxy, key,
    });
    if (!r.ok) return r;
    const blocks = r.data?.content || [];
    const hits = [], seen = new Set();
    let lastSearch = -1;
    blocks.forEach((b, i) => {
      if (b?.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        lastSearch = i;
        for (const x of b.content) pushHit(hits, seen, maxResults, maxChars, { url: x?.url, title: x?.title, snippet: x?.page_age ? `(${x.page_age})` : '', age: x?.page_age });
      }
    });
    const answer = blocks.slice(lastSearch + 1).filter((b) => b?.type === 'text').map((b) => b.text).join('').trim();
    if (!hits.length && !answer) return fail(200, 'DeepSeek 未返回结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: model };
  }

  // 16. OpenAI Responses web_search
  if (kind === 'openai') {
    if (!key) return fail(401, '缺少 OpenAI API Key');
    const base = cleanBase || 'https://api.openai.com/v1';
    const url = /\/responses$/i.test(base) ? base : `${base}/responses`;
    const size = ['low', 'medium', 'high'].includes(mode) ? mode : 'medium';
    const r = await reqJson(url, {
      headers: { authorization: `Bearer ${key}`, ...extraHeaders },
      body: {
        model: 'gpt-4o-mini',
        input: query,
        tools: [{ type: 'web_search', search_context_size: size }],
      },
      timeoutMs: Math.max(timeoutMs, 20_000), signal, useProxy, key,
    });
    if (!r.ok) return r;
    const hits = [], seen = new Set();
    const texts = [];
    for (const item of r.data?.output || []) {
      if (item?.type !== 'message') continue;
      for (const c of item.content || []) {
        if (typeof c?.text === 'string' && c.text) texts.push(c.text);
        for (const a of c?.annotations || []) {
          if (a?.type === 'url_citation' && a.url) {
            pushHit(hits, seen, maxResults, maxChars, { url: a.url, title: a.title || a.url, snippet: '' });
          }
        }
      }
    }
    const answer = texts.join('\n').trim() || String(r.data?.output_text || '').trim();
    if (!hits.length && !answer) return fail(200, 'OpenAI 未返回结果', { retryable: true });
    return { ok: true, hits, ...(answer ? { answer } : {}), detail: size };
  }

  return fail(400, `未实现的搜索后端类型：${kind}`);
}
