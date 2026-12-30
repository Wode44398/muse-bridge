// 英文界面文案 · Claude Code 运行组件（安装包不再内嵌，首启由服务端从官方源下载）与号池「上次使用时」的说明
//
// 来源：web/src/components/ClaudeCliStatus.svelte（t() 字面量）；后端下发的状态 / 报错（tr() 运行时匹配，键 = 后端原文）：
// src/runtime/claude-cli.mjs（下载失败的人话、发消息时的错误卡片）、src/runtime/status.mjs classifyError、
// src/routes/claude-cli.mjs；设置页订阅号池的脚注（Settings.svelte / SettingsDesktop.svelte）。
export default {
  // ——— 设置 › Claude：运行组件状态块 ———
  'Claude Code 运行组件': 'Claude Code runtime',
  '正在下载 · {pct}%': 'Downloading · {pct}%',
  '正在校验…': 'Verifying…',
  '安装失败': 'Install failed',
  '未检测到': 'Not found',
  '正在使用本机的 {have}': 'Using local {have}',
  '{done} / {total} MB · 来自 {host}': '{done} / {total} MB · from {host}',
  '首次使用需从官方源下载约 {mb} MB（解压后约 {full} MB），仅需下载一次。': 'First use downloads about {mb} MB from the official source ({full} MB unpacked). This happens only once.',
  '首次使用需从官方源下载运行组件（解压后约 {full} MB），仅需下载一次。': 'First use downloads the runtime from the official source ({full} MB unpacked). This happens only once.',
  '需要 {want}，当前使用本机的 {have}，部分功能可能无法正常使用。': 'Version {want} is needed, but the local {have} is in use. Some features may not work.',
  '未找到 Claude Code {want}。请在运行 Bridge 服务器的电脑上安装，或在服务器的 config.json 中通过 claudeCliPath 指定路径。': 'Claude Code {want} wasn’t found. Install it on the computer running the Bridge server, or set its location with claudeCliPath in the server’s config.json.',
  '正在重试…': 'Retrying…',
  '重试': 'Try again',

  // ——— 后端：下载失败的原因（runtime/claude-cli.mjs humanError，状态块与错误卡片都显示）———
  '连不上下载源（{host}）': 'Can’t reach the download source ({host})',
  '无法连接下载源（{host}）': 'Can’t reach the download source ({host})',
  '连接下载源超时（{host}）': 'Timed out connecting to the download source ({host})',
  '下载停住了：{s} 秒没有收到新数据（{host}）': 'The download stalled: no data for {s} seconds ({host})',
  '下载停滞：{s} 秒未收到新数据（{host}）': 'The download stalled: no data for {s} seconds ({host})',
  '下载太慢（约 {rate} KB/s，{host}），已换下一个下载源': 'Download too slow (about {rate} KB/s, {host}). Switched to the next source.',
  '下载速度过慢（约 {rate} KB/s，{host}），已切换到下一个下载源': 'Download too slow (about {rate} KB/s, {host}). Switched to the next source.',
  '下载源回了 HTTP {status}（{host}）': 'The download source returned HTTP {status} ({host})',
  '下载源返回 HTTP {status}（{host}）': 'The download source returned HTTP {status} ({host})',
  '下载源上没有 Claude Code 运行组件 {name}（{host}）': 'Claude Code runtime {name} not found on the download source ({host})',
  '下载源中未找到 Claude Code 运行组件 {name}（{host}）': 'Claude Code runtime {name} not found on the download source ({host})',
  '下载的文件校验不通过（可能不完整或被改动过），已丢弃': 'The downloaded file failed verification (it may be incomplete or altered) and was discarded',
  '下载的文件校验失败，可能不完整或已被修改，已丢弃': 'The downloaded file failed verification (it may be incomplete or altered) and was discarded',
  '下载的包里没有 Claude Code 可执行文件': 'The downloaded package doesn’t contain the Claude Code executable',
  '下载的包中缺少 Claude Code 可执行文件': 'The downloaded package doesn’t contain the Claude Code executable',
  '这个平台（{platform}）没有官方的 Claude Code 运行组件': 'There’s no official Claude Code runtime for this platform ({platform})',
  '当前平台（{platform}）无官方 Claude Code 运行组件': 'There’s no official Claude Code runtime for this platform ({platform})',
  '磁盘空间不够：Claude Code 运行组件需要约 {mb} MB': 'Not enough disk space: the Claude Code runtime needs about {mb} MB',
  '磁盘空间不足：Claude Code 运行组件需要约 {mb} MB': 'Not enough disk space: the Claude Code runtime needs about {mb} MB',
  '没有权限写入 {dir}': 'No permission to write to {dir}',
  '下载失败：{reason}': 'Couldn’t download: {reason}',
  '找不到 Agent SDK（@anthropic-ai/claude-agent-sdk）：在程序目录运行 npm ci': 'Agent SDK (@anthropic-ai/claude-agent-sdk) not found. Run npm ci in the app folder.',
  '未找到 Agent SDK（@anthropic-ai/claude-agent-sdk），请在程序目录中运行 npm ci': 'Agent SDK (@anthropic-ai/claude-agent-sdk) not found. Run npm ci in the app folder.',
  '指定的 Claude Code 不存在：{path}': 'The specified Claude Code doesn’t exist: {path}',
  '仅管理员可用': 'Admins only',

  // ——— 后端：发消息时运行组件没就绪的错误卡片（claude-cli.mjs notReadyError / status.mjs classifyError）———
  'Claude Code 运行组件还在下载': 'The Claude Code runtime is still downloading',
  'Claude Code 运行组件正在下载': 'The Claude Code runtime is still downloading',
  'Claude Code 运行组件正在准备': 'The Claude Code runtime is getting ready',
  'Claude Code 运行组件还没就绪': 'The Claude Code runtime isn’t ready',
  'Claude Code 运行组件尚未就绪': 'The Claude Code runtime isn’t ready',
  '已下载 {pct}%（{done} / {total} MB），完成后再发一次即可。': 'Downloaded {pct}% ({done} / {total} MB). Send again once it finishes.',
  '已下载 {pct}%（{done} / {total} MB），完成后请重新发送。': 'Downloaded {pct}% ({done} / {total} MB). Send again once it finishes.',
  '稍等几秒再发一次。': 'Send again in a moment.',
  '请稍后重新发送。': 'Send again in a moment.',
  '{reason}。管理员可以在「设置 › Claude」里重试，或在运行 bridge 服务端的电脑上安装 Claude Code。': '{reason}. An admin can try again in Settings → Claude, or install Claude Code on the computer running the Bridge server.',
  '{reason}。管理员可在「设置 › Claude」中重试，或在运行 Bridge 服务器的电脑上安装 Claude Code。': '{reason}. An admin can try again in Settings → Claude, or install Claude Code on the computer running the Bridge server.',
  '{reason}。管理员可在「设置 › Claude Code」中重试，或在运行 Bridge 服务器的电脑上安装 Claude Code。': '{reason}. An admin can try again in Settings → Claude Code, or install Claude Code on the computer running the Bridge server.',
  '{reason}。管理员可在「设置 › Claude」中重试，或在运行 Bridge 服务端的电脑上安装 Claude Code。': '{reason}. An admin can try again in Settings → Claude, or install Claude Code on the computer running the Bridge server.',
  '需要 Claude Code {want}：管理员可以在运行 bridge 服务端的电脑上安装它，或在服务端 config.json 里用 claudeCliPath 指定位置。': 'Claude Code {want} is required. An admin can install it on the computer running the Bridge server, or set its path with claudeCliPath in the server’s config.json.',
  '需要 Claude Code {want}：管理员可在运行 Bridge 服务器的电脑上安装，或在服务器的 config.json 中通过 claudeCliPath 指定路径。': 'Claude Code {want} is required. An admin can install it on the computer running the Bridge server, or set its path with claudeCliPath in the server’s config.json.',
  '需要 Claude Code {want}：管理员可在运行 Bridge 服务端的电脑上安装，或在服务端 config.json 中通过 claudeCliPath 指定路径。': 'Claude Code {want} is required. An admin can install it on the computer running the Bridge server, or set its path with claudeCliPath in the server’s config.json.',
  '服务端会自动下载它；管理员可以在「设置 › Claude」里看进度或重试。': 'The server downloads it automatically. An admin can check progress or try again in Settings → Claude.',
  '服务器将自动下载该组件，管理员可在「设置 › Claude」中查看进度或重试。': 'The server downloads it automatically. An admin can check progress or try again in Settings → Claude.',
  '服务器将自动下载该组件，管理员可在「设置 › Claude Code」中查看进度或重试。': 'The server downloads it automatically. An admin can check progress or try again in Settings → Claude Code.',
  '服务端将自动下载该组件，管理员可在「设置 › Claude」中查看进度或重试。': 'The server downloads it automatically. An admin can check progress or try again in Settings → Claude.',
  // 合成整句：title + ' — ' + hint（hint 再过一遍 tr）
  'Claude Code 运行组件还在下载 — {hint}': 'The Claude Code runtime is still downloading. {hint}',
  'Claude Code 运行组件正在准备 — {hint}': 'The Claude Code runtime is getting ready. {hint}',
  'Claude Code 运行组件还没就绪 — {hint}': 'The Claude Code runtime isn’t ready. {hint}',

  // ——— 订阅号池：闲置的号显示上次使用时的额度（account-usage.mjs 标 source:'last-use' 时）———
  '闲置账号显示其上次使用时的额度；未使用过的账号需使用一次后才有数据。': 'Idle accounts show their usage from when they were last used. An account that hasn’t been used yet shows data after its first use.',
};
