// 条件求值用的 Cx，和核心纯函数要的那个 env。只有一份、常驻：外壳没挂着时，决定「这一次用哪套外壳」也要它。
import { agentOn, me, pluginOn, rootScreen } from '../lib/state.svelte.js';
import { withTimeout } from '../lib/adminUserChange.js';
import { api } from '../lib/api.js';
import { layout } from '../lib/layout.svelte.js';
import { isNativeDesktop, serverOnThisMachine } from '../lib/nativeDesktop.js';
import { inAndroidApp } from '../lib/pluginPanels.svelte.js';
import { browserPerm, canPickPhoneTone, canVibrate } from '../lib/notices.svelte.js';
import { NH_AVAIL } from '../lib/nativeHome.svelte.js';
import { perfSupported } from '../lib/perf/watch.svelte.js';
import { recall, remember } from '../lib/lastKnown.js';
import { ags, loadAgents } from '../lib/agentSettings.svelte.js';
import { canUseCustomApi, cp, loadProviders } from '../lib/claudeProviders.svelte.js';
import { hub, loadHub } from '../lib/modelHub.svelte.js';
import { collabDenied, collabOn } from '../lib/collab/hub.svelte.js';
import { createAgentList } from '../lib/settings/common.svelte.js';
import { GROUPS, PAGES } from './manifest/index.js';
import KW from './manifest/kw/index.js';
import OLD from './manifest/old.js';
import { cellFailed, readCell } from './core/when.js';
import { adapter, adapterOf, cellOf, complain, describeOf, extOf, frozen, splitRef } from './adapters/index.js';
import { checkLogin } from './login.js';
import { whoKey } from './who.js';
import { autostart, loadAutostart } from './state/autostart.svelte.js';
import { installable, loadModules } from './state/modules.svelte.js';
import { policy } from './state/policy.svelte.js';
import { ping, vault } from './state/server.svelte.js';
import { serverUpdate } from './state/server-update.svelte.js';

/** @typedef {import('./manifest/types').Cx} Cx */
/** @typedef {import('./manifest/types').ProbeId} ProbeId */

/* —— 身份 —— */

/** 登录信息到过没有（这次读到的，或上次的快照）。没到时「没有名单」不等于「都开着」，要当还不知道 */
const known = () => me.kind !== 'none' || me.agents !== null || me.features !== null;
/** 未登录不算「还不知道」：登录页就在设置里，断线、旧服务器什么都不回时也得进得去 */
const who = () => (me.kind === 'admin' ? ['admin', 'trusted'] : me.kind === 'user' ? (me.tier === 'pro' ? ['member', 'trusted'] : ['member']) : ['guest']);

/* —— 分页名单 —— */

const list = createAgentList();
let agentsRead = $state(false);   // 管理员的名单读过一次了（读不到也算：旧服务器没有这个接口，退回 me.agents）
function agent(id) {
  if (me.kind === 'none') return id === 'claude' ? (known() ? agentOn('claude') : undefined) : false;
  if (me.kind === 'admin') {
    if (ags.agents?.agents?.length) return list.agentRows.some((a) => a.id === id) || installable().includes(id);
    return agentsRead ? agentOn(id) : undefined;
  }
  // createAgentList 只给成员补了 dimensio 和 Codex；这里按授权名单算，五家一视同仁
  return me.agents ? me.agents.includes(id) : undefined;
}

/* —— 客户端与 App 的能力：只看有没有，不看版本 —— */

const D = () => { try { return window.BridgeDesktop || null; } catch { return null; } };
const A = () => { try { return window.AndroidStore || null; } catch { return null; } };
const fn = (o, k) => typeof o?.[k] === 'function';
/** @type {Record<string, () => boolean>} */
const CAPS = {
  'desktop.shortcuts': () => !!D()?.shortcuts,
  'desktop.autostart': () => autostart.supported === true,
  'desktop.updates': () => !!D()?.updates,
  'desktop.localPc': () => !!D()?.localPc,
  'desktop.localPcOptions': () => fn(D()?.localPc, 'setOptions'),
  'desktop.webBridge': () => fn(D()?.localPc, 'installBrowserExtension'),
  'desktop.deviceRefresh': () => fn(D()?.device, 'refresh'),
  'desktop.serverProcess': () => !!D()?.serverProcess,
  'desktop.serverSetup': () => fn(D()?.serverSetup, 'open'),
  'desktop.connection': () => fn(D()?.connection, 'set'),
  'desktop.notify': () => fn(D()?.agent, 'setNotify') && fn(D()?.agent, 'onState'),
  'android.notices': () => fn(A(), 'postSessionNotice'),
  'android.pickTone': canPickPhoneTone,
  'android.notifySettings': () => fn(A(), 'openNotificationSettings'),
  'android.battery': () => fn(A(), 'isIgnoringBattery'),
  'android.overlay': () => fn(A(), 'startFloatingShell'),
  'android.phoneControl': () => fn(A(), 'startPhoneControl'),
  'android.phonePolicy': () => fn(A(), 'getPhonePolicy'),
  'android.nativeWall': () => NH_AVAIL,
  'android.perf': perfSupported,
  vibrate: canVibrate,
  'browser.notify': () => browserPerm.v !== 'unsupported' && !isNativeDesktop() && !inAndroidApp(),
};
function cap(id) {
  if (!Object.hasOwn(CAPS, id)) { complain(`没有 ${id} 这项能力`); return false; }   // i18n-ignore
  return CAPS[id]();
}

/* —— 要问服务器才知道的 —— */

// 先按上次的结果来：上次有就先当有，根页第一帧就完整；上次没有的要等这次问过才算数，直达时先停在那一页等。
// 旧外壳的两个探针用的是同样的快照键。
const LK = { extensions: 'probe.ext', serverAdmin: 'probe.srvAdmin' };
const lk = (id) => LK[id] || 'probe.' + id;
const isAdmin = () => me.kind === 'admin';
const get = (path) => () => api.get(path).then(() => true);
/** 设置里本来就有一份的，和它共用一次读取 */
const via = (src) => async () => { if (!(await src.read())) throw new Error('unread'); return src.value !== null; };
const NONE = [401, 403, 404];
/** can：这个身份根本不必问；ask：回真假，抛错按状态码分「没有」和「没读到」 @type {Record<string, { can: () => boolean, ask: () => Promise<boolean> }>} */
const PROBES = {
  serverAdmin: { can: () => isAdmin() && (serverOnThisMachine() || !!me.features?.remoteAdmin), ask: via(ping) },
  policy: { can: isAdmin, ask: via(policy) },
  claudePool: { can: isAdmin, ask: get('/api/admin/claude-accounts') },
  vault: { can: isAdmin, ask: via(vault) },
  serverUpdate: { can: isAdmin, ask: via(serverUpdate) },
  lines: { can: isAdmin, ask: get('/api/admin/public-lines') },
  extensions: { can: () => me.kind !== 'none', ask: () => get(isAdmin() ? '/api/extensions' : '/api/my-extensions')() },
  hub: { can: () => isAdmin() || canUseCustomApi(),
    async ask() {
      await Promise.all([loadHub(), canUseCustomApi() ? loadProviders() : null]);
      if (hub.ok || cp.ok) return true;
      if (hub.err || cp.err) throw new Error(hub.err || cp.err);
      return false;
    } },
};
/** 按「哪一项 | 哪个人」存：换了人自然作废 @type {Record<string, { v?: boolean, settled?: boolean, failed?: boolean }>} */
const probes = $state({});
const asked = new Map();   // 问过的，和是什么时候问的
const slot = (id) => id + '|' + whoKey();

async function ask(id) {
  const k = slot(id);
  asked.set(k, Date.now());
  let v, failed = false;
  // 一直没有回音的，到点算没读到：不然那一页永远停在骨架上，连重试都没有
  try { v = await withTimeout(PROBES[id].ask(), 30_000); }
  catch (e) { checkLogin(e); if (NONE.includes(e?.status)) v = false; else failed = true; }
  if (slot(id) !== k) return;   // 等的时候换了人：这个结果是上一个人的，快照也不能记到新的人名下
  // 断网、超时、5xx 不算「没有」：沿用上次的，别让一次抖动把整组入口撤掉又加回
  if (failed) probes[k] = { v: probes[k]?.v ?? (recall(lk(id)) === true ? true : undefined), settled: true, failed: true };
  else { probes[k] = { v, settled: true }; remember(lk(id), v); }
}
/** @param {ProbeId} id @returns {boolean | undefined} */
function probe(id) {
  if (id === 'collab') return collabOn() ? true : me.kind === 'none' || collabDenied() ? false : undefined;
  if (!PROBES[id].can()) return false;
  const k = slot(id), p = probes[k];
  // 哪个条件用到了才去问；此刻可能正在算 $derived，不能在里面改状态
  if (!asked.has(k)) { asked.set(k, Date.now()); queueMicrotask(() => ask(id)); }
  if (p) return p.v;
  return recall(lk(id)) === true ? true : undefined;
}

/** 每打开一次设置复核一遍（服务器可能刚关了远程管理）；换了人也要重来 */
export function refreshContext() {
  // 刚问过的不再问：外壳一挂上，画第一帧时就已经问了一轮
  const again = [...asked].filter(([k, at]) => k.endsWith('|' + whoKey()) && Date.now() - at > 3000).map(([k]) => k.split('|')[0]);
  for (const id of again) ask(id);
  if (D()?.autostart) loadAutostart();
  if (isAdmin()) { withTimeout(loadAgents(), 30_000).catch(() => {}).finally(() => { agentsRead = true; }); loadModules(); }
}
/** 读取失败时点「重试」：只重问没答上来的 */
export function retryProbes() {
  for (const [k, p] of Object.entries(probes)) if (p.failed && k.endsWith('|' + whoKey())) ask(k.split('|')[0]);
}
/** 断线后又连上：断线时没问到的探针、名单都重问一遍，入口才补得齐 */
export function recoverContext() { retryProbes(); refreshContext(); }

/* —— Cx —— */

const mq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
let coarse = $state(!!mq?.matches);
mq?.addEventListener?.('change', () => { coarse = mq.matches; });

const fleet = () => me.features?.fleet;
/** @type {Cx} */
export const cx = {
  get who() { return who(); },
  get on() { return isNativeDesktop() ? 'desktop' : inAndroidApp() ? 'android' : 'web'; },
  get touch() { return coarse; },
  get wide() { return layout.side; },
  get multiUser() { return me.features ? !!me.features.multiUser : undefined; },
  get single() { return rootScreen() !== 'home'; },
  get hosted() { return known() ? !!fleet() : undefined; },
  get controlled() { return fleet()?.controlled || []; },
  get serverHere() { return isNativeDesktop() && serverOnThisMachine(); },
  plugin: (id) => (known() ? pluginOn(id) : undefined),
  agent,
  cap,
  probe,
  read: (ref, at) => readCell(cellOf(ref, at)),
  failed: (what, at) => (what.includes('.') ? cellFailed(cellOf(what, at)) : !!probes[slot(what)]?.failed && probes[slot(what)].v === undefined),
};

/**
 * 这个适配层的代码取得到吗。没装的扩展在构建里没有那一块，去取会被当成构建过期，整页刷新一次；还不知道装没装也先不取
 * @param {string} id
 */
export const extHere = (id) => { const x = /** @type {import('./manifest/types').AgentId} */ (extOf(id)); return !['codex', 'agy', 'dimensio', 'studio'].includes(x) || (agent(x) === true && !installable().includes(x)); };

/* —— 清单总表与 env —— */

let book = $state.raw({ pages: PAGES, groups: GROUPS, kw: KW });
// 清单在正式构建里不变，用不着响应式；写成 $derived 反而到处是登记在它名下的页，漏一个就留住整棵界面（见 shell/keep.svelte.js）
let byId = new Map(book.pages.map((p) => [p.id, p]));
/** 外壳画什么都从这里拿 */
export const manifest = { get pages() { return book.pages; }, get groups() { return book.groups; }, get kw() { return book.kw; } };
/** 开发用的样例页（dev/sampler.js）临时加进来，正式构建里没有人调 */
export function extendManifest(pages, kw = {}) {
  book = { pages: [...book.pages.filter((p) => !pages.some((x) => x.id === p.id)), ...pages], groups: book.groups, kw: { ...book.kw, ...kw } };
  byId = new Map(book.pages.map((p) => [p.id, p]));
}

/** 这一页此刻有没有水 @param {import('./manifest/types').Page | undefined} page @param {import('./manifest/types').At} [at] */
export const isWet = (page, at) => (typeof page?.wet === 'string' ? cx.read(page.wet, at) === true : !!page?.wet);

/** core/ 的纯函数都收它 @type {import('./core/search.js').Env} */
export const env = {
  cx, old: OLD,
  page: (id) => byId.get(id),
  describe: describeOf,
  visible: (ref) => { const [id, key] = splitRef(ref), a = adapter(id); return a ? (a.visible ? a.visible(key) : true) : undefined; },
  sections: (ref, at) => adapterOf(ref)?.sections?.(splitRef(ref)[1], at) || [],
  absent: (ref, at) => cellOf(ref, at) === null,
  items: (ref) => adapterOf(ref)?.items?.(splitRef(ref)[1]) || [],
  frozen,
};
