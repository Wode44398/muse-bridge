// @ts-check
// 轨迹：从根页往里走过的位置，不含根页。全是纯函数，回新数组；动画、返回层、未保存询问归外壳。
import { samePage } from './loc.js';

/** @typedef {import('../manifest/types').Loc} Loc */
/** @typedef {import('../manifest/types').Page} Page */
/** @typedef {import('./when.js').Tri} Tri */

/** 从行或链接往里走一层。已经在这一页上就地换标签和行，不叠两层一样的 @param {Loc[]} trail @param {Loc} loc @returns {Loc[]} */
export function push(trail, loc) {
  const top = trail.at(-1);
  if (!top || !samePage(top, loc)) return [...trail, loc];
  return [...trail.slice(0, -1), top.tab && !loc.tab ? { ...loc, tab: top.tab } : loc];
}

/**
 * 直达：照清单的 parent 补全祖先，看不见的祖先跳过，换掉整条轨迹。
 * wait: true 表示有祖先的条件还不知道，这一次没放进来：等条件定了、人还停在这里时再算一次，否则返回和面包屑一直少一级。
 * @param {Loc} loc
 * @param {(id: string) => Page | undefined} pageOf
 * @param {(page: Page) => Tri} state
 * @returns {{ trail: Loc[], wait: boolean }}
 */
export function chain(loc, pageOf, state) {
  /** @type {Loc[]} */
  const up = [];
  let wait = false;
  for (let p = pageOf(pageOf(loc.page)?.parent || ''); p; p = pageOf(p.parent || '')) {
    if (p.legacy) continue;   // 还没搬的上级画不出来，返回时跳过它
    const st = state(p);
    if (st) up.unshift({ page: p.id });
    else if (st === undefined) wait = true;
  }
  return { trail: [...up, loc], wait };
}

/**
 * 退一步。close 为真表示该关设置了：窄屏在根页上、宽屏在一级页上，或这次是从应用页直达进来的（landing，一步收起回到发起的地方）。
 * @param {Loc[]} trail @param {{ wide?: boolean, landing?: boolean }} [o]
 * @returns {{ trail: Loc[], close: boolean }}
 */
export function pop(trail, { wide = false, landing = false } = {}) {
  if (landing || trail.length <= (wide ? 1 : 0)) return { trail, close: true };
  return { trail: trail.slice(0, -1), close: false };
}

/* —— 桌面客户端顶上的后退、前进：记的是整条轨迹的快照 —— */

/** @typedef {{ list: Loc[][], i: number }} History */
/** @param {Loc[]} trail @returns {History} */
export const newHistory = (trail) => ({ list: [trail], i: 0 });

/** @param {Loc[]} a @param {Loc[]} b */
const sameTrail = (a, b) => a.length === b.length && a.every((x, k) => samePage(x, b[k]) && (x.tab || '') === (b[k].tab || ''));

/** 走到新位置：丢掉前面的「前进」；位置没变不记 @param {History} h @param {Loc[]} trail @returns {History} */
export function record(h, trail) {
  if (sameTrail(h.list[h.i], trail)) return h;
  const list = [...h.list.slice(0, h.i + 1), trail];
  return { list, i: list.length - 1 };
}
/** step 是 -1（后退）或 1（前进）；走不动回 null @param {History} h @param {-1 | 1} step @returns {History | null} */
export const travel = (h, step) => (h.list[h.i + step] ? { list: h.list, i: h.i + step } : null);
