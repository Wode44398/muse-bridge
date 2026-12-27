// 登录、注册、切换账号的状态：登录页（panels/SignIn.svelte）画表单，「此设备上的账号」两页都列。
// 只有一份、放在模块里：从账户页点了登录失效的账号，要把名字和原因带到登录页去。
import { tick } from 'svelte';
import { me } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { forgetAccount, forgetUser, parkCurrent, recentUsers, savedAccounts, signIn, signInToken, signUp, switchTo } from '../../lib/account.js';
import { extAuthSupported } from '../../lib/authProviders.svelte.js';
import { isOffline } from '../../lib/server.js';
import { leave } from '../guard.js';
import { refused } from '../adapters/cell.js';

/** @typedef {'login' | 'register' | 'token' | 'qr'} Mode */
const BLANK = { user: '', password: '', again: '', invite: '', token: '' };
export const login = $state({ mode: /** @type {Mode} */ ('login'), form: { ...BLANK }, busy: false, why: '', /** 光标该落在密码那一格：加一就落一次 */ focus: 0 });

/** 账号都存在本机，不是响应式的：改了就加一 */
let turn = $state(0);
export const refresh = () => { turn++; };
// 读一次就把当前账号重新存一遍（带着头像），留着结果，身份变了才重读
const saved = $derived.by(() => { void turn; void me.kind; void me.name; void me.avatar; return savedAccounts(); });
export const accounts = () => saved;
/** 最近登录的名字里去掉还存着登录的：那些点一下就进，不必再填密码 */
export const recents = () => { const have = accounts(); void turn; return recentUsers().filter((n) => !have.some((a) => a.kind === 'user' && a.user === n)); };
/** 扫码登录要另一台手机来扫：手机自己登录时没有这一项 */
export const canShowQr = () => { try { return !isOffline() && !matchMedia('(pointer: coarse)').matches; } catch { return false; } };
export { extAuthSupported };

export function setMode(/** @type {Mode} */ m) { login.mode = m; login.why = ''; }
export function resetLogin() { login.mode = 'login'; login.form = { ...BLANK }; login.why = ''; refresh(); }
/** 填好名字，只差密码 */
export function pickUser(name, why = '') { login.mode = 'login'; login.form = { ...BLANK, user: name }; login.why = why; login.focus++; }

/** 提交当前这一种。回真：登录上了。换了账号时整页随即重载 */
export async function submit() {
  if (login.busy) return false;
  const f = login.form, mode = login.mode;
  login.busy = true; login.why = '';
  try {
    if (mode === 'register') await signUp({ username: f.user.trim(), password: f.password, password2: f.again, invite: f.invite.trim() });
    else if (mode === 'token') await signInToken(f.token);
    else await signIn(f.user.trim(), f.password);
    resetLogin();
    return true;
  } catch (e) {
    login.why = tr(e?.body?.error) || (!e?.status ? t('无法连接服务器，请稍后重试') : mode === 'register' ? t('注册失败') : mode === 'token' ? t('令牌无效') : t('登录失败'));
    return false;
  } finally { login.busy = false; }
}

let switching = false;
/** 切到另一个存着的账号：登录还有效就整页重载；失效了就收起当前账号、落到登录页，名字填好 @param {string} key @returns {Promise<{ go?: { page: string } }>} */
export async function change(key) {
  if (switching || !(await leave('close'))) return {};
  switching = true;
  try { await switchTo(key); return {}; }
  catch (e) {
    if (!e?.expired) throw refused(t('无法连接服务器，请稍后重试'));
    // 当前账号只收起来，不吊销它的登录
    if (me.kind !== 'none') await parkCurrent();
    refresh();
    if (e.user) pickUser(e.user, t('{name} 的登录已失效，请重新输入密码。', { name: e.user })); else { resetLogin(); login.why = t('此账号的登录已失效，请重新登录。'); }
    await tick();
    return { go: { page: 'me/login' } };
  } finally { switching = false; }
}
/** 添加账号：当前账号留在本机、不吊销，页面回到登录 */
export async function addAccount() {
  if (switching || !(await leave('close'))) return {};
  await parkCurrent();
  resetLogin();
  await tick();
  return { go: { page: 'me/login' } };
}
/** 从此设备移除：同时退出它在服务器上的这次登录 @param {string} key */
export async function removeAccount(key) { await forgetAccount(key); refresh(); }
/** @param {string} name */
export function removeRecent(name) { forgetUser(name); refresh(); }
