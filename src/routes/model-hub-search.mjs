// 设置 › 模型中心 › 搜索资源的 HTTP 路由（管理端 + 同机 dimensio 内部搜索接口）。
// 管理端全走 admin guard 与 POST（兼容离线 apk 跨源 CORS 只放 GET/POST）；
// 内部接口仅收本机直连 + instanceCaller 凭据（同 BRIDGE_PLUGIN_SECRET）。

import { readBody } from '../runtime/body.mjs';
import { instanceCaller } from '../agent-api/instance-auth.mjs';
import {
  searchOverview, createSearchSource, updateSearchSource, deleteSearchSource, reorderSearchSources,
  updateSearchAgent, updateSearchBudget, probeSearchSource, probeAllSearchSources,
  simulateSearch, unifiedSearch, dimensioSearchPolicy,
} from '../runtime/model-hub/search/index.mjs';

const KB = 1024;
const DIMENSIO_PROVIDER_KIND = Object.freeze({
  zhipu: 'zhipu',
  kimi: 'kimi',
  openai: 'deepseek',
  qwen: 'qwen',
  gemini: 'gemini',
  mimo: 'mimo',
});

export function registerModelHubSearchRoutes(router, { guard, post, json, sendError }) {
  router.on('GET', '/api/model-hub/search', (req, res) => {
    if (!guard(req, res)) return;
    try { json(res, 200, { ok: true, ...searchOverview() }); }
    catch (e) { sendError(res, e); }
  });

  post('/api/model-hub/search/source/create', (b) => createSearchSource(b));
  post('/api/model-hub/search/source/update', (b) => updateSearchSource(String(b.id || ''), b.patch && typeof b.patch === 'object' ? b.patch : b));
  post('/api/model-hub/search/source/delete', (b) => deleteSearchSource(String(b.id || '')));
  post('/api/model-hub/search/source/reorder', (b) => reorderSearchSources(b.ids));
  post('/api/model-hub/search/source/probe', async (b) => {
    const result = await probeSearchSource(String(b.id || ''), { query: b.query });
    return { result, overview: searchOverview() };
  });
  post('/api/model-hub/search/probe-all', () => probeAllSearchSources());
  post('/api/model-hub/search/agent', (b) => updateSearchAgent(String(b.agent || ''), b.patch && typeof b.patch === 'object' ? b.patch : b));
  post('/api/model-hub/search/budget', (b) => updateSearchBudget(b));
  post('/api/model-hub/search/simulate', (b) => simulateSearch({
    query: b.query,
    agent: b.agent || 'claude',
    dryRun: b.dryRun === true,
    failIds: Array.isArray(b.failIds) ? b.failIds : [],
  }));

  // 同机受管 dimensio harness 内部搜索通道：本机直连 + 主机密钥 / 按人令牌
  router.on('POST', '/api/internal/model-hub/search', async (req, res) => {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
    const caller = instanceCaller(req, m ? m[1].trim() : '');
    if (!caller) { json(res, caller === null ? 403 : 401, { ok: false, error: '凭据无效' }); return; }
    let b;
    try {
      const raw = await readBody(req, 128 * KB);
      b = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      json(res, 400, { ok: false, error: '请求体不是有效的 JSON' }); return;
    }
    const callerKind = caller.ctx?.kind || 'admin';
    const pol = dimensioSearchPolicy({ callerKind });
    if (!pol.active) {
      json(res, 200, { ok: false, delegated: false, disabled: true, error: callerKind === 'user' ? '管理员未向成员共享搜索资源' : '模型中心已关闭 dimensio 统一搜索接管' });
      return;
    }
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    const preferredKind = pol.mode === 'native_first' ? (DIMENSIO_PROVIDER_KIND[String(b.provider || '')] || '') : '';
    const r = await unifiedSearch(String(b.query || ''), {
      agent: 'dimensio',
      route: pol.route,
      preferredKind,
      callerKind,
      signal: ac.signal,
    });
    json(res, 200, { ...r, delegated: true });
  });
}
