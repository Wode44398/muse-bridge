// 适配层 · 插件：根页逐个列出带控制面板的插件。管理插件、插件详情的数据等那两页搬来时加在这里。
import { me } from '../../lib/state.svelte.js';
import { loadPluginPanels, panelTitle, pluginPanels, watchPluginPanels } from '../../lib/pluginPanels.svelte.js';
import { ready } from './cell.js';

const find = (id) => pluginPanels.list.find((p) => p.id === id);
const load = () => ({ load: /** @type {const} */ (pluginPanels.loaded ? 'ready' : 'loading') });

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'plugins',
  async load(force) { if (force) await loadPluginPanels(); else if (me.kind !== 'none') watchPluginPanels(); return true; },
  cell(key, at) {
    if (key === 'panels') return ready(pluginPanels.list.length, load());
    if (key === 'updates') return ready(me.pluginUpdates);
    const p = find(at?.arg);
    if (key === 'panelTitle') return ready(p ? panelTitle(p) : undefined, load());
    if (key === 'hasPanel') return ready(p ? true : pluginPanels.loaded ? false : undefined, load());
    return undefined;
  },
  items: (key) => (key === 'panels' ? pluginPanels.list.map((p) => ({ id: p.id, title: panelTitle(p), go: { page: 'plugins/panel', arg: p.id } })) : []),
};
