// 插件管理（components/ext/PluginsPanel）的数据：已装的和 Bridge 自带的、插件市场。
// 旧外壳里一个面板一份，和以前一样；新设置外壳里清单、每个插件的详情、市场条目各是一页，共用一份。
// wrap：面板把它换成 FLIP 包装，数据一变，留下来的卡片从旧位置滑到新位置。
import { api } from './api.js';
import { tr } from './i18n.js';
import { latestRead } from './latestRead.js';

const why = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e));
const now = (fn) => fn();

export class PluginStore {
  data = $state(null);      // { plugins, restartPending }
  loadErr = $state('');
  busy = $state({});        // 插件 id、'mk:' + 市场条目 id、插件 id + ':动作' → 正在做
  mkt = $state(null);
  mktErr = $state('');
  mktBusy = $state(false);
  #read = latestRead();

  /** 第一次读到直接摆上，之后的变化才走 wrap */
  load(wrap = now) {
    return this.#read(() => api.get('/api/plugins'), (r) => { if (!this.data) this.data = r; else wrap(() => { this.data = r; }); this.loadErr = ''; return true; },
      (e) => { this.loadErr = why(e); return false; });
  }
  async loadMarket(refresh = false, wrap = now) {
    if (refresh) this.mktBusy = true;
    try { const m = await api.get('/api/plugins/market' + (refresh ? '?refresh=1' : '')); if (!this.mkt) this.mkt = m; else wrap(() => { this.mkt = m; }); this.mktErr = ''; return true; }
    catch (e) { this.mktErr = why(e); return false; }
    finally { this.mktBusy = false; }
  }
  /** 总线 plugins.status：插件状态块、子进程起停、定时任务、用量 */
  onStatus(ev) {
    const i = this.data ? this.data.plugins.findIndex((p) => p.id === ev.id) : -1;
    if (i >= 0) this.data.plugins[i] = { ...this.data.plugins[i], panelStatus: ev.panelStatus || null, processes: ev.processes || [], hooks: ev.hooks || [], actions: ev.actions || [],
      schedules: ev.schedules || [], usage: ev.usage || undefined };
  }
}
