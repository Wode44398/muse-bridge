// 桌面设置 › 连接与更新：服务器地址、软件更新（含空闲后自动更新）、服务器更新、公网地址、手机扫码连接 / 下载 App、服务器管理入口、
// 本机服务器（桌面壳托管的服务进程）。外壳 SettingsDesktop.svelte 按原来的先后创建（effect 与请求次序不变）。
import { untrack } from 'svelte';
import { me } from '../../lib/state.svelte.js';
import { getServerBase } from '../../lib/server.js';
import { hasSilentUpdate, autoUpdateEnabled, setAutoUpdateEnabled } from '../../lib/appUpdate.js';
import { serverOnThisMachine } from '../../lib/nativeDesktop.js';
import { createServerUpdate } from '../../lib/serverUpdate.svelte.js';
import { refreshChangelogSeen } from '../../lib/changelog/seen.svelte.js';
import { createServerAddress, createServerInfo, createSrvAdminProbe, createLines } from '../../lib/settings/common.svelte.js';
import { connectRows } from './rowConditions.js';
import { createDesktopUpdate } from '../../settings/state/update-desktop.svelte.js';
import { createDownload } from '../../settings/state/download.svelte.js';
import { createLocalServer } from '../../settings/state/local-server.svelte.js';

export function createDeskConnect(D) {
  // ═══ 连接与更新 ═══
  // 正在搜索时也取数：有几行存不存在要取回来才知道，不取的话没进过这一页就搜不到它们
  const near = $derived(D.sec === 'connect' || D.finding);
  const addr = createServerAddress(getServerBase() || '');   // 地址框与「连接」两套外壳共用（lib/settings/common.svelte.js）

  const up = createDesktopUpdate();
  // 服务器更新（管理员，lib/serverUpdate.svelte.js）：查 GitHub 上的版本、一键更新服务器。
  const srvUpd = createServerUpdate();
  const srvUpdView = $derived(srvUpd.view);
  $effect(() => {
    if (!near || me.kind !== 'admin') return;
    untrack(() => srvUpd.load());
  });
  // 自动检查更新（启动时检查、后台下好，装不装由你）：只有带自更新桥的壳有（附着本机工程的形态没有）
  let autoUp = $state(autoUpdateEnabled());
  function onAutoUp(v) { autoUp = v; setAutoUpdateEnabled(v); }

  // 服务器那头（要登录）：公网地址 / 后端运行多久——原单页设置「连接」页的内容，进「连接与更新」才拉。
  // /api/app/server-info 不给隧道状态（没有 tunnel 字段），所以这里也不摆「公网隧道」行。
  const srv = createServerInfo();   // srvInfo、复制公网地址：两套外壳共用
  let connectOpen = $state(false);   // 「手机扫码连接」点开才出码（S1-2，components/pairing/ConnectQr.svelte）
  $effect(() => { if (D.sec !== 'connect') connectOpen = false; });
  $effect(() => {
    if (!near || me.kind === 'none') return;
    untrack(() => srv.load());
  });
  // 后端跑了多久：fmtUptime（lib/settings/common.js）

  const dl = createDownload({ active: () => D.sec === 'connect', info: () => srv.srvInfo });

  // 服务器管理入口：服务端就在这台电脑上（本机直连放行），或服务端开着远程管理（features.remoteAdmin）时的管理员（探针两套外壳共用）。
  const srvAdmin = createSrvAdminProbe();

  const sp = createLocalServer({ ctl: D.spCtl, near: () => near, active: () => D.sec === 'connect' });
  // 多条公网线路（服务器配了备用线路才有内容）；放在最后建，前面那些 effect 的先后不变
  const lines = createLines();
  lines.watch(() => D.sec === 'connect');
  // 更新日志：「更新」组里的一行 + 就地子页（clSub='changelog'）。侧栏「连接与更新」后的小点要一进设置就有，所以不等进这个分区再查
  const logOn = $derived(D.sec === 'connect' && D.clSub === 'changelog');
  $effect(() => { if (me.kind !== 'none') untrack(refreshChangelogSeen); });
  // 这一页哪些行此刻存在：页面与设置搜索共用
  const rows = $derived(connectRows({
    hasProcess: !!D.spCtl, hasSetup: !!D.ssCtl, serverLocal: serverOnThisMachine(), prefs: sp.spPrefs, health: sp.spState?.health, adminOk: srvAdmin.ok,
    publicOrigin: srv.srvInfo?.publicOrigin, signedIn: me.kind !== 'none', serverUpdate: !!srvUpd.st, silentUpdate: hasSilentUpdate(),
  }));
  return {
    get rows() { return rows; },
    addr, lines, get logOn() { return logOn; },
    get upState() { return up.upState; }, get progress() { return up.progress; }, get upMsg() { return up.upMsg; }, get upErr() { return up.upErr; }, get upNote() { return up.upNote; },
    installNow: up.installNow, onCancelWait: up.onCancelWait, onUpdate: up.onUpdate,
    srvUpd, get srvUpdView() { return srvUpdView; }, get autoUp() { return autoUp; }, onAutoUp,
    get srvInfo() { return srv.srvInfo; }, get connectOpen() { return connectOpen; }, set connectOpen(v) { connectOpen = v; },
    get pubCopied() { return srv.pubCopied; }, copyPublic: srv.copyPublic,
    get dlWhich() { return dl.dlWhich; }, set dlWhich(v) { dl.dlWhich = v; }, get dlQr() { return dl.dlQr; }, get dlUrls() { return dl.dlUrls; }, get dlPick() { return dl.dlPick; },
    get dlUrl() { return dl.dlUrl; }, get dlShow() { return dl.dlShow; },
    get spState() { return sp.spState; }, get spLine() { return sp.spLine; }, get spPrefs() { return sp.spPrefs; },
    onConfirmQuit: sp.onConfirmQuit, onKeepOnline: sp.onKeepOnline, get keepOnlineSub() { return sp.keepOnlineSub; },
  };
}
