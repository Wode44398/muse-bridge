// 开着的那几家扩展，空闲时先把代码取上：头上画不画额度由它们的适配层说，点进去才取，水面会晚一拍冒出来。
// 只取代码、不取数（取数会把 dimensio 拉起来）；关着的、没装的不取。
import { adapter, extOf, loadExt } from '../adapters/index.js';
import { cx, extHere } from '../context.svelte.js';

const FAMILIES = ['codex', 'agy', 'dimensio', 'studio'];
/** 在外壳的组件初始化里调 */
export function warmExts() {
  const ids = $derived(FAMILIES.filter((id) => extOf(id) && !adapter(id) && extHere(id) && cx.read(`agents.on.${id}`) === true).join());
  $effect(() => {
    if (!ids) return;
    const list = ids.split(','), go = () => { for (const id of list) loadExt(id, true); };
    if (!window.requestIdleCallback) { const n = setTimeout(go, 600); return () => clearTimeout(n); }
    const n = requestIdleCallback(go, { timeout: 2000 });
    return () => cancelIdleCallback(n);
  });
}
