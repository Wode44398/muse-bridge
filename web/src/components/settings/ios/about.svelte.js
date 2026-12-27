// 设置 › 关于（iOS 外壳）：版本与服务器信息、服务器地址、下载 App。软件更新与反馈表单两个控制器在 settings/state/，这里只转出。
import { untrack } from 'svelte';
import { ui, me } from '../../../lib/state.svelte.js';
import { t } from '../../../lib/i18n.js';
import { api, getToken } from '../../../lib/api.js';
import { getServerBase, onServerBaseChange, apiUrl } from '../../../lib/server.js';
import { canSwitchServers, activeProfile, listProfiles } from '../../../lib/serverProfiles.js';
import { hasSilentUpdate, nativeInfo, fetchLatest, autoUpdateEnabled, setAutoUpdateEnabled } from '../../../lib/appUpdate.js';
import { updateInfo } from '../../../lib/updateStore.svelte.js';
import { createServerUpdate } from '../../../lib/serverUpdate.svelte.js';
import { refreshChangelogSeen } from '../../../lib/changelog/seen.svelte.js';
import { fmtUptime } from '../../../lib/settings/common.js';
import { createServerInfo, createServerAddress, createLines } from '../../../lib/settings/common.svelte.js';

export { createUpdate } from '../../../settings/state/update-android.svelte.js';
export { createFeedback } from '../../../settings/state/feedback.svelte.js';

export function createAbout(S) {
  // —— 关于（2026-10-21 并进原单页设置「关于与更新」「连接」两页的内容）——
  // 软件更新、自动检查更新、安装权限、更新日志、这台手机的信息；服务器那头的公网地址 / 后端运行多久。
  let appInfo = $state(S.plat === 'android' ? nativeInfo() : null);   // 装着的这一份 apk（+ 系统、机型、能否装包）
  let autoUp = $state(autoUpdateEnabled());
  function toggleAutoUp() { autoUp = !autoUp; setAutoUpdateEnabled(autoUp); }
  const upLatest = $derived(updateInfo.latest);
  const installedCode = $derived(S.plat === 'android' ? (appInfo?.code || 0) : (upLatest?.code || 0));
  const aboutFoot = $derived(S.plat !== 'android' || hasSilentUpdate() ? '' : t('当前 App 版本较旧，更新将通过浏览器下载，下载完成后需手动安装。'));
  // /api/app/server-info（要登录）：{ app, multiUser, publicOrigin, server:{ uptimeSec, node } }。
  // 没有隧道状态——接口从来不给 tunnel 字段（原单页「连接」页那一行读的是空气），要显示得先让服务端给。
  const srv = createServerInfo();   // srvInfo、复制公网地址：两套外壳共用（lib/settings/common.svelte.js）；后端跑了多久用 fmtUptime
  const lines = createLines();      // 多条公网线路（服务器配了备用线路才有内容）
  function fmtDay(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // —— 服务器地址（iOS 警告框 + 文本框）——
  let addrOpen = $state(false);
  const addr = createServerAddress('');   // 地址框与「连接」两套外壳共用
  function openAddr() { addr.addrInput = getServerBase() || ''; addr.addrErr = ''; addrOpen = true; }
  // 「关于」进页才拉：服务器上的版本与历史（5 分钟内拉过就不重复打）、服务器状态（要登录）、这一份 apk 的信息（watchOpen）
  const aboutOpen = $derived(S.nav.stack.includes('about'));
  let connectOpen = $state(false);   // 关于页「让另一台设备扫码连接」点开才出码（S1-2）
  $effect(() => { if (!aboutOpen) connectOpen = false; });

  // 网页「关于 › 下载 App」：一键下载这台服务器发的 Windows 桌面客户端与安卓 App（都跟服主的版本对齐，见 src/routes/app-update.mjs）。
  // 两个下载都要登录：普通链接带不上 Authorization 头，令牌放在 ?token=（与 App 内更新取包同一做法）
  let deskDl = $state(null);
  // 服务端更新（管理员，lib/serverUpdate.svelte.js）：手机 / 网页上也能查 GitHub 上的版本、一键更新服务端（10-28 以前只能到服务端那台电脑上点）
  let srvUpd = null;
  const srvUpdView = $derived(srvUpd.view);
  const withTok = (p) => { const tok = getToken(); return apiUrl(p + (tok ? '?token=' + encodeURIComponent(tok) : '')); };
  const mb = (n) => (n > 0 ? ' · ' + (n / 1048576).toFixed(n >= 100 * 1048576 ? 0 : 1) + ' MB' : '');
  // 下面两段 effect（以及 createServerUpdate）由外壳在原来的位置（导航栈建好之后）调用 watchOpen / watchBase 建立，保持 effect 与请求的先后
  function watchOpen() {
    $effect(() => {
      if (!aboutOpen) return;
      untrack(() => {
        if (!updateInfo.latest || Date.now() - updateInfo.checkedAt > 5 * 60_000) fetchLatest().catch(() => {});
        if (me.kind !== 'none') srv.load();
        if (me.kind === 'admin') srvUpd.load();
        if (S.plat === 'android') appInfo = nativeInfo();
        if (S.plat === 'web' && me.kind !== 'none') {
          deskDl = deskDl || { loading: true };
          api.get('/api/app/desktop').then((r) => { deskDl = r; }).catch(() => { deskDl = { available: false, failed: true }; });
        }
      });
    });
    srvUpd = createServerUpdate();
    lines.watch(() => aboutOpen);
    // 更新日志里有没有这台设备没看过的版本：一进设置就查（根页「关于」后面的小点要用），不等进「关于」
    $effect(() => { if (me.kind !== 'none') untrack(refreshChangelogSeen); });
  }
  // 服务器换了地址、App 自动跟过去时（lib/server.js 地址簿）这一行要跟着刷新
  let baseTick = $state(0);
  function watchBase() {
    $effect(() => onServerBaseChange(() => { baseTick++; }));
  }
  // 「切换服务器」行右侧：当前那台的名字，存了几台就带上台数（面板关上时重读——里面可能改了名 / 删了）
  const srvSummary = $derived.by(() => {
    if (ui.serverSwitcherOpen || !canSwitchServers()) return '';
    const n = listProfiles().filter((p) => !p.pending).length;
    const name = activeProfile()?.name || '';
    return n > 1 ? t('{name} · 共 {n} 台', { name, n }) : name;
  });
  const serverHost = $derived((baseTick, (getServerBase() || '').replace(/^https?:\/\//, '')) || t('同源'));
  return {
    get appInfo() { return appInfo; }, set appInfo(v) { appInfo = v; }, get autoUp() { return autoUp; }, toggleAutoUp,
    get upLatest() { return upLatest; }, get installedCode() { return installedCode; }, get aboutFoot() { return aboutFoot; },
    get srvInfo() { return srv.srvInfo; }, get pubCopied() { return srv.pubCopied; }, copyPublic: srv.copyPublic, fmtUptime, fmtDay,
    get addrOpen() { return addrOpen; }, set addrOpen(v) { addrOpen = v; }, addr, openAddr,
    get connectOpen() { return connectOpen; }, set connectOpen(v) { connectOpen = v; },
    get deskDl() { return deskDl; }, withTok, mb, get srvUpd() { return srvUpd; }, get srvUpdView() { return srvUpdView; },
    watchOpen, watchBase, get srvSummary() { return srvSummary; }, get serverHost() { return serverHost; }, lines,
  };
}
