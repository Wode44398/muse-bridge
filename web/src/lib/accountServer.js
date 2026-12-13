// 「连着哪台服务器」：主页账户卡、设置 › 账户的头部和「服务器」那一组共用。
// App（离线壳）里是本机存的服务器档案（名字 + 档案颜色，可以存好几台、切换）；网页里只有当前地址，本机打开的写「这台电脑」。
// 档案存在本机、不是响应式的；换服务器是整页重载，所以每次要用时现读即可。
import { t } from './i18n.js';
import { activeProfile, canSwitchServers, hostLabel, listProfiles } from './serverProfiles.js';

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;

/** 当前这台：{ name, host, color }（网页里没有档案颜色，color 为空）。 */
export function currentServer() {
  if (canSwitchServers()) {
    const p = activeProfile();
    if (p) return { id: p.id, name: p.name, host: hostLabel(p.base) || p.name, color: p.color };
  }
  try {
    if (LOOPBACK.test(location.hostname)) return { id: '', name: t('这台电脑'), host: location.host, color: '' };
    return { id: '', name: hostLabel(location.origin), host: location.host, color: '' };
  } catch { return { id: '', name: '', host: '', color: '' }; }
}

/** 这台设备上存着的别的服务器（只有 App 里有；连都没连上过的空档案不算）。 */
export function otherServers() {
  if (!canSwitchServers()) return [];
  return listProfiles().filter((p) => !p.pending && !p.active).map((p) => ({ id: p.id, name: p.name, host: hostLabel(p.base) || p.name, color: p.color }));
}

/** 字母头：档案名的第一个字 */
export const serverInitial = (name) => { const ch = [...String(name || '').trim()][0] || '·'; return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch; };
