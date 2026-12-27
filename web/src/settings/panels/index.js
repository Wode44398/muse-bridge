// 面板登记表：清单里 { type: 'panel', panel: '名字' }、{ sheet: '名字' } 和页上的 hero 都从这里找组件。
// 加一个 .svelte 就自动收进来，按需加载，空闲时预取：
//   ./名字.svelte、./sheets/名字.svelte、./heroes/名字.svelte            写「名字」
//   ../ext/<家>/panels/ 下同样三处                                      写「家/名字」：几家都会有叫「账号」「额度」的，不带家名就分不开
// 「服务器连接」「软件更新」「关于」和登录用到的要写进 PINNED：断线时设置里就靠它们，不能等临时下载。键写「种类:名字」，如 'panel:Connection'。
import { quietPreload } from '../../lib/staleGuard.js';
import { chunk } from '../chunk.js';
import { nameOf } from './names.js';
import SignIn from './SignIn.svelte';
import ServerAddress from './sheets/ServerAddress.svelte';

const PINNED = { 'panel:SignIn': SignIn, 'sheet:ServerAddress': ServerAddress };

const PANELS = import.meta.glob(['./*.svelte', '../ext/*/panels/*.svelte'], { import: 'default' });
const SHEETS = import.meta.glob(['./sheets/*.svelte', '../ext/*/panels/sheets/*.svelte'], { import: 'default' });
const HEROES = import.meta.glob(['./heroes/*.svelte', '../ext/*/panels/heroes/*.svelte'], { import: 'default' });

/** @typedef {'panel' | 'sheet' | 'hero'} Kind */
const all = new Map();
for (const [kind, glob] of Object.entries({ panel: PANELS, sheet: SHEETS, hero: HEROES })) for (const [path, load] of Object.entries(glob)) all.set(`${kind}:${nameOf(path)}`, { path, load });
/** 三种各有各的名字，同名的面板和弹层互不相干 */
const got = new Map(Object.entries(PINNED));
const keyOf = (name, kind) => `${kind}:${name}`;

/** 开发用的样例页临时放一个进来，正式构建里没有人调 @param {string} name @param {Kind} kind @param {() => Promise<any>} load */
export const registerPanel = (name, kind, load) => { all.set(keyOf(name, kind), { path: '../ext/', load }); };

/** 已经在手上的，同步就能画；没有回 undefined @param {string} name @param {Kind} [kind] */
export const panelNow = (name, kind = 'panel') => got.get(keyOf(name, kind));
/** @param {string} name @param {Kind} [kind] @param {boolean} [ahead] 空闲时先取：没有人在等，没取到就算了，不能为它整页刷新 */
export async function loadPanel(name, kind = 'panel', ahead = false) {
  const k = keyOf(name, kind);
  if (got.has(k)) return got.get(k);
  const e = all.get(k);
  if (!e) throw new Error(`没有这个面板：${k}`);   // i18n-ignore 清单写错了，单测先拦下
  const C = await (ahead ? quietPreload(e.load) : chunk(e.load));
  if (!C) throw new Error('stale');   // 分块过期：lib/staleGuard.js 正在整页刷新
  got.set(k, C);
  return C;
}
let warmed = false;
/** 空闲时先取上，点进去那一下就是完整的。扩展的不预取：没开的那几家不该白下载 */
export function warmPanels() {
  if (warmed) return;
  warmed = true;
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1200));
  idle(() => { for (const [k, e] of all) if (!e.path.startsWith('../ext/')) loadPanel(k.slice(k.indexOf(':') + 1), /** @type {Kind} */ (k.slice(0, k.indexOf(':'))), true).catch(() => {}); });
}
