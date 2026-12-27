// 插件面板（第三方插件清单里的 ui.panel）：当前用户能看到哪些，以及怎么打开。
//
// 桌面设置侧栏、手机设置都按 pluginPanels.list 多出几行；插件开关 / 装卸后总线推 plugins.changed，这里跟着重拉。
// 打开方式：
//   · 网页、桌面壳：嵌在设置里（components/ext/PluginFrame.svelte，不透明源 iframe + 宿主代发请求）；
//   · 手机 App：主 WebView 的原生桥会注入所有帧，iframe 挡不住——交给原生另起一个干净的 WebView 页（AndroidStore.openPluginPage），
//     页面带插件票据（#t=）调接口。旧版 App 没有这个桥就用系统浏览器打开（同样带票）。

import { api } from './api.js';
import { recall, remember } from './lastKnown.js';
import { apiUrl, getServerBase } from './server.js';
import { busOn } from './bus.js';
import { isEn, tr } from './i18n.js';

// 起始值是上次拉到的清单（lib/lastKnown）：设置根页「插件」那一组第一帧就在，不会晚一两秒才插进来把下面推开
const lastPanels = recall('plugin.panels');
export const pluginPanels = $state({ list: Array.isArray(lastPanels) ? lastPanels : [], loaded: false });

// 面板标题：英文界面有插件自带的英文标题（清单 ui.panel.titleEn）就用它，否则照旧查 bridge 的字典
export const panelTitle = (p) => (p ? (isEn() && p.titleEn ? p.titleEn : tr(p.title || '')) : '');

// ── 插件自带的英文词条（插件目录 locales/en.json → /api/plugins 每项的 i18n.en）──
// 第三方插件没法往 bridge 的英文字典里加词：英文界面按「字段路径」取它自带的词条，没有再退回 tr(中文)。
// 路径写法：'name'、'description'、'ui.panel.title'、'config.<字段>.label'（也可传数组，键里带点时用）。
const enPick = (p, path) => {
  let v = p?.i18n?.en;
  for (const k of Array.isArray(path) ? path : String(path || '').split('.')) {
    if (!v || typeof v !== 'object') return '';
    v = v[k];
  }
  return typeof v === 'string' && v.trim() ? v : '';
};
export const plText = (p, path, zh) => (isEn() && enPick(p, path)) || tr(zh || '');

// 配置 schema 叠上英文词条（只换展示用的 label / desc / section / placeholder，类型与规则不动），给自动表单用。
// en.json 里 config 的写法与 schema 同构：{ 字段: { label, desc, section, placeholder,
//   fields: { 子字段: {…} }, items: {…}, key: {…}, value: {…}, enum: { 取值: '英文名' } } }
const SPEC_TEXT = ['label', 'desc', 'section', 'placeholder'];
function enSpec(s, e) {
  if (!s || typeof s !== 'object' || !e || typeof e !== 'object') return s;
  const o = { ...s };
  for (const k of SPEC_TEXT) if (typeof e[k] === 'string' && e[k].trim()) o[k] = e[k];
  if (s.fields && e.fields) o.fields = enFields(s.fields, e.fields);
  for (const k of ['items', 'key', 'value']) if (s[k] && e[k]) o[k] = enSpec(s[k], e[k]);
  if (Array.isArray(s.enum) && e.enum && typeof e.enum === 'object') {
    o.enum = s.enum.map((x) => {
      const obj = x && typeof x === 'object';
      const l = e.enum[String(obj ? x.value : x)];
      return typeof l === 'string' && l.trim() ? { ...(obj ? x : {}), value: obj ? x.value : x, label: l } : x;
    });
  }
  return o;
}
function enFields(fields, en) {
  const out = {};
  for (const [k, s] of Object.entries(fields || {})) out[k] = enSpec(s, en && typeof en === 'object' ? en[k] : null);
  return out;
}
export const plSchema = (p) => {
  const en = isEn() ? p?.i18n?.en?.config : null;
  return en && typeof en === 'object' ? enFields(p?.schema, en) : p?.schema || {};
};

let started = false;
export async function loadPluginPanels() {
  try { const r = await api.get('/api/plugins/panels'); pluginPanels.list = Array.isArray(r?.panels) ? r.panels : []; remember('plugin.panels', pluginPanels.list); }
  catch (e) { if (!pluginPanels.list.length || [401, 403, 404].includes(e?.status)) { pluginPanels.list = []; remember('plugin.panels', []); } }
  pluginPanels.loaded = true;
}
export function watchPluginPanels() {
  if (started) return;
  started = true;
  loadPluginPanels();
  busOn((ev) => { if (ev?.type === 'plugins.changed') loadPluginPanels(); });
}

export const currentTheme = () => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
export const hostPlatform = () => (typeof window === 'undefined' ? 'web' : window.AndroidStore ? 'android' : window.BridgeDesktop ? 'desktop' : 'web');
export const inAndroidApp = () => typeof window !== 'undefined' && !!window.AndroidStore;

// 独立打开一个插件页面（which: 'panel' | 'settings' | 'workbench'）。返回 false = 打不开（已提示）。
// workbench（Claude 工作台标签）要带 page；context = { sessionId, cwd, agent, file? } 随地址的 # 交给页面（SDK 的 bridge.context()）。
// which: 'panel'（控制面板）| 'workbench'（工作台标签，带 page）| 'app'（插件应用，带应用 id；服务端按登记的应用找页面签票）
export async function openPluginStandalone(id, { which = 'panel', title = '', page = '', app = '', context = null, signal = null } = {}) {
  const body = which === 'workbench' ? { id, which, page } : which === 'app' ? { id, which, app } : { id, which };
  const r = await api.post('/api/plugins/ticket', body);
  if (signal?.aborted) return false;   // 取票的时候调用方那边叫停了
  const hash = new URLSearchParams({ t: r.ticket, theme: currentTheme(), lang: isEn() ? 'en' : 'zh', platform: hostPlatform() });
  if (which === 'app' && app) hash.set('app', String(app));   // SDK 读进 bridge.app()（独立页没有宿主 init 消息可带）
  if (context) {
    if (context.sessionId) hash.set('sid', String(context.sessionId));
    if (context.cwd) hash.set('cwd', String(context.cwd));
    // 只带文件的上下文（「用 X 打开」）没有会话，# 里不写 agent；SDK 读不到时按文档缺省 'claude'，和嵌在界面里（PluginFrame）给的一致
    if (context.sessionId || context.cwd || context.agent) hash.set('agent', context.agent === 'dimensio' ? 'dimensio' : 'claude');
    // 「用「X」打开」交来的文件句柄：独立页没有宿主 init 可带，放进 #，SDK 读进 context().file。
    // 路径从来不给页面，只有句柄、名字、大小、类型、读写模式
    const f = context.file;
    if (f && typeof f === 'object' && f.handle) {
      hash.set('fh', String(f.handle));
      if (f.name) hash.set('fn', String(f.name));
      if (f.size != null && Number.isFinite(Number(f.size))) hash.set('fs', String(Number(f.size)));
      if (f.mime) hash.set('fm', String(f.mime));
      hash.set('fmo', f.mode === 'r' ? 'r' : 'rw');
    }
  }
  const store = typeof window !== 'undefined' ? window.AndroidStore : null;
  // hc=1：这个 App 会接 bridge-host:// 中转，页面的跳转、授权、选择器才走中转；
  // 旧版 App 没有 resumePluginPage，页面拿不到 hc 就直接报「要新版 App」，而不是发出一个没人接的请求干等。
  if (store && typeof store.resumePluginPage === 'function') hash.set('hc', '1');
  // 独立页走公网线路（https），不走局域网直连：LAN 是明文 http，页面就不是安全上下文，
  // WebCodecs、剪贴板、媒体设备这类只给安全上下文的能力全被浏览器拿掉（12-10 安卓卡在家连 Wi-Fi 时放不了画面）。
  const pub = getServerBase();
  const url = (/^https:/i.test(pub) ? pub + r.page : apiUrl(r.page)) + '#' + hash.toString();
  if (store && typeof store.openPluginPage === 'function') { store.openPluginPage(url, String(title || ''), currentTheme() === 'dark'); return true; }
  if (store) { location.assign(url); return true; }
  window.open(url, '_blank', 'noopener');
  return true;
}
