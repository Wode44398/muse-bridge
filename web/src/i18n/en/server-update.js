// 英文界面文案 · 服务端更新与客户端跟随服务器版本（设置「连接与更新 / 关于 › 服务端更新」，lib/serverUpdate.svelte.js；
// 服务端 / 桌面客户端回来的原因句经 tr() 匹配，见 src/runtime/server-update.mjs、client-release.mjs）（键 = 中文原文，见 lib/i18n.js）
export default {
  '服务端更新': 'Server update',
  '服务器更新': 'Server update',
  '服务器版本': 'Server version',
  '服务端 服务器 版本 升级 GitHub': 'server version upgrade update GitHub',
  '服务器无法从 GitHub 获取新版本信息：{error}': 'The server couldn’t check GitHub for updates: {error}',
  '服务器 版本 升级 GitHub': 'server version upgrade update GitHub',
  '暂时无法获取新版本信息': 'Can’t check for updates right now',
  '服务端无法从 GitHub 获取新版本信息：{error}': 'The server couldn’t check GitHub for updates: {error}',
  '将在 {n} 个对话完成后更新并重启': { one: 'Updates and restarts after {n} conversation finishes', other: 'Updates and restarts after {n} conversations finish' },
  '将在服务器空闲后更新并重启': 'Updates and restarts once the server is idle',
  '已交由 {name} 下载 v{v}。下载完成后，将在所有对话结束时自动安装并重启服务器。': '{name} is downloading v{v}. Once downloaded, it installs automatically after all conversations finish, and the server restarts.',
  'GitHub 上有新版本 v{v}（当前为 v{cur}）': 'v{v} is available on GitHub (currently v{cur})',
  'v{cur} · 无法从 GitHub 检查更新：{error}': 'v{cur} · Couldn’t check GitHub for updates: {error}',
  'v{cur} · 已是最新': 'v{cur} · Up to date',
  '上次更新失败（退出码 {code}），请在「服务器管理 › 运行与网络」中查看最近日志。': 'The last update failed (exit code {code}). See the recent logs in Server admin → Running & network.',
  '上次更新失败（退出码 {code}），请在「设置 › 服务器 › 运行状况」中查看最近日志。': 'The last update failed (exit code {code}). See the recent logs in Settings → Server → Health.',
  '已开始更新，完成后将在空闲时重启': 'Update started. The server restarts when idle once it’s done.',
  '{name} 已开始下载 v{v}，下载完成后将在所有对话结束时自动安装': '{name} started downloading v{v}. It installs automatically after all conversations finish.',
  '无法开始更新': 'Couldn’t start the update',

  // 网页「关于 › 下载 App」
  '下载 App': 'Download the apps',
  'Windows 桌面客户端': 'Windows desktop app',
  '安卓 App': 'Android app',
  '前往发布页': 'Release page',
  '暂时无法获取': 'Couldn’t check right now',
  '此服务器暂无可用版本': 'No build available on this server',
  '这台服务器上还没有可发的安装包，可以去发布页下载。': 'This server doesn’t have installers to hand out yet. You can download them from the release page.',
  '和这台服务器同一次发布（v{v}）：装好后打开，登录这台服务器即可。': 'Same release as this server (v{v}). After installing, open it and sign in to this server.',
  '版本和这台服务器对齐：装好后打开，登录这台服务器即可。': 'Matched to this server’s version. After installing, open it and sign in to this server.',

  // 服务端回来的说明（tr）
  '这台服务器由那台电脑上的桌面客户端托管，但客户端现在没连上：在那台电脑上打开桌面客户端，「设置 › 连接与更新 › 软件更新」里更新（服务端随客户端安装包一起换）':
    'This server is managed by the desktop app on its computer, but the app isn’t connected right now. Open the desktop app on that computer and update in Settings → Connection & updates → Software update (the server is updated along with the app).',
  '此服务器由所在电脑上的桌面客户端托管，但客户端当前未连接。请在该电脑上打开桌面客户端，在「设置 › 连接与更新 › 软件更新」中更新（服务器随客户端安装包一同更新）。': 'This server is managed by the desktop app on its computer, but the app isn’t connected right now. Open the desktop app on that computer and update in Settings → Connection & updates → Software update (the server is updated along with the app).',
  '此服务器由所在电脑上的桌面客户端托管，但客户端当前未连接。请在该电脑上打开桌面客户端，在「设置 › 连接与更新 › 软件更新」中更新（服务端随客户端安装包一同更新）。': 'This server is managed by the desktop app on its computer, but the app isn’t connected right now. Open the desktop app on that computer and update in Settings → Connection & updates → Software update (the server is updated along with the app).',
  '此服务器由所在电脑上的桌面客户端托管，但客户端当前未连接。请在该电脑上打开桌面客户端，在「设置 › 软件更新（旧版为『连接与更新 › 软件更新』）」中更新（服务器随客户端安装包一同更新）。': 'This server is managed by the desktop app on its computer, but the app isn’t connected right now. Open the desktop app on that computer and update in Settings → Software update (“Connection & updates → Software update” in the old settings) (the server is updated along with the app).',
  'Docker 部署：在服务器上重建镜像（git pull && docker compose up -d --build），设置里没法替你做': 'Docker deployment: rebuild the image on the server (git pull && docker compose up -d --build). This can’t be done from Settings.',
  'Docker 部署：请在服务器上重建镜像（git pull && docker compose up -d --build），无法在设置中完成': 'Docker deployment: rebuild the image on the server (git pull && docker compose up -d --build). This can’t be done from Settings.',
  '这台服务器的部署方式不支持在设置里更新': 'This server’s deployment can’t be updated from Settings',
  '此服务器的部署方式不支持在设置中更新': 'This server’s deployment can’t be updated from Settings',
  '这台 bridge 还没有可发的桌面客户端': 'No desktop app build is available on this server',
  '此服务器暂无可分发的桌面客户端': 'No desktop app build is available on this server',
  '客户端尚未配对': 'This client isn’t paired yet',
  '更新服务返回 {status}': 'The update service returned {status}',
};
