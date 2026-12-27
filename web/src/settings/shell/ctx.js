// 外壳上下文：行、节、面板从这里拿导航和自己所在的那一页。面板用法：
//   const { nav, page } = useShell();   flight 是从分页扇点进来的那一段（flight.svelte.js）
//   $effect(() => page.hold({ dirty, save, discard }));   未保存的改动登记在这一页名下：退掉这一页才问，往里走不问
// 弹层（panels/sheets/）和组顶上、组末尾的行不在哪一页里，page 是 undefined。
import { getContext, setContext } from 'svelte';
import { hold } from '../guard.js';
const KEY = Symbol('settings');
/** @typedef {ReturnType<typeof import('./nav.svelte.js').createNav>} Nav */
/** @typedef {ReturnType<typeof import('./flight.svelte.js').createFlight>} Flight */
/** @typedef {{ readonly layer: any, readonly loc: import('../manifest/types').Loc, readonly active: boolean, hold(g: Omit<import('../guard.js').Held, 'layer'>): () => void }} PageScope */
export const provideShell = (s) => setContext(KEY, s);
/** 每一页自己包一层。layer 是它那一层的键：同一页可能在轨迹里出现两次，按地址分不开 @param {{ readonly loc: import('../manifest/types').Loc, layer: unknown, readonly active: boolean }} at  active：看得见、可操作的那一层 */
export function providePage(at) {
  const { nav, flight } = useShell();
  setContext(KEY, { nav, flight, page: { layer: at.layer, get loc() { return at.loc; }, get active() { return at.active; }, hold: (g) => hold(Object.assign(g, { layer: at.layer })) } });
}
/** @returns {{ nav: Nav, flight: Flight, page?: PageScope }} */
export const useShell = () => getContext(KEY);
