// 适配层 · 账户：个人信息、已登录的设备（管理员）、管理员可见性（成员）、自己的额度、退出登录。
import { tick } from 'svelte';
import { api } from '../../lib/api.js';
import { signOut } from '../../lib/account.js';
import { fetchAdminAccess, logLine, onAdminAccess, saveAdminAccess } from '../../lib/adminAccess.js';
import { fleetPortal, returnToPortal } from '../../lib/fleetPortal.js';
import { fetchMyUsage, quotaMeters } from '../../lib/me.js';
import { saveProfile } from '../../lib/profile.svelte.js';
import { me } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { leave } from '../guard.js';
import { serverOnThisMachine } from '../../lib/nativeDesktop.js';
import { avatar } from '../state/avatar.svelte.js';
import { addAccount, resetLogin } from '../state/sign-in.svelte.js';
import { createSource } from '../state/source.svelte.js';
import { whenText } from '../state/serverView.js';
import { ready, refused } from './cell.js';

const member = () => me.kind === 'user';
/* 管理员登录的名单要能进服务器管理才读得到；别的身份不去问 */
const inside = () => me.kind === 'admin' && (serverOnThisMachine() || !!me.features?.remoteAdmin);
const sessions = createSource(() => api.get('/api/admin/admin-sessions'));
const access = createSource(() => fetchAdminAccess().then((r) => (r?.admin ? null : r)));
const usage = createSource(fetchMyUsage);

const FEW = 5;
let allLog = $state(false);

/** 成员自己的额度：[{ label, value, ratio, hot }]。没有上限的窗口 ratio 是 null @returns {any[]} */
export const quota = () => (member() && usage.value ? quotaMeters(usage.value).filter((r) => r.ratio !== null || r.off) : []);
/** 能登录自己账号的成员：这些额度管不到他自己的那部分 */
export const quotaOfServer = () => !!usage.value?.own?.can?.length;

const current = () => sessions.value?.current || null;
/** 此设备排最前 */
const list = () => [...(sessions.value?.sessions || [])].sort((a, b) => Number(b.id === current()) - Number(a.id === current()));
const nameOf = (s) => tr(s?.label) || t('未知设备');
const others = () => list().filter((s) => s.id !== current());
const log = () => access.value?.log || [];

/** @type {Record<string, () => import('../manifest/types').Cell | null>} */
const CELLS = {
  name: () => ready(me.name || ''),
  login: () => ready(me.user || (me.kind === 'admin' ? 'Admin' : '')),
  avatar: () => ready(!!me.avatar, { text: '' }),
  portal: () => ready(!!fleetPortal()),
  sessions: () => (inside() ? sessions.cell((v) => v.sessions?.length ?? 0) : ready(0)),
  others: () => (inside() ? sessions.cell(() => others().length) : ready(0)),
  view: () => access.cell((v) => !!v.consents?.view), assist: () => access.cell((v) => !!v.consents?.assist), device: () => access.cell((v) => !!v.consents?.device),
  log: () => access.cell((v) => v.log?.length ?? 0),
  moreLog: () => access.cell((v) => !allLog && (v.log?.length ?? 0) > FEW),
  quota: () => (member() ? usage.cell((v) => !v.unlimited) : ready(false)),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'account',
  async load(force) {
    const asks = [...(inside() ? [sessions.read(force)] : []), ...(member() ? [access.read(force), usage.read(force)] : [])];
    return (await Promise.all(asks)).every(Boolean);
  },
  open() {
    allLog = false;
    // 管理员刚看过、代操作过：记录当场刷新
    return member() ? onAdminAccess(() => access.read(true)) : undefined;
  },
  cell: (key) => CELLS[key]?.(),
  items(key) {
    if (key === 'sessions') {
      return list().map((s) => ({
        id: s.id, title: nameOf(s), tags: s.id === current() ? [t('此设备')] : [], sub: [s.ip, t('登录于 {time}', { time: whenText(s.created, { day: true }) })].filter(Boolean).join(' · '),
        value: s.id === current() ? '' : whenText(s.seen), acts: [{ id: 'revoke', label: t('吊销'), act: 'account.revoke', confirm: 'ask', danger: true }],
      }));
    }
    if (key === 'log') return (allLog ? log() : log().slice(0, FEW)).map((e, i) => ({ id: `${e.at}-${i}`, title: logLine(e), value: whenText(e.at) }));
    return [];
  },
  async send(key, v) {
    // 填回的正好是用户名：当作没设显示名
    if (key === 'name') { const s = String(v || '').trim(); return saveProfile({ name: member() && s === me.user ? '' : s }); }
    return saveAdminAccess({ [key]: v });
  },
  same: (key, now, next) => (key === 'name' ? now === next || (!now && next === me.user) : now === next),
  // 只写改的那一项：两项连着改时回包先后不定，整份换上会把另一项盖回旧的
  apply(key, v, r) { if (key !== 'name' && access.value) access.put({ ...access.value, consents: { ...access.value.consents, [key]: r?.consents?.[key] ?? v } }); },
  reread: (key) => (key === 'name' ? api.auth().then((r) => { me.name = r?.name || null; return true; }) : access.read(true)),
  ask(key, _next, at) {
    if (key === 'dropAvatar') return { title: t('移除头像？'), body: t('移除后将显示名称的首字。'), yes: t('移除'), danger: true };
    if (key === 'signOut') return { title: t('退出登录？'), body: t('仅退出此设备，其他设备的登录不受影响。'), yes: t('退出登录'), danger: true };
    if (key === 'revokeOthers') return { title: t('吊销其他 {n} 台设备的管理员登录？', { n: others().length }), body: t('这些设备将立即退出管理员身份，此设备不受影响。'), yes: t('全部吊销'), danger: true };
    if (key !== 'revoke') return null;
    const s = list().find((x) => x.id === at?.item);
    return s?.id === current() ? { title: t('吊销此设备的管理员登录？'), body: t('此设备将立即退出管理员身份，需使用访问令牌或扫码重新登录。'), yes: t('吊销并退出'), danger: true }
      : { title: t('吊销「{name}」的管理员登录？', { name: nameOf(s) }), body: t('该设备将立即退出管理员身份，需重新登录才能使用。'), yes: t('吊销'), danger: true };
  },
  async act(key, at) {
    if (key === 'portal') { if (await leave('close')) returnToPortal(); return; }
    if (key === 'pickAvatar') { avatar.pick(); return avatar.hosted ? undefined : { go: { page: 'me/account', tab: 'account' } }; }
    if (key === 'dropAvatar') { await saveProfile({ avatar: null }); return; }
    if (key === 'add') return addAccount();
    if (key === 'allLog') { allLog = true; return; }
    if (key === 'signOut') {
      if (!(await leave('close'))) return;
      await signOut();
      resetLogin();
      await tick();
      return { go: { page: 'me/login' } };
    }
    if (key === 'revoke' && at?.item) {
      const s = list().find((x) => x.id === at.item), self = at.item === current();
      const r = await api.post('/api/admin/admin-sessions/revoke', { id: at.item });
      if (r?.error) throw refused(tr(r.error));
      if (self) { location.reload(); return; }
      await sessions.read(true);
      return { toast: t('已吊销 {name}', { name: nameOf(s) }) };
    }
    if (key === 'revokeOthers') {
      // 逐台吊销：接口的「全部」会连此设备一起退出
      const all = others();
      try { for (const s of all) { const r = await api.post('/api/admin/admin-sessions/revoke', { id: s.id }); if (r?.error) throw refused(tr(r.error)); } }
      finally { await sessions.read(true); }
      return { toast: t('已吊销 {n} 台', { n: all.length }) };
    }
  },
};
