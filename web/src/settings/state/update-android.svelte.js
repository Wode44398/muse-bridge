// 手机（安卓 App 与网页）的软件更新：检查、下载、安装、丢弃，以及版本号。没有界面，新旧设置外壳共用。
import { t } from '../../lib/i18n.js';
import { updateState, installPending, hasSilentUpdate, checkForUpdate, startUpdate, cancelUpdate, waitingLine } from '../../lib/appUpdate.js';
import { updateInfo } from '../../lib/updateStore.svelte.js';
import { stripBrand } from '../../lib/distro.js';
import { createVersionLine } from '../../lib/settings/common.svelte.js';

export function createUpdate() {
  // —— 软件更新 ——
  let upState = $state('idle');
  let progress = $state(0);
  let upMsg = $state(t('检查更新'));
  let pollTimer = null;
  syncUpdateState();
  function syncUpdateState() {
    const st = updateState();
    if (st.state === 'ready') { upState = 'installable'; upMsg = t('立即更新'); }
    else if (st.state === 'downloading') { upState = 'downloading'; progress = (st.pct || 0) / 100; upMsg = t('正在下载…'); pollState(); }
    // 桌面壳托管着本机服务端、正等对话跑完去装（取消 / 立即安装在桌面设置「连接与更新」里）
    else if (st.state === 'waiting-idle') { upState = 'checking'; upMsg = waitingLine(st); pollState(); }
    else if (st.state === 'handing-off') { upState = 'checking'; upMsg = t('正在启动安装程序…'); pollState(); }
  }
  function pollState() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      const st = updateState();
      if (st.state === 'ready') { progress = 1; upState = 'installable'; upMsg = t('立即更新'); clearInterval(pollTimer); }
      else if (st.state === 'downloading') { progress = (st.pct || 0) / 100; }
      else if (st.state === 'waiting-idle' || st.state === 'handing-off' || st.state === 'installing') { upState = 'checking'; upMsg = st.state === 'waiting-idle' ? waitingLine(st) : t('正在启动安装程序…'); }
      else { upState = 'error'; upMsg = t('下载失败，点击重试'); clearInterval(pollTimer); }
    }, 500);
  }
  function onUpClick() {
    if (upState === 'downloading' || upState === 'checking') return;
    if (upState === 'installable') {
      upState = 'checking'; upMsg = t('正在启动安装程序…');
      installPending().then((r) => {
        if (!r) { upState = 'installable'; return; }   // 安卓壳：交给系统安装器，按钮照旧（文案停在「正在拉起安装…」）
        // 桌面壳：用户取消 / 这次没装（壳回到「可以装」）时按钮还原；在等空闲 / 交接中就跟着壳的状态走
        if (r.cancelled || r.ok === false) { upState = 'installable'; upMsg = t('立即更新'); }
        else if (r.waiting) { upMsg = waitingLine(r); pollState(); }
        else pollState();
      });
      return;
    }
    checkUpdate();
  }
  async function checkUpdate() {
    upState = 'checking'; upMsg = t('正在检查…');
    let checked;
    try { checked = await checkForUpdate(); }
    catch { upState = 'error'; upMsg = t('无法连接服务器'); return; }
    if (!checked?.available) {
      // 说清楚为什么没有可装的（App 只认所连这台服务器发的包）
      upState = 'latest';
      upMsg = checked?.blocked ? (updateInfo.blockedReason === 'package' ? t('包名不同，无法覆盖安装') : t('签名不同，需卸载后重新安装'))
        : checked?.noBuild ? t('服务器暂无可用版本')
        : checked?.appNewer ? t('App 版本高于服务器')
        : t('已是最新版本');
      return;
    }
    startDownload(checked.latest || {});
  }
  async function startDownload(latest) {
    const A = window.AndroidStore;
    if (hasSilentUpdate()) {
      upState = 'downloading'; progress = 0; upMsg = t('正在下载…');
      try { await startUpdate(latest); } catch { upState = 'error'; upMsg = t('下载失败'); return; }
      pollState();
    } else if (A && A.startUpdate) {
      upState = 'downloading'; progress = 0; upMsg = t('正在下载…');
      try { await startUpdate(latest); } catch { upState = 'error'; upMsg = t('下载失败'); return; }
      clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        let p = -1;
        try { p = A.updateProgress(); } catch {}
        if (p >= 100) { progress = 1; upState = 'done'; upMsg = t('下载完成，正在安装…'); clearInterval(pollTimer); }
        else if (p === -2) { upState = 'error'; upMsg = t('下载失败'); clearInterval(pollTimer); }
        else if (p >= 0) { progress = p / 100; }
      }, 500);
    } else {
      await startUpdate(latest);
      upState = 'done'; upMsg = t('已转到浏览器下载');
    }
  }

  // 版本：「The Bridge · v5.67（380）」——根页应用卡片与「关于」页显示。
  const ver = createVersionLine();   // 两套外壳共用（lib/settings/common.svelte.js）
  const verShort = $derived(stripBrand(ver.line));
  // 放弃正在下载 / 已下好的更新包（「关于」页；新壳才有这个桥，旧壳 cancelUpdate 回 false 就不动状态）
  function discardUpdate() {
    if (!cancelUpdate()) return;
    clearInterval(pollTimer);
    upState = 'idle'; progress = 0; upMsg = t('检查更新');
  }
  // 行尾「更新」状态文字（idle 不显示）
  const upDetail = $derived(upState === 'idle' ? '' : upMsg);
  return {
    get upState() { return upState; }, get progress() { return progress; }, get upDetail() { return upDetail; }, onUpClick, discardUpdate,
    get verShort() { return verShort; },
    stopPoll: () => clearInterval(pollTimer),
  };
}
