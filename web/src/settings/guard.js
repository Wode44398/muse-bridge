// 未保存改动的登记与询问。换页、关闭、切换语言、切换服务器之前都来问一次 leave()。
// 不引任何东西，适配层和面板都能用；问人的界面由外壳登记（setAsker）。

/**
 * @typedef {object} Held
 * @property {() => boolean} dirty
 * @property {() => Promise<boolean> | boolean} save  回假：没存成，留在原处
 * @property {() => void} discard
 * @property {'page' | 'close'} [until]  草稿活到什么时候：page 离开那一页就要问（缺省）；close 在设置里换页不问，关掉设置才问
 * @property {{ title: string, text: string, stay: string, leave: string }} [words]  没有东西可存、只是走了就看不到（只显示一次的密钥）：问的是「确定走吗」，不出「保存」
 * @property {unknown} [layer]  在设置外壳的哪一层里。往里走一层再返回，底下那一层还在，不该问它；不写的（旧外壳里登记的）离开时都问
 */

/** @type {Set<Held>} */
const held = new Set();
/** @type {((g: Held) => Promise<'save' | 'discard' | 'stay'>) | null} */
let asker = null;
let asking = false;

/** 登记一份草稿，回注销函数 @param {Held} g */
export function hold(g) {
  held.add(g);
  return () => { held.delete(g); };
}
/** @param {NonNullable<typeof asker>} fn */
export function setAsker(fn) {
  asker = fn;
  return () => { if (asker === fn) asker = null; };
}

/** @param {'page' | 'close'} why @param {unknown[]} [layers] 这一步要退掉的几层；不写就是全部 */
const dirtyOnes = (why, layers) => [...held].filter((g) => (why === 'close' || (g.until !== 'close' && (!layers || g.layer === undefined || layers.includes(g.layer)))) && g.dirty());

/** 有没有会被这一步丢掉的改动：左缘手势先看它，右滑没法停下来问 @param {'page' | 'close'} [why] @param {unknown[]} [layers] */
export const hasUnsaved = (why = 'page', layers) => dirtyOnes(why, layers).length > 0;

/**
 * 要离开了：没有未保存的改动，或用户选了保存、放弃，回真；选了继续编辑或没存成，回假。
 * 正问着时又来一次也回假：两个动作不能都放行。
 * @param {'page' | 'close'} [why] @param {unknown[]} [layers] 见 dirtyOnes
 */
export async function leave(why = 'page', layers) {
  if (asking) return false;
  const list = dirtyOnes(why, layers);
  if (!list.length || !asker) return true;
  asking = true;
  try {
    for (const g of list) {
      if (!g.dirty()) continue;   // 同一份草稿登记了两处（离开那一页、关设置），前一处已经处理了
      const a = await asker(g);
      if (a === 'discard') g.discard();
      else if (a !== 'save' || !(await g.save()) || g.dirty()) return false;   // 说是存了、却还有没存的：存的时候又改了
    }
    return true;
  } catch { return false; } finally { asking = false; }
}
