// 装在此电脑上的服务器在桌面客户端那边的两样：进程状态与偏好。只问 clientProcess()：连着远端服务器时它是空的，本机那一套谁都不碰。
import { refused } from '../adapters/cell.js';
import { t, tr } from '../../lib/i18n.js';
import { clientProcess } from './server.svelte.js';

/** value：{ managed, confirmQuit, keepOnline, onBattery, autoOpen }，旧客户端没有 prefs()，是 null */
export const localPrefs = $state({ value: /** @type {any} */ (undefined), failed: false });
export const localStatus = $state({ value: /** @type {any} */ (undefined), failed: false });

async function read(into, get) { try { into.value = (await get()) || null; into.failed = false; return true; } catch { into.failed = true; return false; } }
let watching = false;
/** 状态变了客户端会推：掉线时这一行也得说得准，所以读过一次就一直听着 */
export function loadLocal() {
  const p = clientProcess();
  if (!p) { localPrefs.value = null; localStatus.value = null; return Promise.resolve(true); }
  if (!watching && p.onHealth) { watching = true; p.onHealth(() => { read(localStatus, () => p.status()); }); }
  return Promise.all([read(localStatus, () => p.status()), typeof p.prefs === 'function' ? read(localPrefs, () => p.prefs()) : ((localPrefs.value = null), true)]).then((r) => r.every(Boolean));
}
/** 客户端回什么就画什么 @param {string} key @param {boolean} v */
export async function setLocalPref(key, v) {
  const p = clientProcess(), r = p && (await p.setPrefs({ [key]: !!v }));
  if (r?.ok === false) throw refused(tr(r.error || '') || t('操作失败'));
  if (r && typeof r === 'object') localPrefs.value = { ...localPrefs.value, ...r };
  if (localPrefs.value?.[key] !== !!v) throw refused(t('桌面客户端未保存此设置'));
  return r;
}
