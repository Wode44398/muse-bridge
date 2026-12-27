// 适配层 · 获取 App 与桌面客户端：这台服务器手里有哪些安装包。二维码由面板自己画（panels/AppQr.svelte）。
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { asked } from '../../lib/latestRead.js';
import { api, getToken } from '../../lib/api.js';
import { apiUrl } from '../../lib/server.js';
import { appDownloadUrls, fetchLatest, fetchServerInfo } from '../../lib/appUpdate.js';
import { isNativeDesktop } from '../../lib/nativeDesktop.js';
import { inAndroidApp } from '../../lib/pluginPanels.svelte.js';
import { updateInfo } from '../../lib/updateStore.svelte.js';
import { whoKey } from '../who.js';
import { ready } from './cell.js';

/** @typedef {import('../manifest/types').Cell} Cell */
const web = !isNativeDesktop() && !inAndroidApp();
/** 三份各读各的：查桌面客户端的发布清单可能要几秒，不拖着另外两份 */
const got = $state(/** @type {Record<'info' | 'app' | 'desktop', { v: any, load: Cell['load'] }>} */ ({ info: { v: null, load: 'loading' }, app: { v: null, load: 'loading' }, desktop: { v: null, load: 'loading' } }));
let readAt = 0, reader = '';

async function load(force = false) {
  if (me.kind === 'none' || inAndroidApp()) return true;
  const who = whoKey();
  if (!force && reader === who && Date.now() - readAt < 30_000) return true;
  if (reader !== who) for (const x of Object.values(got)) { x.v = null; x.load = 'loading'; }
  reader = who; readAt = Date.now();
  const read = async (key, ask) => {
    const x = got[key];
    try { const v = await asked(ask()); if (reader === who) { x.v = v; x.load = 'ready'; } return true; }
    catch { if (reader === who) x.load = x.v ? 'stale' : 'failed'; return false; }
  };
  const all = await Promise.all([read('info', fetchServerInfo), read('app', fetchLatest), ...(web ? [read('desktop', () => api.get('/api/app/desktop'))] : [])]);
  if (all.includes(false)) readAt = 0;
  return !all.includes(false);
}

const info = () => got.info.v;
const app = () => got.app.v || updateInfo.latest;
/** 单人服务器才出码：多人服务器上下载要先登录，相机扫开的浏览器还没登录 */
const scannable = () => { const u = appDownloadUrls(info()); return !!(info() && !info().multiUser && app()?.available && (u.pub || u.lan)); };
const size = (n) => (n > 0 ? (n / 1048576).toFixed(n >= 100 * 1048576 ? 0 : 1) + ' MB' : '');
/** @param {{ v: any, load: Cell['load'] }} x @param {string} name @param {number} bytes */
const pack = (x, name, bytes) => (!x.v && x.load !== 'ready' ? ready(undefined, { load: x.load }) : ready(!!x.v?.available, { load: x.load, text: x.v?.available ? [name, size(bytes)].filter(Boolean).join(' · ') : t('暂无可用版本') }));

/** @type {Record<string, () => Cell | null>} */
const CELLS = {
  // 网页有两个下载，二维码出不出都有内容；桌面客户端只有二维码，出不了码时整页不出
  any: () => {
    const gap = web ? undefined : [got.info, got.app].find((x) => !x.v && x.load !== 'ready');
    return gap ? ready(undefined, { load: gap.load }) : ready(web || scannable());
  },
  qr: () => ready(scannable()),
  desktop: () => pack(got.desktop, got.desktop.v?.version, got.desktop.v?.size),
  desktopPage: () => ready(got.desktop.v?.page || ''),
  android: () => pack(got.app, got.app.v?.name, got.app.v?.size),
  androidPage: () => ready(got.app.v?.releasePage || ''),
};

/** 普通链接带不上登录信息，令牌放在地址里；用 download 属性的链接去取，不进浏览器的历史 @param {string} path */
function fetchFile(path) {
  const tok = getToken(), a = document.createElement('a');
  a.href = apiUrl(path + (tok ? '?token=' + encodeURIComponent(tok) : '')); a.download = ''; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
}
const open = (url) => { if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener'); };
const ACTS = {
  getDesktop: () => fetchFile(got.desktop.v?.url || '/download/windows'),
  getAndroid: () => fetchFile(got.app.v?.pageUrl || '/download/android'),
  openDesktop: () => open(got.desktop.v?.page || ''),
  openAndroid: () => open(got.app.v?.releasePage || ''),
};

export const serverInfoNow = info;

/** @type {import('../manifest/types').Adapter} */
export default { id: 'download', load, cell: (key) => CELLS[key]?.(), async act(key) { ACTS[key]?.(); } };
