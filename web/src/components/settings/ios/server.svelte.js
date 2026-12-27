// 设置 › 服务器（iOS 外壳，只给管理员）：原来盖在设置上的「服务端控制台」并进来的几行——
// 服务器管理、成员与额度、默认文件夹、扩展、公网访问。控制台里还没拆出来的细页从这几行直达控制台对应那一页（openServerAdmin）。
import { me } from '../../../lib/state.svelte.js';
import { api } from '../../../lib/api.js';
import { t, tr } from '../../../lib/i18n.js';
import { ags } from '../../../lib/agentSettings.svelte.js';
import { sa, loadUsers, loadActive, liveGens, openServerAdmin } from '../../../lib/serverAdmin.svelte.js';
import { createServerInfo } from '../../../lib/settings/common.svelte.js';
import { fmtUptime } from '../../../lib/settings/common.js';
import { recall, remember } from '../../../lib/lastKnown.js';

export function createServer(S) {
  const admin = me.kind === 'admin';
  // 后端跑了多久、公网地址（/api/app/server-info，「关于」页也用同一个接口）
  const info = createServerInfo();
  if (admin) info.load();
  // 默认文件夹（/api/admin/vault）：上次的结果先画，回来再换
  let vault = $state(recall('settings.vault') || null);
  let vaultErr = $state('');
  function loadVault() {
    if (!admin) return;
    api.get('/api/admin/vault').then((r) => { vault = r; remember('settings.vault', r); }).catch(() => {});
  }
  loadVault();
  // 控制台的数据（成员数、在跑的轮）：控制台那道门（S.srvAdmin）过了才拉
  $effect(() => { if (S.srvAdmin.ok) { loadUsers(); loadActive(); } });

  // 改默认文件夹：警告框里一个文本框，旁边「浏览…」开服务器上的文件夹选择器
  let folderEdit = $state(null);   // null | { value, busy, err }
  let folderPicking = $state(false);
  function openFolderEdit() { vaultErr = ''; folderEdit = { value: vault?.saved || vault?.active || '', busy: false, err: '' }; }
  async function saveFolder(p) {
    const e = folderEdit;
    const path = String(p ?? e?.value ?? '').trim();
    if (e) { e.busy = true; e.err = ''; }
    try {
      vault = await api.post('/api/admin/vault', { path });
      remember('settings.vault', vault);
      folderEdit = null;
      return true;
    } catch (err) {
      const msg = tr(err?.body?.error || err?.message) || t('保存失败，请重试');
      if (e && folderEdit === e) { e.err = msg; e.busy = false; } else vaultErr = msg;
      return false;
    }
  }
  function pickFolder() { folderEdit = null; folderPicking = true; }
  async function picked(p) { folderPicking = false; if (p) await saveFolder(p); }

  // 重启服务端（默认文件夹换了要重启才生效）：等没有在跑的对话再重启，服务端那头自己回来
  let restart = $state('');   // '' | 'ask' | 'busy' | 'queued'
  async function doRestart() {
    restart = 'busy';
    try { await api.post('/api/admin/service/restart', { mode: 'idle' }); restart = 'queued'; }
    catch (e) { vaultErr = tr(e?.body?.error || e?.message) || t('重启失败，请重试'); restart = ''; }
  }

  const uptime = $derived(info.srvInfo?.server?.uptimeSec ? fmtUptime(info.srvInfo.server.uptimeSec) : '');
  const liveN = $derived(liveGens(sa.gens || []).length);
  const pubLine = $derived(!info.srvInfo ? '' : !info.srvInfo.publicOrigin ? t('未开启') : info.srvInfo.address?.kind === 'temporary' ? t('临时地址') : t('固定地址'));
  const membersLine = $derived.by(() => {
    const n = S.srvAdmin.ok && sa.users.length ? t('{n} 人', { n: sa.users.length }) : '';
    const reg = ags.policyOk && ags.multiUser ? (ags.regOpen ? t('邀请码注册') : t('注册已关闭')) : '';
    return [n, reg].filter(Boolean).join(' · ');
  });
  // 「服务器」这一组出不出现：控制台那道门、额度与注册、扩展、默认文件夹任一样拿得到
  const shown = $derived(admin && (S.srvAdmin.ok || (ags.policyOk && ags.multiUser) || S.ext.ok || !!vault));
  const membersShown = $derived(admin && (S.srvAdmin.ok || (ags.policyOk && ags.multiUser)));

  return {
    get shown() { return shown; }, get membersShown() { return membersShown; },
    get info() { return info.srvInfo; }, get uptime() { return uptime; }, get liveN() { return liveN; }, get pubLine() { return pubLine; }, get membersLine() { return membersLine; },
    get vault() { return vault; }, get vaultErr() { return vaultErr; }, set vaultErr(v) { vaultErr = v; }, loadVault,
    get folderEdit() { return folderEdit; }, set folderEdit(v) { folderEdit = v; }, openFolderEdit, saveFolder, pickFolder,
    get folderPicking() { return folderPicking; }, set folderPicking(v) { folderPicking = v; }, picked,
    get restart() { return restart; }, set restart(v) { restart = v; }, doRestart,
    open: openServerAdmin,
  };
}
