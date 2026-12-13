// 英文界面文案 · 设置 › 各分页 › 运行组件（在用的版本、官方最新版、检查更新与更新）
//
// 来源：web/src/lib/harnessVersion.svelte.js、components/settings/ios/HarnessVersion.svelte、desktop/settings/HarnessVersion.svelte、
// 两套设置的搜索索引；后端下发的原因 / 报错（tr() 运行时匹配，键 = 后端原文）：src/runtime/harness-version/、
// modules/{codex,agy,dimensio}/server/…/harness.mjs、src/routes/harness-version.mjs、src/runtime/codex-cli/manager.mjs。
export default {
  // ——— 组与行 ———
  '运行组件': 'Runtime',
  '最新版本': 'Latest version',
  '更新到 {v}': 'Update to {v}',
  '落后 {n} 个版本': { one: '{n} version behind', other: '{n} versions behind' },
  '刚刚检查过': 'Checked just now',
  '上次检查 {ago}': 'Checked {ago}',
  '由 bridge 安装': 'Installed by bridge',
  '随 Codex 桌面版': 'Bundled with the Codex desktop app',
  '手动指定的程序': 'Custom path',
  '本机安装': 'Installed on this computer',
  '随 bridge 服务端': 'Ships with the bridge server',
  '每 6 小时自动检查，发现新版自动安装。': 'Checks every 6 hours and installs new versions automatically.',

  // ——— 更新进度 ———
  '下载新版': 'Downloading',
  '核对接口': 'Checking compatibility',
  '排入空闲安装': 'Scheduling',
  '等待空闲': 'Waiting for idle',
  '安装 {v}': 'Installing {v}',
  '安装新版': 'Installing',
  '{v} · 待空闲后生效': '{v} · applies when idle',
  '待空闲后生效': 'Applies when idle',
  '{n} 个对话进行中': { one: '{n} chat in progress', other: '{n} chats in progress' },
  '已更新到 {v}': 'Updated to {v}',
  '{v} 安装失败': 'Couldn’t install {v}',
  '已撤回 {v}': 'Withdrew {v}',
  '撤回更新失败': 'Couldn’t withdraw the update',

  // ——— 确认框 ———
  '更新 {name} 到 {v}？': 'Update {name} to {v}?',
  '先在临时目录下载新版并核对 bridge 依赖的接口；通过后，在所有对话结束时停止服务安装（约半分钟），安装后再次核对，未通过自动回退到 {v}。':
    'The new version is downloaded to a temporary folder and checked against the interfaces bridge relies on. If it passes, the server stops once all chats have finished and installs it (about half a minute), then checks again and rolls back to {v} if anything fails.',
  '下载并校验官方发行包；空闲的 Codex 进程立即切换到新版，进行中的对话在本轮结束后切换。':
    'Downloads and verifies the official release. Idle Codex processes switch to it right away; chats in progress switch after their current turn.',
  '运行 agy update 安装新版；各 Antigravity 进程空闲时重启到新版，已打开的会话自动重新挂载。':
    'Runs agy update to install the new version. Each Antigravity process restarts onto it when idle, and open sessions are reattached.',
  'dimensio 随 bridge 服务端一起更新：更新服务端，所有对话结束后重启。':
    'dimensio updates with the bridge server: the server is updated and restarts once all chats have finished.',

  // ——— 搜索 ———
  '版本 更新 升级 检查更新 version update runtime': 'version update upgrade check runtime',
  '重启 日志': 'restart logs',
  'Antigravity 运行组件': 'Antigravity runtime',
  'Antigravity agy CLI 版本 更新 升级 检查更新 update version runtime': 'Antigravity agy CLI version update upgrade check runtime',
  'Claude Code 运行组件': 'Claude Code runtime',
  'Claude Code Agent SDK 版本 更新 升级 检查更新 update version runtime': 'Claude Code Agent SDK version update upgrade check runtime',
  'Codex 运行组件': 'Codex runtime',
  'Codex CLI 版本 更新 升级 检查更新 update version runtime': 'Codex CLI version update upgrade check runtime',
  'dimensio 运行组件': 'dimensio runtime',
  'dimensio 版本 更新 升级 检查更新 服务端 update version runtime': 'dimensio version update upgrade check server runtime',

  // ——— 后端下发的原因 / 报错（tr）———
  'Claude 运行组件随 bridge 版本一起更新': 'The Claude runtime updates together with bridge',
  '这是测试实例，只有正式服务能在这里更新': 'This is a test instance; only the production server can update here',
  '查不到 Agent SDK 的最新版本（{reason}）': 'Couldn’t look up the latest Agent SDK version ({reason})',
  '取不到 Agent SDK {v}：{detail}': 'Couldn’t download Agent SDK {v}: {detail}',
  '解包失败：{detail}': 'Couldn’t unpack: {detail}',
  '新版缺了 bridge 依赖的接口': 'The new version is missing interfaces bridge relies on',
  '契约检查没跑完：{detail}': 'The compatibility check didn’t finish: {detail}',
  '没排上空闲安装：{detail}': 'Couldn’t schedule the install: {detail}',
  '查不到最新版本': 'Couldn’t look up the latest version',
  '已是最新版本': 'You’re up to date',
  '没有在等待的更新': 'No update is waiting',
  '没有这个运行组件': 'No such runtime',
  '不能撤回': 'Can’t be withdrawn',
  '这台服务器关了自动下载 Codex（codexCliDownload）': 'Codex downloads are turned off on this server (codexCliDownload)',
  '这个平台没有 Codex 的官方发行包': 'There’s no official Codex release for this platform',
  '这台服务器不能下载 Codex': 'This server can’t download Codex',
  '查不到最新版本号': 'Couldn’t find the latest version number',
  '取不到 Codex {v} 的校验信息': 'Couldn’t get the checksums for Codex {v}',
  '用的是 AGY_BIN 指定的程序，在这里不更新': 'Uses the program set by AGY_BIN, which isn’t updated here',
  'Antigravity 扩展包自带的程序，随扩展包更新': 'Bundled with the Antigravity extension; updates with the extension',
  '这台电脑上没装 Antigravity CLI': 'Antigravity CLI isn’t installed on this computer',
  '查不到 Antigravity CLI 的最新版本（{reason}）': 'Couldn’t look up the latest Antigravity CLI version ({reason})',
  '更新服务的页面里读不出版本号': 'The update service page didn’t list a version',
  '这份 Antigravity CLI 不能在这里更新': 'This Antigravity CLI can’t be updated here',
};
