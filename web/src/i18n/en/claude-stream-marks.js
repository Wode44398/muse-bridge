// Claude 对话流里的几种小标记与启动失败错误卡：半截回答、代码审查结论分级、文件回退跳过数、
// 号池「待同意条款」标记，服务端 agents/claude/startup-failure.mjs 下发的错误卡与 bg-hold.mjs 的提示行（经 tr() 整句匹配）。
export default {
  // 半截回答（components/claude/ReplyCut.svelte）
  '连接中断，此回答不完整': 'Connection lost. This response is incomplete.',

  // 代码审查结论分级（ToolRow，ReportFindings 的 severity）
  '重要': 'Important',
  '既有问题': 'Pre-existing',
  '次要': 'Nit',

  // 文件回退跳过数（lib/chat/rewindNote.js）
  '{n} 个文件未回滚：备份失败': { one: '{n} file wasn’t rewound: its backup failed.', other: '{n} files weren’t rewound: their backups failed.' },
  '{n} 个文件未回滚：为链接文件或路径已变更': { one: '{n} file wasn’t rewound: it’s a link or its path changed.', other: '{n} files weren’t rewound: they’re links or their paths changed.' },
  '{n} 个文件未回滚：{a} 个备份失败，{b} 个为链接文件或路径已变更': '{n} files weren’t rewound: {a} with failed backups, {b} links or moved paths.',

  // 号池「待同意条款」（设置 › Claude › 订阅账号池；切换理由）
  '待同意条款': 'Terms pending',
  '需在 claude.ai 同意新版条款': 'Needs to accept the updated terms on claude.ai',

  // 启动失败错误卡（服务端下发，「标题 — 说明」整句）
  '账号「{label}」尚未同意更新后的消费者条款 — 请使用该账号登录 {url} 同意条款，然后重新发送此消息。': 'Account “{label}” hasn’t accepted the updated Consumer Terms — Sign in to {url} with this account, accept the terms, then send this message again.',
  'Claude 账号尚未同意更新后的消费者条款 — 请使用该账号登录 {url} 同意条款，然后重新发送此消息。': 'This Claude account hasn’t accepted the updated Consumer Terms — Sign in to {url} with this account, accept the terms, then send this message again.',
  '账号「{label}」尚未同意更新后的消费者条款 — 请使用该账号在终端运行 claude 查看并同意条款，然后重新发送此消息。': 'Account “{label}” hasn’t accepted the updated Consumer Terms — Run claude in a terminal with this account to review and accept them, then send this message again.',
  'Claude 账号尚未同意更新后的消费者条款 — 请使用该账号在终端运行 claude 查看并同意条款，然后重新发送此消息。': 'This Claude account hasn’t accepted the updated Consumer Terms — Run claude in a terminal with this account to review and accept them, then send this message again.',
  '未找到此会话的记录 — 会话记录可能已被删除、移动或暂时无法读取。请新建对话后继续。': 'Conversation not found — Its transcript may have been deleted, moved, or is temporarily unreadable. Start a new chat to continue.',
  '账号「{label}」的组织登录已结束 — 请重新运行 claude setup-token，并在「设置 › Claude › 订阅账号池」中更新该账号的令牌。': 'The organization sign-in for “{label}” has ended — Run claude setup-token again and update this account’s token in Settings › Claude › Subscription pool.',
  'Claude 账号的组织登录已结束 — 请重新运行 claude setup-token，并在「设置 › Claude › 订阅账号池」中更新该账号的令牌。': 'The organization sign-in for this Claude account has ended — Run claude setup-token again and update this account’s token in Settings › Claude › Subscription pool.',
  '组织拒绝了账号「{label}」使用 Claude Code — 登录可能已过期或被撤销，或组织未允许该账号使用 Claude Code。请重新登录或联系组织管理员。': 'The organization refused Claude Code for “{label}” — The sign-in may have expired or been revoked, or the organization doesn’t allow this account to use Claude Code. Sign in again or contact your organization admin.',
  '组织拒绝了此账号使用 Claude Code — 登录可能已过期或被撤销，或组织未允许该账号使用 Claude Code。请重新登录或联系组织管理员。': 'The organization refused Claude Code for this account — The sign-in may have expired or been revoked, or the organization doesn’t allow this account to use Claude Code. Sign in again or contact your organization admin.',
  '无法加载组织要求的策略设置 — 请检查服务器的网络与代理设置后重试。': 'Couldn’t load the settings your organization requires — Check the server’s network and proxy settings, then try again.',
  '无法加载组织要求的策略设置 — 请检查服务端的网络与代理设置后重试。': 'Couldn’t load the settings your organization requires — Check the server’s network and proxy settings, then try again.',
  '组织策略禁止加载额外的插件、agent 或 MCP 服务器 — 组织的托管设置开启了 disableSideloadFlags，bridge 启动 Claude Code 时附带的 MCP 服务器被拒绝。请联系组织管理员调整该设置。': 'Your organization’s policy blocks extra plugins, agents and MCP servers — Managed settings turn on disableSideloadFlags, so the MCP servers bridge starts Claude Code with were refused. Ask your organization admin to change this setting.',
  '此会话正在后台运行 — 请等待后台会话结束或将其停止后重试。': 'This conversation is running in the background — Wait for it to finish or stop it, then try again.',
  '工作目录不可用 — 项目目录已被删除、移动或无法读取。请检查项目路径。': 'Working directory unavailable — The project folder was deleted, moved, or can’t be read. Check the project path.',
  '服务器缺少命令行工具 — 未找到 Git Bash，且 PowerShell 不可用。请在服务器所在电脑上安装 Git for Windows。': 'The server has no shell tool — Git Bash wasn’t found and PowerShell is unavailable. Install Git for Windows on the server.',
  '服务端缺少命令行工具 — 未找到 Git Bash，且 PowerShell 不可用。请在服务端电脑上安装 Git for Windows。': 'The server has no shell tool — Git Bash wasn’t found and PowerShell is unavailable. Install Git for Windows on the server.',
  'Claude Code 版本过低 — 当前版本低于 Anthropic 要求的最低版本。请更新 bridge。': 'Claude Code is out of date — This version is below the minimum Anthropic requires. Update bridge.',
  'Claude Code 配置文件格式错误 — {path} 不是有效的 JSON，修复前无法启动。': 'Invalid Claude Code config file — {path} isn’t valid JSON. Claude Code can’t start until it’s fixed.',
  '代理设置无效 — 代理地址不是完整的 URL。请检查服务器的 HTTPS_PROXY 等环境变量。': 'Invalid proxy setting — The proxy address isn’t a complete URL. Check HTTPS_PROXY and related environment variables on the server.',
  '代理设置无效 — 代理地址不是完整的 URL。请检查服务端的 HTTPS_PROXY 等环境变量。': 'Invalid proxy setting — The proxy address isn’t a complete URL. Check HTTPS_PROXY and related environment variables on the server.',
  '临时目录不可用 — 服务器的临时目录不安全或无法创建。': 'Temp folder unavailable — The server’s temp folder is unsafe or couldn’t be created.',
  '临时目录不可用 — 服务端的临时目录不安全或无法创建。': 'Temp folder unavailable — The server’s temp folder is unsafe or couldn’t be created.',
  '暂时无法验证此会话的工作树 — 请重试。': 'Couldn’t verify this conversation’s worktree — Try again.',
  '以 root 身份运行时无法使用绕过权限模式 — 请切换到其他权限模式后重试。': 'Bypass permissions mode isn’t available when running as root — Switch to another permission mode and try again.',
  'Claude Code 启动失败 — {detail}': 'Claude Code failed to start — {detail}',

  // 中间轮兜底定局前落的提示行（服务端 agents/claude/bg-hold.mjs，SysLine 经 tr() 整句匹配）
  '消息处理状态未确认\n一条已送达的消息未收到处理确认，本轮已自动结束。如未获回答，请重新发送。': 'Message status unconfirmed\nA delivered message was never confirmed as processed, so this turn was ended automatically. If it went unanswered, send it again.',

  // 一轮断在网络上、已排好自动续时的提示行（服务端 agents/claude/net-interrupt.mjs）
  '网络中断，恢复后将自动继续': 'Network connection lost. Claude will continue automatically when it’s back.',
};
