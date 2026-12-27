// 这一次打开用哪套设置外壳，和两套之间的交接。App.svelte 照 host.show 画：'new' | 'old' | ''（没开，或新外壳还在下载）。
//
// 两套外壳绝不能同时挂着：都会读 settingsNav.sec，都会登记名叫 settings 的返回层。所以换的时候先放空一拍，等一套真卸载了再挂另一套。
// 默认是旧版，新外壳不下载；开关是新版时启动后空闲就取上，断了线也打得开。取不到就这一次退回旧版。
import { tick, untrack } from 'svelte';
import { me, ui } from '../lib/state.svelte.js';
import { settingsNav, setSettingsRoute } from '../lib/settingsNav.svelte.js';
import { extensionsNav } from '../lib/extensionsNav.svelte.js';
import { openServerAdmin } from '../lib/serverAdmin.svelte.js';
import { isNativeDesktop, serverOnThisMachine } from '../lib/nativeDesktop.js';
import { pushBackLayer, stack } from '../lib/nav/layers.js';
import { quietPreload, reloadPending } from '../lib/staleGuard.js';
import { showToast } from '../lib/toast.svelte.js';
import { t } from '../lib/i18n.js';
import OLD from './manifest/old.js';
import { recovered } from './chunk.js';
import { parseLoc } from './core/loc.js';
import { toOld } from './core/target.js';
import { endOnce, newOnce, preferred, setGate } from './flag.svelte.js';
import { leave } from './guard.js';
import { markPlace } from './place.js';

/** waiting：已经要开了，新外壳还在下载；fetching：旧外壳开着，点了「使用新版设置」正在取 */
export const host = $state({ show: '', Shell: null, waiting: false, fetching: false });

let bundle = null, loading = null;
// 一律静默地取：等的人可能早就去了别处，取失败时不能不问一声就整页刷新。分块过期要不要刷新，由还在等的那一处决定（recovered）
function loadBundle() {
  return (loading ||= quietPreload(() => import('./bundle.js')).then((m) => {
    bundle = m; host.Shell = m.Shell;
    return true;
  }).catch((e) => { loading = null; throw e; }));
}
const WAIT = 8000;
/** 等新外壳到位，最多 8 秒 */
const ready = () => Promise.race([loadBundle(), new Promise((_, no) => { setTimeout(() => no(new Error('timeout')), WAIT); })]);

// 换算只看这一端用哪套旧外壳；带参数的页缺了参数时换不出来，开首页
const oldEnv = { old: OLD, cx: { get on() { return isNativeDesktop() ? 'desktop' : 'other'; } }, page: () => undefined };
const isAddress = (sec) => !!parseLoc(sec);

// 旧外壳自己不判断这一步：它的入口只给进得了的人看。地址谁都可能给，进不了的留在首页
const canAdmin = () => me.kind === 'admin' && (serverOnThisMachine() || !!me.features?.remoteAdmin);

/** 旧外壳里的位置 → 写进它认得的那几个句柄。回要叠在上面的服务器管理的位置，没有就是 '' @param {string | null} old @param {string} [row] 要停到的行或节 */
function aim(old, row = '') {
  settingsNav.sec = null;
  if (old?.startsWith('admin:')) return canAdmin() ? old.slice('admin:'.length) : '';
  if (old?.startsWith('ext:')) {
    const [, type, id = null] = /^ext:([^/]*)(?:\/(.*))?$/s.exec(old) || [];
    // 扩展面板只认「分页扩展」这一节
    Object.assign(extensionsNav, { type, id, section: row === 'pages' ? row : null, landing: !!id && !ui.settingsOpen });
    extensionsNav.seq++;
    settingsNav.sec = 'extensions';
  } else settingsNav.sec = old;
  return '';
}
const openAdmin = (place) => { if (place) openServerAdmin(...place.split('/')); };
/** 交给旧外壳的名字：新地址换算，旧名字原样 @param {string | null} sec */
function aimOld(sec) {
  const loc = parseLoc(sec);
  if (loc) return aim(toOld(/** @type {any} */ (oldEnv), loc), loc.row);
  settingsNav.sec = sec;
  return '';
}

let turn = 0;      // 每次开、关、换都加一：等着的下载回来时认得出自己已经过时
let closer = null;
let from = '';     // 等下载时人在哪一屏

/** 刚打开：定下这一次用哪套。旧版在同一拍里就定好，和以前直接挂着没有差别 */
function begin() {
  const my = ++turn;
  if (host.show) return;
  if (preferred() === 'old') { showOld(settingsNav.sec); return; }
  if (bundle) { decide(); return; }
  host.waiting = true; from = ui.screen;
  ready().then(() => { if (my === turn) decide(); }, (e) => {
    if (my !== turn || recovered(e) || reloadPending()) return;
    showToast(t('无法加载新版设置，已打开旧版'));
    showOld(settingsNav.sec);
  });
}
function showOld(sec) { host.waiting = false; const admin = aimOld(sec); host.show = 'old'; openAdmin(admin); }
/** 新外壳到位了：目标还没搬就直接用旧的，不先开新的再关 */
function decide() {
  host.waiting = false;
  const sec = settingsNav.sec, r = bundle.place(sec);
  if (r.old && !bundle.isAdminPlace(r.old)) showOld(isAddress(sec) ? sec : sec || r.old);
  else host.show = 'new';
}
function end() {
  turn++;
  if (host.waiting) { host.waiting = false; settingsNav.sec = null; }   // 没等到就不开了：要去的那一页也不算数，别留给下一次
  host.show = '';
  endOnce();
}

/** 两套之间换：放空一拍，等前一套卸载完 @param {() => void} next */
async function swap(next) {
  const my = ++turn;
  host.show = '';
  await tick();
  if (my === turn && ui.settingsOpen) next();
}
/** 要卸掉新外壳了：未保存的改动先问，跟着组件走的草稿一卸就没了。换到旧版的路都经过这里 */
const mayLeave = async () => host.show !== 'new' || leave('close');
/** 新外壳里去了还没搬的页。这一次用旧版，开关不动，关掉设置就结束 @param {string} name 新地址或旧名字 */
async function openOld(name) { if (await mayLeave()) swap(() => { const admin = aimOld(name); host.show = 'old'; openAdmin(admin); }); }

/**
 * 点了切换。换到新版先把它取到手，旧的留在原处：先拆旧的再等，慢网下人要对着主页等好几秒。
 * 取到时人已经去做别的了就不换，只说一声可用，再点一下马上就换 @param {'new' | 'old'} which @param {boolean} [once] 直达某一页，不是切换 @returns {true | Promise<boolean>}
 */
function maySwitch(which, once = false) {
  if (!ui.settingsOpen) return true;
  if (which === 'old') return mayLeave();
  if (bundle || host.show !== 'old') return true;
  if (host.fetching) return Promise.resolve(false);
  host.fetching = true;
  const my = turn, place = markPlace();
  return ready().then(() => {
    if (my !== turn) return false;
    if (!place.left()) return true;
    showToast(once ? t('页面已加载，再次选择即可打开') : t('新版设置已可用，再次选择「使用新版设置」即可切换'));
    return false;
  }, (e) => {
    if (my === turn && !(!place.left() && recovered(e)) && !reloadPending()) showToast(t('无法加载新版设置，请稍后重试'), 'err');
    return false;
  }).finally(() => { host.fetching = false; place.stop(); });
}

// 成员登录自己账号的那几页，旧外壳没有
const OWN = /^agents\/(claude|codex|agy)\/accounts$/;
/** openSettings() 的换算口。回真：已经处理完了 @param {string | null} sec */
function route(sec) {
  // 从对话里直达自己的账号页：这一次用新版打开，他选的那一套不动。取不到新版时照旧退回旧版对应的那一页
  if (me.kind === 'user' && !ui.settingsOpen && OWN.test(sec || '')) newOnce();
  // 旧外壳正开着，或这一次会用它：新地址先换好再交给它，它不认得
  const old = host.show === 'old' || (!host.show && preferred() === 'old');
  if (!old || !isAddress(sec)) return false;
  const admin = aimOld(sec);
  ui.settingsOpen = true;   // 底下先有一层设置开着：单独打开服务器管理，桌面的内置浏览器不会让位
  if (admin) tick().then(() => openAdmin(admin));
  return true;
}

/** App.svelte 初始化时调一次 */
export function hostSettings() {
  // 赶在画之前定下来，旧版就和以前一样同一拍里出现
  $effect.pre(() => { const open = ui.settingsOpen; untrack(() => (open ? begin() : end())); });
  $effect.pre(() => untrack(() => {
    const off = setSettingsRoute(route);
    setGate({ may: maySwitch, done(to = null) { if (ui.settingsOpen) swap(() => { settingsNav.sec = to; begin(); }); } });
    return () => { off(); setGate(null); };
  }));
  // 等下载时还没有外壳替它接返回：这一下是「不开了」，不能退掉底下的分页。去了别的分页也算不开了，不然下载完会突然盖上来
  $effect(() => { if (host.waiting) return pushBackLayer(() => { ui.settingsOpen = false; }, { name: 'settings', container: true }); });
  $effect(() => { if (host.waiting && ui.screen !== from) ui.settingsOpen = false; });
  // Esc 和返回同一个意思。抢在底下的分页前面接：它们的 Esc 各有用处（停止生成）。上面另开了菜单、弹窗时归它们
  $effect(() => {
    if (!host.waiting) return;
    /** @param {KeyboardEvent} e */
    const onkey = (e) => {
      if (e.key !== 'Escape' || e.isComposing || stack.top(ui.screen)?.name !== 'settings') return;
      e.preventDefault(); e.stopImmediatePropagation();
      ui.settingsOpen = false;
    };
    window.addEventListener('keydown', onkey, true);
    return () => window.removeEventListener('keydown', onkey, true);
  });
  $effect(() => {
    if (!ui.booted || preferred() !== 'new' || bundle) return;
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
    const id = idle(() => { loadBundle().catch(() => {}); }, { timeout: 5000 });
    return () => (window.cancelIdleCallback || clearTimeout)(id);
  });
}

/** 新外壳的属性 */
export const shellProps = { openOld, onready(close) { closer = close; return () => { if (closer === close) closer = null; }; } };

/** 请求关闭：先问未保存的改动。旧外壳照旧直接关，它卸载时自己会补问 */
export function requestCloseSettings() {
  if (closer) closer(); else ui.settingsOpen = false;
}
