// 能去的地方：主页上的入口（内置分页 + 插件应用，顺序与隐藏照主页的布局）、工作空间、设置、主页本身。
//   { id, key, label, keys, agent?（四家用各自的标志）, icon?（线稿图形名）, img?（插件应用的图标地址）, app? }
import { ui, me, screenOn } from '../state.svelte.js';
import { homeItems } from '../homeLayout.svelte.js';
import { appIconUrl, openApp } from '../pluginApps.svelte.js';
import { agentOfScreen } from '../collab/agents.js';
import { gotoScreen } from '../claudeHandoff.js';
import { openSettings } from '../settingsNav.svelte.js';
import { canOpenPageInWindow, openPageInWindow } from '../windowPage.svelte.js';
import { t } from '../i18n.js';
import { PAGE_KEYS } from './aliases.js';


export function pageItems() {
  if (me.kind === 'none') return [];
  const out = [];
  for (const e of homeItems()) {
    if (e.kind === 'app') out.push({ id: e.key, key: e.key, label: e.label, keys: [e.app?.pluginName, e.app?.plugin].filter(Boolean).join(' '), app: e.app, img: appIconUrl(e.app, ui.theme !== 'dark') || '', icon: 'grid' });
    else if (screenOn(e.key)) out.push({ id: e.key, key: e.key, label: e.label, keys: PAGE_KEYS[e.key] || '', agent: agentOfScreen(e.key) || '', icon: e.key === 'studio' ? 'image' : 'grid' });
  }
  out.push({ id: 'files', key: 'files', label: t('工作空间'), keys: PAGE_KEYS.files, icon: 'folder' });
  out.push({ id: 'settings', key: 'settings', label: t('设置'), keys: PAGE_KEYS.settings, icon: 'sliders' });
  if (ui.screen !== 'home') out.push({ id: 'home', key: 'home', label: t('主页'), keys: PAGE_KEYS.home, icon: 'grid' });
  return out;
}

/** at：从哪个元素长出来（{ from, radius }），空 = 从主页上的入口；signal：中途叫停（插件应用要先取票，等到一半收起面板就不开了） */
export async function openPageItem(p, at = {}) {
  if (p.app) return openApp(p.app, at);
  if (p.key === 'settings') return openSettings();
  return gotoScreen(p.key, at);
}
export const canWindow = (p) => !p.app && p.key !== 'settings' && p.key !== 'home' && canOpenPageInWindow();
export const windowPageItem = (p) => openPageInWindow(p.key, { title: p.label });
