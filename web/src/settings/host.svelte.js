// 这一次打开用哪套设置外壳，和两套之间的交接。App.svelte 照 host.show 画：'new' | 'old' | ''（没开，或旧外壳还在下载）。
//
// 两套外壳绝不能同时挂着：都会读 settingsNav.sec，都会登记名叫 settings 的返回层。所以换的时候先放空一拍，等一套真卸载了再挂另一套。
// 默认是新版，随主包加载：断了线也打得开，「服务器连接」就在里面。旧版只有选了它的人才下载，启动后空闲时就取上；取不到就这一次用新版。
import { tick, untrack } from 'svelte';
import { me, ui } from '../lib/state.svelte.js';
import { openSettings, settingsNav, setSettingsRoute } from '../lib/settingsNav.svelte.js';
import { extensionsNav } from '../lib/extensionsNav.svelte.js';
import { setAdminRoute, showServerAdmin } from '../lib/serverAdmin.svelte.js';
import { isNativeDesktop, serverOnThisMachine } from '../lib/nativeDesktop.js';
import { pushBackLayer, stack } from '../lib/nav/layers.js';
import { quietPreload, reloadPending } from '../lib/staleGuard.js';
import { showToast } from '../lib/toast.svelte.js';
import { t } from '../lib/i18n.js';
import OLD from './manifest/old.js';
import { recovered } from './chunk.js';
import { cx, env } from './context.svelte.js';
import { formatLoc, parseLoc } from './core/loc.js';
import { text } from './core/resolve.js';
import { aliasOf, land, toOld } from './core/target.js';
import { endOnce, newOnce, preferred, setGate } from './flag.svelte.js';
import { hasUnsaved, leave } from './guard.js';
import { markPlace } from './place.js';
import { isAdminPlace, place } from './shell/nav.svelte.js';

/** Old：旧外壳那一块，取到了才有；waiting：已经要开了，它还在下载；fetching：新外壳开着，点了「返回旧版设置」正在取 */
export const host = $state({ show: '', Old: /** @type {typeof import('./oldShell.js') | null} */ (null), waiting: false, fetching: false });

let loading = null;
// 一律静默地取：等的人可能早就去了别处，取失败时不能不问一声就整页刷新。分块过期要不要刷新，由还在等的那一处决定（recovered）
function loadOld() {
  return (loading ||= quietPreload(() => import('./oldShell.js')).then((m) => { host.Old = m; return true; }).catch((e) => { loading = null; throw e; }));
}
const WAIT = 8000;
/** 等旧外壳到位，最多 8 秒 */
const ready = () => Promise.race([loadOld(), new Promise((_, no) => { setTimeout(() => no(new Error('timeout')), WAIT); })]);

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
const openAdmin = (at) => { if (at) showServerAdmin(...at.split('/')); };
let aimed = /** @type {string | null} */ (null);    // 交给旧外壳的名字。它停在哪由 spotInOld 照条件算
/** 交给旧外壳的名字：新地址换算，旧名字原样 @param {string | null} sec */
function aimOld(sec) {
  aimed = sec;
  const loc = parseLoc(sec);
  if (loc) return aim(toOld(/** @type {any} */ (oldEnv), loc), loc.row);
  settingsNav.sec = sec;
  return '';
}
/**
 * 旧外壳停在哪，写成新地址；'' 是首页，还说不准回 null。认不得的、这个身份看不到的，按停在首页说：宁可少说，不能说成到了。
 * 桌面版没有手机操控和单独的语言页，落在「通用」
 */
function spotInOld() {
  const sec = aimed;
  if (!sec) return '';
  if (isNativeDesktop() && (sec === 'phone' || sec === 'language')) return 'device/general';
  const alias = aliasOf(env, sec, extensionsNav), r = land(env, alias);
  if (r.failed) return '';
  if (r.wait) return null;
  const loc = r.loc, old = loc && [alias.to].flat().some((x) => parseLoc(x)?.page === loc.page) ? toOld(/** @type {any} */ (oldEnv), loc) : null;
  return loc && old && !(isAdminPlace(old) && !canAdmin()) ? formatLoc({ page: loc.page, arg: loc.arg }) : '';
}

let turn = 0;      // 每次开、关、换都加一：等着的下载回来时认得出自己已经过时
/** @type {{ close: () => void, at: () => string | null } | null} */
let shell = null;
let from = '';     // 等下载时人在哪一屏

/** 刚打开：定下这一次用哪套。新版在同一拍里就定好 */
function begin() {
  const my = ++turn;
  if (host.show) return;
  if (preferred() === 'new') { decide(); return; }
  if (host.Old) { showOld(settingsNav.sec); return; }
  host.waiting = true; from = ui.screen;
  ready().then(() => { if (my === turn) showOld(settingsNav.sec); }, (e) => {
    if (my !== turn || recovered(e) || reloadPending()) return;
    showToast(t('无法加载旧版设置，已打开新版'));
    host.waiting = false; host.show = 'new';
  });
}
function showOld(sec) { host.waiting = false; const admin = aimOld(sec); host.show = 'old'; openAdmin(admin); }
/** 目标还没搬就直接用旧的，不先开新的再关 */
function decide() {
  const sec = settingsNav.sec, r = place(sec);
  if (!r.old || isAdminPlace(r.old)) { host.show = 'new'; return; }
  if (!isAddress(sec)) settingsNav.sec = sec || r.old;
  if (host.Old) showOld(settingsNav.sec); else { host.waiting = true; from = ui.screen; const my = turn; ready().then(() => { if (my === turn) showOld(settingsNav.sec); }, () => { if (my === turn) { host.waiting = false; host.show = 'new'; } }); }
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
async function openOld(name) {
  try { await ready(); } catch (e) { if (!recovered(e)) showToast(t('无法加载旧版设置，请稍后重试'), 'err'); return; }
  if (await mayLeave()) swap(() => showOld(name));
}

/**
 * 点了切换。换到旧版先把它取到手，新的留在原处：先拆新的再等，慢网下人要对着主页等好几秒。
 * 取到时人已经去做别的了就不换，只说一声可用，再点一下马上就换 @param {'new' | 'old'} which @returns {true | Promise<boolean>}
 */
function maySwitch(which) {
  if (!ui.settingsOpen || which === 'new') return true;
  if (host.Old) return mayLeave();
  if (host.fetching) return Promise.resolve(false);
  host.fetching = true;
  const my = turn, at = markPlace();
  return ready().then(() => {
    if (my !== turn) return false;
    if (!at.left()) return mayLeave();
    showToast(t('旧版设置已可用，再次选择「返回」即可切换'));
    return false;
  }, (e) => {
    if (my === turn && !(!at.left() && recovered(e)) && !reloadPending()) showToast(t('无法加载旧版设置，请稍后重试'), 'err');
    return false;
  }).finally(() => { host.fetching = false; at.stop(); });
}

// 成员登录自己账号的那几页，旧外壳没有
const OWN = /^agents\/(claude|codex|agy)\/accounts$/;
/** openSettings() 的换算口。回真：已经处理完了 @param {string | null} sec */
function route(sec) {
  // 从对话里直达自己的账号页：这一次用新版打开，他选的那一套不动
  if (me.kind === 'user' && !ui.settingsOpen && OWN.test(sec || '')) newOnce();
  // 旧外壳正开着：新地址先换好再交给它，它不认得。还没开的，打开那一下再换（showOld）
  if (host.show !== 'old') return false;
  // 有没保存的更改时它自己会问，人可能选留下：说不准停在哪，按没到位说
  const stuck = hasUnsaved();
  if (!isAddress(sec)) { aimed = stuck ? null : sec; return false; }
  const admin = aimOld(sec);
  if (stuck) aimed = null;
  if (admin) tick().then(() => openAdmin(admin));
  return true;
}
/** openServerAdmin() 的换算口：服务器管理已经并进新版，用着旧版的人才叠那一整页 @param {string} [page] @param {string} [section] */
function routeAdmin(page, section) {
  if (host.show === 'old' || (!host.show && preferred() === 'old')) return false;
  openSettings('admin:' + [page || 'overview', section].filter(Boolean).join('/'));
  return true;
}

/** App.svelte 初始化时调一次 */
export function hostSettings() {
  // 赶在画之前定下来，和打开的那一下同一拍里出现
  $effect.pre(() => { const open = ui.settingsOpen; untrack(() => (open ? begin() : end())); });
  $effect.pre(() => untrack(() => {
    const off = setSettingsRoute(route), offAdmin = setAdminRoute(routeAdmin);
    setGate({ may: maySwitch, done(to = null) { if (ui.settingsOpen) swap(() => { settingsNav.sec = to; begin(); }); } });
    return () => { off(); offAdmin(); setGate(null); };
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
    if (!ui.booted || preferred() !== 'old' || host.Old) return;
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
    const id = idle(() => { loadOld().catch(() => {}); }, { timeout: 5000 });
    return () => (window.cancelIdleCallback || clearTimeout)(id);
  });
}

/** 新外壳的属性。at：人停在哪，写成地址，'' 是首页，还没定下来回 null */
export const shellProps = { openOld, onready(close, at) { const me = { close, at }; shell = me; return () => { if (shell === me) shell = null; }; } };

/** 请求关闭：先问未保存的改动。旧外壳照旧直接关，它卸载时自己会补问 */
export function requestCloseSettings() {
  if (shell) shell.close(); else ui.settingsOpen = false;
}

/* —— 给 agent 的界面指令用 —— */

/** 这个名字认不认得：新地址，或者旧分区名 @param {string} name */
export const knowsPlace = (name) => aliasOf(env, name, {}).to !== '';
/** 停在的地方是不是这个名字要去的那一页 @param {string} name @param {string} at */
export const isPlace = (name, at) => [aliasOf(env, name, {}).to].flat().some((x) => parseLoc(x)?.page === parseLoc(at)?.page);
/**
 * 打开设置以后人停在哪一页。条件要问过服务器才知道的先等一等；说不准、没打开回 null
 * @param {number} [ms] @returns {Promise<{ at: string, title: string } | null>} at 是地址，首页写 'root'
 */
export async function whereLanded(ms = 4000) {
  const until = Date.now() + ms;
  for (;;) {
    await new Promise((r) => { setTimeout(r, 60); });
    if (!ui.settingsOpen) return null;
    const at = host.show === 'new' ? shell?.at() ?? null : host.show === 'old' ? spotInOld() : null;
    if (at !== null) { const p = env.page(parseLoc(at)?.page || ''); return { at: at || 'root', title: p ? text(p.title, cx) : t('设置') }; }
    if (Date.now() > until) return null;
  }
}
