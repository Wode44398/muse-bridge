// 有接口答 401，或管理员的接口答 404（服务器对没登录的人不承认有这些接口）：登录可能已经失效，令牌改过、在别处吊销了。只按「没有这一项」画的话，整组入口悄悄没了，名单写成空的，看不出是要重新登录。
// 问一次此刻是谁：真失效了就照未登录画，登录页就在设置里；没失效（这个身份本来就读不了那一项）什么都不变。
import { api } from '../lib/api.js';
import { applyMe, me, ui } from '../lib/state.svelte.js';

/** 隔这么久才再问一次。间隔里又来的 401 不丢，到点补问：头一次问的时候也许还没失效 */
const GAP = 10_000;
let at = -Infinity, timer = /** @type {any} */ (0);
async function ask() {
  timer = 0; at = Date.now();
  if (me.kind === 'none') return;
  try { await api.auth(); }
  catch (x) { if (x?.status === 401 && x.body && typeof x.body === 'object') applyMe(x.body); }
}
/** @param {any} e 接口抛的错 */
export function checkLogin(e) {
  if (!(e?.status === 401 || (e?.status === 404 && me.kind === 'admin')) || me.kind === 'none' || timer) return;
  const wait = at + GAP - Date.now();
  if (wait > 0) timer = setTimeout(ask, wait); else ask();
}
/** 只知道没读到、说不出是哪种错的（取数在 lib/ 里的几家只回成败）：也问一次，不然点多少次重试都没用 */
export function doubtLogin() { if (!ui.offline) checkLogin({ status: 401 }); }
