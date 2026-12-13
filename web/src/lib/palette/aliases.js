// i18n-ignore-file
// 搜得到的别名：不显示在界面上，只拿来匹配（中英文都写，英文界面下打中文、中文界面下打英文都找得到）。
// 键 = 条目的 id（设置项、设置分区、命令、分页）。
export const SET_KEYS = {
  theme: 'dark light theme 深色 浅色 暗色 夜间 主题',
  followSys: 'system auto 自动 跟随',
  wallpaper: 'wallpaper 主页 背景 壁纸',
  wpClock: 'clock 昼夜 天色 壁纸 时间',
  noEnterAnim: 'motion animation 动效 动画 减少 转场',
  lang: 'language 语言 英文 中文 english chinese',
  fullResMedia: 'image 图片 画质 full 原图',
  sysSelect: 'selection 选中 选择 文字',
  notify: 'notification 通知 推送 提醒',
  'np.inApp': 'notification 通知 banner 横幅',
  'np.preview': 'notification 通知 preview 预览 详情',
  'np.sound': 'notification 通知 sound 提示音 声音',
  'np.vibrate': 'notification 通知 vibrate 震动 振动',
  claudeMark: 'mark 运行标记 星标 思考 动画',
  tokRate: 'tok/s token 速度 运行',
  clawd: 'pet 小人 桌宠 clawd',
};
export const SEC_KEYS = {
  general: 'general 通用',
  appearance: 'appearance wallpaper 外观 壁纸',
  home: 'home dock 主页 入口',
  account: 'account usage 账户 用量 额度 切换账号',
  'ag-claude': 'claude 号池 账号',
  'ag-codex': 'codex chatgpt openai',
  'ag-agy': 'agy antigravity google',
  'ag-dimensio': 'dimensio harness',
  studio: 'media studio 图像 视频',
  collab: 'collab 协作 协作空间 工作组 擅长 分工 上限 strengths limits',
  'model-hub': 'model hub provider 模型 模型服务',
  extensions: 'extension plugin 插件 扩展',
  devices: 'device 设备 电脑 手机',
  connect: 'update version 版本 更新 服务器 地址 连接',
  help: 'help feedback 帮助 反馈',
};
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
