// 设置的对外入口：App.svelte、窗口 chrome 只引它。新外壳按需加载，这里只有开关、挑哪一套、请求关闭。
// 桌面的快速提问小窗不许引它：那边打开设置走 lib/settingsNav.svelte.js。
import { openSettings } from '../lib/settingsNav.svelte.js';
import { openPluginNative } from './plugin.js';

export { host, hostSettings, requestCloseSettings, shellProps } from './host.svelte.js';
export { default as SettingsWait } from './Wait.svelte';
export { chooseShell, openInNew } from './flag.svelte.js';

/** 打开插件的控制面板，从哪来都走它 @param {string} id */
export const openPlugin = (id) => { if (!openPluginNative(id)) openSettings({ page: 'plugins/panel', arg: id }); };

// —— 只在开发构建里用（app-main.js 的 ?settings-window）——
export const loadShellForDev = () => import('./bundle.js').then((m) => m.Shell);
export const loadSampler = () => (import.meta.env.DEV ? import('./dev/sampler.js') : null);
if (import.meta.env.DEV) import('./dev/qa.js');   // 拨测脚本的把手
