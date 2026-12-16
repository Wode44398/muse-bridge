// 模型中心 › 搜索资源的统一路由、缓存、故障转移、网页补抓与 Claude/MCP 协议合成。

import {
  searchOverview, resolveSourceExecution, noteSourceResult, callerCanUseSearch, getSearchConfig,
} from './store.mjs';
import { executeBackend } from './backends.mjs';

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
export function detectQueryLang(query) {
  return CJK_RE.test(String(query || '')) ? 'zh' : 'en';
}

// —— TTL 内存缓存 ——
const CACHE_MAX = 128;
const cache = new Map();
function cacheGet(key, ttlMin) {
  if (!ttlMin || ttlMin <= 0) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttlMin * 60_000) { cache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value, ttlMin) {
  if (!ttlMin || ttlMin <= 0) return;
  if (cache.size >= CACHE_MAX) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
  cache.set(key, { at: Date.now(), value });
}
export function clearSearchCache() { cache.clear(); }

// —— 语言路由与主链排序 ——
function langRank(pref, lang) {
  if (lang === 'zh') {
    if (pref === 'zhOnly' || pref === 'zh') return 0;
    if (pref === 'all') return 1;
    return 2;
  }
  if (pref === 'enOnly' || pref === 'en') return 0;
  if (pref === 'all') return 1;
  return 2;
}

/**
 * 计算一次搜索的实际尝试链 + 跳过原因。
 * 保留用户在同语言优先级档内的拖拽顺序；冷却中的排到可用源之后（全在冷却时仍硬试）。
 */
export function planSearchChain({ lang = 'zh', route = 'global', preferredKind = '' } = {}) {
  const ov = searchOverview();
  const eligible = [];
  const skipped = [];

  for (let i = 0; i < ov.sources.length; i++) {
    const s = ov.sources[i];
    if (!s.enabled) { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: '已停用' }); continue; }
    if (s.health === 'hub_off') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: '模型中心已停用原服务' }); continue; }
    if (s.health === 'hub_missing') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: '原服务已删除' }); continue; }
    if (s.health === 'no_key') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: s.healthNote || '缺少 Key' }); continue; }
    if (s.health === 'tp_key') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: 'Token Plan Key 不支持搜索' }); continue; }
    if (lang === 'zh' && s.lang === 'enOnly') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: '仅限英文查询' }); continue; }
    if (lang === 'en' && s.lang === 'zhOnly') { skipped.push({ id: s.id, name: s.name, kind: s.kind, reason: '仅限中文查询' }); continue; }
    const cooling = s.health === 'cooldown';
    eligible.push({
      s,
      index: i,
      pinScore: (route && route !== 'global' && s.id === route) ? 0
        : (preferredKind && s.kind === preferredKind) ? 1 : 2,
      coolScore: cooling ? 1 : 0,
      langScore: langRank(s.lang, lang),
    });
  }

  eligible.sort((a, b) => (
    (a.coolScore - b.coolScore)
    || (a.pinScore - b.pinScore)
    || (a.langScore - b.langScore)
    || (a.index - b.index)
  ));

  return { chain: eligible.map((x) => x.s), skipped, budget: ov.budget, agents: ov.agents };
}

// —— 摘要过短时轻量补抓（严格拦截内网与回环地址，防止 SSRF） ——
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h) || h.startsWith('::ffff:')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return /^\d+$/.test(h) || /^0x/i.test(h);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

async function enrichShortSnippets(hits, { maxChars, budgetLeftMs, signal }) {
  if (!hits.length || budgetLeftMs < 3500) return hits;
  const targets = hits.filter((h) => (!h.snippet || h.snippet.length < 80) && /^https?:\/\//i.test(h.url)).slice(0, 2);
  if (!targets.length) return hits;
  await Promise.all(targets.map(async (h) => {
    try {
      const u = new URL(h.url);
      if (isPrivateHost(u.hostname)) return;
      const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(Math.min(4000, budgetLeftMs - 500))]) : AbortSignal.timeout(Math.min(4000, budgetLeftMs - 500));
      const res = await fetch(u.toString(), { headers: { 'user-agent': 'Mozilla/5.0 BridgeSearch/1.0', accept: 'text/html,text/plain' }, redirect: 'follow', signal: sig });
      if (!res.ok) return;
      const ct = res.headers.get('content-type') || '';
      if (!/text\/(html|plain)/i.test(ct)) return;
      const html = (await res.text()).slice(0, 120_000);
      const cleaned = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned.length > h.snippet.length) {
        h.snippet = cleaned.length > maxChars ? cleaned.slice(0, maxChars - 1) + '…' : cleaned;
      }
    } catch {}
  }));
  return hits;
}

/**
 * 统一搜索主入口：供 Claude / Codex / Antigravity / dimensio / 试搜面板共用。
 */
export async function unifiedSearch(rawQuery, {
  agent = '',
  route = '',
  preferredKind = '',
  lang: forcedLang = '',
  maxResults: optMaxResults,
  maxChars: optMaxChars,
  timeoutSec: optTimeoutSec,
  bypassCache = false,
  callerKind = 'admin',
  signal = null,
  simulateFailIds = null,
} = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return { ok: false, error: '搜索词不能为空', hits: [], trace: [] };
  if (!callerCanUseSearch(callerKind)) {
    return { ok: false, error: '管理员未向成员共享统一搜索资源', hits: [], trace: [] };
  }

  const cfg = getSearchConfig();
  const budget = cfg.budget;
  const maxResults = Math.max(1, Math.min(15, Number(optMaxResults) || budget.maxResults || 6));
  const maxChars = Math.max(120, Math.min(2000, Number(optMaxChars) || budget.maxChars || 600));
  const timeoutMs = Math.max(4000, (Number(optTimeoutSec) || budget.timeoutSec || 25) * 1000);
  const effRoute = route || (agent && cfg.agents[agent]?.route) || 'global';
  const lang = forcedLang === 'zh' || forcedLang === 'en' ? forcedLang : detectQueryLang(query);

  const failSet = new Set(Array.isArray(simulateFailIds) ? simulateFailIds.map(String) : []);
  const cacheKey = `${lang}|${effRoute}|${preferredKind}|${maxResults}|${maxChars}|${query.toLowerCase()}`;
  if (!bypassCache && !failSet.size) {
    const hit = cacheGet(cacheKey, budget.cacheMin);
    if (hit) {
      return { ...hit, cached: true, ms: 0, trace: [{ sourceId: hit.sourceId, name: hit.sourceName, kind: hit.kind, status: 'cached', ms: 0, hits: hit.hits.length }] };
    }
  }

  const { chain, skipped } = planSearchChain({ lang, route: effRoute, preferredKind });
  const trace = skipped.map((s) => ({ sourceId: s.id, name: s.name, kind: s.kind, status: 'skipped', reason: s.reason }));

  if (!chain.length) {
    return {
      ok: false, query, lang, cached: false, hits: [], trace,
      error: '当前没有可用的搜索源（请检查搜索源启停、API Key 或语言限制）',
    };
  }

  const tStart = Date.now();
  const deadline = tStart + timeoutMs;
  let lastError = '所有搜索源均失败';

  for (const item of chain) {
    const left = deadline - Date.now();
    if (left < 1200) {
      trace.push({ sourceId: item.id, name: item.name, kind: item.kind, status: 'skipped', reason: '已达总超时预算' });
      break;
    }
    if (failSet.has(item.id)) {
      trace.push({ sourceId: item.id, name: item.name, kind: item.kind, status: 'failed', ms: 0, error: '已注入模拟故障' });
      continue;
    }

    const exec = resolveSourceExecution(item.id);
    if (!exec) continue;

    // 源内多 Key 轮换（免 Key / Vertex 时 keys 为单占位或空）
    const attempts = exec.vertex ? [{ id: 'vertex', key: '', baseUrl: '' }] : (exec.keys.length ? exec.keys : [{ id: 'empty', key: '', baseUrl: '' }]);
    let sourceDone = false;
    let sourceErr = '';
    const t0 = Date.now();

    for (const entry of attempts) {
      const attemptLeft = deadline - Date.now();
      if (attemptLeft < 1000) break;
      const r = await executeBackend({
        kind: exec.source.kind,
        query,
        key: entry.key,
        baseUrl: entry.baseUrl || exec.baseUrl,
        hubBaseUrl: exec.hubBaseUrl,
        mode: exec.source.mode,
        authStyle: exec.authStyle,
        headers: exec.headers,
        useProxy: exec.useProxy,
        location: exec.location,
        lang,
        maxResults,
        maxChars,
        timeoutMs: Math.min(attemptLeft, 20_000),
        signal,
      });
      const ms = Date.now() - t0;
      if (r.ok) {
        let hits = r.hits || [];
        if (budget.fetchMode === 'short' && !failSet.size) {
          hits = await enrichShortSnippets(hits, { maxChars, budgetLeftMs: deadline - Date.now(), signal });
        }
        noteSourceResult(item.id, { ok: true, ms, status: 200 });
        trace.push({ sourceId: item.id, name: item.name, kind: item.kind, status: 'ok', ms, hits: hits.length, detail: r.detail || '' });
        const result = {
          ok: true,
          query,
          lang,
          cached: false,
          sourceId: item.id,
          sourceName: item.name,
          kind: item.kind,
          detail: r.detail || '',
          hits,
          ...(r.answer ? { answer: r.answer } : {}),
          ms: Date.now() - tStart,
          trace,
        };
        if (!failSet.size) cacheSet(cacheKey, result, budget.cacheMin);
        return result;
      }
      sourceErr = r.error || '搜索失败';
      lastError = `${item.name}: ${sourceErr}`;
      if (r.status === 499 || signal?.aborted) {
        return { ok: false, query, lang, cached: false, hits: [], ms: Date.now() - tStart, trace, error: '搜索已取消' };
      }
      // 401/402/403/429 时若源内还有下一把 Key，继续试下一把 Key
      if (![401, 402, 403, 429].includes(r.status)) {
        noteSourceResult(item.id, { ok: false, ms, status: r.status, error: sourceErr, coolMs: r.coolMs, coolWhy: r.coolWhy });
        sourceDone = true;
        break;
      }
    }
    const ms = Date.now() - t0;
    if (!sourceDone) {
      noteSourceResult(item.id, { ok: false, ms, status: 0, error: sourceErr, coolMs: 60_000, coolWhy: 'Key 不可用或限流' });
    }
    trace.push({ sourceId: item.id, name: item.name, kind: item.kind, status: 'failed', ms, error: sourceErr });
  }

  return { ok: false, query, lang, cached: false, hits: [], ms: Date.now() - tStart, trace, error: lastError };
}

/** 单源实测连通与延迟（绕过缓存与语言限制，强制测这个源）。 */
export async function probeSearchSource(sourceId, { query = '' } = {}) {
  const exec = resolveSourceExecution(sourceId);
  if (!exec) throw Object.assign(new Error('没有这个搜索源'), { status: 404 });
  if (exec.view.health === 'hub_off') return { ok: false, sourceId, ms: 0, error: '模型中心已停用原服务，请先启用' };
  if (exec.view.health === 'hub_missing') return { ok: false, sourceId, ms: 0, error: '关联的模型中心服务已删除' };
  if (exec.view.health === 'no_key') return { ok: false, sourceId, ms: 0, error: exec.view.healthNote || '缺少 API Key' };
  if (exec.view.health === 'tp_key') return { ok: false, sourceId, ms: 0, error: exec.view.healthNote };

  const probeQuery = String(query || '').trim() || (exec.source.lang === 'en' || exec.source.lang === 'enOnly' ? 'Node.js LTS release' : '最新 Node.js LTS 版本');
  const lang = detectQueryLang(probeQuery);
  const attempts = exec.vertex ? [{ id: 'vertex', key: '', baseUrl: '' }] : (exec.keys.length ? exec.keys : [{ id: 'empty', key: '', baseUrl: '' }]);
  const t0 = Date.now();
  let last = null;
  for (const entry of attempts) {
    const r = await executeBackend({
      kind: exec.source.kind,
      query: probeQuery,
      key: entry.key,
      baseUrl: entry.baseUrl || exec.baseUrl,
      hubBaseUrl: exec.hubBaseUrl,
      mode: exec.source.mode,
      authStyle: exec.authStyle,
      headers: exec.headers,
      useProxy: exec.useProxy,
      location: exec.location,
      lang,
      maxResults: 3,
      maxChars: 240,
      timeoutMs: 18_000,
    });
    const ms = Date.now() - t0;
    if (r.ok) {
      noteSourceResult(sourceId, { ok: true, ms, status: 200 });
      return {
        ok: true,
        sourceId,
        ms,
        hitsCount: (r.hits || []).length,
        sample: (r.hits || []).slice(0, 3).map((h) => ({ title: h.title, url: h.url })),
        ...(r.answer ? { answer: r.answer.slice(0, 240) } : {}),
        detail: r.detail || '',
      };
    }
    last = { ms, r };
    if (![401, 402, 403, 429].includes(r.status)) break;
  }
  const ms = last?.ms ?? (Date.now() - t0);
  const err = last?.r?.error || '连通测试失败';
  noteSourceResult(sourceId, { ok: false, ms, status: last?.r?.status || 0, error: err, coolMs: last?.r?.coolMs || 0, coolWhy: last?.r?.coolWhy || '' });
  return { ok: false, sourceId, ms, status: last?.r?.status || 0, error: err };
}

/** 批量测速（受控并发 3，避免瞬间打爆代理或上游）。 */
export async function probeAllSearchSources() {
  const ov = searchOverview();
  const targets = ov.sources.filter((s) => s.enabled && !['hub_off', 'hub_missing', 'no_key', 'tp_key'].includes(s.health));
  const results = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const s = targets[cursor++];
      try { results.push(await probeSearchSource(s.id)); }
      catch (e) { results.push({ ok: false, sourceId: s.id, ms: 0, error: String(e?.message || e) }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, targets.length) }, worker));
  return { results, overview: searchOverview() };
}

/** 试搜 / 路由预演：dryRun=true 只推演不花钱，dryRun=false 真发请求（可注入模拟故障验证 failover）。 */
export async function simulateSearch({ query = '', agent = 'claude', dryRun = false, failIds = [] } = {}) {
  const q = String(query || '').trim() || '2026 Node.js LTS 最新版本';
  const lang = detectQueryLang(q);
  const cfg = getSearchConfig();
  const agentCfg = cfg.agents[agent] || cfg.agents.claude;
  const route = agentCfg?.route || 'global';
  if (dryRun) {
    const plan = planSearchChain({ lang, route });
    const failSet = new Set(Array.isArray(failIds) ? failIds.map(String) : []);
    let winner = null;
    const trace = [
      ...plan.chain.map((s) => {
        if (failSet.has(s.id)) return { sourceId: s.id, name: s.name, kind: s.kind, status: 'failed', error: '已注入模拟故障' };
        if (!winner) { winner = s; return { sourceId: s.id, name: s.name, kind: s.kind, status: 'planned' }; }
        return { sourceId: s.id, name: s.name, kind: s.kind, status: 'backup' };
      }),
      ...plan.skipped.map((s) => ({ sourceId: s.id, name: s.name, kind: s.kind, status: 'skipped', reason: s.reason })),
    ];
    return { ok: !!winner, dryRun: true, query: q, lang, agent, sourceId: winner?.id || '', sourceName: winner?.name || '', hits: [], trace, ...(winner ? {} : { error: '模拟故障后无可用搜索源' }) };
  }
  const res = await unifiedSearch(q, { agent, route, bypassCache: true, simulateFailIds: failIds });
  return { ...res, dryRun: false, agent };
}

// —— 结果格式化（给 MCP / Codex 动态工具 / dimensio / Claude 正文） ——
export function formatSearchText(res, { includeHeader = true } = {}) {
  if (!res?.ok) return `搜索失败：${res?.error || '未知错误'}`;
  const parts = [];
  if (includeHeader) {
    const tag = res.detail ? `${res.sourceName} · ${res.detail}` : res.sourceName;
    parts.push(`[via ${tag}${res.cached ? ' · 缓存' : ''}]`);
  }
  if (res.answer) parts.push(res.answer);
  if (Array.isArray(res.hits) && res.hits.length) {
    parts.push(res.hits.map((h, i) => {
      const head = `${i + 1}. ${h.title}\n   ${h.url}`;
      return h.snippet ? `${head}\n   ${h.snippet}` : head;
    }).join('\n'));
  }
  return parts.join('\n\n') || '（未返回结果）';
}

// —— Claude CLI 原生 WebSearch（web_search_20250305）代理拦截与协议合成 ——
/** 从 Claude CLI 的 WebSearch 独立子请求里提取真实搜索词。 */
export function extractClaudeWebSearchQuery(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  let text = '';
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') { text = m.content; break; }
    if (Array.isArray(m.content)) {
      text = m.content.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join('\n');
      if (text) break;
    }
  }
  const s = text.trim();
  if (!s) return '';
  // Claude Code WebSearch 子调用常见包装句："Perform a web search for the query: <query>"
  const m = /(?:search\s+for\s+(?:the\s+)?query\s*[:：]|web\s+search\s*[:：]|query\s*[:：])\s*([^\n]+)/i.exec(s);
  if (m && m[1]) return m[1].trim().replace(/^["'「『]|["'」』]$/g, '').trim();
  const firstLine = s.split('\n').map((l) => l.trim()).find(Boolean) || s;
  return firstLine.slice(0, 300);
}

const sseLine = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const randId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** 把统一搜索结果合成 Anthropic Messages JSON（含 server_tool_use + web_search_tool_result + text）。 */
export function buildAnthropicSearchMessage(res, modelId) {
  const toolUseId = 'srvtoolu_br' + randId();
  const query = String(res?.query || '');
  const hits = Array.isArray(res?.hits) ? res.hits : [];
  const text = formatSearchText(res, { includeHeader: true });
  const content = [
    { type: 'server_tool_use', id: toolUseId, name: 'web_search', input: { query } },
    {
      type: 'web_search_tool_result',
      tool_use_id: toolUseId,
      content: hits.map((h) => ({
        type: 'web_search_result',
        url: h.url,
        title: h.title,
        encrypted_content: '',
        page_age: h.age || null,
      })),
    },
    { type: 'text', text },
  ];
  const outTok = Math.max(16, Math.round(text.length / 3));
  return {
    id: 'msg_brs_' + randId(),
    type: 'message',
    role: 'assistant',
    model: modelId || 'bridge-search',
    content,
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: Math.max(8, Math.round(query.length / 2)),
      output_tokens: outTok,
      server_tool_use: { web_search_requests: 1 },
    },
  };
}

/** 把统一搜索结果合成 Anthropic Messages SSE 流（Claude CLI WebSearch 原生消费格式）。 */
export function buildAnthropicSearchSse(res, modelId) {
  const msg = buildAnthropicSearchMessage(res, modelId);
  const [useBlock, resBlock, textBlock] = msg.content;
  let out = '';
  out += sseLine('message_start', {
    type: 'message_start',
    message: {
      id: msg.id, type: 'message', role: 'assistant', model: msg.model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: msg.usage.input_tokens, output_tokens: 0 },
    },
  });
  out += sseLine('content_block_start', { type: 'content_block_start', index: 0, content_block: { ...useBlock, input: {} } });
  out += sseLine('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(useBlock.input) } });
  out += sseLine('content_block_stop', { type: 'content_block_stop', index: 0 });
  out += sseLine('content_block_start', { type: 'content_block_start', index: 1, content_block: resBlock });
  out += sseLine('content_block_stop', { type: 'content_block_stop', index: 1 });
  out += sseLine('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } });
  out += sseLine('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: textBlock.text } });
  out += sseLine('content_block_stop', { type: 'content_block_stop', index: 2 });
  out += sseLine('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: msg.usage });
  out += sseLine('message_stop', { type: 'message_stop' });
  return { sse: out, usage: msg.usage };
}
