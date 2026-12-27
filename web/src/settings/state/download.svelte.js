// 安卓 App 的下载地址与二维码。没有界面，新旧设置外壳共用。
import { untrack } from 'svelte';
import { getServerBase, apiUrl } from '../../lib/server.js';
import { appDownloadUrls } from '../../lib/appUpdate.js';
import { qrSvg } from '../../lib/pair.js';

// active()：摆二维码的那一页开着，开着才问服务器有没有安装包；info()：服务器信息（createServerInfo 的 srvInfo），由调用方取。
export function createDownload({ active, info }) {
  // 手机扫码下载 App（手机 App 由这台服务器自己发，/download/android）。只在服务器手里真有包、且是单人服务器时出码
  // （多人服务器上下载要先登录，手机相机扫开的浏览器还没登录）。局域网地址快、只在同一个 Wi-Fi 里通；公网的出门也能下。
  let apkVer = $state(null);
  $effect(() => {
    if (!active()) return;
    untrack(() => fetch(apiUrl('/api/app/version'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((v) => { apkVer = v; }).catch(() => {}));
  });
  // 默认出公网地址的码（出门也能下）；只有这页本身就是经局域网地址打开的、或没有公网地址时才默认局域网的。
  // dlWhich 是用户点「改用…」后的选择，空 = 按默认。局域网候选服务端只给手机真连得上的（app-update.mjs lanCandidates）
  let dlWhich = $state('');
  let dlQr = $state('');
  const dlUrls = $derived(appDownloadUrls(info()));
  const pageOnLan = (() => {
    try { return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(new URL(getServerBase() || location.origin).hostname); } catch { return false; }
  })();
  const dlPick = $derived(dlWhich || (pageOnLan || !dlUrls.pub ? 'lan' : 'pub'));
  const dlUrl = $derived(dlPick === 'pub' ? (dlUrls.pub || dlUrls.lan) : (dlUrls.lan || dlUrls.pub));
  const dlShow = $derived(!!(info() && !info().multiUser && apkVer && apkVer.available && dlUrl));
  $effect(() => {
    const u = dlShow ? dlUrl : '';
    if (!u) { dlQr = ''; return; }
    qrSvg(u).then((s) => { if (u === dlUrl) dlQr = s; }).catch(() => { dlQr = ''; });
  });
  return {
    get dlWhich() { return dlWhich; }, set dlWhich(v) { dlWhich = v; }, get dlQr() { return dlQr; }, get dlUrls() { return dlUrls; }, get dlPick() { return dlPick; },
    get dlUrl() { return dlUrl; }, get dlShow() { return dlShow; },
  };
}
