// 平台托管的实例会休眠。连不上时平台替它回答「睡着了 / 正在启动 / 维护中 / 不可用」（server.js 探活时认出来），
// 这里负责用这台设备原有的登录把它叫醒。自己部署的服务器永远走不到这里。
import { authHeaders } from './api.js';
import { getServerBase, isOffline, probeSoon, setFleetListener } from './server.js';
import { isNativeDesktop } from './nativeDesktop.js';
import { openExternalUrl } from './pluginUi.svelte.js';
import { portalOrigin } from '../../../src/config/fleet-portal.mjs';

/** state：'' | asleep | starting | busy | unavailable；denied：这台设备的登录已失效，只能回门户 */
export const fleetNap = $state({ state: '', portal: '', error: '', denied: false });

let waking = false;
export async function wakeInstance() {
  if (waking) return;
  waking = true;
  fleetNap.error = '';
  try {
    const r = await fetch(getServerBase() + '/_fleet/wake', { method: 'POST', headers: authHeaders(), credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (r.ok) fleetNap.state = d.state || 'starting';
    else { fleetNap.error = d.error || ''; fleetNap.denied = r.status === 401; }
  } catch { /* 网络问题由探活接着报 */ }
  finally { waking = false; probeSoon(); }
}

export function openPortal() {
  const url = portalOrigin(fleetNap.portal);
  if (!url) return;
  if (isNativeDesktop() || isOffline() || window.AndroidStore) openExternalUrl(url);
  else location.assign(url);
}

export function startFleetWake() {
  setFleetListener((info) => {
    const was = fleetNap.state;
    fleetNap.state = info?.state || '';
    fleetNap.portal = info?.portal || '';
    if (!info || info.state !== was) { fleetNap.error = ''; fleetNap.denied = false; }
    // 只有空闲休眠的才自动叫醒，而且要有人正看着屏幕。管理员手动停的不自动开，否则一个开着的页面就能让「停止」失效。
    if (info?.state === 'asleep' && info.auto && !fleetNap.error && !document.hidden) wakeInstance();
  });
}
