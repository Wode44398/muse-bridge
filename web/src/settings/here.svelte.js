// 不问服务器就知道的那些条件：是谁、哪一端、客户端和 App 有什么能力、哪些功能开着。
// 外壳（context.svelte.js）和命令面板（palette.js）共用。桌面的快速提问小窗也会引到它：这里只许引轻的，不引适配层登记表。
import { me, pluginOn, rootScreen } from '../lib/state.svelte.js';
import { layout } from '../lib/layout.svelte.js';
import { isNativeDesktop, serverOnThisMachine } from '../lib/nativeDesktop.js';
import { inAndroidApp } from '../lib/pluginPanels.svelte.js';
import { browserPerm, canPickPhoneTone, canVibrate } from '../lib/notices.svelte.js';
import { NH_AVAIL } from '../lib/nativeHome.svelte.js';
import { perfSupported } from '../lib/perf/watch.svelte.js';
import { canUseCustomApi } from '../lib/claudeProviders.svelte.js';
import { complain } from './complain.js';
import { autostart } from './state/autostart.svelte.js';

/** @typedef {import('./manifest/types').Cx} Cx */

/* —— 身份 —— */

/** 登录信息到过没有（这次读到的，或上次的快照）。没到时「没有名单」不等于「都开着」，要当还不知道 */
export const known = () => me.kind !== 'none' || me.agents !== null || me.features !== null;
/** 未登录不算「还不知道」：登录页就在设置里，断线、旧服务器什么都不回时也得进得去 */
const who = () => (me.kind === 'admin' ? ['admin', 'trusted'] : me.kind === 'user' ? (me.tier === 'pro' ? ['member', 'trusted'] : ['member']) : ['guest']);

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

/* —— 探针：问之前就知道的 —— */

const isAdmin = () => me.kind === 'admin';
/** 这个身份有没有必要去问。回假就是没有这一项 @type {Record<Exclude<import('./manifest/types').ProbeId, 'collab'>, () => boolean>} */
export const CAN = {
  serverAdmin: () => isAdmin() && (serverOnThisMachine() || !!me.features?.remoteAdmin),
  policy: isAdmin, claudePool: isAdmin, vault: isAdmin, serverUpdate: isAdmin, lines: isAdmin,
  extensions: () => me.kind !== 'none',
  hub: () => isAdmin() || canUseCustomApi(),
};
// 上次问到的结果记在本机。旧外壳的两个探针用的是同样的快照键
const LK = { extensions: 'probe.ext', serverAdmin: 'probe.srvAdmin' };
export const probeKey = (id) => LK[id] || 'probe.' + id;

/* —— Cx 里不用问服务器的那一半 —— */

const mq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
let coarse = $state(!!mq?.matches);
mq?.addEventListener?.('change', () => { coarse = mq.matches; });

const fleet = () => me.features?.fleet;
/** 用的人写成 { __proto__: here, … }，再补上 agent、probe、read、failed */
export const here = {
  get who() { return /** @type {Cx['who']} */ (who()); },
  get on() { return /** @type {Cx['on']} */ (isNativeDesktop() ? 'desktop' : inAndroidApp() ? 'android' : 'web'); },
  get touch() { return coarse; },
  get wide() { return layout.side; },
  get multiUser() { return me.features ? !!me.features.multiUser : undefined; },
  get single() { return rootScreen() !== 'home'; },
  get hosted() { return known() ? !!fleet() : undefined; },
  get controlled() { return fleet()?.controlled || []; },
  get serverHere() { return isNativeDesktop() && serverOnThisMachine(); },
  plugin: (/** @type {string} */ id) => (known() ? pluginOn(id) : undefined),
  cap,
};
