// 改之前、做之前的确认，就在叫出它的那一行下面展开（手机从底部升起）。write.svelte.js 来问，行（RowView、ListRows）登记自己能不能画。
// 叫的那一处此刻没有画出来（节标题旁的小动作、浮起的动作），由外壳用弹层画（shell/AskHost.svelte）。
/** @typedef {{ q: string, t?: string, yes: string, red?: boolean }} Asked */
/** @typedef {{ live: () => boolean }} Host  live：它所在的那一页是不是看得见的那一页。搜索结果和页里会有同一行 */

/** @type {Map<string, Host[]>} */
const hosts = new Map();
let now = $state.raw(/** @type {{ host: Host | null, ask: any, done: (ok: boolean) => void } | null} */ (null));
let up = 0;   // 外壳开着几个。没有外壳时不接，由调用方用全局的确认框

/** 外壳挂着时登记，回收尾函数：外壳没了，等着的那一问当作没答应 */
export function openAsks() { up++; return () => { up--; if (!up) answer(false); }; }
/** @param {string} k 见 write.svelte.js 的 keyOf() @param {Host} host */
export function hostAsk(k, host) {
  hosts.set(k, [...(hosts.get(k) || []), host]);
  return () => {
    const rest = (hosts.get(k) || []).filter((h) => h !== host);
    if (rest.length) hosts.set(k, rest); else hosts.delete(k);
    if (now?.host === host) answer(false);   // 正问着，那一行没了
  };
}
function answer(ok) { const cur = now; now = null; cur?.done(ok); }
/** 问一次。没有外壳回 null @param {string} k @param {Asked} spec @returns {Promise<boolean> | null} */
export function askHere(k, spec) {
  if (!up) return null;
  answer(false);
  return new Promise((done) => {
    const host = (hosts.get(k) || []).findLast((h) => h.live()) || null;
    now = { host, done, ask: { ...spec, fn: () => done(true) } };
  });
}
/** 这一行此刻要问的 @param {Host} host */
export const askOf = (host) => (now?.host === host ? now.ask : null);
/** 没有行认领的，外壳来画 */
export const looseAsk = () => (now && !now.host ? now.ask : null);
/** 收起：答应的那一下先叫 onclose 再叫 fn，所以晚一拍才当作没答应 */
export function closeAsk() { const cur = now; now = null; if (cur) queueMicrotask(() => cur.done(false)); }
