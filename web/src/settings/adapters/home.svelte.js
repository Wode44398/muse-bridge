// 适配层 · 主页布局：主页（手机的方块、桌面的 Dock）上摆哪些入口、按什么次序。只存本机（bridge-prefs.homeLayout），读写都在 lib/homeLayout。
import { prefs, ui } from '../../lib/state.svelte.js';
import { builtinHomeIcon, homeView, moveHomeEntry, resetHomeLayout, setHomeHidden } from '../../lib/homeLayout.svelte.js';
import { appIconUrl } from '../../lib/pluginApps.svelte.js';
import { uiIcon } from '../../lib/pluginUi.svelte.js';
import { t } from '../../lib/i18n.js';
import { ready } from './cell.js';

const view = $derived(homeView());
const entries = $derived(view.ordered.filter(Boolean));
const more = $derived(new Set(view.overflow.map((e) => e?.key)));
const changed = $derived(!!(prefs.homeLayout?.order?.length || prefs.homeLayout?.hidden?.length));

/** 入口的图标：图片地址，或 SVG 源码（插件只给了内置图标名） */
function iconOf(e) {
  const light = ui.theme === 'light';
  if (e.kind === 'builtin') return { src: builtinHomeIcon(e.key, { light }) };
  const src = appIconUrl(e.app, light);
  return src ? { src } : { svg: uiIcon(e.app?.icon?.name) };
}
// 「更多」这句在前面：手机一行窄，插件名长了会把它挤掉，而它才是这一项此刻的状态
const subOf = (e) => [more.has(e.key) ? t('位于「更多」中') : '', e.kind === 'app' ? e.app?.pluginName || '' : ''].filter(Boolean).join(' · ');

/** 面板 panels/HomeLayout.svelte 画的一串 */
export const homeEntries = () => entries.map((e) => ({ id: e.key, title: e.label, sub: subOf(e), icon: iconOf(e) }));

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'home', local: true, standalone: true,
  load: async () => true,
  cell(key, at) {
    if (key === 'changed') return ready(changed);
    if (key === 'state') return ready(changed, { text: changed ? t('已调整') : t('默认') });
    if (key === 'shown') return ready(!view.hidden.has(at?.item || ''));
    return undefined;
  },
  async send(key, v, at) { if (key === 'shown' && at?.item) setHomeHidden(at.item, !v); return {}; },
  async act(key, at) {
    if (key === 'reset') resetHomeLayout();
    else if (at?.item) moveHomeEntry(at.item, key === 'up' ? -1 : 1);
  },
};
