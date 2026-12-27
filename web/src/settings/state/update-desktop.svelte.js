// 桌面客户端的软件更新：检查、下载、等空闲安装、立即安装。没有界面，新旧设置外壳共用。
import { t, tc, tr } from '../../lib/i18n.js';
import { updateState, installPending, hasSilentUpdate, checkForUpdate, startUpdate, cancelPendingInstall, waitingLine } from '../../lib/appUpdate.js';

export function createDesktopUpdate() {
  let upState = $state('idle'), progress = $state(0), upMsg = $state(t('检查更新')), upErr = $state('');
  // 上一次「空闲后自动更新」没装成的原因（等满 30 分钟 / 服务端那边取消了 / 安装包不见了…）：壳写在 ready 状态的 note 里（带 noteAt）。
  // 不是错误，用中性说明样式；过一天不再显示，下次点「一键更新」也清掉。用户自己点的「取消等待」壳不写 note。
  let upNote = $state('');
  const noteOf = (st) => (st && st.note && (!st.noteAt || Date.now() - st.noteAt < 24 * 3600_000) ? tr(st.note) : '');
  let pollTimer = null;
  (() => {
    const st = updateState();
    if (st.state === 'ready') { upState = 'installable'; upMsg = t('立即更新'); upNote = noteOf(st); }
    else if (st.state === 'downloading') { upState = 'downloading'; progress = (st.pct || 0) / 100; upMsg = t('正在下载…'); pollState(); }
    // 托管着本机服务端、正等所有人的对话跑完去装
    else if (st.state === 'waiting-idle') { upState = 'waiting'; upMsg = waitingLine(st); pollState(); }
    // 服务端已经在退、马上起安装器：撤不回了，只转圈
    else if (st.state === 'handing-off') { upState = 'checking'; upMsg = t('正在启动安装程序…'); pollState(); }
    // 装到一半被静默中止过：壳启动时对账出来的。不说出来，用户只会看到「又提示有新版」。
    else if (st.state === 'failed') { upState = 'error'; upMsg = t('上次更新安装失败，点击重试'); upErr = tr(st.error || ''); }
  })();
  function pollState() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      const st = updateState();
      if (st.state === 'ready') { progress = 1; upState = 'installable'; upMsg = t('立即更新'); upNote = noteOf(st); clearInterval(pollTimer); }
      else if (st.state === 'downloading') { progress = (st.pct || 0) / 100; }
      else if (st.state === 'waiting-idle') { upState = 'waiting'; upMsg = waitingLine(st); }
      else if (st.state === 'handing-off') { upState = 'checking'; upMsg = t('正在启动安装程序…'); }
      else if (st.state === 'installing') { upState = 'checking'; upMsg = t('正在启动安装程序…'); clearInterval(pollTimer); }
      else { upState = 'error'; upMsg = tc('settings', '下载失败，点击重试'); clearInterval(pollTimer); }
    }, 500);
  }
  // 一键更新：托管着本机服务端、有对话在跑时，壳会先问「空闲后自动更新 / 立即更新」。点下去就转圈（别留一个还能再点的按钮）
  async function installNow(mode) {
    upErr = ''; upNote = '';
    upState = 'checking'; upMsg = t('正在启动安装程序…');
    const r = await installPending(mode ? { mode } : undefined);
    if (r && r.cancelled) { upState = 'installable'; upMsg = t('立即更新'); return; }
    // 这次没装（服务端没接下 / 没应答）：壳已回到「可以装」，把原因说一句
    if (r && r.ok === false && r.error) { upState = 'installable'; upMsg = t('立即更新'); upNote = tr(r.error); return; }
    if (r && r.waiting) { upState = 'waiting'; upMsg = waitingLine(r); }
    pollState();
  }
  async function onCancelWait() {
    const r = await cancelPendingInstall();
    // 服务端已经在退出去装了：撤不回（壳回 error），照实说
    if (r && r.ok === false && r.error) upNote = tr(r.error);
    pollState();
  }
  // 壳经 IPC 抛回来的错带着 Electron 的前缀（Error invoking remote method 'update:check': Error: …）：只留壳自己的那句
  const ipcErr = (e) => String(e?.message || e || '').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '');
  async function onUpdate() {
    if (upState === 'downloading' || upState === 'checking') return;
    if (upState === 'installable') { installNow(); return; }
    upState = 'checking'; upMsg = t('正在检查…'); upErr = ''; upNote = '';
    let checked;
    // 原因照壳给的说（没配对、服务端回 404…）：一律说成「连不上服务器」的话，用户只看到「点了没用」
    try { checked = await checkForUpdate(); }
    catch (e) { upState = 'error'; upMsg = t('检查更新失败'); upErr = tr(ipcErr(e)); return; }
    if (!checked?.available) {
      const lt = checked?.latest || {};
      upState = 'latest'; upMsg = t('已是最新版本');
      // 服务端查 GitHub 没查到（本机服务端拿上游清单）：别装作已是最新
      if (lt.feed && lt.feed.ok === false && lt.feed.checkedAt) {
        upMsg = t('暂时无法获取新版本信息');
        upNote = t('服务器无法从 GitHub 获取新版本信息：{error}', { error: tr(lt.feed.error || '') });
      }
      return;
    }
    if (hasSilentUpdate()) {
      upState = 'downloading'; progress = 0; upMsg = t('正在下载…');
      try { await startUpdate(checked.latest || {}); } catch { upState = 'error'; upMsg = t('下载失败'); return; }
      pollState();
    } else {
      await startUpdate(checked.latest || {});
      upState = 'done'; upMsg = t('已开始下载');
    }
  }
  $effect(() => () => clearInterval(pollTimer));
  return {
    get upState() { return upState; }, get progress() { return progress; }, get upMsg() { return upMsg; }, get upErr() { return upErr; }, get upNote() { return upNote; },
    installNow, onCancelWait, onUpdate,
  };
}
