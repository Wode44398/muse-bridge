// 用哪一套设置外壳：只在新旧并存期有。存在本机，默认旧版；删旧外壳时这个文件一起删。
// 一次性打开旧版（点了还没搬的页）不记在这里，由 host.svelte.js 管：它只管这一次，压过这里的一切取值。
const KEY = 'bridge-settings-shell';
const DEFAULT = 'old';

const known = (v) => (v === 'new' || v === 'old' ? v : '');
const read = (fn) => { try { return known(fn()); } catch { return ''; } };

const flag = $state({
  url: read(() => new URLSearchParams(location.search).get('settings')),   // ?settings=new|old：调试与拨测用，不落盘
  mine: read(() => localStorage.getItem(KEY)),
  once: '',                                                                // 从旧版里直达新版某一页：只管到这次关掉设置
});

export const preferred = () => flag.once || flag.url || flag.mine || DEFAULT;
export const endOnce = () => { flag.once = ''; };
/** 设置还没开：这一次开新版 */
export const newOnce = () => { flag.once = 'new'; };

/** @type {{ may: (which: 'new' | 'old', once?: boolean) => true | Promise<boolean>, done: (to?: string | null) => void } | null} */
let gate = null;
/** 设置开着时换外壳的规矩在 host.svelte.js：may 换之前问（未保存的改动、新外壳下载好没有），done 卸掉一套再挂另一套 @param {typeof gate} g */
export function setGate(g) { gate = g; }

/** 用户自己选的。没换成（要继续编辑、取不到新外壳）就什么都不记，回假 @param {'new' | 'old'} which */
export async function chooseShell(which) {
  const ok = gate ? gate.may(which) : true;
  if (ok !== true && !(await ok)) return false;
  flag.url = flag.once = '';   // 地址里的不再作数，否则点了没反应
  flag.mine = which;
  try { localStorage.setItem(KEY, which); } catch {}
  gate?.done();
  return true;
}
/** 旧版设置里没有的页：这一次用新版打开它，他选的那一套不动 @param {string} to 新地址 */
export async function openInNew(to) {
  const ok = gate ? gate.may('new', true) : true;
  if (ok !== true && !(await ok)) return;
  flag.once = 'new';
  gate?.done(to);
}
