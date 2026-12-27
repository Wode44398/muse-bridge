// 适配层 · 管理插件：清单与详情由面板画，这里答读得怎么样、叫什么、还在不在，和节标题旁、「安装插件」一节的动作。
// 根页要的（有几个插件可更新、各插件的控制面板）在 plugins.svelte.js，那一份不取整张清单。
import { api } from '../../lib/api.js';
import { handoffToClaude } from '../../lib/claudeHandoff.js';
import { marketSource } from '../../components/ext/market/community.js';
import { isEn, t, tr } from '../../lib/i18n.js';
import { leave } from '../guard.js';
import { panelToast } from '../state/panel-ask.js';
import { entryOf, followed, installZip, loadPlugins, nameOf, pickFile, pluginOf, plugins, watchPlugins, zipping } from '../state/plugins.svelte.js';
import { ready } from './cell.js';

const SOURCE = { builtin: t('内置'), module: t('agent 扩展'), installed: t('已安装'), local: t('本机目录') };
const load = () => { const S = plugins().store; return { load: /** @type {const} */ (S.data ? (S.loadErr ? 'stale' : 'ready') : S.loadErr ? 'failed' : 'loading'), error: S.loadErr }; };
const updates = () => { const m = plugins().store.mkt; return [...(m?.plugins || []), ...(m?.community?.plugins || [])].filter((x) => x.update); };
const entryName = (x) => (x ? (isEn() && x.nameEn ? x.nameEn : tr(x.name)) : undefined);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'pluginAdmin',
  async load(force) { const S = plugins().store; return S.data && S.mkt && !S.loadErr && !force && followed() ? true : loadPlugins(); },
  open: () => watchPlugins(),
  cell(key, at) {
    const S = plugins().store, l = load();
    if (key === 'list') return ready(S.data?.plugins.length, l);
    if (key === 'enabled') return ready(pluginOf(at?.item)?.enabled, l);
    if (key === 'module') { const M = plugins().mods; return ready(M.list.find((m) => m.id === at?.item)?.enabled, { load: M.loadErr ? 'stale' : 'ready' }); }
    if (key === 'updates') return ready(updates().length);
    if (key === 'zip') return ready(zipping() ? t('正在安装…') : '');
    if (key === 'pagePerms') return ready(S.data ? S.data.plugins.some((p) => p.permissions?.some((x) => String(x?.id).startsWith('page.'))) : undefined, l);
    if (key.startsWith('entry')) {
      const { x, ch } = entryOf(at?.arg), wait = { load: /** @type {const} */ (S.mkt ? 'ready' : S.mktErr ? 'failed' : 'loading') };
      if (key === 'entryName') return ready(entryName(x), wait);
      if (key === 'entryExists') return ready(x ? true : S.mkt ? false : undefined, wait);
      if (key === 'entryFrom') return ready(x ? [ch === 'community' ? t('社区') : t('插件市场'), x.latest ? 'v' + x.latest.version : '', x.publisher ? '@' + x.publisher : x.author || ''].filter(Boolean).join(' · ') : '', wait);
    }
    const p = pluginOf(at?.arg);
    if (key === 'name') return ready(p ? nameOf(p) : undefined, l);
    if (key === 'exists') return ready(p ? true : S.data ? false : undefined, l);
    if (key === 'from') return ready(p ? [p.market ? marketSource(p) : SOURCE[p.source] || p.source, p.override?.active ? t('市场版 v{v}', { v: p.override.version }) : p.version ? 'v' + p.version : '', p.author].filter(Boolean).join(' · ') : '', l);
    if (key === 'publishTitle') return ready(p ? t('发布到社区') : undefined, l);
    if (key === 'publishFrom') return ready(p ? [nameOf(p), p.version ? 'v' + p.version : ''].filter(Boolean).join(' · ') : '', l);
    return undefined;
  },
  async act(key) {
    if (key === 'check') { const S = plugins().store; if (!(await S.loadMarket(true))) throw new Error(S.mktErr); return undefined; }
    if (key === 'upload') pickFile('.zip', installZip);
    if (key === 'uploadModule') pickFile('.zip', (f) => plugins().mods.upload(f));   // 几百兆的包：进度写在那一节里
    if (key === 'newApp') { if (await leave('close')) handoffToClaude(t('帮我做一个 bridge 应用：')); return undefined; }
    return undefined;
  },
  // 分页扩展的开关是它撑着的几个 agent 的总开关，一个一个改
  async send(key, next, at) {
    if (key === 'enabled') return api.post('/api/plugins/toggle', { id: at?.item, enabled: next });
    for (const id of plugins().mods.list.find((m) => m.id === at?.item)?.agents || []) await api.post('/api/agents', { id, enabled: next });
    return {};
  },
  apply(key, next, reply, at) {
    const { store: S, mods } = plugins(), r = /** @type {any} */ (reply);
    if (key === 'module') { const m = mods.list.find((x) => x.id === at?.item); if (m) m.enabled = !!next; mods.load(); return; }
    if (Array.isArray(r?.plugins)) S.data = { plugins: r.plugins, restartPending: !!r.restartPending };
    else if (S.data) S.data = { ...S.data, plugins: S.data.plugins.map((p) => (p.id === at?.item ? { ...p, enabled: !!next } : p)) };
    // 开关写成了，插件自己没起来：开着，但要说一声
    if (r?.plugin?.status === 'error') panelToast(t('「{name}」启用失败：{reason}', { name: nameOf(r.plugin), reason: tr(r.plugin.error || '') }), true);
  },
  reread: async (key) => { const p = plugins(); if (key === 'module') { await p.mods.load(); return !p.mods.loadErr; } return p.store.load(); },
};
