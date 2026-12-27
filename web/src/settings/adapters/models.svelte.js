// 适配层 · 模型中心：服务一行行由面板画，这里答读得怎么样、能不能添加、「高级」里的开关。
// 管理员读主机的总览；成员读他自己那一份，没有这一份时只有他自己的 Claude 服务。
// 逐个服务的启停：service（总览里的）、mine（成员自己的 Claude 服务），第几个由 item 说；vertex 只有一个。
import { api } from '../../lib/api.js';
import { hub, hubFull, hubLegacy, hubOpen, loadHub, openHubSheet } from '../../lib/modelHub.svelte.js';
import { loadHubSearch } from '../../lib/modelHubSearch.svelte.js';
import { canUseCustomApi, cp, loadProviders } from '../../lib/claudeProviders.svelte.js';
import { t } from '../../lib/i18n.js';
import { ready, refused } from './cell.js';

/** 「添加」建在模型中心里；成员缺沙箱、连着旧服务器时建他自己的 Claude 服务 */
const toHub = () => hubOpen() && !hubLegacy();
const full = () => (toHub() ? hubFull() : cp.member && cp.maxProviders > 0 && cp.providers.length >= cp.maxProviders);
/** 管理员连着没有总览的旧服务器时，和没有自己那一份的成员一样，只有自己的 Claude 服务 */
const mine = () => !hub.ok && cp.ok;
function load() {
  const got = hub.ok || cp.ok, err = hub.err || cp.err;
  return { load: /** @type {const} */ (got ? (err ? 'stale' : 'ready') : err ? 'failed' : 'loading'), error: err };
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'models',
  async load(force) {
    await Promise.allSettled([loadHub(!!force), canUseCustomApi() ? loadProviders(!!force) : null]);
    return !(hub.err || cp.err);
  },
  cell(key, at) {
    if (key === 'service') return ready(hub.services.find((s) => s.id === at?.item)?.enabled, load());
    if (key === 'vertex') return ready(hub.vertex ? !!hub.vertex.enabled : undefined, load());
    if (key === 'mine') return ready(cp.providers.find((p) => p.id === at?.item)?.enabled, load());
    if (key === 'list') return ready(hub.ok ? hub.services.length + (hub.member ? hub.claude.length : 0) : cp.ok ? cp.providers.length : undefined, load());
    if (key === 'own') return ready(mine());
    if (key === 'search') return ready(hub.ok ? !hub.member && !hubLegacy() : mine() ? false : undefined, load());
    if (key === 'canAdd') return ready((toHub() || ((hub.member || mine()) && cp.ok && cp.own?.ok !== false)) && !full());
    if (key === 'hasPrefs') return ready(hub.ok && !hubLegacy() && !!hub.prefs);
    if (key === 'agentMediaConfig') return hub.ok && !hub.prefs ? null : ready(hub.prefs ? !!hub.prefs.agentMediaConfig : undefined, load());
    return undefined;
  },
  async act(key) {
    if (key === 'add') { if (full()) throw refused(t('最多 {n} 个服务', { n: toHub() ? hub.max : cp.maxProviders })); openHubSheet(toHub() ? { type: 'service', add: true } : { type: 'claude', presets: true }); }
    return undefined;
  },
  send: (key, next, at) => (key === 'service' ? api.post('/api/model-hub/update', { id: at?.item, patch: { enabled: next } })
    : key === 'vertex' ? api.post('/api/model-hub/vertex', { enabled: next })
    : key === 'mine' ? api.post('/api/claude/providers/update', { id: at?.item, patch: { enabled: next } })
    : api.post('/api/model-hub/prefs', { [key]: next })),
  apply(key, next, reply, at) {
    const r = /** @type {any} */ (reply);
    if (key === 'mine') { cp.providers = cp.providers.map((p) => (p.id === at?.item ? { ...p, enabled: !!next } : p)); loadProviders(true); if (hub.ok) loadHub(true); return; }
    if (key === 'service') hub.services = hub.services.map((s) => (s.id === at?.item ? { ...s, ...(r?.service || {}), enabled: !!next } : s));
    else if (key === 'vertex') hub.vertex = { ...hub.vertex, enabled: !!next };
    else { hub.prefs = { ...hub.prefs, [key]: next, ...(r?.prefs || {}) }; return; }
    loadHub(true); loadHubSearch(true);   // 标签、搜索源能不能用跟着它变
  },
  reread: async (key) => { if (key === 'mine') { await loadProviders(true); return !cp.err; } await loadHub(true); return !hub.err; },
};
