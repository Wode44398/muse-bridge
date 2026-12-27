// 适配层 · 快捷键：桌面客户端的全局热键。清单、冲突、占用全由客户端说了算（shortcuts.state()），网页不写死，也不自己判断。
// 键是动作 id：值是组合键，空串是停用。旧客户端没有的动作 cell() 回 null，那一行不出。
import { t, tr } from '../../lib/i18n.js';
import { ready, refused } from './cell.js';

const bridge = () => { try { return window.BridgeDesktop?.shortcuts || null; } catch { return null; } };

/** @typedef {{ id: string, group: string, label: string, accelerator: string, enabled: boolean, isDefault?: boolean, invalid?: string, duplicate?: boolean, failure?: string }} Shortcut */
let state = $state.raw(/** @type {{ groups: { id: string, label: string }[], items: Shortcut[] } | null} */ (null));
let failed = $state(false);
const adopt = (s) => { if (Array.isArray(s?.items)) { state = { groups: s.groups || [], items: s.items }; failed = false; } };

async function load() {
  const b = bridge();
  if (!b) return true;
  try { adopt(await b.state()); if (!state) throw new Error('bad state'); return true; }
  catch { failed = true; return false; }
}
/** accelerator：组合键；空串停用；null 恢复默认 */
async function set(id, accelerator) {
  const r = await bridge()?.set(id, accelerator);
  adopt(r?.state);
  if (!r?.ok) throw refused(tr(r?.error || '') || t('更改快捷键失败'));
  return r;
}

// 没进过这一页就在搜快捷键：条件用到了才去问客户端。此刻可能正在算 $derived，不能当场改状态
let asked = false;
function askOnce() { if (!state && !asked) { asked = true; queueMicrotask(load); } }

const item = (id) => state?.items.find((x) => x.id === id);
/** 客户端给的分组和里面的动作。急停在客户端里是两条，执行的是同一件事，并成一行 */
export const shortcutGroups = () => (state?.groups || []).map((g) => ({ id: g.id, label: tr(g.label), items: (state?.items || []).filter((x) => x.group === g.id) })).filter((g) => g.items.length);
export const shortcutsLoad = () => (state ? 'ready' : failed ? 'failed' : 'loading');
/** 按下去不会有反应的原因；没事回空串 @param {Shortcut} x */
export function troubleOf(x) {
  if (x.failure) return t('{failure}，请更换组合键', { failure: tr(x.failure) });
  if (x.duplicate) return t('与另一个快捷键冲突，仅其中一个生效');
  return x.invalid ? t('无法识别配置中的「{key}」，已恢复默认值', { key: x.invalid }) : '';
}

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'keys', direct: true,
  load,
  open() { load(); const off = bridge()?.onState?.(adopt); return () => off?.(); },
  cell(key) {
    if (key.startsWith('has.')) { askOnce(); return ready(!!item(key.slice(4)), { load: shortcutsLoad() }); }
    if (!state) return { value: undefined, state: 'ok', load: failed ? 'failed' : 'loading' };
    const x = item(key);
    return x ? ready(x.enabled === false ? '' : x.accelerator, { changed: x.isDefault === false }) : null;
  },
  send: (key, v) => set(key, String(v ?? '')),
  reset: (key) => set(key, null),
  // 客户端会把写法归一（Ctrl+Alt+K），比的是它回来以后的那一份
  same: (key, now, next) => next === undefined || now === next,
  async act(key) { if (key === 'resetAll') adopt(await bridge()?.reset()); },
};
