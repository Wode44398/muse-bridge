// 打开插件的控制面板：网页和桌面客户端嵌在设置里；手机 App 的原生桥会注入所有帧，插件页面不能嵌，交给原生另起一页。
// 根页、搜索、直达都走这里，否则总有一处会在 App 里把它嵌进来。
import { inAndroidApp, openPluginStandalone, panelTitle, pluginPanels } from '../lib/pluginPanels.svelte.js';
import { showToast } from '../lib/toast.svelte.js';
import { t, tr } from '../lib/i18n.js';

/** 交给原生打开了就回真，设置这边不用再动 @param {string} id */
export function openPluginNative(id) {
  if (!inAndroidApp()) return false;
  openPluginStandalone(id, { title: panelTitle(pluginPanels.list.find((p) => p.id === id)) })
    .catch((e) => showToast(tr(e?.body?.error || e?.message || '') || t('操作失败'), 'err'));
  return true;
}
