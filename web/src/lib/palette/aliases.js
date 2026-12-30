// i18n-ignore-file
// 搜得到的别名：不显示在界面上，只拿来匹配（中英文都写，英文界面下打中文、中文界面下打英文都找得到）。
// 键 = 条目的 id（命令、分页）。设置项的词跟着设置清单走，在 settings/manifest/kw/。
export const CMD_KEYS = {
  'chat.new': 'new chat 新会话 新对话 新建',
  'sessions.stopAll': 'stop 中断 停止 全部',
  'routine.create': 'routine cron schedule 定时 计划 每天 新建',
  'routine.open': 'routine 定时 计划 任务',
  'theme.toggle': 'dark light theme 深色 浅色 主题 明暗',
  'usage.show': 'usage quota 用量 额度 限额 剩余',
  'update.check': 'update version 版本 升级 更新',
};
export const PAGE_KEYS = {
  claude: 'cc claude code',
  chatgpt: 'codex chatgpt openai gpt',
  agy: 'agy antigravity google gemini',
  harness: 'dimensio harness hx',
  studio: 'media studio 图像 视频 配音 音乐 生图',
  files: 'files workspace 文件 工作空间',
  settings: 'settings preferences 设置 偏好',
  home: 'home 主页 首页',
};
export const AGENT_KEYS = { claude: 'claude cc', codex: 'codex gpt openai', agy: 'agy antigravity gemini', dimensio: 'dimensio harness' };
export const ROUTINE_KEYS = 'routine 定时 任务';
// 定时任务的几种常用时间（给 schedule.js 认的写法；显示时由 lib/routineText 的 schedText 按当前语言写）
export const WHEN_PRESETS = ['每天 09:00', '每天 18:00', '工作日 09:30', '每周一 09:00', '每小时'];
