// 设置 › 账户 › 账户 里「个人信息」与「服务器」两组的状态与动作，两套外壳（手机 iOS 风 / 桌面）共用，各自只画。
import { t, tr } from '../i18n.js';
import { me } from '../state.svelte.js';
import { saveProfile, shownName } from '../profile.svelte.js';
import { currentServer, otherServers } from '../accountServer.js';
import { removeProfile } from '../serverProfiles.js';
import { switchServer } from '../serverSwitch.js';

export function createProfileEditor() {
  // —— 名字：就地改成输入框，回车保存、Esc 取消；清空 = 退回登录名 ——
  let nameForm = $state(null);   // null | { value, busy, err }
  function editName() { nameForm = { value: me.name || shownName(), busy: false, err: '' }; }
  function cancelName() { nameForm = null; }
  async function saveName(e) {
    e?.preventDefault?.();
    if (!nameForm || nameForm.busy) return;
    const v = nameForm.value.trim();
    // 填回的正好是登录名：当作没设显示名
    const next = me.kind === 'user' && v === me.user ? '' : v;
    if ((me.name || '') === next) { nameForm = null; return; }
    nameForm.busy = true; nameForm.err = '';
    try { await saveProfile({ name: next }); nameForm = null; }
    catch (err) { if (nameForm) { nameForm.busy = false; nameForm.err = tr(err?.body?.error) || t('保存失败'); } }
  }

  // —— 头像：选图 → 裁剪框 → 存 ——
  let cropFile = $state(null);
  let cropBusy = $state(false), cropErr = $state('');
  let avatarBusy = $state(false), avatarErr = $state('');
  let fileInput = null;
  /** 外壳里放一个隐藏的 <input type=file>，用 bind 交给这里；pickAvatar 点它。 */
  function bindInput(el) { fileInput = el; }
  function pickAvatar() { avatarErr = ''; fileInput?.click(); }
  function onFile(e) {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!f) return;
    if (!/^image\//.test(f.type || '')) { avatarErr = t('请选择一张图片'); return; }
    cropErr = ''; cropFile = f;
  }
  async function useCrop(dataUrl) {
    if (cropBusy) return;
    cropBusy = true; cropErr = '';
    try { await saveProfile({ avatar: dataUrl }); cropFile = null; }
    catch (err) { cropErr = tr(err?.body?.error) || t('保存失败'); }
    cropBusy = false;
  }
  function cancelCrop() { if (!cropBusy) { cropFile = null; cropErr = ''; } }
  async function removeAvatar() {
    if (avatarBusy) return;
    avatarBusy = true; avatarErr = '';
    try { await saveProfile({ avatar: null }); }
    catch (err) { avatarErr = tr(err?.body?.error) || t('保存失败'); }
    avatarBusy = false;
  }

  // —— 服务器：当前这台 + 这台设备上存的别的（只有 App 里能切）——
  let servers = $state({ cur: currentServer(), others: otherServers() });
  const refreshServers = () => { servers = { cur: currentServer(), others: otherServers() }; };
  let dropAsk = $state('');      // 点过一次「移除」、等确认的那台
  function dropServer(id) {
    if (dropAsk !== id) { dropAsk = id; return; }
    dropAsk = '';
    removeProfile(id);
    refreshServers();
  }
  const goServer = (id) => switchServer(id);
  const addServer = () => switchServer(null);

  return {
    get nameForm() { return nameForm; }, editName, cancelName, saveName,
    get cropFile() { return cropFile; }, get cropBusy() { return cropBusy; }, get cropErr() { return cropErr; },
    get avatarBusy() { return avatarBusy; }, get avatarErr() { return avatarErr; },
    bindInput, pickAvatar, onFile, useCrop, cancelCrop, removeAvatar,
    get servers() { return servers; }, refreshServers, get dropAsk() { return dropAsk; }, set dropAsk(v) { dropAsk = v; },
    dropServer, goServer, addServer,
  };
}
