// 适配层 · 关于：版本号，和更新日志有没有没看过的。
// 「版本」是眼前这个界面的：安卓 App 装着的那一份，网页与桌面客户端的界面由服务器发，就是服务器的版本。
import { withTimeout } from '../../lib/adminUserChange.js';
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { DISTRO } from '../../lib/distro.js';
import { desktopVersionInfo, fetchLatest, nativeInfo } from '../../lib/appUpdate.js';
import { clSeen, refreshChangelogSeen } from '../../lib/changelog/seen.svelte.js';
import { isNativeDesktop } from '../../lib/nativeDesktop.js';
import { inAndroidApp } from '../../lib/pluginPanels.svelte.js';
import { updateInfo } from '../../lib/updateStore.svelte.js';
import { ready } from './cell.js';

/** @typedef {import('../manifest/types').Cell} Cell */
const app = inAndroidApp() ? nativeInfo() : null, desk = isNativeDesktop();
let client = $state('');
let failed = $state(false);
/** 所连服务器的版本。旧服务器不分开给，只有安装包的那一份 @returns {{ code: number, name: string } | undefined} */
const server = () => updateInfo.latest?.server || updateInfo.latest || undefined;
/** 旧 App 只说得出构建号：照写构建号，不能拿服务器的版本冒充 */
const mine = () => app || server();
const v = (name) => String(name || '').replace(/^v/, '');

/** 问服务器才知道的 @param {unknown} value @param {string} text @returns {Cell} */
const asked = (value, text) => ready(value, { text, load: value ? 'ready' : failed ? 'failed' : 'loading' });

/** @type {Record<string, () => Cell | null>} */
const CELLS = {
  version: () => asked(mine()?.name || mine()?.code, v(mine()?.name) || String(mine()?.code ?? '')),
  product: () => asked(mine()?.name || mine()?.code, [DISTRO.brand, v(mine()?.name)].filter(Boolean).join(' ')),
  build: () => asked(mine()?.code, String(mine()?.code ?? '')),
  client: () => (desk && client ? ready(client, { text: v(client) }) : null),
  // 安卓 App 的界面在安装包里，和服务器可能不是同一版
  server: () => (app ? asked(server()?.name, v(server()?.name)) : null),
  unread: () => ready(clSeen.newer > 0),
  news: () => ready(clSeen.newer, { text: clSeen.newer ? t('新 {n} 版', { n: clSeen.newer }) : '' }),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'about',
  async load(force = false) {
    if (me.kind !== 'none') refreshChangelogSeen();
    if (desk && !client) desktopVersionInfo().then((x) => { client = x?.version || ''; });
    if (!force && updateInfo.latest && Date.now() - updateInfo.checkedAt < 5 * 60_000) return true;
    try { await withTimeout(fetchLatest(), 30_000); failed = false; return true; }
    catch { failed = true; return false; }
  },
  cell: (key) => CELLS[key]?.(),
};
