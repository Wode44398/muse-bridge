// 扩展面板（components/ext/Customize）的数据：已装的、市场、连接器状态。
// 旧外壳里一个面板挂一份，和以前一样；新设置外壳里列表和每个详情各是一页、同时挂着，共用一份，改了哪边另一边当场就是新的。
import { api } from './api.js';
import { t, tr } from './i18n.js';
import { latestRead } from './latestRead.js';

const SCOPE_KEY = 'bridge-ext-scope';
export const extErr = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e)) || t('操作失败');

/** 这一类扩展给不给这个 agent 用：support 是服务端给的「类型 → agent → 真 | 'stdio'」 */
export function agentAllowed(support, item, key) {
  const s = support[item.type]?.[key];
  return !!s && !(s === 'stdio' && item.type === 'connector' && item.connector?.transport !== 'stdio');
}

export class ExtStore {
  // 范围：'admin' 只进管理员自己的会话；'shared' 给服务器上所有成员
  scope = $state((typeof localStorage !== 'undefined' && localStorage.getItem(SCOPE_KEY)) === 'shared' ? 'shared' : 'admin');
  counts = $state({ admin: 0, shared: 0 });
  multiUser = $state(false);
  items = $state([]);
  sharedSkills = $state([]);   // 成员：管理员加装给全服的技能（只读）
  support = $state({});
  diagnostics = $state([]);
  loaded = $state(false);
  loadErr = $state('');
  mk = $state(null);
  mkErr = $state('');
  busy = $state({});           // 市场条目 key → 正在添加
  connSt = $state({});         // 连接器 id → { status, tools[], oauth, error? }
  connStBusy = $state(false);
  connStAt = 0;
  #timer;
  #read = latestRead();

  /** @param {boolean} member 成员走 /api/my-extensions*，只有技能 */
  constructor(member) { this.base = member ? '/api/my-extensions' : '/api/extensions'; }

  /** 换范围：先清空，免得旧范围的列表留在新范围的名下。回真表示换了，由调用方重新取 @param {'admin' | 'shared'} v */
  switchScope(v) {
    if (v === this.scope) return false;
    this.scope = v; this.items = []; this.loaded = false;
    try { localStorage.setItem(SCOPE_KEY, v); } catch {}
    return true;
  }
  load() {
    const want = this.scope;
    return this.#read(() => api.get(this.base + '?scope=' + want), (r) => {
      if (want !== this.scope) return false;   // 加载途中切了范围：丢掉旧范围的结果
      this.items = r.items || [];
      this.sharedSkills = Array.isArray(r.shared) ? r.shared : [];
      this.support = r.support || {};
      this.diagnostics = Array.isArray(r.diagnostics) ? r.diagnostics : [];
      if (r.counts) this.counts = r.counts;
      this.multiUser = !!r.multiUser;
      this.loaded = true; this.loadErr = '';
      return true;
    }, (e) => { this.loadErr = extErr(e); this.loaded = true; return false; });
  }
  async loadMarket(refresh = false) {
    clearTimeout(this.#timer);
    const want = this.scope;
    try {
      const r = await api.get(this.base + '/market?scope=' + want + (refresh ? '&refresh=1' : ''));
      if (want !== this.scope) return this.loadMarket();   // 途中切了范围：「已添加」是按旧范围标的，换成新范围再读
      this.mk = r; this.mkErr = '';
      if (r.building) this.#timer = setTimeout(() => this.loadMarket(), 2500);
    } catch (e) { if (want !== this.scope) return this.loadMarket(); this.mkErr = extErr(e); }
  }
  /** 某一项服务器回了新的样子 */
  put(item) { if (item?.id) this.items = this.items.map((x) => (x.id === item.id ? item : x)); }
  stop() { clearTimeout(this.#timer); }
}
