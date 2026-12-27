// 适配层 · 软件更新：安卓 App 与桌面客户端各有一套检查、下载、安装（state/update-*.svelte.js），这里合成同一组键。
// 「当前版本」一行管检查，「新版本」一行管下载到装上的整段过程。
import { ui } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { autoUpdateEnabled, desktopVersionInfo, fetchLatest, hasSilentUpdate, nativeInfo, openInstallPermission, setAutoUpdateEnabled, updateState, waitingLine } from '../../lib/appUpdate.js';
import { desktopUpdates, isNativeDesktop } from '../../lib/nativeDesktop.js';
import { inAndroidApp } from '../../lib/pluginPanels.svelte.js';
import { updateInfo } from '../../lib/updateStore.svelte.js';
import { createUpdate } from '../state/update-android.svelte.js';
import { createDesktopUpdate } from '../state/update-desktop.svelte.js';
import { ready, refused } from './cell.js';

/** @typedef {import('../manifest/types').Cell} Cell */
const desk = isNativeDesktop(), can = desk ? !!desktopUpdates : inAndroidApp();

/* —— 两端各自的那一套 —— */

let ctl = $state.raw(/** @type {any} */ (null)), stop = () => {};
/** 它们在创建时读一次客户端的状态，此后只在自己发起的下载、安装期间才跟着变；客户端自己动了就重建一份。
 *  只在这一页开着、或正在做一件事时才有：下载、等待期间它们半秒查一次，别的时候按 snap 显示就够了 */
function drop() { stop(); ctl?.stopPoll?.(); stop = () => {}; ctl = null; missed = false; }
function start() { drop(); stop = $effect.root(() => { ctl = desk ? createDesktopUpdate() : createUpdate(); }); }
const use = () => { if (!ctl) start(); return ctl; };
/** 正在做哪一件：两边都把「正在检查」和「正在启动安装程序」记成同一个状态 */
let doing = $state(/** @type {'' | 'check' | 'install'} */ (''));
/** 上次是检查没成，不是下载没成 */
let missed = $state(false);
/** 客户端、App 自己记着的那一份 */
let snap = $state.raw(updateState());
let app = $state.raw(/** @type {any} */ (null)), client = $state.raw(/** @type {any} */ (null));
let auto = $state(autoUpdateEnabled());

/** 控制器不在时，客户端的状态相当于它的哪一种 @type {Record<string, string>} */
const LIKE = { downloading: 'downloading', ready: 'installable', 'waiting-idle': 'waiting', 'handing-off': 'checking', installing: 'checking', ...(desk ? { failed: 'error' } : {}) };
const phase = () => {
  const s = ctl ? ctl.upState : LIKE[snap?.state] || 'idle';
  // 服务器上有新版本，还没下：关着自动下载时就停在这里
  if (!desk && updateInfo.available && (s === 'idle' || (s === 'checking' && doing === 'check') || (s === 'error' && missed))) return 'available';
  if (s === 'checking') return doing === 'check' ? 'checking' : 'installing';
  if (s === 'error') return missed ? 'idle' : 'failed';
  return s === 'installable' ? 'ready' : s;
};
const NEXT = ['available', 'downloading', 'ready', 'waiting', 'installing', 'failed'];
const says = () => (ctl ? (desk ? ctl.upMsg : ctl.upDetail) || '' : snap?.state === 'waiting-idle' ? waitingLine(snap) : '');
const wrong = () => (ctl ? ctl.upErr || says() : tr(snap?.error || ''));
const newer = () => { const v = desk ? snap?.version : updateInfo.latest?.name; return String(v || '').replace(/^v/, ''); };
const pct = () => Math.max(0, Math.min(1, (ctl ? ctl.progress : (snap?.pct || 0) / 100) || 0));

/** 等它有个结果，动作才算做完 @param {() => boolean} ok @param {number} ms */
async function until(ok, ms) { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 60)); }

const day = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** 旧 App 没给的不出。行尾不用全角括号：它右边自带半格空，和别的行对不齐 @param {string} s */
const fact = (s) => (s ? ready(s) : null);

/** @type {Record<string, () => Cell | null>} */
const CELLS = {
  ready: () => ready(desk ? snap?.state === 'ready' : updateInfo.available || snap?.state === 'ready'),
  phase: () => ready(phase()),
  version: () => {
    if (desk) return ready(client?.version, { text: client?.version || '', load: client ? 'ready' : 'loading' });
    return ready(app?.code || 0, { text: !app ? t('无法读取') : app.name ? `${app.name} · ${app.code}` : String(app.code) });
  },
  // 检查的结论。查不到新版本信息时不能写成已是最新
  line: () => ready(phase() === 'latest' ? (desk && ctl?.upNote) || says() : phase() === 'done' ? says() : ''),
  note: () => ready(updateInfo.blocked && updateInfo.blockedReason === 'package'
    ? t('服务器上的版本包名与当前 App 不同，安装后将新增一个 App，而不是更新当前 App。如需换用，请安装后卸载当前 App；本机缓存的对话将被清除，服务器上的数据不受影响。')
    : updateInfo.blocked ? t('服务器上的版本与当前 App 签名不同，无法覆盖安装。如需换用，请卸载当前 App 后再安装；本机缓存的对话将被清除，服务器上的数据不受影响。')
      : !desk && can && !hasSilentUpdate() ? t('当前 App 版本较旧，更新将通过浏览器下载，下载完成后需手动安装。') : ''),
  has: () => ready(NEXT.includes(phase())),
  next: () => {
    const p = phase();
    if (p === 'downloading') return ready(p, { text: t('正在下载… {n}%', { n: Math.round(pct() * 100) }), progress: pct() });
    if (p === 'failed') return ready(p, { text: desk ? t('更新失败') : t('下载失败'), tone: 'bad' });
    return ready(p, { text: p === 'available' ? t('可更新') : p === 'ready' ? t('已下载') : p === 'waiting' ? t('等待安装') : p === 'installing' ? t('正在启动安装程序…') : '' });
  },
  nextNote: () => {
    const p = phase(), why = !desk ? '' : p === 'waiting' ? says() : p === 'failed' ? wrong() : ctl?.upNote || '';
    return ready([newer(), why].filter(Boolean).join(' · '));
  },
  auto: () => ready(auto),
  permission: () => (typeof app?.canInstall === 'boolean' ? ready(app.canInstall, { text: app.canInstall ? t('已允许') : t('未允许'), tone: app.canInstall ? 'ok' : 'warn' }) : null),
  noBuild: () => ready(updateInfo.noBuild && !!updateInfo.latest?.releasePage),
  page: () => ready(updateInfo.latest?.releasePage || ''),
  system: () => (app?.release ? fact(`Android ${app.release} · SDK ${app.sdk}`) : null),
  model: () => fact([app?.brand, app?.model].filter(Boolean).join(' ')),
  first: () => fact(app?.firstInstall ? day(app.firstInstall) : ''),
  last: () => fact(app?.lastUpdate && app.lastUpdate !== app.firstInstall ? day(app.lastUpdate) : ''),
};

let wired = false;
function load() {
  if (!wired) { wired = true; desktopUpdates?.onState?.((s) => { snap = s || { state: 'none' }; }); }
  snap = updateState();
  if (!desk && can) app = nativeInfo();
  if (desk && !client) return desktopVersionInfo().then((v) => { client = v || { version: '' }; return true; });
  return Promise.resolve(true);
}

const ACTS = {
  async check() {
    use(); doing = 'check'; missed = false;
    try {
      if (desk) await ctl.onUpdate(); else ctl.onUpClick();
      await until(() => ctl?.upState !== 'checking', 30_000);
      if (ctl?.upState === 'checking') { start(); throw refused(t('服务器无响应')); }   // 服务器一直没应答：不能停在「正在检查」，也不能当成在安装
      if (ctl?.upState === 'error') { missed = true; throw refused(desk ? ctl.upErr || ctl.upMsg : ctl.upDetail); }
    } finally { doing = ''; snap = updateState(); }
  },
  // 桌面客户端装着本机服务器、又有对话在运行时，由客户端自己问「对话结束后」还是「立即」
  async install() {
    use(); doing = 'install';
    try { if (desk) await ctl.installNow(); else { ctl.onUpClick(); await until(() => ctl.upState !== 'checking', 3000); } }
    finally { doing = ''; }
  },
  installNow: () => use().installNow('now'),
  async cancelWait() {
    const c = use();   // 等着的时候可能离开这一页，ctl 就空了
    await c.onCancelWait();
    if (c.upNote) throw refused(c.upNote);
    await until(() => c.upState !== 'waiting', 3000);
  },
  discard() { use().discardUpdate(); snap = updateState(); },
  permit() { if (!openInstallPermission()) throw refused(t('无法打开系统设置')); },
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'update', direct: true, local: (key) => key === 'auto',
  load,
  open() {
    if (!can) return undefined;
    if (!doing) start();   // 正在检查时离开又回来：接着看那一次
    if (!desk && !ui.offline && (!updateInfo.latest || Date.now() - updateInfo.checkedAt > 5 * 60_000)) fetchLatest().catch(() => {});
    // 启动时的自动检查可能就在这时下起来了；从系统设置回来，安装权限也变了
    const timer = setInterval(() => {
      snap = updateState();
      if (doing) return;
      const s = ctl?.upState, now = snap?.state;
      // 托盘里、别的设备上也能叫它安装：这里还写着「已下载」就跟过去
      if ((['idle', 'latest'].includes(s) && !['none', 'failed'].includes(now)) || (desk && s === 'installable' && ['downloading', 'waiting-idle', 'handing-off'].includes(now))) start();
    }, 1000);
    const back = () => { if (!document.hidden && !desk) app = nativeInfo(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); if (!doing) drop(); };
  },
  cell: (key) => CELLS[key]?.(),
  async send(key, v) { if (key === 'auto') { auto = !!v; setAutoUpdateEnabled(auto); } return {}; },
  async act(key) { await ACTS[key]?.(); },
  explain: (e) => (/** @type {any} */ (e)?.message || ''),
};
