// 管理插件：清单、每个插件、市场条目各是一页，共用这一份数据；总线只听一处。换了人就换一份。
import { api, authHeaders } from '../../lib/api.js';
import { apiUrl } from '../../lib/server.js';
import { busOn } from '../../lib/bus.js';
import { PluginStore } from '../../lib/pluginStore.svelte.js';
import { plText } from '../../lib/pluginPanels.svelte.js';
import { errorText } from '../../lib/adminUserChange.js';
import { t, tr } from '../../lib/i18n.js';
import { Modules } from '../../components/ext/plugins/modules.svelte.js';
import { loadPending } from '../restart.svelte.js';
import { whoKey } from '../who.js';
import { loadModules } from './modules.svelte.js';
import { panelConfirm, panelToast } from './panel-ask.js';

let cur = /** @type {{ who: string, store: PluginStore, mods: Modules } | null} */ (null);
export function plugins() {
  const who = whoKey();
  if (cur?.who !== who) {
    cur?.mods.stop();
    const mods = new Modules({ toast: panelToast, confirm: panelConfirm });
    // 装卸了分页：根页列哪几个、待重启的更改跟着变。下载时每秒半重读一次，没有变化的不跟着再问一圈
    const sig = () => JSON.stringify(mods.list.map((m) => [m.id, m.installed, m.pending]));
    mods.mutate = (fn) => { const was = sig(); fn(); if (sig() !== was) { loadModules(); loadPending(); } };
    cur = { who, store: new PluginStore(), mods };
  }
  return cur;
}
export const nameOf = (p) => (p ? plText(p, 'name', p.name || p.id) : '');
export const pluginOf = (id) => (plugins().store.data?.plugins || []).find((p) => p.id === id) || null;

/* —— 市场条目 —— 地址里写「哪个市场:哪一个」，同一个 id 两边可能都有 */
export const entryArg = (x) => `${x.channel === 'community' ? 'community' : 'official'}:${x.id}`;
export function entryOf(arg = '') {
  const i = arg.indexOf(':'), ch = arg.slice(0, i), id = arg.slice(i + 1), m = plugins().store.mkt;
  return { id, ch, x: ((ch === 'community' ? m?.community?.plugins : m?.plugins) || []).find((x) => x.id === id) || null };
}

/* —— 取数与总线 —— */
export async function loadPlugins() { const p = plugins(); const [ok] = await Promise.all([p.store.load(), p.store.loadMarket(), p.mods.load()]); return ok; }
let on = 0, off = () => {}, left = 0;
/** 手上这份一直有总线跟着：刚从同一组的另一页过来（两页交接时有一瞬谁都不在场）。隔了一阵没人听着的，改动会漏，要重取 */
export const followed = () => on > 0 || Date.now() - left < 1000;
/** 页面在场时听总线：别的设备改了、后台装完了，当场跟上。几页同时在场只听一份 */
export function watchPlugins() {
  if (!on++) off = busOn((ev) => {
    const p = plugins();
    if (ev?.type === 'plugins.changed') loadPlugins();
    else if (ev?.type === 'modules.job') p.mods.onJob(ev);
    else if (ev?.type === 'plugins.market') p.store.loadMarket();
    else if (ev?.type === 'plugins.status') p.store.onStatus(ev);
    else if (ev?.type === 'agents.changed') p.mods.load();
  });
  return () => { if (!--on) { left = Date.now(); off(); cur?.mods.stop(); } };
}

/* —— 安装 —— 没装上的抛出去，由叫它的那一处写在原地；装上了的（启用不了也算）用提示条说 */
function done(r) {
  const S = plugins().store, p = r?.plugin;
  if (Array.isArray(r?.plugins)) S.data = { plugins: r.plugins, restartPending: !!r.restartPending };
  loadPending();
  return p;
}
function tell(p, local = false) {
  const name = nameOf(p), bad = p?.status === 'error', reason = tr(p?.error || '');
  panelToast(bad ? (local ? t('已登记「{name}」，但启用失败：{reason}', { name, reason }) : t('已安装「{name}」，但启用失败：{reason}', { name, reason }))
    : local ? t('已登记「{name}」', { name }) : p?.pendingRestart ? t('已更新「{name}」，重启 Bridge 后生效', { name }) : t('已安装「{name}」', { name }), bad);
}
let zip = $state(false);
/** 正在上传、安装一个 ZIP */
export const zipping = () => zip;
/** @param {File} file */
export async function installZip(file) {
  if (!/\.zip$/i.test(file.name)) { panelToast(t('插件包须为 .zip 文件'), true); return; }
  if (zip) return;
  zip = true;
  try {
    const res = await fetch(apiUrl('/api/plugins/install'), { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/zip' }, body: file });
    let r = null; try { r = await res.json(); } catch {}
    if (!res.ok) throw new Error(r?.error || 'HTTP ' + res.status);
    tell(done(r));
  } catch (e) { panelToast(tr(errorText(e)), true); }
  finally { zip = false; }
}
/** @param {{ github: string } | { path: string }} from */
export async function installFrom(from) {
  tell(done(await api.post('/api/plugins/install', from).catch((e) => { throw new Error(tr(errorText(e))); })), 'path' in from);
}
/** 请用户挑一个文件，挑了才往下做：不等它，有的系统取消了不告诉页面。点按以后立刻调，晚了浏览器不让弹 @param {string} accept @param {(f: File) => void} then */
export function pickFile(accept, then) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = accept;
  i.onchange = () => { const f = i.files?.[0]; if (f) then(f); };
  i.click();
}
