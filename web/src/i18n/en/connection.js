// 英文界面文案 · 连接与地址自愈、手机 App 由服务端下发（开源路线 S1-1 / S1-4；键 = 中文原文，见 lib/i18n.js）
// 前端：App.svelte 离线提示条、Settings / SettingsDesktop 的「服务器」「手机 App」「更新」、服务端控制台的公网访问与安装包来源；
// 后端：src/runtime/public-access.mjs 的临时地址提示（tr() 运行时匹配）。
export default {
  // ——— 离线提示条（lib/server.js offlineWhy）———
  '离线 · 此设备未联网。可浏览本地缓存，联网后将自动重新连接。': 'Offline · No network connection. You can browse cached content. Reconnects automatically once online.',
  '无法连接 · 服务器临时地址可能已变更。连接到与电脑相同的 Wi-Fi 后将自动更新，或在电脑上查看新地址。': 'Can’t connect · The server’s temporary URL may have changed. Join the same Wi‑Fi as the computer to update it automatically, or check the new URL on the computer.',
  '离线 · 电脑无响应，可能已睡眠、关机或退出客户端。恢复后将自动重新连接。': 'Offline · The computer isn’t responding. It may be asleep or shut down, or the client may have quit. Reconnects automatically once restored.',
  '离线 · 电脑自 {time} 起无响应，可能已睡眠、关机或退出客户端。恢复后将自动重新连接。': 'Offline · The computer hasn’t responded since {time}. It may be asleep or shut down, or the client may have quit. Reconnects automatically once restored.',
  '离线 · 自 {time} 起无法连接电脑：电脑可能已睡眠、关机或退出客户端，也可能是网络中断。可浏览本地缓存，恢复后将自动重新连接。': 'Offline · The computer has been unreachable since {time}. It may be asleep or shut down, the client may have quit, or the network may be down. You can browse cached content. Reconnects automatically once restored.',
  '离线 · 无法连接电脑：网络中断或服务器临时地址已变更。可浏览本地缓存，恢复后将自动重新连接。': 'Offline · Can’t reach the computer: the network is down or the server’s temporary URL changed. You can browse cached content. Reconnects automatically once restored.',
  '无法连接 · 服务器临时地址可能已变更。请在电脑上查看新地址，然后用新地址重新打开，或在设置中填写。': 'Can’t connect · The server’s temporary URL may have changed. Check the new URL on the computer, then open it again or enter it in Settings.',
  '离线 · 无法连接电脑：网络中断或服务器临时地址已变更。如地址已变更，请在电脑上查看新地址。可浏览本地缓存。': 'Offline · Can’t reach the computer: the network is down or the server’s temporary URL changed. If the URL changed, check the new one on the computer. You can browse cached content.',
  // 服务端跑在服务器上（/api/auth 的 hosting === 'server'）时的说法
  '无法连接 · 服务器临时地址可能已变更。连接到与服务器相同的 Wi-Fi 后将自动更新，或在服务器上查看新地址。': 'Can’t connect · The server’s temporary URL may have changed. Join the same Wi‑Fi as the server to update it automatically, or check the new URL on the server.',
  '无法连接 · 服务器临时地址可能已变更。请在服务器上查看新地址，然后用新地址重新打开，或在设置中填写。': 'Can’t connect · The server’s temporary URL may have changed. Check the new URL on the server, then open it again or enter it in Settings.',
  '离线 · 服务器自 {time} 起无响应，可能正在重启、已关机或发生故障。恢复后将自动重新连接。': 'Offline · The server hasn’t responded since {time}. It may be restarting, shut down, or having a problem. Reconnects automatically once restored.',
  '离线 · 服务器无响应，可能正在重启、已关机或发生故障。恢复后将自动重新连接。': 'Offline · The server isn’t responding. It may be restarting, shut down, or having a problem. Reconnects automatically once restored.',
  '离线 · 无法连接服务器：网络中断或服务器临时地址已变更。可浏览本地缓存，恢复后将自动重新连接。': 'Offline · Can’t reach the server: the network is down or the server’s temporary URL changed. You can browse cached content. Reconnects automatically once restored.',
  '离线 · 无法连接服务器：网络中断或服务器临时地址已变更。如地址已变更，请在服务器上查看新地址。可浏览本地缓存。': 'Offline · Can’t reach the server: the network is down or the server’s temporary URL changed. If the URL changed, check the new one on the server. You can browse cached content.',
  '离线 · 自 {time} 起无法连接服务器：服务器可能正在重启、已关机或发生故障，也可能是网络中断。可浏览本地缓存，恢复后将自动重新连接。': 'Offline · The server has been unreachable since {time}. It may be restarting, shut down, or having a problem, or the network may be down. You can browse cached content. Reconnects automatically once restored.',

  // 平台托管的个人实例（lib/fleetWake.svelte.js；后几条由平台在实例地址上代答）
  '实例正在启动，完成后将自动连接。可浏览本地缓存。': 'Your instance is starting. Connects automatically when ready. You can browse cached content.',
  '实例正在维护，完成后将自动连接。可浏览本地缓存。': 'Your instance is under maintenance. Connects automatically when it’s done. You can browse cached content.',
  '实例已停止运行。可浏览本地缓存。': 'Your instance is stopped. You can browse cached content.',
  '实例暂不可用，请联系平台管理员。可浏览本地缓存。': 'Your instance isn’t available. Contact the platform administrator. You can browse cached content.',
  '启动实例': 'Start instance',
  '打开成员门户': 'Open member portal',
  '此设备尚未登录实例，请从成员门户进入。': 'This device isn’t signed in to the instance. Enter from the member portal.',
  '可用容量不足，请稍后重试或联系管理员。': 'No capacity available right now. Try again later or contact the administrator.',

  // ——— 设置 · 关于 / 连接与更新 ———
  '签名不同，需卸载后重新安装': 'Signature differs. Uninstall and reinstall.',
  '包名不同，无法覆盖安装': 'Package name differs. Can’t install over the current app.',
  '服务器上的版本包名与当前 App 不同，安装后将新增一个 App，而不是更新当前 App。如需换用，请安装后卸载当前 App；本机缓存的对话将被清除，服务器上的数据不受影响。': 'The build on the server has a different package name. Installing it adds a separate app instead of updating this one. To switch, install it and then uninstall this app. Cached chats on this device will be cleared; data on the server isn’t affected.',
  '服务器暂无可用版本': 'No version available on the server',
  'App 版本高于服务器': 'App is newer than the server',
  '地址类型': 'Address type',
  '临时地址（重启后变更）': 'Temporary (changes on restart)',
  '固定地址': 'Fixed',
  '服务器用的是临时地址：电脑或服务重启后会换一个。App 会自动跟过去——在线时立即收到新地址，离线时回家连上同一个 Wi-Fi 就会更新。长期使用建议在服务器上绑定自己的域名。': 'The server uses a temporary URL, which changes when the computer or the service restarts. The app follows it automatically: right away if it’s online, or the next time you join the same Wi‑Fi at home. For long-term use, connect your own domain on the server.',
  '去发布页下载': 'Download from the release page',
  '前往发布页下载': 'Download from the release page',
  '服务器上的版本与当前 App 签名不同，无法覆盖安装。如需换用，请卸载当前 App 后再安装；本机缓存的对话将被清除，服务器上的数据不受影响。': 'The build on the server is signed differently from this app, so it can’t be installed over it. To switch, uninstall this app first and then install it. Cached chats on this device will be cleared; data on the server isn’t affected.',
  '这台服务器没有可发的 App 版本：手机 App 由你连着的服务器自己发，服务器那头放上安装包后这里就能更新。': 'This server has no app build to hand out. The phone app comes from the server you’re connected to; once the server has a build, you can update here.',
  '手机上的 App 比服务器新：照常能用，个别新功能要等服务器更新后才有。': 'The app on this phone is newer than the server. It works as usual; a few new features need the server to be updated first.',
  '临时地址：电脑或服务重启后会换一个。连过的手机 App 会自动跟过去（在线时立即收到，离线时回家连上同一个 Wi-Fi 就会更新）；网页和分享出去的链接要手动改。长期使用建议绑定自己的域名。': 'Temporary URL: it changes when the computer or the service restarts. Phone apps that have connected before follow it automatically (right away if online, otherwise the next time they join the same Wi‑Fi). Web pages and shared links need to be updated by hand. For long-term use, connect your own domain.',
  '手机 App': 'Mobile app',
  '用手机相机扫码，下载和这台服务器同一版本的安卓 App；装好后打开 App 连这台服务器。': 'Scan with your phone’s camera to download the Android app that matches this server’s version. After installing, open the app and connect to this server.',
  '改用局域网地址': 'Use the LAN address',
  '改用公网地址': 'Use the public address',

  // ——— 服务端控制台 · 公网访问 / 服务控制 ———
  '临时地址（试用，重启会换）': 'Temporary URL',
  '临时地址': 'Temporary URL',
  '重启后将生成新地址，约需 20 秒。新地址将自动推送至在线的手机 App，之后旧地址停用；网页与已分享的链接需手动更新。': 'Restarting gives the tunnel a new URL and takes about 20 seconds. The new URL is sent to online mobile apps automatically before the old one is retired. Web pages and shared links need to be updated manually.',
  '正在切换到新地址，约需 20 秒…': 'Switching to a new URL. This takes about 20 seconds…',
  '已切换到新地址': 'Switched to the new URL',
  '已重启隧道': 'Tunnel restarted',
  '无需注册即可获得 https://….trycloudflare.com 地址，仅适合试用：服务器或隧道每次重启都会更换地址，已连接的手机 App 将自动更新，网页与分享链接需手动修改；Cloudflare 不保证其可用性。长期使用请改用自有域名。': 'Get an https://….trycloudflare.com URL right away without signing up. For trial use only: the URL changes each time the server or tunnel restarts. Connected mobile apps update automatically; web pages and shared links must be updated manually. Cloudflare doesn’t guarantee its availability. For long-term use, switch to your own domain.',
  '手机 App 安装包 · 发布页缓存': 'Mobile app APK · Cached from the release page',
  '手机 App 安装包 · 公开发布页': 'Mobile app APK · Public release page',
  '手机 App 安装包 · 此服务器无可用版本': 'Mobile app APK · None available on this server',

  // ——— 后端提示（src/runtime/public-access.mjs computeHint）———
  '临时地址只适合试用：免注册即可用，但服务端或隧道每次重启都会换一个新地址。连过的手机 App 会自动换到新地址（在线时立即收到推送；离线时回家连上同一个 Wi-Fi 就会更新），网页和分享出去的链接要手动改。长期使用建议绑定自己的域名（命名隧道）。': 'Temporary URLs are for trying things out: no sign-up needed, but the URL changes every time the server or tunnel restarts. Phone apps that have connected switch to the new URL automatically (instantly if online, or the next time they join the same Wi‑Fi). Web pages and shared links need updating by hand. For long-term use, connect your own domain (named tunnel).',
};
