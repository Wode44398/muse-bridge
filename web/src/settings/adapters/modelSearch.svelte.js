// 适配层 · 模型中心 › 搜索资源：各 agent 的搜索接管、预算与抓取、共享。搜索源那一节由面板画。
import { api } from '../../lib/api.js';
import { openHubSheet } from '../../lib/modelHub.svelte.js';
import { agentSummary, hubSearch, loadHubSearch, probeAllSearchSources, scopeLabel } from '../../lib/modelHubSearch.svelte.js';
import { t } from '../../lib/i18n.js';
import { ready } from './cell.js';

const load = () => ({ load: /** @type {const} */ (hubSearch.ok ? (hubSearch.err ? 'stale' : 'ready') : hubSearch.err ? 'failed' : 'loading'), error: hubSearch.err });
const BUDGET = ['maxResults', 'maxChars', 'timeoutSec', 'cacheMin', 'fetchMode', 'shareMembers'];
const AGENTS = /** @type {const} */ ([['claude', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['dimensio', 'dimensio']]);
const said = (id, cfg) => (id === 'dimensio' ? (cfg?.enabled ? t('已启用') : t('已关闭')) : scopeLabel(cfg?.scope || 'non_native'));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'modelSearch',
  async load(force) { await loadHubSearch(!!force); return hubSearch.ok && !hubSearch.err; },
  cell(key, at) {
    if (key === 'source') return ready(hubSearch.sources.find((s) => s.id === at?.item)?.enabled, load());
    if (key === 'order') return ready(hubSearch.ok ? hubSearch.sources.map((s) => s.id) : undefined, load());
    if (key === 'list') return ready(hubSearch.ok ? hubSearch.sources.length : undefined, load());
    if (key === 'agents') return ready(hubSearch.ok ? AGENTS.length : undefined, load());
    if (key === 'tokens') { const b = hubSearch.budget; return ready(hubSearch.ok ? `≈ ${Math.round((b.maxResults * b.maxChars) / 1.8).toLocaleString()} tokens` : undefined, load()); }
    if (BUDGET.includes(key)) return ready(hubSearch.ok ? hubSearch.budget[key] ?? (key === 'shareMembers' ? false : undefined) : undefined, load());
    return undefined;
  },
  items: (key) => (key === 'agents' && hubSearch.ok ? AGENTS.map(([id, title]) => ({ id, title, mark: id, sub: agentSummary(id, hubSearch.agents[id], hubSearch.sources), value: said(id, hubSearch.agents[id]), go: { act: /** @type {const} */ (`modelSearch.agent.${id}`) } })) : []),
  async act(key) {
    if (key === 'probe') {
      const list = (await probeAllSearchSources())?.results || [];
      return { toast: list.length ? t('测速完成：{ok}/{total} 个可用', { ok: list.filter((x) => x.ok).length, total: list.length }) : t('暂无可测速的已启用搜索源') };
    }
    if (key === 'try') openHubSheet({ type: 'search-sim' });
    if (key === 'add') openHubSheet({ type: 'search-add' });
    if (key.startsWith('agent.')) openHubSheet({ type: 'search-agent', agent: key.slice('agent.'.length) });
    return undefined;
  },
  send: (key, next, at) => (key === 'source' ? api.post('/api/model-hub/search/source/update', { id: at?.item, patch: { enabled: next } })
    : key === 'order' ? api.post('/api/model-hub/search/source/reorder', { ids: next })
    : api.post('/api/model-hub/search/budget', { [key]: next })),
  apply(key, next, reply, at) {
    if (key === 'source' || key === 'order') {
      const got = /** @type {any} */ (reply)?.overview?.sources, was = hubSearch.sources;
      hubSearch.sources = Array.isArray(got) ? got : key === 'source' ? was.map((s) => (s.id === at?.item ? { ...s, enabled: !!next } : s))
        : /** @type {string[]} */ (next).map((id) => was.find((s) => s.id === id)).filter(Boolean);
      return;
    }
    hubSearch.budget = { ...hubSearch.budget, [key]: next, ...(/** @type {any} */ (reply)?.overview?.budget || {}) };
  },
  reread: async () => { await loadHubSearch(true); return !hubSearch.err; },
};
