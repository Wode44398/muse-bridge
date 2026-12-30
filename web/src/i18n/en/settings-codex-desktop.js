// 英文界面文案 · settings-codex-desktop：桌面设置 › Codex 的正文（desktop/settings/CodexSection、CodexPoolSection）。
// 选项名照 Codex 官方桌面版英文（Approval policy / Sandbox settings / Web search / Output detail…）（键 = 中文原文，见 lib/i18n.js）
export default {
  // —— 新对话默认（官方「配置」页）——
  '只对之后新开的对话生效。': 'Applies to new chats only.',
  '批准策略': 'Approval policy',
  '沙盒设置': 'Sandbox settings',
  'Windows 上没配 Codex 沙盒时会降成只读': 'On Windows, falls back to Read only unless the Codex sandbox is set up',
  '允许网络访问': 'Allow network access',
  '只在「工作空间写入」下生效': 'Only applies with Workspace write',
  '网页搜索': 'Web search',
  '输出详细程度': 'Output detail',
  '推理摘要': 'Reasoning summary',
  // —— 成员 ——
  '成员默认设置': 'Member defaults',
  '注册用户只能在这两档里选。': 'Registered users can only choose from these options.',
  '并发轮次上限': 'Max concurrent turns',
  '你的默认设置': 'Your defaults',
  '由管理员设置': 'Set by your admin',
  // —— 实验性质功能 / 个性化 ——
  '实验功能': 'Experimental features',
  '请求用户输入': 'Request user input',
  '提问后等待回答': 'Wait for answers',
  'Codex 提问后等待回答': 'Codex: wait for answers',
  'Codex 提问 暂停 等待回答 wait for answer': 'Codex question pause wait for answer',
  '允许 Codex 在对话里向你提问': 'Let Codex ask you questions during a chat',
  '目标': 'Goal',
  '没人看着时 Codex 会按目标自己接着跑，持续消耗额度': 'Codex keeps working toward the goal on its own when no one is watching, using up usage limits',
  '自定义指令': 'Custom instructions',
  '附在每个新对话的开发者指令末尾。': 'Appended to the developer instructions of every new chat.',
  // —— 运行 ——
  'settings::运行': 'Runtime',
  '进程空闲超时': 'Idle process timeout',
  '本机账号的进程常驻，不受影响': 'The local account’s process always stays running',
  // —— 已归档的对话 ——
  '已归档的对话': 'Archived chats',
  '暂无已归档的对话': 'No archived chats',
  '显示全部（{n}）': 'Show all ({n})',
  '删除对话「{name}」？': 'Delete “{name}”?',
  '删除后无法恢复。': 'This can’t be undone.',
  // —— 号池 ——
  '账号凭据只存在这台服务器上各自的 Codex 目录里。': 'Account credentials are stored only on this server, each in its own Codex folder.',
  '{n} 轮运行中': { one: '{n} turn running', other: '{n} turns running' },
  '登录中': 'Signing in',
  '上次读取': 'Last known',
  '进程未运行。使用一次后将显示额度数据。': 'Not running. Usage limits appear after it’s been used once.',
  '该账号将退出登录，其在此服务器上的 Codex 目录将被删除。': 'This account will be signed out, and its Codex folder on this server will be deleted.',
  '该账号将退出登录，其在此服务器上的 Codex 目录将被删除。名下 {n} 个会话将保留，下次发送消息时自动切换至其他可用账号。': { one: 'This account will be signed out, and its Codex folder on this server will be deleted. Its {n} chat is kept and moves to another available account the next time you send a message.', other: 'This account will be signed out, and its Codex folder on this server will be deleted. Its {n} chats are kept and move to another available account the next time you send a message.' },
  '对「{name}」使用重置卡？': 'Use a reset on “{name}”?',
  '该账号的额度将立即重置。重置卡使用后无法撤回。': 'This account’s usage limits reset right away. A used reset can’t be undone.',
  '使用重置卡（剩余 {n} 张）': 'Use a reset ({n} left)',
  '备注名': 'Label',
  '账号不存在': 'Account not found',
  // —— 加号：设备码登录 / API 密钥 ——
  '请先在 ChatGPT 网页版「设置 › 安全」中开启设备码登录。': 'First turn on device code sign-in in ChatGPT on the web (Settings → Security).',
  '{time} 后过期': 'Expires in {time}',
  '备注名（可选）': 'Label (optional)',
  '正在发起…': 'Starting…',
  '重新开始': 'Start over',
  '开始登录': 'Start sign-in',
  '取消登录': 'Cancel sign-in',
  '改用 API 密钥': 'Use an API key instead',
  'OpenAI API 密钥（sk-…）': 'OpenAI API key (sk-…)',
};
