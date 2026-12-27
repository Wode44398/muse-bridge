// 适配层登记表。清单里写的「适配层.键」都从这里找到读写它的那一份；外壳、清单都不直接引某个适配层。
// 本目录加一个 *.svelte.js、默认导出一个 Adapter 就自动收进来。源码在扩展里的（Codex、Antigravity、dimensio、Media Studio）
// 放在 ../ext/<家>/index.js，进它的页或搜索命中时才加载，没加载前一律答「还没取过数」。
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { quietPreload } from '../../lib/staleGuard.js';
import { chunk, recovered } from '../chunk.js';
import { splitRef } from '../core/refs.js';
import { doubtLogin } from '../login.js';

/** @typedef {import('../manifest/types').Adapter} Adapter */

/** @type {SvelteMap<string, Adapter>} */
const reg = new SvelteMap();
/** @param {Adapter} a */
export const register = (a) => { reg.set(a.id, a); };

for (const m of Object.values(import.meta.glob('./*.svelte.js', { eager: true, import: 'default' }))) register(/** @type {Adapter} */ (m));

const EXT = new Map(Object.entries(import.meta.glob('../ext/*/index.js')).map(([p, load]) => [p.split('/')[2], load]));
/** 开发用的样例页拿它造一家假的扩展，正式构建里没有人调 @param {string} name @param {() => Promise<any>} load */
export const registerExt = (name, load) => { EXT.set(name, load); };
/** 适配层归哪一家扩展：一家可以带好几份，名字以家名开头再接大写字母（codex、codexPool） @param {string} id */
export const extOf = (id) => [...EXT.keys()].find((x) => id === x || (id.startsWith(x) && /[A-Z]/.test(id[x.length])));
const loading = new Map();
/** 没取到的扩展：它的行要画「读取失败」，不能一直像是还没读 */
const lost = new SvelteSet();
/** 适配层还没进来时加载它那一家扩展；没有这一家什么也不做 @param {string} id @param {boolean} [ahead] 空闲时先取：没取到不算数，点进去再取 @returns {Promise<void> | undefined} */
export function loadExt(id, ahead = false) {
  const name = extOf(id), load = name && EXT.get(name);
  if (!load) return undefined;
  const now = loading.get(name);
  // 赶上空闲时先取的那一次：它没取到是不作声的，这里要用，得自己再取
  if (now) return ahead ? now : now.then(() => (reg.has(id) || lost.has(name) ? undefined : loadExt(id)));
  const p = (ahead ? quietPreload(load) : chunk(load)).then((m) => {
    if (!m?.default) throw new Error('stale');   // 分块过期，lib/staleGuard.js 正在整页刷新
    for (const a of [m.default].flat()) register(a);
    if (reg.has(id) || ahead) lost.delete(name); else { lost.add(name); complain(`扩展 ${name} 里没有适配层 ${id}`); }   // i18n-ignore
  }).catch((e) => { if (!ahead && !recovered(e)) lost.add(name); }).finally(() => { loading.delete(name); });
  loading.set(name, p);
  return p;
}
/** 每个适配层上一次读成功的时刻：读取失败时要说得出屏幕上的是几点的数据 @type {SvelteMap<string, number>} */
export const readAt = new SvelteMap();
/** 取数，记下时刻 @param {Adapter} a @param {boolean} [force] @returns {Promise<boolean>} */
export const readFrom = (a, force) => Promise.resolve(a.load(force)).then((ok) => { if (ok) readAt.set(a.id, Date.now()); else doubtLogin(); return ok; });
/** 重新取数；扩展没取到的连它一起重取 @param {string} id @returns {Promise<unknown>} */
export const reloadAdapter = (id) => { const a = reg.get(id); return Promise.resolve(a ? readFrom(a, true) : loadExt(id)).catch(() => false); };

export { splitRef };
/** @param {string} id */
export const adapter = (id) => reg.get(id);
/** @param {string} ref */
export const adapterOf = (ref) => reg.get(splitRef(ref)[0]);

const IDLE = Object.freeze({ value: undefined, state: 'ok', load: 'idle' }), LOST = Object.freeze({ value: undefined, state: 'ok', load: 'failed' });
/** 适配层还没进来时代它答：还没取过数，或没取到 @param {string} id @returns {import('../manifest/types').Cell} */
const absent = (id) => { const name = lost.size ? extOf(id) : ''; return /** @type {any} */ (name && lost.has(name) ? LOST : IDLE); };
/** 注册表行的描述，适配层还没进来时同上 @param {string} ref */
export const describeOf = (ref) => { const [id, key] = splitRef(ref), a = reg.get(id); return a ? a.describe?.(key) : { load: absent(id).load }; };
const told = new Set();
/** 开发构建里把清单写错的地方报到控制台，一处只报一次；拨测脚本按这个前缀判失败 @param {string} msg */
export function complain(msg) {
  if (!import.meta.env.DEV || told.has(msg)) return;
  told.add(msg);
  console.error('[设置清单] ' + msg);   // i18n-ignore 给写清单的人看
}

/**
 * 一项现在的样子。适配层还没进来的回「还没取过数」，它那家扩展取不到时回「读取失败」；undefined 是键写错了；null 是旧服务器、旧客户端没给这一项。
 * @param {string} ref @param {import('../manifest/types').At} [at]
 * @returns {import('../manifest/types').Cell | null | undefined}
 */
export function cellOf(ref, at) {
  const [id, key] = splitRef(ref);
  const a = reg.get(id);
  if (!a) return absent(id);
  const c = a.cell(key, at);
  if (c === undefined) complain(`${ref}：适配层 ${id} 没有这个键`);   // i18n-ignore
  return c;
}

/** 此刻只有快照、或还没加载：值能看，不能就地改 @param {string} id */
export const frozen = (id) => { const a = reg.get(id); return !a || !!a.lazy; };
const says = (v, key) => (typeof v === 'function' ? v(key) : !!v);
/** 只存在本机：断线也能改，写了就算数 @param {Adapter} a @param {string} key */
export const isLocal = (a, key) => says(a.local, key);
/** 要不要经过 Bridge 服务器：问桌面客户端、安卓 App 的不经过，服务器断线时照样能改 @param {Adapter} a @param {string} key */
export const viaServer = (a, key) => !isLocal(a, key) && !says(a.direct, key);
