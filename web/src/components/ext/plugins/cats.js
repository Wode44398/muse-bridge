// 功能扩展的分类与字形（原在 PluginsPanel.svelte 里，新版的面板和「bridge 自带」抽屉共用，拆出来）。
// 顺序即抽屉里各组的顺序。
import { t, tc } from '../../../lib/i18n.js';

export const CATS = [
  { key: 'agent-tools', label: t('Claude 的工具'), g: '<path d="M14.6 5.4a3.6 3.6 0 0 0-4.7 4.7l-5.4 5.4a1.6 1.6 0 0 0 2.3 2.3l5.4-5.4a3.6 3.6 0 0 0 4.7-4.7l-2.2 2.2-2.3-.3-.3-2.3z"/>' },
  { key: 'automation', label: t('自动化'), g: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4.2l2.8 1.6"/>' },
  { key: 'devices', label: t('设备与手机'), g: '<rect x="3.5" y="5" width="12" height="9" rx="1.5"/><path d="M7 18.5h5M9.5 14v4.5"/><rect x="16.5" y="9" width="4.5" height="9.5" rx="1.2"/>' },
  { key: 'sharing', label: t('分享'), g: '<path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-.8.8"/><path d="M13.5 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l.8-.8"/>' },
  { key: 'integration', label: t('对接'), g: '<path d="M9 3.5V8M15 3.5V8"/><path d="M7 8h10v3.2a5 5 0 0 1-10 0z"/><path d="M12 16.2v4.3"/>' },
  { key: 'network', label: t('网络与访问'), g: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.3 2.3 3.4 5 3.4 8s-1.1 5.7-3.4 8c-2.3-2.3-3.4-5-3.4-8S9.7 6.3 12 4z"/>' },
  { key: 'appearance', label: t('外观'), g: '<path d="M12 4a8 8 0 1 0 0 16c1.2 0 1.8-.8 1.5-1.8-.4-1.1.3-2.2 1.5-2.2H17a3 3 0 0 0 3-3A8 8 0 0 0 12 4z"/><circle cx="8" cy="11" r="1"/><circle cx="11" cy="7.8" r="1"/><circle cx="15" cy="8.6" r="1"/>' },
  // 应用：插件市场 / 已装列表里 category: 'app' 的一类，字形是四格应用图标
  { key: 'app', label: tc('插件', '应用'), g: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>' },
  { key: 'system', label: t('系统'), g: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6"/>' },
];
export const PLUGIN_G = '<path d="M10 4.5a1.8 1.8 0 1 1 3.6 0H17a1.4 1.4 0 0 1 1.4 1.4v3.3a1.8 1.8 0 1 0 0 3.6v3.3A1.4 1.4 0 0 1 17 17.5h-3.3a1.8 1.8 0 1 0-3.6 0H7a1.4 1.4 0 0 1-1.4-1.4v-3.4a1.8 1.8 0 1 1 0-3.6V5.9A1.4 1.4 0 0 1 7 4.5z"/>';
export const svg = (g, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${g}</svg>`;
export const glyph = (p) => svg(CATS.find((c) => c.key === p.category)?.g || PLUGIN_G);
