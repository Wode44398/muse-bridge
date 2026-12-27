// 适配层 · 登录：此设备上存着的账号、最近登录的名字、外部登录方式，和登录页此刻是哪一种方式。状态在 state/sign-in.svelte.js。
import { me } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { extAuth, extAuthSupported, loadAuthProviders, startExtLogin } from '../../lib/authProviders.svelte.js';
import { accounts, canShowQr, change, login, pickUser, recents, removeAccount, removeRecent, resetLogin, setMode } from '../state/sign-in.svelte.js';
import { ready } from './cell.js';

const roleOf = (a) => (a.kind === 'admin' ? t('管理员') : a.tier === 'pro' ? t('完全信任用户') : t('普通用户'));
const nameOf = (a) => a?.name || a?.user || t('管理员');

/** @type {Record<string, () => import('../manifest/types').Cell>} */
const CELLS = {
  mode: () => ready(login.mode),
  /** 没填好名字的登录表单在「此设备上的账号」「最近登录」底下 */
  plain: () => ready(login.mode === 'login'),
  accounts: () => ready(accounts().length),
  recents: () => ready(recents().length),
  providers: () => ready(extAuthSupported() ? extAuth.list.length : 0),
  canQr: () => ready(canShowQr()),
  canRegister: () => ready(me.features?.register !== false),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'login', local: true,
  async load(force) { if (me.kind === 'none') await loadAuthProviders(!!force); return true; },
  cell: (key) => CELLS[key]?.(),
  items(key) {
    if (key === 'accounts') {
      return accounts().map((a) => ({
        id: a.key, title: nameOf(a), sub: a.name && a.name !== a.user && a.user ? `${a.user} · ${roleOf(a)}` : a.name || a.user ? roleOf(a) : '', face: { name: nameOf(a), src: a.avatar },
        ...(a.current ? { value: t('当前账号') } : { acts: [
          { id: 'switch', label: t('切换'), act: 'login.switch', busy: t('正在切换…') },
          { id: 'remove', label: t('移除'), act: 'login.remove', confirm: 'ask', danger: true },
        ] }),
      }));
    }
    if (key === 'recents') {
      return recents().map((n) => ({ id: n, title: n, face: { name: n }, ...(login.form.user === n ? { value: t('已选择') } : {}), acts: [
        ...(login.form.user === n ? [] : [{ id: 'pick', label: t('选择'), act: 'login.pick' }]),
        { id: 'forget', label: t('移除'), act: 'login.forget' },
      ] }));
    }
    if (key === 'providers') return extAuth.list.map((p) => ({ id: p.key, title: t('使用 {name} 登录', { name: p.label }), go: { act: 'login.provider' } }));
    return [];
  },
  ask(key, _next, at) {
    if (key !== 'remove') return null;
    return { title: t('从此设备移除「{name}」？', { name: nameOf(accounts().find((a) => a.key === at?.item)) }), body: t('此账号将在此设备上退出登录，再次使用需重新登录。其他设备不受影响。'), yes: t('移除'), danger: true };
  },
  async act(key, at) {
    const id = at?.item || '';
    if (key === 'switch') return change(id);
    if (key === 'remove') { await removeAccount(id); return { toast: t('已移除') }; }
    if (key === 'pick') { pickUser(id); return; }
    if (key === 'forget') { removeRecent(id); return; }
    if (key === 'provider') { startExtLogin(id); return; }
    if (key === 'reset') { resetLogin(); return; }
    if (key === 'qr' || key === 'register' || key === 'token') setMode(key);
  },
  explain: (e) => (/** @type {any} */ (e)?.message || ''),
};
