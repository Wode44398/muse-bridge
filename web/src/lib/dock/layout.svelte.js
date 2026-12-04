// 工作区卡片排布的本机存取：一棵平铺树，关掉的卡也留在里面；窄的时候调过的摆法另记一份（形状见 ./tiles.js）。
// 每个宿主（Claude / Codex / Antigravity / dimensio）各存一份，同源各窗口之间跟着走。
//
// legacy()：以前「两列各一叠」那套存法（{ cols:{a,b}, weights }）。本机还没有树时带上它，
//   第一次摆卡片时按它迁成树（tiles.js 的 reconcile），之后不再读。
import { saneLayout, emptyLayout } from './tiles.js';

export function createDockLayout(id, { legacy = null } = {}) {
  const KEY = `bridge-${id}-dock-tree`;
  const read = () => { try { const s = localStorage.getItem(KEY); return s ? JSON.parse(s) : null; } catch { return null; } };
  function init() {
    const raw = read();
    if (raw) return saneLayout(raw);
    const fresh = emptyLayout();
    let old = null;
    try { old = legacy ? legacy() : null; } catch {}
    if (old && (old.cols || old.weights)) fresh.legacy = { cols: old.cols || null, weights: old.weights || null };
    return fresh;
  }
  let value = $state.raw(init());
  function save() {
    // 还带着旧排布、树还没摆出来：先不落盘（落了下次就读不到旧排布了）
    if (value.legacy && !value.tree) return;
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, tree: value.tree, ...(value.alt ? { alt: value.alt } : {}) })); } catch {}
  }
  const onStorage = (e) => {
    if (e.key !== KEY || !e.newValue) return;
    try { value = saneLayout(JSON.parse(e.newValue)); } catch {}
  };
  try { window.addEventListener('storage', onStorage); } catch {}
  return {
    get value() { return value; },
    // live = 拖动中途：只改内存里的，松手才落盘
    set(next, { live = false } = {}) { value = next; if (!live) save(); },
    destroy() { try { window.removeEventListener('storage', onStorage); } catch {} },
  };
}
