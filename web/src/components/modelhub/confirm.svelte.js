// 浮层里要先问一句的（放弃更改、删除服务……）画在哪。旧外壳照旧用全局对话框；从新设置外壳里打开的（hubUi.look）用多孔桥的确认：
// 有哪一行认领（HubAsk 写着同一个名字）就在那一行下面展开，手机从底部升起；没有认领的，由 HubOverlays 在叫出它的那颗按钮底下弹出来。
import { uiConfirm } from '../../lib/dialogs.js';
import { hubUi } from '../../lib/modelHub.svelte.js';
import { t } from '../../lib/i18n.js';

/** @type {Map<string, number>} 名字 → 有几处能画 */
const slots = new Map();
let now = $state.raw(/** @type {{ at: string, ask: any, from: DOMRect | null, done: (ok: boolean) => void } | null} */ (null));

function answer(ok) { const cur = now; now = null; cur?.done(ok); }
/** 参数同 uiConfirm，多一个 at：在哪一行下面问 @param {string} q @param {{ detail?: string, okLabel?: string, danger?: boolean, at?: string }} [o] @returns {Promise<boolean>} */
export function hubConfirm(q, { at = '', ...o } = {}) {
  if (!hubUi.look) return uiConfirm(q, o);
  answer(false);
  const from = document.activeElement?.closest?.('button')?.getBoundingClientRect() || null;
  return new Promise((done) => { now = { at: slots.has(at) ? at : '', from, done, ask: { q, t: o.detail || '', yes: o.okLabel || t('确定'), red: !!o.danger, fn: () => done(true) } }; });
}
/** 登记一处能画的，回收尾函数：正问着的那一行没了，当作没答应 @param {string} at */
export function askSlot(at) {
  slots.set(at, (slots.get(at) || 0) + 1);
  return () => { const n = (slots.get(at) || 1) - 1; if (n) slots.set(at, n); else slots.delete(at); if (now?.at === at) answer(false); };
}
/** 这一行此刻要问的 @param {string} at */
export const askAt = (at) => (now?.at === at ? now.ask : null);
/** 没有行认领的 */
export const looseAsk = () => (now && !now.at ? now : null);
/** 收起。答应的那一下先叫这里再叫 fn，所以晚一拍才当作没答应 */
export function closeHubAsk() { const cur = now; now = null; if (cur) queueMicrotask(() => cur.done(false)); }
