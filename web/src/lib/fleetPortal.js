import { portalOrigin } from '../../../src/config/fleet-portal.mjs';
import { me } from './state.svelte.js';
import { isOffline } from './server.js';
import { isNativeDesktop } from './nativeDesktop.js';
import { openExternalUrl } from './pluginUi.svelte.js';

/** 平台托管实例的信息（/api/auth 的 features.fleet）；自己部署的服务器恒为 null。 */
export const fleetInfo = () => (me.kind === 'admin' && me.features?.fleet) || null;

export function fleetPortal() {
  return portalOrigin(fleetInfo()?.portal);
}

// 门户是另一个网站，有自己的登录。网页里直接跳过去；手机 App 和桌面客户端的窗口只装得下 Bridge 自己，交给系统浏览器打开。
export function returnToPortal() {
  const url = fleetPortal();
  if (!url) return;
  if (isNativeDesktop() || isOffline() || window.AndroidStore) openExternalUrl(url);
  else window.location.assign(url);
}
